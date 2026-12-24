import { mkdtempSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type Actor, createCore, defineSchema, defineType, f } from '@vandracms/core'
import { memoryStore } from '@vandracms/store-memory'
import { afterEach, describe, expect, it } from 'vitest'
import { type FsAssetsOptions, fsAssets } from '../src/index.js'

const KEY = `${'ab'.repeat(32)}.png`
const meta = { mimeType: 'image/png', size: 3 }
const editor: Actor = { id: 'test:editor', kind: 'person', claims: {} }

let dirs: string[] = []
function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), 'vandra-assets-fs-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })))
  dirs = []
})

function stores(options: Partial<FsAssetsOptions> = {}) {
  const root = folder()
  const dir = join(root, 'public', 'media')
  const stagingDir = join(root, '.vandra', 'assets')
  return { dir, stagingDir, store: fsAssets({ dir, stagingDir, ...options }) }
}

async function list(dir: string): Promise<string[]> {
  return readdir(dir).catch(() => [])
}

describe('fsAssets', () => {
  it('keeps a new file private and flat under its key', async () => {
    const { dir, stagingDir, store } = stores()
    await store.put(KEY, new Uint8Array([1, 2, 3]), meta)
    expect(await list(dir)).toEqual([])
    expect(await list(stagingDir)).toEqual([KEY])
    expect([...(await readFile(join(stagingDir, KEY)))]).toEqual([1, 2, 3])
    expect(await new Response(await store.get(KEY)).arrayBuffer()).toEqual(new Uint8Array([1, 2, 3]).buffer)
  })

  it('moves a file into the served folder on publish and back on unpublish', async () => {
    const { dir, stagingDir, store } = stores()
    expect(store.capabilities.staging).toBe(true)
    await store.put(KEY, new Uint8Array([1, 2, 3]), meta)
    await store.publish!(KEY)
    await store.publish!(KEY)
    expect(await list(dir)).toEqual([KEY])
    expect(await list(stagingDir)).toEqual([])
    expect(await store.get(KEY)).not.toBeNull()
    // Putting a published file again keeps it where it is.
    await store.put(KEY, new Uint8Array([1, 2, 3]), meta)
    expect(await list(stagingDir)).toEqual([])

    await store.unpublish!(KEY)
    await store.unpublish!(KEY)
    expect(await list(dir)).toEqual([])
    expect(await list(stagingDir)).toEqual([KEY])
    await store.delete(KEY)
    expect(await store.get(KEY)).toBeNull()
  })

  it('cannot publish a file it does not have', async () => {
    const { store } = stores()
    await expect(store.publish!(KEY)).rejects.toMatchObject({ code: 'not_found' })
  })

  it('leaves a file that is already there alone', async () => {
    const { dir, store } = stores()
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, KEY), 'kept')
    const body = new ReadableStream<Uint8Array>({ start: (c) => c.enqueue(new Uint8Array([9])) })
    await store.put(KEY, body, meta)
    expect(await readFile(join(dir, KEY), 'utf8')).toBe('kept')
  })

  it('leaves no file behind when a stream fails', async () => {
    const { stagingDir, store } = stores()
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1]))
        controller.error(new Error('connection lost'))
      },
    })
    await expect(store.put(KEY, body, meta)).rejects.toThrow('connection lost')
    expect(await list(stagingDir)).toEqual([])
    expect(await store.get(KEY)).toBeNull()
  })

  it('builds URLs from baseUrl', async () => {
    expect(await stores().store.url(KEY)).toBe(`/media/${KEY}`)
    expect(await stores({ baseUrl: 'https://cdn.example.com/m/' }).store.url(KEY)).toBe(
      `https://cdn.example.com/m/${KEY}`,
    )
  })

  it('refuses keys that are paths', async () => {
    const { store } = stores()
    for (const key of ['../escape.png', 'a/b.png', '.hidden', '', 'a..b'])
      await expect(store.put(key, new Uint8Array([1]), meta), key).rejects.toMatchObject({
        code: 'validation',
      })
    await expect(store.get('../x')).rejects.toMatchObject({ code: 'validation' })
    await expect(store.url('a/b')).rejects.toMatchObject({ code: 'validation' })
    await expect(store.publish!('../x')).rejects.toMatchObject({ code: 'validation' })
  })

  it('accepts only the kinds of file on its list', async () => {
    const { dir, stagingDir, store } = stores()
    for (const ext of ['html', 'HTM', 'js', 'mjs', 'php', 'xhtml', 'svg', 'xml', 'exe', 'swf'])
      await expect(
        store.put(`${'cd'.repeat(32)}.${ext}`, new Uint8Array([1]), meta),
        ext,
      ).rejects.toMatchObject({
        code: 'validation',
      })
    expect(await list(dir)).toEqual([])
    expect(await list(stagingDir)).toEqual([])
    for (const ext of ['jpg', 'PNG', 'webp', 'mp4', 'mp3', 'pdf', 'woff2', 'docx', 'csv'])
      await store.put(`${'ef'.repeat(32)}.${ext}`, new Uint8Array([1]), meta)
    // A file without an extension is served as bytes to download.
    await store.put('ef'.repeat(32), new Uint8Array([1]), meta)
  })

  it('takes SVG only with allowSvg, and more kinds with extensions', async () => {
    const svg = `${'cd'.repeat(32)}.svg`
    await expect(stores().store.put(svg, new Uint8Array([1]), meta)).rejects.toThrow(/allowSvg/)
    await stores({ allowSvg: true }).store.put(svg, new Uint8Array([1]), meta)
    await stores({ extensions: ['.GLB'] }).store.put(`${'cd'.repeat(32)}.glb`, new Uint8Array([1]), meta)
    expect(() => stores({ extensions: ['svg'] })).toThrow(/allowSvg/)
    expect(() => stores({ extensions: ['html'] })).toThrow(/pages or scripts/)
    expect(() => stores({ extensions: ['a/b'] })).toThrow(/not a file extension/)
  })

  it('needs a folder, and a private folder apart from it', () => {
    expect(() => fsAssets({ dir: '' })).toThrow(/needs a `dir`/)
    const dir = folder()
    expect(() => fsAssets({ dir, stagingDir: dir })).toThrow(/stagingDir/)
  })
})

