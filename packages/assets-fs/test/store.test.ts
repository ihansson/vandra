import { mkdtempSync } from 'node:fs'
import { readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type Actor, createCore, defineSchema, defineType, f } from '@vandra/core'
import { memoryStore } from '@vandra/store-memory'
import { afterEach, describe, expect, it } from 'vitest'
import { fsAssets } from '../src/index.js'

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

describe('fsAssets', () => {
  it('keeps each file flat under its key and nothing else', async () => {
    const dir = join(folder(), 'public', 'media')
    const store = fsAssets({ dir })
    await store.put(KEY, new Uint8Array([1, 2, 3]), meta)
    expect(await readdir(dir)).toEqual([KEY])
    expect([...(await readFile(join(dir, KEY)))]).toEqual([1, 2, 3])
  })

  it('leaves a file that is already there alone', async () => {
    const dir = folder()
    const store = fsAssets({ dir })
    await writeFile(join(dir, KEY), 'kept')
    const body = new ReadableStream<Uint8Array>({ start: (c) => c.enqueue(new Uint8Array([9])) })
    await store.put(KEY, body, meta)
    expect(await readFile(join(dir, KEY), 'utf8')).toBe('kept')
  })

  it('leaves no file behind when a stream fails', async () => {
    const dir = folder()
    const store = fsAssets({ dir })
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1]))
        controller.error(new Error('connection lost'))
      },
    })
    await expect(store.put(KEY, body, meta)).rejects.toThrow('connection lost')
    expect(await readdir(dir)).toEqual([])
    expect(await store.get(KEY)).toBeNull()
  })

  it('builds URLs from baseUrl', async () => {
    expect(await fsAssets({ dir: folder() }).url(KEY)).toBe(`/media/${KEY}`)
    expect(await fsAssets({ dir: folder(), baseUrl: 'https://cdn.example.com/m/' }).url(KEY)).toBe(
      `https://cdn.example.com/m/${KEY}`,
    )
  })

  it('refuses keys that are paths', async () => {
    const store = fsAssets({ dir: folder() })
    for (const key of ['../escape.png', 'a/b.png', '.hidden', '', 'a..b'])
      await expect(store.put(key, new Uint8Array([1]), meta), key).rejects.toMatchObject({
        code: 'validation',
      })
    await expect(store.get('../x')).rejects.toMatchObject({ code: 'validation' })
    await expect(store.url('a/b')).rejects.toMatchObject({ code: 'validation' })
  })

  it('refuses files the site would run or render as pages', async () => {
    const dir = folder()
    const store = fsAssets({ dir })
    for (const ext of ['html', 'HTM', 'js', 'mjs', 'php', 'xhtml'])
      await expect(store.put(`${'cd'.repeat(32)}.${ext}`, new Uint8Array([1]), meta)).rejects.toMatchObject({
        code: 'validation',
      })
    expect(await readdir(dir).catch(() => [])).toEqual([])
  })

  it('needs a folder', () => {
    expect(() => fsAssets({ dir: '' })).toThrow(/needs a `dir`/)
  })
})

describe('with core', () => {
  const schema = defineSchema({
    types: [defineType({ name: 'person', fields: { name: f.string().required(), photo: f.asset() } })],
  })

  it('uploads into the folder and serves the URL once a document using it is published', async () => {
    const dir = folder()
    const core = createCore({ schema, store: memoryStore(), assets: fsAssets({ dir, baseUrl: '/media' }) })
    const call = ((name: string, input: unknown) =>
      core.call(name, input, { actor: editor })) as typeof core.call

    const image = new TextEncoder().encode('pretend png')
    const uploaded = await call('assets.upload', { filename: 'ada.png', body: image, fields: { alt: 'Ada' } })
    const key = `${String(uploaded.asset.hash).slice('sha256:'.length)}.png`
    expect(uploaded.url).toBe(`/media/${key}`)
    expect(await readdir(dir)).toEqual([key])

    await call('documents.create', {
      type: 'person',
      id: 'ada',
      document: { name: 'Ada', photo: { _ref: uploaded.asset._id } },
    })
    expect((await call('documents.query', { from: 'vandra.asset' })).items).toEqual([])
    await call('documents.publish', { documents: [{ id: 'ada' }] })
    const [ada] = (await call('documents.query', { from: 'person', select: { photo: true } })).items
    expect(ada).toMatchObject({ photo: { url: `/media/${key}`, alt: 'Ada', mimeType: 'image/png' } })

    const again = await call('assets.upload', { filename: 'copy.png', body: image })
    expect(again).toMatchObject({ existing: true, asset: { _id: uploaded.asset._id } })
    const { stream } = await call('assets.get', { id: uploaded.asset._id, content: 'stream' })
    expect(await new Response(stream).text()).toBe('pretend png')
  })
})
