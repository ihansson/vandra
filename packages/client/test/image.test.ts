/** The image address helper: crop and focus point maths, and each adapter's address. */
import { readFileSync } from 'node:fs'
import type { ResolvedAssetBase } from '@vandracms/core'
import { describe, expect, expectTypeOf, it } from 'vitest'
// Core's signer is internal for now; the transform plugin is what will sign with it.
import { createSigner } from '../../core/src/plugins/signing.js'
import {
  cloudflareImageUrl,
  cssFrame,
  IMAGE_SIGNING_PURPOSE,
  type ImageSource,
  imageFrame,
  imgixUrl,
  nextImage,
  resizeFrame,
  srcSet,
  styleText,
  vandraImageTransform,
  vandraImageUrl,
} from '../src/image.js'

// 2000 by 1000, the left and right quarter cut away: the crop is 1000 by 1000 at x 500.
const photo: ImageSource = {
  url: '/media/photo.jpg',
  _ref: 'asset-1',
  width: 2000,
  height: 1000,
  crop: { top: 0, bottom: 0, left: 0.25, right: 0.25 },
  hotspot: { x: 0.3, y: 0.5 },
}

describe('imageFrame', () => {
  it('takes a resolved asset as a query returns it', () => {
    expectTypeOf<ResolvedAssetBase>().toExtend<ImageSource>()
  })

  it('keeps the whole image at its own size with no crop and no request', () => {
    const frame = imageFrame({ url: '/a.jpg', width: 800, height: 600 })
    expect(frame.rect).toEqual({ x: 0, y: 0, width: 800, height: 600 })
    expect([frame.width, frame.height]).toEqual([800, 600])
    expect(frame.focus).toEqual({ x: 0.5, y: 0.5 })
    expect(frame.fit).toBe('cover')
  })

  it('applies the crop, and gives the crop in pixels', () => {
    const frame = imageFrame(photo)
    expect(frame.crop).toEqual({ x: 500, y: 0, width: 1000, height: 1000 })
    expect(frame.rect).toEqual(frame.crop)
    expect([frame.width, frame.height]).toEqual([1000, 1000])
  })

  it('cover: cuts the box shape out of the crop around the focus point', () => {
    // A wide box: 1000 by 500 of the crop, as high as the focus point allows.
    const wide = imageFrame({ ...photo, hotspot: { x: 0.5, y: 0.2 } }, { width: 400, height: 200 })
    expect(wide.rect).toEqual({ x: 500, y: 0, width: 1000, height: 500 })
    expect([wide.width, wide.height]).toEqual([400, 200])
    // A tall box: 500 wide, centred on x 600, which the crop's left edge stops at 500.
    const tall = imageFrame(photo, { width: 100, height: 200 })
    expect(tall.rect).toEqual({ x: 500, y: 0, width: 500, height: 1000 })
    expect(tall.focus).toEqual({ x: 0.2, y: 0.5 })
  })

  it('cover: centres on the focus point when the crop leaves room', () => {
    const frame = imageFrame(
      { url: '/a.jpg', width: 1000, height: 1000, hotspot: { x: 0.5, y: 0.5 } },
      { width: 100, height: 100 },
    )
    expect(frame.rect).toEqual({ x: 0, y: 0, width: 1000, height: 1000 })
    const small = imageFrame(
      { url: '/a.jpg', width: 1000, height: 400, hotspot: { x: 0.7, y: 0.5 } },
      { width: 100, height: 100 },
    )
    expect(small.rect).toEqual({ x: 500, y: 0, width: 400, height: 400 })
    expect(small.focus).toEqual({ x: 0.5, y: 0.5 })
  })

  it('contain: keeps the whole crop and fits it inside the box', () => {
    const frame = imageFrame(photo, { width: 400, height: 200, fit: 'contain' })
    expect(frame.rect).toEqual({ x: 500, y: 0, width: 1000, height: 1000 })
    expect([frame.width, frame.height]).toEqual([200, 200])
    expect(frame.fit).toBe('contain')
  })

  it('one side given: the other follows the shape of the crop', () => {
    expect(imageFrame(photo, { width: 300 })).toMatchObject({ width: 300, height: 300 })
    expect(imageFrame({ url: '/a.jpg', width: 800, height: 600 }, { height: 300 })).toMatchObject({
      width: 400,
      height: 300,
    })
  })

  it('without the source size cuts nothing, and passes the focus point on', () => {
    const frame = imageFrame({ url: '/a.jpg', hotspot: { x: 0.2, y: 0.8 } }, { width: 300, height: 200 })
    expect(frame.rect).toBeUndefined()
    expect([frame.width, frame.height]).toEqual([300, 200])
    expect(frame.focus).toEqual({ x: 0.2, y: 0.8 })
  })

  it('reads a damaged crop or focus point instead of failing the page', () => {
    const frame = imageFrame({
      url: '/a.jpg',
      width: 100,
      height: 100,
      crop: { top: 0.6, bottom: 0.6, left: -1, right: 2 },
      hotspot: { x: Number.NaN, y: 3 },
    })
    expect(frame.rect).toEqual({ x: 0, y: 0, width: 100, height: 100 })
    expect(frame.focus).toEqual({ x: 0.5, y: 1 })
  })

  it('resizeFrame keeps the part kept and the shape', () => {
    const frame = resizeFrame(imageFrame(photo, { width: 400, height: 200 }), 800)
    expect([frame.width, frame.height]).toEqual([800, 400])
    expect(frame.rect).toEqual({ x: 500, y: 250, width: 1000, height: 500 })
  })
})

