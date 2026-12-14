/**
 * The portable archive of spec section 06: the `content/` layout, a `drafts/`
 * folder, an `assets/` folder and a manifest. It is a plain folder, so it can
 * be read, diffed, zipped or committed with ordinary tools.
 *
 * ```
 * my-export/
 *   vandra-export.json        # the manifest
 *   content/<type>/<id>.json  # published copies
 *   drafts/<type>/<id>.json   # draft copies
 *   assets/<key>              # asset files, named by asset store key
 * ```
 */

export const MANIFEST_FILE = 'vandra-export.json'
export const ARCHIVE_FORMAT = 'vandra-export'
export const ARCHIVE_VERSION = 1

export interface ArchiveManifest {
  format: typeof ARCHIVE_FORMAT
  version: typeof ARCHIVE_VERSION
  /** When the export was written. */
  exportedAt: string
  /** The `name` of the store it came from. */
  store: string
  documents: { published: number; drafts: number }
  /** Every file in `assets/`, by key. */
  assets: Array<{ key: string; size: number }>
  /** Asset documents whose file the asset store did not have. */
  missingAssets: string[]
  /**
   * The revision of each published copy in the store it came from, by id.
   * A draft's `_baseRev` names one of these, and import rewrites it to the
   * new store's revision so that publishing the draft later works as before.
   */
  publishedRevs: Record<string, string>
}

/** JSON with keys sorted at every level, two-space indents and a final newline. */
export function stableJson(value: unknown): string {
  return `${JSON.stringify(sortKeys(value), null, 2)}\n`
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys)
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value).sort()) out[key] = sortKeys((value as Record<string, unknown>)[key])
    return out
  }
  return value
}

/** Only names a store could have written, so an archive cannot point outside its folder. */
export const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
