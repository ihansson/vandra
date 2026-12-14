# @vandra/assets-fs

An asset store that keeps uploaded files in a local folder, typically `public/media`, so the site serves them as static files (spec section 06). It is the asset store for mode A, where everything lives in the repository.

```ts
// vandra.config.ts
import { fsAssets } from '@vandra/assets-fs'

export default defineConfig({
  schema,
  store: fsStore({ dir: './content' }),
  assets: fsAssets({ dir: './public/media', baseUrl: '/media' }),
})
```

| Option    | Meaning                                                                                 |
| --------- | --------------------------------------------------------------------------------------- |
| `dir`     | The folder files are kept in. A relative path is resolved against the working directory |
| `baseUrl` | The URL path or address the folder is served at. Default `/media`                       |

It passes the asset store conformance kit in `@vandra/connector-testkit`. It declares neither `signedUpload` nor `signedRead`, so uploads go through the Vandra server and `url` returns the same public path every time.

## Choices made where the spec was silent

These are open to change.

1. **Files are stored flat under their key**, such as `public/media/5d41…e2.jpg`. The key is core's: the SHA-256 of the content plus the original extension. No sidecar metadata files, no subfolders. The content type the site serves comes from the extension, and the asset document holds the declared `mimeType`.
2. **A file is written to a temporary name beside the target and renamed into place.** A reader never sees half a file, and an upload that fails leaves nothing under the key.
3. **A key that is already there is not written again**, since its name is its content. A stream passed for it is cancelled unread.
4. **A key must be one file name**: letters, digits, `.`, `_` and `-`, starting with a letter or digit, with no `..`. Anything else is a `validation` error, so a key can never reach outside the folder.
5. **Files the site would run or show as pages are refused**: `.html`, `.htm`, `.xhtml`, `.shtml`, `.js`, `.mjs`, `.cjs`, `.php`, `.asp`, `.jsp` and similar. Files in this folder are served from the site's own origin, and spec section 10 says uploads are never executed. `.svg` is accepted because it is a common image format; a site that does not trust its editors with SVG should block it with an `accept` list or a plugin.
6. **`url` is `baseUrl` plus the key**, and ignores `expiresIn`, because a static folder has nothing to sign.
7. **The folder is created on the first upload**, not when the store is made.
