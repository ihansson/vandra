import type { AssetMeta, AssetStore } from '@vandracms/core'

/** A minimal in-memory asset store, used to exercise the asset checks. */
export function referenceAssetStore(options: { signedUpload?: boolean } = {}): AssetStore & {
  held: Map<string, { body: Uint8Array; meta: AssetMeta }>
} {
  const held = new Map<string, { body: Uint8Array; meta: AssetMeta }>()
  const store: AssetStore & { held: typeof held } = {
    name: 'reference-assets',
    capabilities: { signedUpload: options.signedUpload ?? false },
    held,
    async put(key, body, meta) {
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
  if (options.signedUpload)
    store.signedUploadUrl = async (key, meta) => ({
      url: `https://uploads.example.test/${key}?sig=1`,
      method: 'PUT',
      headers: { 'content-type': meta.mimeType },
    })
  return store
}