describe('the adapters', () => {
  const frame = imageFrame(photo, { width: 400, height: 200 })

  it('imgix: rect, size and fit, with quality and format', () => {
    expect(imgixUrl(frame, { quality: 70, format: 'webp' })).toBe(
      '/media/photo.jpg?rect=500%2C250%2C1000%2C500&w=400&h=200&fit=crop&q=70&fm=webp',
    )
    expect(imgixUrl({ ...frame, src: 'https://x.imgix.net/a.jpg?v=2#top' })).toBe(
      'https://x.imgix.net/a.jpg?v=2&rect=500%2C250%2C1000%2C500&w=400&h=200&fit=crop#top',
    )
  })

  it('imgix: with no rectangle, crops at the focus point', () => {
    const loose = imageFrame({ url: '/a.jpg', hotspot: { x: 0.25, y: 0.75 } }, { width: 10, height: 10 })
    expect(imgixUrl(loose)).toBe('/a.jpg?w=10&h=10&fit=crop&crop=focalpoint&fp-x=0.25&fp-y=0.75')
  })

  it('Cloudflare Images: trim, size and fit', () => {
    expect(cloudflareImageUrl(frame, { zone: 'https://example.com/', quality: 80 })).toBe(
      'https://example.com/cdn-cgi/image/trim.left=500,trim.top=250,trim.width=1000,trim.height=500,width=400,height=200,fit=cover,quality=80,format=auto/media/photo.jpg',
    )
    const loose = imageFrame({ url: '/a.jpg', hotspot: { x: 0.25, y: 0.75 } }, { width: 10, height: 10 })
    expect(cloudflareImageUrl(loose)).toBe(
      '/cdn-cgi/image/width=10,height=10,fit=cover,gravity=0.25x0.75,format=auto/a.jpg',
    )
  })

  it('srcset: one address per width, each keeping the frame', () => {
    expect(srcSet(frame, [400, 800], imgixUrl)).toBe(
      '/media/photo.jpg?rect=500%2C250%2C1000%2C500&w=400&h=200&fit=crop 400w, /media/photo.jpg?rect=500%2C250%2C1000%2C500&w=800&h=400&fit=crop 800w',
    )
  })

  it('Next.js: props whose loader keeps the frame at the width asked', () => {
    const props = nextImage(frame, imgixUrl, { format: 'avif' })
    expect(props).toMatchObject({ src: '/media/photo.jpg', width: 400, height: 200 })
    expect(props.loader({ src: props.src, width: 1200, quality: 60 })).toBe(
      '/media/photo.jpg?rect=500%2C250%2C1000%2C500&w=1200&h=600&fit=crop&q=60&fm=avif',
    )
  })

  it('CSS: a box of the frame shape and the image moved inside it', () => {
    const { box, image } = cssFrame(frame)
    expect(box).toEqual({ position: 'relative', overflow: 'hidden', aspectRatio: '400 / 200' })
    expect(image).toEqual({
      position: 'absolute',
      maxWidth: 'none',
      width: '200%',
      height: '200%',
      left: '-50%',
      top: '-50%',
    })
    expect(styleText(box)).toBe('position: relative; overflow: hidden; aspect-ratio: 400 / 200')
  })

  it('CSS: with no size, object-fit and the focus point', () => {
    const loose = imageFrame({ url: '/a.jpg', hotspot: { x: 0.25, y: 0.75 } }, { width: 30, height: 20 })
    expect(cssFrame(loose).image).toMatchObject({ objectFit: 'cover', objectPosition: '25% 75%' })
    expect(cssFrame(loose).box).toEqual({ aspectRatio: '30 / 20' })
  })
})

describe('the Vandra transform route', () => {
  const frame = imageFrame(photo, { width: 400, height: 200 })

  it('names the asset, the rectangle, the size, format and quality', () => {
    expect(vandraImageTransform(frame, { format: 'webp', quality: 150 })).toEqual({
      id: 'asset-1',
      rect: [500, 250, 1000, 500],
      width: 400,
      height: 200,
      format: 'webp',
      quality: 100,
    })
    expect(vandraImageUrl(frame, { base: 'https://cms.example.com/', format: 'webp' })).toBe(
      'https://cms.example.com/plugins/images/asset-1?rect=500%2C250%2C1000%2C500&w=400&h=200&fm=webp',
    )
  })

  it("carries a token signed with core's signer, which gives back the transform", async () => {
    const signer = createSigner('a-secret-of-at-least-thirty-two-characters', 'secret')
    const transform = vandraImageTransform(frame)
    const token = await signer.sign(IMAGE_SIGNING_PURPOSE, transform)
    const url = vandraImageUrl(frame, { token })
    expect(url).toBe(`/plugins/images/asset-1?t=${encodeURIComponent(token)}`)
    const back = new URL(url, 'http://x').searchParams.get('t')!
    expect(await signer.verify(IMAGE_SIGNING_PURPOSE, back)).toEqual(transform)
    expect(await signer.verify('vandra.other', back)).toBeUndefined()
  })

  it('needs the asset id', () => {
    expect(() => vandraImageUrl(imageFrame({ url: '/a.jpg' }))).toThrow(/asset id/)
  })
})

describe('the entry', () => {
  it('is not reached from the main entry, so a site that does not import it does not carry it', () => {
    const main = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8')
    expect(main).not.toMatch(/image/)
    const own = readFileSync(new URL('../src/image.ts', import.meta.url), 'utf8')
    expect(own).not.toMatch(/^import /m)
  })
})
