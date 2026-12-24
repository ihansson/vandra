/**
 * `vandra start` (spec sections 08, 10 and 11): the hosted server for modes
 * B and C. The API, MCP over HTTP at `/mcp`, and the Studio when it is
 * installed, behind the config's auth plugins. Unlike `vandra dev` it binds
 * to every interface by default, has no local user, and refuses to start
 * without an auth plugin unless the config sets `auth: 'none'`.
 */
import { createHost } from '@vandracms/core'
import { createMcpHandler } from '@vandracms/mcp'
import { downloadUrl, serve } from '@vandracms/server/node'
import { type Io, UsageError } from '../io.js'
import type { Project } from '../project.js'
import {
  loadInstalledStudio,
  STUDIO_BASE_PATH,
  type StudioLoader,
  type StudioMount,
  studioConfigFile,
} from '../studio.js'
import type { DevServer } from './dev.js'

export const DEFAULT_HOSTED_PORT = 4321
export const DEFAULT_HOSTED_HOSTNAME = '0.0.0.0'

export interface StartOptions {
  /** `--port`, else `PORT`, else 4321. */
  port?: number
  /** `--host`, else `HOST`, else every interface. */
  hostname?: string
  /** `--url`, else `VANDRA_PUBLIC_URL`: the address people reach the server at, behind a proxy. */
  publicUrl?: string
  loadStudio?: StudioLoader
}

function portFrom(value: string, where: string): number {
  const port = Number(value)
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new UsageError(`${where} must be a port number, not "${value}".`)
  return port
}

export async function startHosted(project: Project, io: Io, options: StartOptions = {}): Promise<DevServer> {
  const env = io.env
  const port = options.port ?? (env.PORT ? portFrom(env.PORT, 'PORT') : DEFAULT_HOSTED_PORT)
  const hostname = options.hostname ?? (env.HOST?.trim() || DEFAULT_HOSTED_HOSTNAME)
  const publicUrl = options.publicUrl ?? (env.VANDRA_PUBLIC_URL?.trim() || undefined)

  // Throws, naming the fix, when there is no auth plugin.
  const host = createHost(project.config, { mode: 'hosted' })

  let mount: StudioMount | null = null
  let server: Awaited<ReturnType<typeof serve>>
  try {
    const module = await (options.loadStudio ?? loadInstalledStudio)(project.dir)
    if (module) {
      // With a vandra.studio.ts the Studio is built once, here, before the server listens.
      const studioConfig = await studioConfigFile(project.dir)
      mount = await module.createStudioServer({
        basePath: STUDIO_BASE_PATH,
        apiBasePath: '/',
        projectDir: project.dir,
        ...(studioConfig ? { studioConfig } : {}),
      })
    }
    server = await serve(host, {
      port,
      hostname,
      ...(publicUrl ? { publicUrl } : {}),
      download: downloadUrl,
      mcp: (h) => ({ handle: createMcpHandler(h, { download: downloadUrl }) }),
      wrap: (handler) => async (request) => {
        const { pathname } = new URL(request.url)
        if (mount && pathname === '/' && (request.method === 'GET' || request.method === 'HEAD'))
          return new Response(null, { status: 302, headers: { location: `${STUDIO_BASE_PATH}/` } })
        if (mount && (pathname === STUDIO_BASE_PATH || pathname.startsWith(`${STUDIO_BASE_PATH}/`))) {
          const answer = await mount.handle(request)
          if (answer) return answer
        }
        return handler(request)
      },
    })
  } catch (error) {
    await mount?.close?.()
    await host.close()
    throw error
  }

  const shown = publicUrl ? new URL(publicUrl).origin : server.url
  io.err(`Vandra is running at ${server.url}${publicUrl ? `, reached at ${shown}` : ''}`)
  io.err(mount ? `  Studio   ${shown}${STUDIO_BASE_PATH}/` : '  Studio   not installed')
  io.err(`  API      ${shown}/v1/ (OpenAPI at ${shown}/v1/openapi.json)`)
  io.err(`  MCP      ${shown}/mcp`)
  io.err(`  Content  ${host.config.store.name}`)
  const { info } = host
  if (host.config.auth === 'none')
    io.err('  Logins   none: auth is "none", so every request is anonymous and can only read.')
  else if (info.logins.length) io.err(`  Logins   ${info.logins.map((login) => login.label).join(', ')}`)
  else io.err('  Logins   tokens only')
  // Spec section 10: the server says at startup whether published content is public.
  io.err(
    info.publicRead
      ? '  Reading  published content is public, without a login.'
      : '  Reading  private: every read needs a login.',
  )

  if (!publicUrl)
    io.err(
      '  Address  VANDRA_PUBLIC_URL is not set. Behind a proxy or a load balancer, set it to the address people use, or sign-in and requests from the Studio are refused.',
    )

  return {
    url: server.url,
    studio: mount !== null,
    async close() {
      await mount?.close?.()
      await server.close()
    },
  }
}
