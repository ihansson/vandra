/**
 * `vandra dev` (spec sections 08, 10 and 11): the HTTP API, and the Studio
 * when it is installed, on localhost against the configured store, with no
 * login. Every request runs as the local user.
 */
import type { Actor, Host } from '@vandracms/core'
import { createMcpHandler } from '@vandracms/mcp'
import { downloadUrl, type RunningServer, type ServeOptions, serve } from '@vandracms/server/node'
import { describeError, type Io, plural } from '../io.js'
import type { Project } from '../project.js'
import {
  loadInstalledStudio,
  STUDIO_BASE_PATH,
  type StudioLoader,
  type StudioMount,
  studioConfigFile,
  welcomePage,
} from '../studio.js'

export const DEFAULT_PORT = 4321
/** Ports tried after the default one when it is taken. */
const PORT_ATTEMPTS = 20

export interface DevOptions {
  /** A port to use. When given, a port in use is an error; otherwise the next free one is taken. */
  port?: number
  loadStudio?: StudioLoader
}

export interface DevServer {
  readonly url: string
  readonly studio: boolean
  close(): Promise<void>
}

interface StoreWithCount {
  count(): Promise<{ published: number; drafts: number }>
}

/** How many drafts are waiting to be published, or null for a store without drafts. */
export async function countDrafts(host: Host): Promise<number | null> {
  const { store } = host.config
  if (!store.capabilities.drafts) return null
  if (typeof (store as Partial<StoreWithCount>).count === 'function')
    return (await (store as unknown as StoreWithCount).count()).drafts
  let drafts = 0
  for await (const _ of store.list(null, { perspective: 'draft' })) drafts++
  return drafts
}

function draftsLine(count: number): string {
  return count === 0
    ? 'No drafts waiting to be published.'
    : `${plural(count, 'draft')} waiting to be published. Publish in the Studio or with \`vandra publish --all\`.`
}

async function listen(
  host: Host,
  options: DevOptions,
  wrap: NonNullable<ServeOptions['wrap']>,
): Promise<RunningServer> {
  const first = options.port ?? DEFAULT_PORT
  const attempts = options.port === undefined ? PORT_ATTEMPTS : 1
  for (let i = 0; ; i++) {
    try {
      return await serve(host, {
        port: first + i,
        wrap,
        mcp: (h) => ({ handle: createMcpHandler(h, { download: downloadUrl }) }),
      })
    } catch (error) {
      const inUse = (error as NodeJS.ErrnoException).code === 'EADDRINUSE'
      if (!inUse) throw error
      if (i + 1 >= attempts)
        throw new Error(
          options.port === undefined
            ? `Ports ${first} to ${first + attempts - 1} are all in use. Pass --port to pick another.`
            : `Port ${first} is in use. Pass another with --port, or leave it out to take the next free one.`,
        )
    }
  }
}

export async function startDev(
  project: Project,
  host: Host,
  actor: Actor,
  io: Io,
  options: DevOptions = {},
): Promise<DevServer> {
  const module = await (options.loadStudio ?? loadInstalledStudio)(project.dir)
  let mount: StudioMount | null = null
  if (module) {
    const studioConfig = await studioConfigFile(project.dir)
    mount = await module.createStudioServer({
      basePath: STUDIO_BASE_PATH,
      apiBasePath: '/',
      projectDir: project.dir,
      ...(studioConfig ? { studioConfig, watch: true } : {}),
    })
  }

  const server = await listen(host, options, (handler) => async (request) => {
    const { pathname } = new URL(request.url)
    if (pathname === '/' && (request.method === 'GET' || request.method === 'HEAD'))
      return welcomePage(mount !== null)
    if (mount && (pathname === STUDIO_BASE_PATH || pathname.startsWith(`${STUDIO_BASE_PATH}/`))) {
      const answer = await mount.handle(request)
      if (answer) return answer
    }
    return handler(request)
  })

  io.err(`Vandra is running at ${server.url}`)
  io.err(
    mount
      ? `  Studio   ${server.url}${STUDIO_BASE_PATH}/`
      : '  Studio   not installed (npm install @vandracms/studio to add it)',
  )
  io.err(`  API      ${server.url}/v1/`)
  io.err(`  MCP      ${server.url}/mcp (or \`vandra mcp\` over stdio)`)
  io.err(`  Content  ${host.config.store.name}, as ${actor.name ?? actor.id}`)

  let last = await countDrafts(host).catch(() => null)
  if (last !== null) io.err(draftsLine(last))

  // Tell the developer when the number of drafts changes, from any process.
  let timer: ReturnType<typeof setTimeout> | undefined
  const unwatch = host.config.store.watch?.(() => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      countDrafts(host)
        .then((count) => {
          if (count !== null && count !== last) {
            last = count
            io.err(draftsLine(count))
          }
        })
        .catch((error) => io.err(`Could not count drafts: ${describeError(error)}`))
    }, 250)
    timer.unref?.()
  })

  return {
    url: server.url,
    studio: mount !== null,
    async close() {
      clearTimeout(timer)
      unwatch?.()
      await mount?.close?.()
      await server.close()
    },
  }
}
