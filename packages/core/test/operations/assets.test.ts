import { describe, expect, it } from 'vitest'
import { bytes, sha256, testAssets, toBase64 } from './assets-store.js'
import { ada, doc, draftToken, editor, failure, readToken, setup } from './helpers.js'

function withAssets(options: Parameters<typeof setup>[0] = {}) {
  const assets = testAssets()
  const env = setup({ ...options, config: { assets, ...options.config } })
  return { ...env, assets }
}

const png = bytes('\x89PNG pretend image')

async function chunks(stream: ReadableStream<Uint8Array>): Promise<string> {
  return new TextDecoder().decode(new Uint8Array(await new Response(stream).arrayBuffer()))
}

describe('assets.upload', () => {
  it('stores the file under its hash and creates a draft asset document', async () => {
    const { ed, assets, store } = withAssets()
    const result = await ed.call('assets.upload', {
      filename: 'C:\\photos\\Team.JPG',
      body: png,
      fields: { alt: 'The team', credit: 'Ada', width: 2400, height: 1600 },
    })
    const hash = await sha256(png)
    const key = `${hash.slice('sha256:'.length)}.jpg`
    expect(result).toMatchObject({
      existing: false,
      incomplete: false,
      issues: [],
      url: `/media/${key}`,
      asset: {
        _id: 'gen1',
        _type: 'vandra.asset',
        filename: 'Team.JPG',
        mimeType: 'image/jpeg',
        size: png.byteLength,
        hash,
        alt: 'The team',
        credit: 'Ada',
        width: 2400,
        _createdAt: '2026-06-01T12:00:00.000Z',
        _updatedBy: editor.id,
      },
    })
    expect(result.asset._rev).not.toBe('')
    expect(assets.held.get(key)?.meta).toEqual({
      mimeType: 'image/jpeg',
      size: png.byteLength,
      filename: 'Team.JPG',
    })
    expect(store.copies('gen1')).toMatchObject({ draft: { _id: 'gen1' }, published: undefined })
  })

  it('keeps new uploads out of published queries until a document using them is published', async () => {
    const { ed } = withAssets({ documents: [ada] })
    const { asset } = await ed.call('assets.upload', { filename: 'ada.png', body: png })
    expect((await ed.call('assets.get', { id: asset._id })).asset).toBeNull()
    expect((await ed.call('assets.get', { id: asset._id, perspective: 'draft' })).asset).toMatchObject({
      _status: 'draft',
    })
    expect((await ed.call('documents.query', { from: 'vandra.asset' })).items).toEqual([])

    await ed.call('documents.patch', {
      id: 'ada',
      patch: [{ set: { path: ['photo'], value: { _ref: asset._id, alt: 'Ada' } } }],
    })
    const published = await ed.call('documents.publish', { documents: [{ id: 'ada' }] })
    expect(published.published.map((entry) => entry.id).sort()).toEqual(['ada', asset._id].sort())
    const [person] = (await ed.call('documents.query', { from: 'person', select: { photo: true } }))
      .items as Array<{
      photo: { url: string; alt: string }
    }>
    expect(person?.photo).toMatchObject({
      url: (await ed.call('assets.get', { id: asset._id })).url,
      alt: 'Ada',
    })
  })

  it('treats a repeated upload of the same file as a no-op', async () => {
    const { ed, assets } = withAssets()
    const first = await ed.call('assets.upload', { filename: 'a.png', body: png, fields: { alt: 'First' } })
    const again = await ed.call('assets.upload', {
      filename: 'b.png',
      base64: toBase64(png),
      fields: { alt: 'Second' },
    })
    expect(again).toMatchObject({ existing: true, asset: { _id: first.asset._id, alt: 'First' } })
    expect(assets.held.size).toBe(1)
    // Another extension is another key, so another asset.
    const other = await ed.call('assets.upload', { filename: 'a.jpg', body: png })
    expect(other.existing).toBe(false)
    expect(assets.held.size).toBe(2)
  })

  it('makes a new asset when an id is given, even for a known file', async () => {
    const { ed } = withAssets()
    await ed.call('assets.upload', { filename: 'a.png', body: png })
    const named = await ed.call('assets.upload', { filename: 'a.png', body: png, id: 'logo' })
    expect(named).toMatchObject({ existing: false, asset: { _id: 'logo' } })
    expect((await failure(ed.call('assets.upload', { filename: 'a.png', body: png, id: 'logo' }))).code).toBe(
      'already_exists',
    )
  })

  it('is live at once on a store without drafts', async () => {
    const { ed, store } = withAssets({ capabilities: { drafts: false } })
    const { asset } = await ed.call('assets.upload', { filename: 'a.png', body: png })
    expect(store.copies(asset._id).published).toBeDefined()
    expect((await ed.call('assets.get', { id: asset._id })).asset?._id).toBe(asset._id)
  })

  it('accepts streams, blobs, array buffers and data URLs', async () => {
    const { ed } = withAssets()
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes('one '))
        controller.enqueue(bytes('two'))
        controller.close()
      },
    })
    expect((await ed.call('assets.upload', { filename: 's.txt', body: stream })).asset).toMatchObject({
      size: 7,
      mimeType: 'text/plain',
    })
    expect(
      (await ed.call('assets.upload', { filename: 'b.bin', body: new Blob([bytes('blob')]) })).asset,
    ).toMatchObject({
      size: 4,
      mimeType: 'application/octet-stream',
    })
    expect(
      (await ed.call('assets.upload', { filename: 'ab', body: bytes('buffer').buffer as ArrayBuffer })).asset
        .size,
    ).toBe(6)
    const fromData = await ed.call('assets.upload', {
      filename: 'pixel',
      base64: `data:image/gif;base64,${toBase64(bytes('gif'))}`,
    })
    expect(fromData.asset).toMatchObject({ mimeType: 'image/gif', size: 3 })
  })

  it('refuses files over the limits', async () => {
    const { ed } = withAssets({ config: { uploads: { maxSize: 10, maxBase64: 4 } } })
    expect(
      await failure(ed.call('assets.upload', { filename: 'a', body: bytes('x'.repeat(11)) })),
    ).toMatchObject({
      code: 'validation',
      path: ['body'],
      details: { limit: 10 },
    })
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(bytes('xxxx'))
      },
    })
    expect((await failure(ed.call('assets.upload', { filename: 'a', body: stream }))).path).toEqual(['body'])
    expect(
      await failure(ed.call('assets.upload', { filename: 'a', base64: toBase64(bytes('12345')) })),
    ).toMatchObject({ code: 'validation', path: ['base64'] })
  })

  it('checks its input', async () => {
    const { ed } = withAssets()
    const fails = async (input: Record<string, unknown>) =>
      (await failure(ed.call('assets.upload', { filename: 'a.png', ...input } as never))).message
    expect(await fails({})).toMatch(/as body, or as base64/)
    expect(await fails({ body: png, base64: toBase64(png) })).toMatch(/as body, or as base64/)
    expect(await fails({ body: 'text' })).toMatch(/Uint8Array/)
    expect(await fails({ base64: 'not base64!' })).toMatch(/not valid base64/)
    expect(await fails({ body: png, mimeType: 'jpeg' })).toMatch(/not a content type/)
    expect(await fails({ body: png, fields: { size: 1 } })).toMatch(/computed from the file/)
    expect(await fails({ body: png, fields: { _id: 'x' } })).toMatch(/system field/)
    expect(await fails({ body: png, fields: { colour: 'red' } })).toMatch(/not a field of assets/)
    expect(await fails({ body: png, fields: { width: 'wide' } })).toMatch(/./)
    expect(await fails({ filename: '/', body: png })).toMatch(/file name is empty/)
  })

  it('follows the permissions and write rules', async () => {
    const { as } = withAssets()
    expect((await failure(as(readToken).call('assets.upload', { filename: 'a', body: png }))).code).toBe(
      'forbidden',
    )
    expect((await as(draftToken).call('assets.upload', { filename: 'a', body: png })).existing).toBe(false)
    const limited = withAssets({ access: { write: (_actor, _op, target) => target.type !== 'vandra.asset' } })
    expect((await failure(limited.ed.call('assets.upload', { filename: 'a', body: png }))).code).toBe(
      'forbidden',
    )
    expect(limited.assets.held.size).toBe(0)
  })

  it('does not return a hidden asset as a repeated upload', async () => {
    const hash = await sha256(png)
    const hidden = doc('hidden', 'vandra.asset', {
      filename: 'a.png',
      mimeType: 'image/png',
      size: png.byteLength,
      hash,
    })
    const { ed } = withAssets({
      drafts: [hidden],
      access: { read: (_actor, type) => type !== 'vandra.asset', permits: () => true },
    })
    const result = await ed.call('assets.upload', { filename: 'a.png', body: png })
    expect(result).toMatchObject({ existing: false, asset: { _id: 'gen1' } })
  })

  it('emits document.created', async () => {
    const events: unknown[] = []
    const { ed } = withAssets({ config: { hooks: [{ after: ({ events: e }) => void events.push(...e) }] } })
    await ed.call('assets.upload', { filename: 'a.png', body: png })
    expect(events).toMatchObject([{ type: 'document.created', id: 'gen1', documentType: 'vandra.asset' }])
  })
})

