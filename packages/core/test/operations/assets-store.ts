/**
 * A small in-memory asset store for the operation tests. Core depends on no
 * other workspace package, so the asset store packages cannot be used here.
 */
import type { AssetMeta, AssetStore } from '../../src/index.js'

export interface TestAssetStore extends AssetStore {
  held: Map<string, { body: Uint8Array; meta: AssetMeta }>
  puts: number
}

export function testAssets(): TestAssetStore {
  const held = new Map<string, { body: Uint8Array; meta: AssetMeta }>()
  const store: TestAssetStore = {
    name: 'test-assets',
    capabilities: {},
    held,
    puts: 0,
    async put(key, body, meta) {
      store.puts++
      if (held.has(key)) return
      const bytes =
        body instanceof Uint8Array ? body.slice() : new Uint8Array(await new Response(body).arrayBuffer())
      held.set(key, { body: bytes, meta })
    },
    async get(key) {
      const item = held.get(key)
      if (!item) return null
      const copy = item.body.slice()
      return new ReadableStream({
        start(controller) {
          controller.enqueue(copy)
          controller.close()
        },
      })
    },
    async delete(key) {
      held.delete(key)
    },
    async url(key) {
      return `/media/${key}`
    },
  }
  return store
}

export async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>))
  return `sha256:${Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('')}`
}

export const bytes = (text: string) => new TextEncoder().encode(text)
export const toBase64 = (data: Uint8Array) => btoa(String.fromCharCode(...data))
