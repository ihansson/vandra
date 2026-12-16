/**
 * `@vandra/client/image`: the crop and focus point the Studio stores, turned
 * into what an image optimiser needs (spec section 03, "Assets").
 *
 * `imageFrame` does the maths once: from an asset as a query returns it and
 * the wanted size and fit, the rectangle of the source to keep, in pixels,
 * and the size to scale it to. Every adapter then only has to say "cut this
 * rectangle, scale it to this size" in its own address form, which every
 * optimiser can do. Nothing here imports anything, so a site that does not
 * import this entry pays nothing for it.
 */

/** The share to cut from each side of the image, from 0 to 1. Core's `Crop`. */
export interface ImageCrop {
  top: number
  bottom: number
  left: number
  right: number
}

/** The point to keep in view, as fractions of the whole image. Core's `Hotspot`. */
export interface ImageFocus {
  x: number
  y: number
}

/**
 * An image as a query returns an asset field: its address and size, and this
 * use's crop and focus point. A resolved asset fits as it is.
 */
export interface ImageSource {
  url: string
  /** The asset's id, needed only for the Vandra transform route. */
  _ref?: string
  width?: number
  height?: number
  crop?: ImageCrop
  hotspot?: ImageFocus
}

/**
 * `cover` fills the box and cuts what does not fit, keeping the focus point
 * in view. `contain` shows the whole crop inside the box, so the result may
 * be smaller than the box on one side.
 */
export type ImageFit = 'cover' | 'contain'

export interface ImageRequest {
  width?: number
  height?: number
  /** Defaults to `cover`. Only matters when both `width` and `height` are given. */
  fit?: ImageFit
}

/** A rectangle in the source's pixels. */
export interface PixelRect {
  x: number
  y: number
  width: number
  height: number
}

/** What an optimiser needs to show one use of an image at one size. */
export interface ImageFrame {
  /** The source image's address, unchanged. */
  src: string
  /** The asset's id, when the source carried `_ref`. */
  id?: string
  fit: ImageFit
  /** The source's size, when the asset has one. */
  source?: { width: number; height: number }
  /** The editor's crop, in the source's pixels. */
  crop?: PixelRect
  /**
   * The part of the source to keep: the crop, and for `cover` the part of it
   * around the focus point that has the box's shape. Whole pixels. Absent
   * when the source's size is not known, since nothing can be cut then.
   */
  rect?: PixelRect
  /** The output's size: `rect` scaled. Absent only when neither the request nor the source gives one. */
  width?: number
  height?: number
  /** The focus point as fractions of `rect` (of the image when there is no `rect`), each from 0 to 1. */
  focus: ImageFocus
}

const CENTRE: ImageFocus = { x: 0.5, y: 0.5 }

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max)
const unit = (value: unknown, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value) ? clamp(value, 0, 1) : fallback
const positive = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined

/**
 * The frame of `source` for a box of `request.width` by `request.height`.
 * With only one side given the other follows the crop's shape; with neither,
 * the output is the crop at its own size.
 *
 * The focus point is placed as near the box's centre as the crop allows, the
 * same reading the Studio's previews use, so a site shows what the editor saw.
 */
