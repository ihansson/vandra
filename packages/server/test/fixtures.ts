import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fsAssets } from '@vandracms/assets-fs'
import {
  type Actor,
  defineConfig,
  definePlugin,
  defineSchema,
  defineType,
  f,
  VandraError,
} from '@vandracms/core'
import { memoryStore } from '@vandracms/store-memory'

export const schema = defineSchema({
  types: [
    defineType({ name: 'person', fields: { name: f.string().required(), photo: f.asset() } }),
    defineType({
      name: 'post',
      fields: {
        title: f.string().required(),
        author: f.reference('person'),
      },
    }),
  ],
})

export const editor: Actor = { id: 'test:editor', kind: 'person', name: 'Edie', claims: {} }
export const EDITOR_TOKEN = 'editor-token'

/** A header-only auth plugin with one login route, standing in for auth-token and auth-github. */
export const testAuth = definePlugin({
  name: 'auth-test',
  auth: {
    login: { label: 'Sign in', start: '/auth/test/start' },
    routes: {
      '/auth/test/start': (request) =>
        new Response(JSON.stringify({ method: request.method }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    },
    authenticate(request) {
      const auth = request.headers.get('authorization')
      if (auth === null) return null
      if (auth === `Bearer ${EDITOR_TOKEN}`) return editor
      throw new VandraError('unauthenticated', 'That token is not valid.')
    },
  },
})

export function assetsDir(): string {
  return mkdtempSync(join(tmpdir(), 'vandra-server-'))
}

export function makeConfig(
  options: { auth?: boolean; origins?: string[]; publicRead?: boolean; allowPrivateUrls?: boolean } = {},
) {
  return defineConfig({
    schema,
    store: memoryStore(),
    assets: (() => {
      const root = assetsDir()
      return fsAssets({ dir: join(root, 'media'), stagingDir: join(root, 'staging'), baseUrl: '/media' })
    })(),
    plugins: options.auth ? [testAuth] : [],
    ...(options.origins ? { origins: options.origins } : {}),
    ...(options.publicRead !== undefined ? { publicRead: options.publicRead } : {}),
    ...(options.allowPrivateUrls ? { uploads: { allowPrivateUrls: true } } : {}),
  })
}

export const LOCAL = 'http://localhost:4321'

export function post(url: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
}
