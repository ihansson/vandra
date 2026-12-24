# @vandracms/images

Resized, cropped and re-encoded images from a Vandra server (spec section 03, "Asset fields"). For a site with no image service in front of it: the route cuts the crop the editor set, frames it on the focus point, scales it and writes AVIF, WebP, JPEG or PNG, at an address signed on the server. It also fills `width`, `height` and `lqip` for uploads made outside the Studio, by an agent or a script.

[sharp](https://sharp.pixelplumbing.com/) does the work. It is an optional peer dependency, so install it beside the plugin:

```sh
npm install @vandracms/images sharp
```

```ts
// vandra.config.ts
import { images } from '@vandracms/images'

export default defineConfig({
  schema,
  store,
  assets,
  plugins: [tokenAuth(), images({ secret: process.env.VANDRA_IMAGES_SECRET! })],
})
```

Addresses are made where the secret is, on the server or in the build, from the frame `@vandracms/client/image` works out:

```ts
import { imageFrame } from '@vandracms/client/image'
import { imageSigner } from '@vandracms/images'

const signer = imageSigner({ secret: process.env.VANDRA_IMAGES_SECRET!, base: 'https://cms.example.com' })
const frame = imageFrame(post.cover, { width: 1200, height: 675 })
const src = await signer.url(frame, { format: 'webp' })
const srcset = await signer.srcSet(frame, [600, 1200, 2400], { format: 'webp' })
```

| Option           | Default         | What it does                                                                     |
| ---------------- | --------------- | -------------------------------------------------------------------------------- |
| `secret`         | required        | Signs and checks addresses. At least 32 characters. A list rotates it.           |
| `maxSize`        | 4096            | The largest width or height written.                                             |
| `maxInputPixels` | 50 million      | Larger source images are refused.                                                |
| `maxInputBytes`  | 25 MB           | Larger source files are refused.                                                 |
| `quality`        | 75              | When the address gives none.                                                     |
| `cache`          | `memoryCache()` | `diskCache({ dir })` keeps results across restarts; `false` keeps nothing.       |
| `measureUploads` | `true`          | Fill `width`, `height` and `lqip` on `assets.upload` when the upload gives none. |

| Piece   | Entry points                                          | Source             |
| ------- | ----------------------------------------------------- | ------------------ |
| Plugin  | `images`, `ImagesOptions`                             | `src/index.ts`     |
| Signing | `imageSigner`, `ImageSigner`, `IMAGE_SIGNING_PURPOSE` | `src/index.ts`     |
| Caches  | `memoryCache`, `diskCache`, `ImageCache`              | `src/cache.ts`     |
| Work    | checking a transform, running it, measuring uploads   | `src/transform.ts` |

## Answers

`200` with the image. `304` for a matching `If-None-Match`. `403` for an address that is not signed, is signed with another secret or for another purpose, or names another asset than its path. `400` for a signed transform out of range. `404` when the caller may not read the asset, as for `GET /v1/assets/:id`. `413` and `422` for a source past the caps or that sharp cannot read. `415` for SVG and files that are not images.

## Design decisions

These are the settled decisions that matter inside this package. What Vandra promises to the people who use it is in the [specification](../../spec/README.md), here [section 03](../../spec/03-data-model.md). Where the two differ, the specification is right and this list has a bug.

1. **Signed addresses only.** Ian chose this over a list of allowed sizes (2026-12-16). The crop rectangle is free, so a size list alone would still let anyone ask for endless variants. The token is core's signer over the transform for the purpose `vandra.images`; the route reads the transform back from it, so nothing in the address can be changed. A token names one asset: the route refuses one used on another asset's path.
2. **sharp is an optional peer dependency, loaded on first request.** Ian chose this (2026-12-16). A site that does not use the plugin installs nothing; one that configures it without sharp starts, and the first image request fails with the line to install it. Core keeps no image library.
3. **The route runs the transform as written: cut the rectangle, scale to the size, encode.** No fit or focus point of its own: `imageFrame` already gave the rectangle the output's shape, so the route and every other adapter agree. The rectangle is clamped to the image, which may differ by a pixel from what the Studio measured.
4. **The image is turned upright by its EXIF orientation first**, because that is how the browser measured it in the Studio and so how the crop's fractions read.
5. **The access check is `assets.get`'s**, through the plugin's core: the published asset for anyone who may read it, the draft for who may read drafts, nothing (404) otherwise. Public caching (`public, max-age=31536000, immutable`) only for a published asset to an anonymous caller, else `private, no-store`, as `GET /v1/assets/:id` does. The token cannot outlive the asset's own rules.
6. **The cache key is the file's content hash and the transform**, so an entry never goes stale and needs no invalidation. The cache is in memory by default (64 MB, least recently used dropped) or on disk. It is not the asset store: `vandra check` would report the results as files no asset uses, and a host with object storage usually has a CDN in front that caches the responses anyway.
7. **The output format is the address's, or the source's own** (JPEG, PNG, WebP, AVIF; anything else becomes PNG). There is no `Accept` negotiation, since a signed address names one result and a CDN caches by address.
8. **SVG is never transformed**, nor any file that is not an image: 415. An SVG is shown as it is, from its own route, with the headers that keep it from running.
9. **Uploads are measured in a `before` hook on `assets.upload`**, which reads a streamed body once and hands it on as bytes. What the uploader gave wins over what is measured, and a file sharp cannot read is uploaded as it came. Direct uploads (`assets.requestUpload` and `assets.completeUpload`) go to the asset store without passing the server, so they are not measured.
10. **The preview is a 20-pixel WebP data URL at quality 40**, what the Studio makes in the browser, so both look the same.
11. **The cache is a convenience, never a cause of failure.** A result the cache cannot keep is still served. `diskCache` makes its folder on first write and again if it was deleted while the server runs.

## Not here yet

Unsigned addresses limited to a list of widths and formats for static sites, measuring direct uploads, animated images (the first frame is used), and a cache with a size limit on disk.
