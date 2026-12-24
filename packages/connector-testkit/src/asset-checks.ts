import type { AssetMeta, AssetStore } from '@vandracms/core'
import { check, equal, fail } from './assert.js'
import type { CheckEnv } from './store-checks.js'

export interface AssetCheck {
  id: string
  group: string
  title: string
  applies?: (capabilities: AssetStore['capabilities']) => boolean
  run(store: AssetStore, env: CheckEnv): Promise<void>
}

const KEY = '0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f0.png'
const OTHER = 'aa11bb22cc33dd44ee55ff6600778899aa11bb22cc33dd44ee55ff6600778899'

/** Every byte value, so encodings that mangle binary are caught. */
function allBytes(): Uint8Array {
  return Uint8Array.from({ length: 512 }, (_, i) => i % 256)
}

function meta(body: Uint8Array, mimeType = 'image/png', filename = 'picture.png'): AssetMeta {
  return { mimeType, size: body.byteLength, filename }
}

function streamOf(body: Uint8Array, chunk = 100): ReadableStream<Uint8Array> {
  let offset = 0
  return new ReadableStream({
    pull(controller) {
      if (offset >= body.byteLength) return controller.close()
      controller.enqueue(body.slice(offset, offset + chunk))
      offset += chunk
    },
  })
}

async function read(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const parts: Uint8Array[] = []
  let length = 0
  const reader = stream.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    check(value instanceof Uint8Array, '`get` must stream Uint8Array chunks.')
    parts.push(value)
    length += value.byteLength
  }
  const out = new Uint8Array(length)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.byteLength
  }
  return out
}

async function readKey(store: AssetStore, key: string): Promise<Uint8Array | null> {
  const stream = await store.get(key)
  if (stream === null) return null
  check(stream instanceof ReadableStream, '`get` must return a ReadableStream or null.')
  return read(stream)
}

function sameBytes(actual: Uint8Array | null, expected: Uint8Array, message: string): void {
  if (actual === null) fail(`${message} The asset is missing.`)
  equal(actual.byteLength, expected.byteLength, `${message} Wrong size.`)
  for (let i = 0; i < expected.byteLength; i++)
    if (actual[i] !== expected[i]) fail(`${message} Byte ${i} is ${actual[i]}, expected ${expected[i]}.`)
}

function looksLikeUrl(value: unknown): boolean {
  if (typeof value !== 'string' || value.length === 0) return false
  if (value.startsWith('/')) return true
  try {
    new URL(value)
    return true
  } catch {
    return false
  }
}