export function imageFrame(source: ImageSource, request: ImageRequest = {}): ImageFrame {
  const fit = request.fit ?? 'cover'
  const wantW = positive(request.width)
  const wantH = positive(request.height)
  const hotspot = source.hotspot ? { x: unit(source.hotspot.x, 0.5), y: unit(source.hotspot.y, 0.5) } : CENTRE
  const base = { src: source.url, ...(source._ref ? { id: source._ref } : {}), fit }
  const srcW = positive(source.width)
  const srcH = positive(source.height)

  if (!srcW || !srcH) {
    // No size, so no pixels to cut: the optimiser scales the whole image and
    // the focus point still says where to look.
    return {
      ...base,
      ...(wantW ? { width: Math.round(wantW) } : {}),
      ...(wantH ? { height: Math.round(wantH) } : {}),
      focus: hotspot,
    }
  }

  const crop = cropRect(srcW, srcH, source.crop)
  let rect = crop
  if (fit === 'cover' && wantW && wantH) {
    const ratio = wantW / wantH
    const viewW = Math.min(crop.width, crop.height * ratio)
    const viewH = viewW / ratio
    const x = clamp(hotspot.x * srcW - viewW / 2, crop.x, crop.x + crop.width - viewW)
    const y = clamp(hotspot.y * srcH - viewH / 2, crop.y, crop.y + crop.height - viewH)
    rect = whole(srcW, srcH, x, y, viewW, viewH)
  }

  let width: number
  let height: number
  if (wantW && wantH && fit === 'cover') {
    width = wantW
    height = wantH
  } else if (wantW && wantH) {
    const scale = Math.min(wantW / rect.width, wantH / rect.height)
    width = rect.width * scale
    height = rect.height * scale
  } else if (wantW) {
    width = wantW
    height = (wantW * rect.height) / rect.width
  } else if (wantH) {
    height = wantH
    width = (wantH * rect.width) / rect.height
  } else {
    width = rect.width
    height = rect.height
  }

  return {
    ...base,
    source: { width: srcW, height: srcH },
    crop,
    rect,
    width: Math.max(1, Math.round(width)),
    height: Math.max(1, Math.round(height)),
    focus: {
      x: clamp((hotspot.x * srcW - rect.x) / rect.width, 0, 1),
      y: clamp((hotspot.y * srcH - rect.y) / rect.height, 0, 1),
    },
  }
}

function cropRect(srcW: number, srcH: number, crop: ImageCrop | undefined): PixelRect {
  let left = unit(crop?.left, 0)
  let right = unit(crop?.right, 0)
  let top = unit(crop?.top, 0)
  let bottom = unit(crop?.bottom, 0)
  // A crop that leaves nothing is ignored on that axis rather than failing the page.
  if (left + right >= 1) left = right = 0
  if (top + bottom >= 1) top = bottom = 0
  return whole(srcW, srcH, left * srcW, top * srcH, (1 - left - right) * srcW, (1 - top - bottom) * srcH)
}

/** A rectangle in whole pixels, inside the image and at least one pixel each way. */
function whole(srcW: number, srcH: number, x: number, y: number, w: number, h: number): PixelRect {
  const left = clamp(Math.round(x), 0, srcW - 1)
  const top = clamp(Math.round(y), 0, srcH - 1)
  return {
    x: left,
    y: top,
    width: clamp(Math.round(w), 1, srcW - left),
    height: clamp(Math.round(h), 1, srcH - top),
  }
}

/**
 * The same frame at another output width, the height following. For the
 * widths of a `srcset` or a framework's loader: the part kept stays the same.
 */
export function resizeFrame(frame: ImageFrame, width: number): ImageFrame {
  const w = Math.max(1, Math.round(width))
  if (!frame.width || !frame.height) return { ...frame, width: w }
  return { ...frame, width: w, height: Math.max(1, Math.round((w * frame.height) / frame.width)) }
}

/** Options every address builder takes. */
export interface ImageAddressOptions {
  /** 1 to 100. */
  quality?: number
  /** An output format, such as `webp` or `avif`. Each service names its own. */
  format?: string
}

/** Turns a frame into an address. Every adapter below is one. */
export type ImageAddress = (frame: ImageFrame, options?: ImageAddressOptions) => string

/** A `srcset` for the given widths, each as `address` makes it. */
export function srcSet(
  frame: ImageFrame,
  widths: readonly number[],
  address: ImageAddress,
  options?: ImageAddressOptions,
): string {
  return widths.map((w) => `${address(resizeFrame(frame, w), options)} ${Math.round(w)}w`).join(', ')
}

const quality = (value: number | undefined) =>
  value === undefined ? undefined : String(clamp(Math.round(value), 1, 100))

function withQuery(url: string, params: Array<[string, string | undefined]>): string {
  const query = params
    .filter((pair): pair is [string, string] => pair[1] !== undefined)
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join('&')
  if (!query) return url
  const hash = url.indexOf('#')
  const [head, tail] = hash === -1 ? [url, ''] : [url.slice(0, hash), url.slice(hash)]
  return `${head}${head.includes('?') ? '&' : '?'}${query}${tail}`
}