describe('assets.get', () => {
  it('returns the document, the URL and, on request, the file', async () => {
    const { ed } = withAssets({ capabilities: { drafts: false } })
    const { asset, url } = await ed.call('assets.upload', { filename: 'note.txt', body: bytes('hello') })
    expect(await ed.call('assets.get', { id: asset._id })).toEqual({ asset, url })
    expect((await ed.call('assets.get', { id: asset._id, content: 'base64' })).base64).toBe(
      toBase64(bytes('hello')),
    )
    const { stream } = await ed.call('assets.get', { id: asset._id, content: 'stream' })
    expect(await chunks(stream!)).toBe('hello')
  })

  it('returns null for missing ids and documents that are not assets', async () => {
    const { ed } = withAssets({ documents: [ada] })
    expect(await ed.call('assets.get', { id: 'nope' })).toEqual({ asset: null, url: null })
    expect(await ed.call('assets.get', { id: 'ada' })).toEqual({ asset: null, url: null })
  })

  it('refuses base64 for large files and reports a missing file', async () => {
    const { ed, assets } = withAssets({
      capabilities: { drafts: false },
      config: { uploads: { maxBase64: 4 } },
    })
    const { asset } = await ed.call('assets.upload', { filename: 'big.bin', body: bytes('123456') })
    expect((await failure(ed.call('assets.get', { id: asset._id, content: 'base64' }))).path).toEqual([
      'content',
    ])
    assets.held.clear()
    expect((await failure(ed.call('assets.get', { id: asset._id, content: 'stream' }))).code).toBe(
      'not_found',
    )
  })

  it('lets anonymous callers read published assets only', async () => {
    const { core, ed } = withAssets()
    const { asset } = await ed.call('assets.upload', { filename: 'a.png', body: png })
    expect((await core.call('assets.get', { id: asset._id })).asset).toBeNull()
    expect((await failure(core.call('assets.get', { id: asset._id, perspective: 'draft' }))).code).toBe(
      'unauthenticated',
    )
    expect((await failure(core.call('assets.upload', { filename: 'a', body: png }))).code).toBe(
      'unauthenticated',
    )
  })
})