/** Every check the kit runs against an asset store, in order. */
export const ASSET_CHECKS: readonly AssetCheck[] = [
  {
    id: 'asset-identity',
    group: 'interface',
    title: 'has a name, a capability object and the required methods',
    async run(store) {
      check(typeof store.name === 'string' && store.name.length > 0, '`name` must be a non-empty string.')
      check(
        typeof store.capabilities === 'object' && store.capabilities !== null,
        '`capabilities` must be an object.',
      )
      for (const [name, value] of Object.entries(store.capabilities))
        check(
          (name === 'signedUpload' || name === 'signedRead' || name === 'staging') &&
            (value === undefined || typeof value === 'boolean'),
          `Unknown or non-boolean asset capability "${name}".`,
        )
      for (const method of ['put', 'get', 'delete', 'url'] as const)
        check(typeof store[method] === 'function', `Required method \`${method}\` is missing.`)
    },
  },
  {
    id: 'asset-honest',
    group: 'interface',
    title: 'has `signedUploadUrl` exactly when it declares `signedUpload`',
    async run(store) {
      const declared = store.capabilities.signedUpload === true
      const present = typeof store.signedUploadUrl === 'function'
      if (declared && !present) fail('`signedUpload` is declared but `signedUploadUrl` is missing.')
      if (!declared && store.signedUploadUrl !== undefined)
        fail('`signedUploadUrl` is present but `signedUpload` is not declared. Leave the method out.')
    },
  },
  {
    id: 'asset-honest-staging',
    group: 'interface',
    title: 'has `publish` and `unpublish` exactly when it declares `staging`',
    async run(store) {
      const declared = store.capabilities.staging === true
      for (const method of ['publish', 'unpublish'] as const) {
        const present = typeof store[method] === 'function'
        if (declared && !present) fail(`\`staging\` is declared but \`${method}\` is missing.`)
        if (!declared && store[method] !== undefined)
          fail(`\`${method}\` is present but \`staging\` is not declared. Leave the method out.`)
      }
    },
  },
  {
    id: 'asset-missing',
    group: 'reads',
    title: '`get` of a missing key returns null',
    async run(store) {
      equal(await store.get(OTHER), null, 'A missing key must give null.')
    },
  },
  {
    id: 'asset-bytes',
    group: 'reads',
    title: 'stores bytes exactly, from a Uint8Array or a stream',
    async run(store) {
      const body = allBytes()
      await store.put(KEY, body, meta(body))
      sameBytes(await readKey(store, KEY), body, 'Put from a Uint8Array:')
      const big = Uint8Array.from({ length: 1_048_576 + 7 }, (_, i) => (i * 31) % 251)
      await store.put(OTHER, streamOf(big, 65_536), meta(big, 'application/octet-stream', 'blob.bin'))
      sameBytes(await readKey(store, OTHER), big, 'Put from a stream:')
    },
  },
  {
    id: 'asset-idempotent',
    group: 'writes',
    title: 'putting the same key twice is a no-op',
    async run(store) {
      const body = allBytes()
      await store.put(KEY, body, meta(body))
      await store.put(KEY, body, meta(body))
      sameBytes(await readKey(store, KEY), body, 'After a second put:')
    },
  },
  {
    id: 'asset-delete',
    group: 'writes',
    title: '`delete` removes the asset, leaves others, and is safe to repeat',
    async run(store) {
      const body = allBytes()
      await store.put(KEY, body, meta(body))
      await store.put(OTHER, body, meta(body, 'application/octet-stream', 'other'))
      await store.delete(KEY)
      equal(await store.get(KEY), null, 'The asset is still there after delete.')
      sameBytes(await readKey(store, OTHER), body, 'Deleting one key changed another:')
      await store.delete(KEY)
    },
  },
  {
    id: 'asset-url',
    group: 'urls',
    title: '`url` returns an absolute URL or a root-relative path',
    async run(store) {
      const body = allBytes()
      await store.put(KEY, body, meta(body))
      const url = await store.url(KEY)
      check(looksLikeUrl(url), `\`url\` returned ${JSON.stringify(url)}, which is not a URL or a path.`)
      const expiring = await store.url(KEY, { expiresIn: 60 })
      check(looksLikeUrl(expiring), '`url` with `expiresIn` must also return a URL.')
    },
  },
  {
    id: 'asset-staging',
    group: 'writes',
    title: '`publish` and `unpublish` keep the bytes, leave others, and are safe to repeat',
    applies: (caps) => caps.staging === true,
    async run(store) {
      const body = allBytes()
      await store.put(KEY, body, meta(body))
      await store.put(OTHER, body, meta(body, 'application/octet-stream', 'other'))
      sameBytes(await readKey(store, KEY), body, 'An unpublished file must still be readable with `get`:')
      await store.publish!(KEY)
      await store.publish!(KEY)
      sameBytes(await readKey(store, KEY), body, 'After publish:')
      await store.put(KEY, body, meta(body))
      sameBytes(await readKey(store, KEY), body, 'After putting a published file again:')
      await store.unpublish!(KEY)
      await store.unpublish!(KEY)
      sameBytes(await readKey(store, KEY), body, 'After unpublish:')
      await store.unpublish!(OTHER)
      sameBytes(await readKey(store, OTHER), body, 'Unpublishing a file that was never published:')
      await store.publish!(KEY)
      await store.delete(KEY)
      equal(await store.get(KEY), null, 'A published file is still there after delete.')
      sameBytes(await readKey(store, OTHER), body, 'Publishing one key changed another:')
    },
  },
  {
    id: 'asset-signed-upload',
    group: 'urls',
    title: '`signedUploadUrl` returns the request a browser uploads the file with',
    applies: (caps) => caps.signedUpload === true,
    async run(store) {
      const body = allBytes()
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', body as Uint8Array<ArrayBuffer>))
      const hash = `sha256:${Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('')}`
      const upload = await store.signedUploadUrl!(KEY, { ...meta(body), hash })
      check(
        typeof upload === 'object' && upload !== null,
        `\`signedUploadUrl\` must return { url, method, headers }, not ${JSON.stringify(upload)}.`,
      )
      check(
        looksLikeUrl(upload.url) && /^https?:/.test(upload.url),
        `\`signedUploadUrl\` returned the URL ${JSON.stringify(upload.url)}, which a browser cannot upload to.`,
      )
      check(
        upload.method === 'PUT' || upload.method === 'POST',
        `The upload method must be PUT or POST, not ${JSON.stringify(upload.method)}.`,
      )
      check(
        typeof upload.headers === 'object' &&
          upload.headers !== null &&
          Object.values(upload.headers).every((value) => typeof value === 'string'),
        'The upload `headers` must be an object of strings. Use {} for none.',
      )
      if (upload.expiresAt !== undefined)
        check(!Number.isNaN(Date.parse(upload.expiresAt)), '`expiresAt` must be an ISO time.')
      check((await store.get(KEY)) === null, 'Asking for an upload URL must not create the file.')
    },
  },
  {
    id: 'asset-stat',
    group: 'bytes',
    title: '`stat`, when present, gives the size of a stored file and null for a missing key',
    applies: () => true,
    async run(store) {
      if (store.stat === undefined) return
      equal(await store.stat(OTHER), null, '`stat` of a missing key must be null.')
      const body = allBytes()
      await store.put(KEY, body, meta(body))
      equal(await store.stat(KEY), { size: body.byteLength }, '`stat` must give the size of the file.')
    },
  },
]