const rectParam = (rect: PixelRect | undefined) =>
  rect ? `${rect.x},${rect.y},${rect.width},${rect.height}` : undefined

/**
 * An imgix address, or any service that reads imgix's query string: `rect`,
 * `w`, `h`, `fit=crop`, `q` and `fm`. The frame's `src` must already be on
 * the imgix source.
 */
export const imgixUrl: ImageAddress = (frame, options = {}) =>
  withQuery(frame.src, [
    ['rect', rectParam(frame.rect)],
    ['w', frame.width?.toString()],
    ['h', frame.height?.toString()],
    ['fit', frame.width && frame.height ? 'crop' : undefined],
    // With no rectangle the service crops, so it is told where to look.
    ['crop', !frame.rect && frame.width && frame.height ? 'focalpoint' : undefined],
    ['fp-x', !frame.rect && frame.width && frame.height ? round(frame.focus.x) : undefined],
    ['fp-y', !frame.rect && frame.width && frame.height ? round(frame.focus.y) : undefined],
    ['q', quality(options.quality)],
    ['fm', options.format],
  ])

const round = (value: number) => String(Math.round(value * 1000) / 1000)

export interface CloudflareImageOptions extends ImageAddressOptions {
  /** The zone the images are served through, such as `https://example.com`. Defaults to the same site (a path from `/`). */
  zone?: string
}

/**
 * A Cloudflare Images address: `/cdn-cgi/image/<options>/<source>`, with
 * `trim.*` for the rectangle, `fit=cover` and the focus point as `gravity`.
 */
export function cloudflareImageUrl(frame: ImageFrame, options: CloudflareImageOptions = {}): string {
  const parts: string[] = []
  if (frame.rect) {
    parts.push(
      `trim.left=${frame.rect.x}`,
      `trim.top=${frame.rect.y}`,
      `trim.width=${frame.rect.width}`,
      `trim.height=${frame.rect.height}`,
    )
  }
  if (frame.width) parts.push(`width=${frame.width}`)
  if (frame.height) parts.push(`height=${frame.height}`)
  if (frame.width && frame.height) {
    parts.push('fit=cover')
    if (!frame.rect) parts.push(`gravity=${round(frame.focus.x)}x${round(frame.focus.y)}`)
  }
  const q = quality(options.quality)
  if (q) parts.push(`quality=${q}`)
  parts.push(`format=${options.format ?? 'auto'}`)
  const zone = (options.zone ?? '').replace(/\/+$/, '')
  return `${zone}/cdn-cgi/image/${parts.join(',')}/${frame.src.replace(/^\/+/, '')}`
}

/**
 * What the Vandra transform route serves for one address: cut `rect` from
 * asset `id`, scale it to `width` by `height`, encode it as `format` at
 * `quality`. Every field is plain JSON, so the server can sign the whole
 * object with core's signer and the route can check it unchanged.
 */
export interface VandraImageTransform {
  id: string
  /** `[x, y, width, height]` in the source's pixels. Absent when the source's size is not known. */
  rect?: [number, number, number, number]
  width?: number
  height?: number
  format?: string
  quality?: number
}

/** The purpose a signed transform is signed for, so a value signed for anything else is refused. */
export const IMAGE_SIGNING_PURPOSE = 'vandra.images'

/** The transform a frame asks of the Vandra route. Needs the asset's id (`_ref` on the source). */
export function vandraImageTransform(
  frame: ImageFrame,
  options: ImageAddressOptions = {},
): VandraImageTransform {
  if (!frame.id)
    throw new TypeError('The Vandra image route needs the asset id: pass the asset with its `_ref`.')
  const q = quality(options.quality)
  return {
    id: frame.id,
    ...(frame.rect ? { rect: [frame.rect.x, frame.rect.y, frame.rect.width, frame.rect.height] } : {}),
    ...(frame.width ? { width: frame.width } : {}),
    ...(frame.height ? { height: frame.height } : {}),
    ...(options.format ? { format: options.format } : {}),
    ...(q ? { quality: Number(q) } : {}),
  }
}