describe('without an asset store', () => {
  it('lists no asset operations and says why a call fails', async () => {
    const { core, ed } = setup()
    expect(core.operations.list().some((operation) => operation.name.startsWith('assets.'))).toBe(false)
    expect(await failure(ed.call('assets.get', { id: 'x' }))).toMatchObject({
      code: 'unsupported',
      message: expect.stringMatching(/no asset store/),
    })
  })

  it('lists them with one', () => {
    const { core } = withAssets()
    const info = core.operations.describe().find((operation) => operation.name === 'assets.upload')
    expect(info).toMatchObject({ binary: true, mutates: true, permission: 'assets.upload' })
  })
})

describe('what an asset says about its file', () => {
  it('cannot be changed by a patch', async () => {
    const { ed } = withAssets()
    const a = (await ed.call('assets.upload', { filename: 'a.png', body: bytes('secret A') })).asset
    const b = (await ed.call('assets.upload', { filename: 'b.png', body: bytes('plain B') })).asset
    for (const [path, value] of [
      ['hash', a.hash],
      ['mimeType', 'text/html'],
      ['size', 1],
      ['filename', 'other.png'],
    ] as const) {
      const step = { set: { path: [path], value } }
      expect(await failure(ed.call('documents.patch', { id: b._id, patch: [step] }))).toMatchObject({
        code: 'validation',
        path: [path],
      })
      expect(
        await failure(ed.call('documents.patchMany', { patches: [{ id: b._id, patch: [step] }] })),
      ).toMatchObject({ code: 'validation' })
      expect(
        await failure(ed.call('documents.validate', { patch: { id: b._id, patch: [step] } })),
      ).toMatchObject({ code: 'validation' })
    }
    expect(
      await failure(ed.call('documents.patch', { id: b._id, patch: [{ unset: { path: ['hash'] } }] })),
    ).toMatchObject({ code: 'validation' })
    const read = await ed.call('assets.get', { id: b._id, perspective: 'draft', content: 'base64' })
    expect(read.asset).toMatchObject({ hash: b.hash, mimeType: 'image/png' })
  })

  it('still lets a patch change the fields a person edits', async () => {
    const { ed } = withAssets()
    const { asset } = await ed.call('assets.upload', { filename: 'a.png', body: png })
    const done = await ed.call('documents.patch', {
      id: asset._id,
      patch: [{ set: { path: ['alt'], value: 'A picture' } }],
    })
    expect(done.document).toMatchObject({ alt: 'A picture', hash: asset.hash })
  })

  it('is kept by a restore, which brings back only what a person edits', async () => {
    const { ed, store } = withAssets()
    const { asset } = await ed.call('assets.upload', {
      filename: 'a.png',
      body: png,
      fields: { alt: 'First' },
    })
    // A revision from before this rule, written straight to the store with another file's hash.
    const forged = await store.write([
      {
        op: 'replace',
        doc: { ...asset, hash: 'sha256:another', mimeType: 'text/html', alt: 'Forged' },
        perspective: 'draft',
        ifRev: asset._rev,
      },
    ])
    const first = forged.results[0]
    const forgedRev = first?.ok ? (first.rev as string) : ''
    const store2 = await store.write([
      { op: 'replace', doc: { ...asset, alt: 'Now' }, perspective: 'draft', ifRev: forgedRev },
    ])
    expect(store2.ok).toBe(true)
    const restored = await ed.call('documents.restore', { id: asset._id, rev: forgedRev })
    expect(restored.document).toMatchObject({ alt: 'Forged', hash: asset.hash, mimeType: asset.mimeType })
  })
})

