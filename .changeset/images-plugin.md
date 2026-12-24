---
"@vandracms/images": minor
"@vandracms/core": minor
---

`@vandracms/images`: a server plugin that serves an asset resized, cropped to the editor's crop and framed on the focus point, as AVIF, WebP, JPEG or PNG, at `/plugins/images/<asset id>`. Addresses are signed on the server with `imageSigner`, and unsigned ones are refused. It applies the same read rules as `GET /v1/assets/:id`, caps output size and source pixels, never transforms SVG, and caches results in memory or on disk. It also fills `width`, `height` and `lqip` for uploads made outside the Studio. sharp is an optional peer dependency. Core now exports `createSigner` and `Signer`, which adds to the plugin API (core's `api.md`).