export interface VandraImageOptions extends ImageAddressOptions {
  /** The Vandra server's address, such as `https://cms.example.com`. Defaults to the same site. */
  base?: string
  /**
   * The transform signed on the server: core's signer over
   * `vandraImageTransform(frame, options)` for `IMAGE_SIGNING_PURPOSE`. With a token the address
   * carries only the token; without one it carries the transform in plain
   * parameters, which a route limited to a list of sizes can accept.
   */
  token?: string
}

/**
 * An address on the Vandra transform route, `/plugins/images/<id>`. The
 * route is the `@vandra/images` plugin, which is not released yet; the
 * address's shape is settled here so a site can be written against it.
 */
export function vandraImageUrl(frame: ImageFrame, options: VandraImageOptions = {}): string {
  const transform = vandraImageTransform(frame, options)
  const base = `${(options.base ?? '').replace(/\/+$/, '')}/plugins/images/${encodeURIComponent(transform.id)}`
  if (options.token !== undefined) return withQuery(base, [['t', options.token]])
  return withQuery(base, [
    ['rect', transform.rect?.join(',')],
    ['w', transform.width?.toString()],
    ['h', transform.height?.toString()],
    ['fm', transform.format],
    ['q', transform.quality?.toString()],
  ])
}

/** The props of Next.js's `<Image>`: `src`, `width`, `height` and a `loader` that keeps the frame at every width. */
export interface NextImageProps {
  src: string
  width?: number
  height?: number
  loader: (params: { src: string; width: number; quality?: number }) => string
}

/**
 * Props for Next.js's `<Image>` with any address builder:
 * `<Image {...nextImage(frame, imgixUrl)} alt={image.alt ?? ''} />`.
 */
export function nextImage(
  frame: ImageFrame,
  address: ImageAddress,
  options: Omit<ImageAddressOptions, 'quality'> = {},
): NextImageProps {
  return {
    src: frame.src,
    ...(frame.width ? { width: frame.width } : {}),
    ...(frame.height ? { height: frame.height } : {}),
    loader: ({ width, quality }) =>
      address(resizeFrame(frame, width), quality === undefined ? options : { ...options, quality }),
  }
}

/** CSS properties, camelCase, as React's `style` takes them. */
export type ImageStyle = Record<string, string>

/**
 * Styles that show a frame with no optimiser at all, from the original file:
 * a box of the output's shape with `overflow: hidden`, and the image inside
 * it sized and moved so only `rect` shows. For a static site with no image
 * service. The browser still downloads the whole file.
 */
export function cssFrame(frame: ImageFrame): { box: ImageStyle; image: ImageStyle } {
  const percent = (value: number) => `${Math.round(value * 10000) / 100}%`
  const { rect, source } = frame
  if (!rect || !source) {
    return {
      box: frame.width && frame.height ? { aspectRatio: `${frame.width} / ${frame.height}` } : {},
      image: {
        display: 'block',
        width: '100%',
        height: '100%',
        objectFit: frame.fit,
        objectPosition: `${percent(frame.focus.x)} ${percent(frame.focus.y)}`,
      },
    }
  }
  return {
    box: {
      position: 'relative',
      overflow: 'hidden',
      // The output's shape, exact, where `rect` is rounded to whole pixels.
      aspectRatio: `${frame.width ?? rect.width} / ${frame.height ?? rect.height}`,
    },
    image: {
      position: 'absolute',
      maxWidth: 'none',
      width: percent(source.width / rect.width),
      height: percent(source.height / rect.height),
      left: percent(-rect.x / rect.width),
      top: percent(-rect.y / rect.height),
    },
  }
}

/** A style object as the text of a `style` attribute, for templates that take strings. */
export function styleText(style: ImageStyle): string {
  return Object.entries(style)
    .map(([key, value]) => `${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}: ${value}`)
    .join('; ')
}