describe('image sizes', () => {
  const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]
  const u16le = (n: number) => [n & 255, (n >>> 8) & 255]
  const u24le = (n: number) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255]
  const ascii = (text: string) => [...text].map((char) => char.charCodeAt(0))
  const files = {
    'a.png': [
      0x89,
      ...ascii('PNG\r\n\x1a\n'),
      ...u32(13),
      ...ascii('IHDR'),
      ...u32(640),
      ...u32(480),
      8,
      2,
      0,
      0,
      0,
    ],
    'a.gif': [...ascii('GIF89a'), ...u16le(320), ...u16le(200), 0, 0, 0],
    // An APP0 segment before the frame, which the reader has to step over.
    'a.jpg': [
      0xff,
      0xd8,
      0xff,
      0xe0,
      0,
      16,
      ...ascii('JFIF\0'),
      1,
      1,
      0,
      0,
      1,
      0,
      1,
      0,
      0,
      0xff,
      0xc0,
      0,
      17,
      8,
      ...[3, 0],
      ...[4, 0],
      3,
      0,
      0,
      0,
    ],
    'a.webp': [
      ...ascii('RIFF'),
      0,
      0,
      0,
      0,
      ...ascii('WEBPVP8X'),
      10,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      ...u24le(1919),
      ...u24le(1079),
    ],
    'l.webp': [
      ...ascii('RIFF'),
      0,
      0,
      0,
      0,
      ...ascii('WEBPVP8L'),
      0,
      0,
      0,
      0,
      0x2f,
      ...u32le((99 & 0x3fff) | ((49 & 0x3fff) << 14)),
      ...[0, 0, 0, 0, 0],
    ],
  } as Record<string, number[]>
  // A phone photo stored on its side: an EXIF segment saying "turn it" before the same frame.
  const exif = (big: boolean, turn: number) => {
    const u16 = (n: number) => (big ? [(n >>> 8) & 255, n & 255] : [n & 255, (n >>> 8) & 255])
    const u32 = (n: number) => (big ? [0, 0, (n >>> 8) & 255, n & 255] : [n & 255, (n >>> 8) & 255, 0, 0])
    const tiff = [
      ...ascii(big ? 'MM' : 'II'),
      ...u16(42),
      ...u32(8),
      ...u16(1),
      ...u16(0x0112),
      ...u16(3),
      ...u32(1),
      ...u16(turn),
      0,
      0,
      ...u32(0),
    ]
    return [0xff, 0xe1, 0, 2 + 6 + tiff.length, ...ascii('Exif\0\0'), ...tiff]
  }
  const jpeg = files['a.jpg']!
  files['r.jpg'] = [...jpeg.slice(0, 2), ...exif(true, 6), ...jpeg.slice(2)]
  files['u.jpg'] = [...jpeg.slice(0, 2), ...exif(false, 3), ...jpeg.slice(2)]
  function u32le(n: number) {
    return [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255]
  }
  const sizes: Record<string, [number, number]> = {
    'a.png': [640, 480],
    'a.gif': [320, 200],
    'a.jpg': [1024, 768],
    'r.jpg': [768, 1024],
    'u.jpg': [1024, 768],
    'a.webp': [1920, 1080],
    'l.webp': [100, 50],
  }

  it('are read from the file when the upload gives none', async () => {
    const { ed } = withAssets()
    for (const [filename, data] of Object.entries(files)) {
      const { asset } = await ed.call('assets.upload', { filename, body: new Uint8Array(data) })
      expect([asset.width, asset.height], filename).toEqual(sizes[filename])
    }
  })

  it('are left as given, and left out for a file that cannot be read', async () => {
    const { ed } = withAssets()
    const given = await ed.call('assets.upload', {
      filename: 'b.png',
      body: new Uint8Array(files['a.png']!),
      fields: { width: 64, height: 48 },
    })
    expect([given.asset.width, given.asset.height]).toEqual([64, 48])
    const unknown = await ed.call('assets.upload', { filename: 'c.png', body: png })
    expect(unknown.asset.width).toBeUndefined()
    const text = await ed.call('assets.upload', {
      filename: 'a.txt',
      body: new Uint8Array(files['a.png']!.slice(0, 30)),
      mimeType: 'text/plain',
    })
    expect(text.asset.width).toBeUndefined()
  })
})
