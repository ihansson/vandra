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

| Option       | Meaning                                                                                                                  |
| ------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `dir`        | The folder published files are kept in, which the site serves. A relative path is resolved against the working directory |
| `baseUrl`    | The URL path or address that folder is served at. Default `/media`                                                       |
| `stagingDir` | The folder unpublished uploads wait in. It must not be served or committed. Default `.vandra/assets`                     |
| `allowSvg`   | Accept SVG files. Default false. See decision 5                                                                          |
| `extensions` | More file extensions to accept, beside the default list in decision 5, such as `['glb']`                                 |

**Files in `dir` are public as soon as they are there.** A new upload is kept in `stagingDir` and moved into `dir` when the first document that uses it is published, and moved back when its asset is unpublished or deleted. Keep `.vandra/` out of the repository and out of anything the site serves.

It passes the asset store conformance kit in `@vandra/connector-testkit`. It declares `staging`, and neither `signedUpload` nor `signedRead`, so uploads go through the Vandra server and `url` returns the same public path every time.

## Design decisions

These are the settled decisions that matter inside this package. What Vandra promises to the people who use it is in the [specification](../../spec/README.md), here [section 06](../../spec/06-connectors.md). Where the two differ, the specification is right and this list has a bug.

1. **Files are stored flat under their key**, such as `public/media/5d41…e2.jpg`. The key is core's: the SHA-256 of the content plus the original extension. No sidecar metadata files, no subfolders. The content type the site serves comes from the extension, and the asset document holds the declared `mimeType`.
2. **A file is written to a temporary name beside the target and renamed into place.** A reader never sees half a file, and an upload that fails leaves nothing under the key.
3. **A key that is already there, published or not, is not written again**, since its name is its content. A stream passed for it is cancelled unread.
4. **A key must be one file name**: letters, digits, `.`, `_` and `-`, starting with a letter or digit, with no `..`. Anything else is a `validation` error, so a key can never reach outside either folder.
5. **Only a list of known kinds is accepted**: images (`jpg`, `png`, `gif`, `webp`, `avif`, `heic` and similar), video, audio, PDF, fonts and common documents (`DEFAULT_EXTENSIONS`). A project adds more with `extensions`. Files a site would run or render as pages (`.html`, `.js`, `.php`, `.xml` and similar) cannot be added at all. **SVG is refused unless the store is created with `allowSvg: true`**, because an SVG can carry script and this folder is served from the site's own origin, where the server's sandbox header is usually not sent. A key with no extension is accepted, since a static host serves it as bytes to download. Closes review 2.3, which found SVG on by default and a list of refused extensions that is always one entry short.
6. **`url` is `baseUrl` plus the key**, and ignores `expiresIn`, because a static folder has nothing to sign. For an unpublished file it is where the file will be once published. Core hands out the server's `GET /v1/assets/:id` route for such files instead, when it knows one.
7. **The folders are created when first needed**, not when the store is made.
8. **Unpublished uploads wait in `stagingDir`, `.vandra/assets` by default, and are moved into `dir` on publish** (capability `staging`). This makes "an upload is not published by itself" (spec section 09) true for this store too, as the drafts branch does for the GitHub store. Before, every upload was written straight into `public/media`, where it was committed and deployed while still a draft, and `publicRead: false` did not cover it. Closes review 1.4 (option b). The default is resolved against the working directory, as `dir` is, and sits beside the file store's `.vandra/drafts`. Like those drafts, unpublished uploads are local to the machine, not committed.
9. **`publish` of a file that is in neither folder is a `not_found` error**, so publishing a document never leaves it pointing at a missing file. Upload the file again to fix it. `unpublish` of a file that is not published does nothing.
10. **`get` reads either folder and `delete` removes the file from both.** The server and core read unpublished files through `get`, with their own access checks.
11. **The two folders may be on different disks.** A move falls back to copy and remove when a rename cannot cross devices.
12. **`keys()` lists the files in both folders, each key once**, the optional `AssetStore` method `vandra check` uses to find files no asset document points at. Hidden files are left out, since they are uploads in progress or left by one that failed, and so are names that are not valid keys. A missing folder lists nothing.
13. **`isPublished(key)` says whether the file is in the served folder.** `vandra check` uses it to find a published asset whose file is still in staging, which a lost move or a merge that left the file behind can cause, and `vandra check --fix` then calls `publish`.
