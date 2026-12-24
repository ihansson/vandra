/**
 * The pixel size of an image, read from the first bytes of PNG, GIF, JPEG
 * and WebP files, so an uploaded image has a `width` and `height` without
 * the uploader measuring it. Anything else, or a file too short or damaged
 * to read, gives `undefined`. SVG has no fixed size and is left alone.
 *
 * A JPEG's size is the size as shown, after its EXIF orientation, as the
 * Studio and `@vandracms/images` measure it: a photo stored on its side and
 * marked to be turned has its width and height swapped.
 */
export function imageSize(bytes: Uint8Array): { width: number; height: number } | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const at = (offset: number, text: string) =>
    bytes.length >= offset + text.length &&
    [...text].every((char, i) => bytes[offset + i] === char.charCodeAt(0))
  const sized = (width: number, height: number) =>
    width > 0 && height > 0 && Number.isFinite(width) && Number.isFinite(height)
      ? { width, height }
      : undefined

  // PNG: the IHDR chunk comes first.
  if (bytes.length >= 24 && bytes[0] === 0x89 && at(1, 'PNG') && at(12, 'IHDR'))
    return sized(view.getUint32(16), view.getUint32(20))
  // GIF: the logical screen size, little-endian.
  if (bytes.length >= 10 && (at(0, 'GIF87a') || at(0, 'GIF89a')))
    return sized(view.getUint16(6, true), view.getUint16(8, true))
  // WebP: one of three chunk kinds.
  if (bytes.length >= 30 && at(0, 'RIFF') && at(8, 'WEBP')) {
    if (at(12, 'VP8 ')) return sized(view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff)
    if (at(12, 'VP8L')) {
      const bits = view.getUint32(21, true)
      return sized((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1)
    }
    if (at(12, 'VP8X'))
      return sized(
        1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16)),
        1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16)),
      )
    return undefined
  }
  // JPEG: walk the segments to the first start-of-frame, noting the EXIF orientation on the way.
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2
    let turned = false
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) return undefined
      const marker = bytes[offset + 1]!
      // Fill bytes and markers that stand alone.
      if (marker === 0xff) {
        offset++
        continue
      }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        offset += 2
        continue
      }
      const length = view.getUint16(offset + 2)
      const frame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
      if (frame) {
        const width = view.getUint16(offset + 7)
        const height = view.getUint16(offset + 5)
        return turned ? sized(height, width) : sized(width, height)
      }
      if (length < 2) return undefined
      if (marker === 0xe1 && at(offset + 4, 'Exif\0\0'))
        turned = (orientation(view, offset + 10, Math.min(offset + 2 + length, bytes.length)) ?? 1) >= 5
      offset += 2 + length
    }
  }
  return undefined
}

/**
 * The orientation tag (0x0112) of the TIFF block an EXIF segment holds, from
 * `start` up to `end`, or nothing when it has none or cannot be read.
 */
function orientation(view: DataView, start: number, end: number): number | undefined {
  if (start + 8 > end) return undefined
  const order = view.getUint16(start)
  if (order !== 0x4949 && order !== 0x4d4d) return undefined
  const little = order === 0x4949
  const ifd = start + view.getUint32(start + 4, little)
  if (ifd + 2 > end) return undefined
  const count = view.getUint16(ifd, little)
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12
    if (entry + 12 > end) return undefined
    if (view.getUint16(entry, little) === 0x0112) return view.getUint16(entry + 8, little)
  }
  return undefined
}
