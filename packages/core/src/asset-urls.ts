/**
 * Where a client is told to fetch an asset's file (spec sections 06 and 09).
 *
 * Usually that is the asset store's own `url`. Two cases go through the
 * server's `GET /v1/assets/:id` route instead, which reads the file with the
 * caller's read rules: an unpublished upload on a store that keeps such
 * files private (capability `staging`), and every file when the project sets
 * `publicRead: false` and the store cannot sign URLs. Without a route, which
 * is the case for an in-process client with no server, the store's `url` is
 * returned, and it does not serve the file until the asset is published.
 */
import type { StoredDocument } from './document.js'
import { type AssetStore, assetKey } from './store.js'

/** The URL for an asset document's file. `published` is whether the asset document is published. */
/**
 * `previewToken` is set for a preview actor. It is added to the server's
 * route, since a browser loading an image sends no `Authorization` header.
 */
export type AssetUrlResolver = (
  asset: StoredDocument,
  published: boolean,
  previewToken?: string,
) => Promise<string>

/** The query parameter the server's asset route takes a preview token in. */
export const ASSET_PREVIEW_PARAM = 'vandra-preview'

export interface AssetUrlOptions {
  /** The server's asset route, such as `/cms/v1/assets/`. The asset's id is appended. */
  route?: string | undefined
  publicRead?: boolean | undefined
}

/** The asset store key of an asset document. */
export function assetKeyOf(asset: StoredDocument): string {
  return assetKey(String(asset.hash ?? ''), typeof asset.filename === 'string' ? asset.filename : undefined)
}

export function assetUrlResolver(store: AssetStore, options: AssetUrlOptions = {}): AssetUrlResolver {
  const { route } = options
  const privateFiles = options.publicRead === false && !store.capabilities.signedRead
  return async (asset, published, previewToken) => {
    if (route && (privateFiles || (!published && store.capabilities.staging)))
      return (
        `${route}${encodeURIComponent(asset._id)}` +
        (previewToken ? `?${ASSET_PREVIEW_PARAM}=${encodeURIComponent(previewToken)}` : '')
      )
    return store.url(assetKeyOf(asset))
  }
}