describe('with core', () => {
  const schema = defineSchema({
    types: [defineType({ name: 'person', fields: { name: f.string().required(), photo: f.asset() } })],
  })

  it('keeps an upload private until a document using it is published', async () => {
    const { dir, stagingDir, store } = stores({ baseUrl: '/media' })
    const core = createCore({ schema, store: memoryStore(), assets: store, assetRoute: '/cms/v1/assets/' })
    const call = ((name: string, input: unknown) =>
      core.call(name, input, { actor: editor })) as typeof core.call

    const image = new TextEncoder().encode('pretend png')
    const uploaded = await call('assets.upload', { filename: 'ada.png', body: image, fields: { alt: 'Ada' } })
    const id = uploaded.asset._id
    const key = `${String(uploaded.asset.hash).slice('sha256:'.length)}.png`
    expect(uploaded.url).toBe(`/cms/v1/assets/${id}`)
    expect(await list(dir)).toEqual([])
    expect(await list(stagingDir)).toEqual([key])
    expect(await call('assets.get', { id, perspective: 'draft' })).toMatchObject({
      url: `/cms/v1/assets/${id}`,
    })

    await call('documents.create', {
      type: 'person',
      id: 'ada',
      document: { name: 'Ada', photo: { _ref: id } },
    })
    const [draft] = (
      await call('documents.query', { from: 'person', select: { photo: true }, perspective: 'draft' })
    ).items
    expect(draft).toMatchObject({ photo: { url: `/cms/v1/assets/${id}` } })
    expect((await call('documents.query', { from: 'vandra.asset' })).items).toEqual([])

    await call('documents.publish', { documents: [{ id: 'ada' }] })
    expect(await list(dir)).toEqual([key])
    expect(await list(stagingDir)).toEqual([])
    const [ada] = (await call('documents.query', { from: 'person', select: { photo: true } })).items
    expect(ada).toMatchObject({ photo: { url: `/media/${key}`, alt: 'Ada', mimeType: 'image/png' } })

    const again = await call('assets.upload', { filename: 'copy.png', body: image })
    expect(again).toMatchObject({ existing: true, asset: { _id: id }, url: `/media/${key}` })
    const { stream } = await call('assets.get', { id, content: 'stream' })
    expect(await new Response(stream).text()).toBe('pretend png')

    // Taken offline again, the file is private again.
    await call('documents.delete', { id: 'ada' })
    await call('documents.unpublish', { id })
    expect(await list(dir)).toEqual([])
    expect(await list(stagingDir)).toEqual([key])
  })

  it('keeps a file public while another published asset uses it', async () => {
    const { dir, store } = stores()
    const core = createCore({ schema, store: memoryStore(), assets: store })
    const call = ((name: string, input: unknown) =>
      core.call(name, input, { actor: editor })) as typeof core.call
    const image = new TextEncoder().encode('shared')
    const one = await call('assets.upload', { filename: 'a.png', body: image, id: 'one' })
    await call('assets.upload', { filename: 'a.png', body: image, id: 'two' })
    expect(one.url).toMatch(/^\/media\//)
    await call('documents.publish', { documents: [{ id: 'one' }, { id: 'two' }] })
    expect((await list(dir)).length).toBe(1)
    await call('documents.unpublish', { id: 'one' })
    expect((await list(dir)).length).toBe(1)
    await call('documents.delete', { id: 'two' })
    expect(await list(dir)).toEqual([])
  })
})
