/**
 * Checking a transform read from an address, and running it with sharp.
 */
import type { VandraImageTransform } from '@vandracms/client/image'

/** The output formats the route writes. */
export const IMAGE_FORMATS = ['avif', 'webp', 'jpeg', 'png'] as const
export type ImageFormat = (typeof IMAGE_FORMATS)[number]

export const CONTENT_TYPES: Record<ImageFormat, string> = {
  avif: 'image/avif',
  webp: 'image/webp',
  jpeg: 'image/jpeg',
  png: 'image/png',
}

/** A transform the route has checked: every field present and in range. */
export interface CheckedTransform {
  id: string
  rect?: [number, number, number, number]
  width?: number
  height?: number
  format?: ImageFormat
  quality?: number
}

const isInt = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max

/** The transform, or a sentence on what is wrong with it. */
export function checkTransform(value: unknown, maxSize: number): CheckedTransform | string {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'The address carries no transform.'
  const t = value as Partial<Record<keyof VandraImageTransform, unknown>>
  for (const key of Object.keys(t))
    if (!['id', 'rect', 'width', 'height', 'format', 'quality'].includes(key))
      return `"${key}" is not part of a transform.`
  if (typeof t.id !== 'string' || t.id === '') return 'The transform names no asset.'
  const out: CheckedTransform = { id: t.id }
  if (t.rect !== undefined) {
    if (
      !Array.isArray(t.rect) ||
      t.rect.length !== 4 ||
      !isInt(t.rect[0], 0, 1e6) ||
      !isInt(t.rect[1], 0, 1e6) ||
      !isInt(t.rect[2], 1, 1e6) ||
      !isInt(t.rect[3], 1, 1e6)
    )
      return '"rect" must be four whole numbers: x, y, width and height.'
    out.rect = t.rect as [number, number, number, number]
  }
  for (const side of ['width', 'height'] as const) {
    if (t[side] === undefined) continue
    if (!isInt(t[side], 1, maxSize)) return `"${side}" must be a whole number from 1 to ${maxSize}.`
    out[side] = t[side]
  }
  if (t.format !== undefined) {
    if (!IMAGE_FORMATS.includes(t.format as ImageFormat))
      return `"format" must be one of ${IMAGE_FORMATS.join(', ')}.`
    out.format = t.format as ImageFormat
  }
  if (t.quality !== undefined) {
    if (!isInt(t.quality, 1, 100)) return '"quality" must be a whole number from 1 to 100.'
    out.quality = t.quality
  }
  return out
}

/** The parts of sharp this package uses, so its types are not needed to build. */
export interface SharpInstance {
  metadata(): Promise<{ width?: number; height?: number; orientation?: number; format?: string }>
  rotate(): SharpInstance
  extract(region: { left: number; top: number; width: number; height: number }): SharpInstance
  resize(options: { width?: number; height?: number; fit?: 'fill' }): SharpInstance
  toFormat(format: ImageFormat, options?: { quality?: number }): SharpInstance
  toBuffer(): Promise<Uint8Array>
}
export type Sharp = (
  input: Uint8Array,
  options?: { limitInputPixels?: number; failOn?: string },
) => SharpInstance

let loaded: Promise<Sharp> | undefined

/** sharp, loaded on first use, so the plugin can be configured where it is not installed. */
export function loadSharp(): Promise<Sharp> {
  loaded ??= import(/* @vite-ignore */ 'sharp' as string).then(
    (module: { default: Sharp }) => module.default,
    (error: unknown) => {
      loaded = undefined
      throw new Error(
        '@vandracms/images needs sharp, which is not installed. Add it to the project: npm install sharp',
        { cause: error },
      )
    },
  )
  return loaded
}

/** The size of the image as shown, after its EXIF orientation, which is how the Studio measured it. */
export function orientedSize(meta: { width?: number; height?: number; orientation?: number }) {
  const w = meta.width ?? 0
  const h = meta.height ?? 0
  return (meta.orientation ?? 1) >= 5 ? { width: h, height: w } : { width: w, height: h }
}

const SOURCE_FORMATS: Record<string, ImageFormat> = {
  jpeg: 'jpeg',
  png: 'png',
  webp: 'webp',
  avif: 'avif',
  heif: 'avif',
}

/** Run a transform on a file. The rectangle is clamped to the image, which may differ a little from what the Studio measured. */
export async function runTransform(
  sharp: Sharp,
  bytes: Uint8Array,
  transform: CheckedTransform,
  limits: { maxInputPixels: number; quality: number },
): Promise<{ body: Uint8Array; format: ImageFormat }> {
  const options = { limitInputPixels: limits.maxInputPixels, failOn: 'error' }
  const meta = await sharp(bytes, options).metadata()
  const size = orientedSize(meta)
  let image = sharp(bytes, options).rotate()
  if (transform.rect) {
    const [x, y, w, h] = transform.rect
    const left = Math.min(x, size.width - 1)
    const top = Math.min(y, size.height - 1)
    image = image.extract({
      left,
      top,
      width: Math.max(1, Math.min(w, size.width - left)),
      height: Math.max(1, Math.min(h, size.height - top)),
    })
  }
  if (transform.width || transform.height) {
    image = image.resize({
      ...(transform.width ? { width: transform.width } : {}),
      ...(transform.height ? { height: transform.height } : {}),
      ...(transform.width && transform.height ? { fit: 'fill' as const } : {}),
    })
  }
  const format = transform.format ?? SOURCE_FORMATS[meta.format ?? ''] ?? 'png'
  const body = await image.toFormat(format, { quality: transform.quality ?? limits.quality }).toBuffer()
  return { body, format }
}

/** Width, height and a 20-pixel preview as a WebP data URL, as the Studio makes them on upload. */
export async function measure(
  sharp: Sharp,
  bytes: Uint8Array,
  maxInputPixels: number,
): Promise<{ width: number; height: number; lqip: string }> {
  const options = { limitInputPixels: maxInputPixels, failOn: 'error' }
  const size = orientedSize(await sharp(bytes, options).metadata())
  if (!size.width || !size.height) throw new Error('The image has no size.')
  const scale = 20 / Math.max(size.width, size.height)
  const preview = await sharp(bytes, options)
    .rotate()
    .resize({
      width: Math.max(1, Math.round(size.width * scale)),
      height: Math.max(1, Math.round(size.height * scale)),
      fit: 'fill',
    })
    .toFormat('webp', { quality: 40 })
    .toBuffer()
  return { ...size, lqip: `data:image/webp;base64,${Buffer.from(preview).toString('base64')}` }
}
