/**
 * The local revision log, the write journal, the lock and the revision rule:
 * what the store does beyond keeping files.
 */
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { hostname, tmpdir } from 'node:os'
import path from 'node:path'
import {
  type Actor,
  createCore,
  defineSchema,
  defineType,
  f,
  type HistoryEntry,
  type StoredDocument,
  type WriteResult,
} from '@vandracms/core'
import { afterEach, describe, expect, it } from 'vitest'
import { type LogLine, retain } from '../src/history.js'
import { EXTERNAL_OPERATION, type FsStore, type FsStoreOptions, fsStore } from '../src/index.js'
import { acquireLock } from '../src/lock.js'

const TIME = '2026-12-01T09:30:00.000Z'

function doc(id: string, type = 'post', fields: Record<string, unknown> = {}): StoredDocument {
  return {
    _id: id,
    _type: type,
    _rev: '',
    _createdAt: TIME,
    _updatedAt: TIME,
    _updatedBy: 'test:1',
    ...fields,
  }
}

function revFrom(result: WriteResult): string {
  const first = result.results[0]
  if (!first?.ok || first.rev === undefined) throw new Error('The write did not return a revision.')
  return first.rev
}

const folders: string[] = []
const stores: FsStore[] = []

async function project(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'vandra-store-fs-'))
  folders.push(dir)
  return dir
}

function open(root: string, options: Partial<FsStoreOptions> = {}): FsStore {
  const store = fsStore({ dir: path.join(root, 'content'), ...options })
  stores.push(store)
  return store
}

async function put(root: string, file: string, value: unknown): Promise<string> {
  const full = path.join(root, file)
  await mkdir(path.dirname(full), { recursive: true })
  await writeFile(full, typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`)
  return full
}

async function historyOf(store: FsStore, id: string): Promise<HistoryEntry[]> {
  const out: HistoryEntry[] = []
  for await (const entry of store.history!(id)) out.push(entry)
  return out
}

async function exists(file: string): Promise<boolean> {
  return readFile(file).then(
    () => true,
    () => false,
  )
}

afterEach(async () => {
  await Promise.all(stores.splice(0).map((store) => store.close?.()))
  await Promise.all(folders.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('the revision log', () => {
  it('records every write newest first, with who, what and the document as it was', async () => {
    const root = await project()
    const store = open(root)
    expect(store.capabilities.history).toBe(true)
    const first = revFrom(
      await store.write([{ op: 'create', doc: doc('a', 'post', { n: 1 }), perspective: 'draft' }], {
        actor: 'local:ada',
        operation: 'documents.create',
      }),
    )
    const patch = [{ set: { path: ['n'], value: 2, expect: 1 } }]
    const second = revFrom(
      await store.write(
        [{ op: 'replace', doc: doc('a', 'post', { n: 2 }), perspective: 'draft', ifRev: first }],
        { actor: 'local:ada:mcp', operation: 'documents.patch', patches: { a: patch } },
      ),
    )
    const entries = await historyOf(store, 'a')
    expect(entries).toMatchObject([
      { id: 'a', rev: second, actor: 'local:ada:mcp', operation: 'documents.patch', patch, doc: { n: 2 } },
      { id: 'a', rev: first, actor: 'local:ada', operation: 'documents.create', doc: { n: 1 } },
    ])
    expect(entries[0]!.doc!._rev).toBe(second)
    expect(await readdir(path.join(root, '.vandra', 'history'))).toEqual(['a.jsonl'])
  })

  it('keeps the content of a deleted draft, so it can be brought back', async () => {
    const root = await project()
    const store = open(root)
    const rev = revFrom(
      await store.write([{ op: 'create', doc: doc('a', 'post', { n: 1 }), perspective: 'draft' }]),
    )
    await store.write([{ op: 'delete', id: 'a', perspective: 'draft' }], { operation: 'documents.discard' })
    expect(await store.get(['a'], { perspective: 'draft' })).toEqual([null])
    const entries = await historyOf(store, 'a')
    expect(entries.map((entry) => [entry.operation, entry.rev, entry.doc?.n])).toEqual([
      ['documents.discard', rev, undefined],
      ['store.create', rev, 1],
    ])
  })

  it('records a copy changed outside the store before writing over it', async () => {
    const root = await project()
    const store = open(root)
    await store.write([{ op: 'create', doc: doc('a', 'post', { n: 1 }), perspective: 'published' }])
    await put(root, 'content/post/a.json', doc('a', 'post', { n: 2, _updatedBy: 'someone' }))
    const [edited] = await store.get(['a'])
    await store.write([{ op: 'replace', doc: doc('a', 'post', { n: 3 }), perspective: 'published' }])
    const entries = await historyOf(store, 'a')
    expect(entries.map((entry) => [entry.operation, entry.doc?.n])).toEqual([
      ['store.replace', 3],
      [EXTERNAL_OPERATION, 2],
      ['store.create', 1],
    ])
    expect(entries[1]).toMatchObject({ rev: edited!._rev, actor: 'someone' })
  })

  it('records a file that was there before the log, the first time it is written over', async () => {
    const root = await project()
    await put(root, 'content/post/a.json', { title: 'By hand' })
    const store = open(root)
    const [found] = await store.get(['a'])
    await store.write([
      { op: 'replace', doc: { ...found!, title: 'Edited' }, perspective: 'published', ifRev: found!._rev },
    ])
    const entries = await historyOf(store, 'a')
    expect(entries.map((entry) => entry.doc?.title)).toEqual(['Edited', 'By hand'])
    expect(entries[1]!.rev).toBe(found!._rev)
  })

  it('sees what another process wrote to the log', async () => {
    const root = await project()
    const one = open(root, { watch: false })
    const two = open(root, { watch: false })
    const first = revFrom(
      await one.write([{ op: 'create', doc: doc('a', 'post', { n: 1 }), perspective: 'published' }]),
    )
    await two.write([
      { op: 'replace', doc: doc('a', 'post', { n: 2 }), perspective: 'published', ifRev: first },
    ])
    await one.write([{ op: 'replace', doc: doc('a', 'post', { n: 3 }), perspective: 'published' }])
    // Nothing is recorded twice, and nothing as an outside change.
    expect((await historyOf(two, 'a')).map((entry) => entry.operation)).toEqual([
      'store.replace',
      'store.replace',
      'store.create',
    ])
  })

  it('has no history for an unknown id or for something that is not an id', async () => {
    const store = open(await project())
    expect(await historyOf(store, 'never-written')).toEqual([])
    expect(await historyOf(store, '../store')).toEqual([])
  })

  it('trims a long log to the newest revisions', async () => {
    const root = await project()
    const store = open(root, { history: { keep: 3 } })
    await store.write([{ op: 'create', doc: doc('a', 'post', { n: 0 }), perspective: 'draft' }])
    for (let n = 1; n <= 80; n++)
      await store.write([{ op: 'replace', doc: doc('a', 'post', { n }), perspective: 'draft' }])
    const entries = await historyOf(store, 'a')
    expect(entries.length).toBeLessThanOrEqual(3 + 32)
    expect(entries[0]!.doc!.n).toBe(80)
  })

  it('keeps the newest revisions, then one an hour, then nothing past the age limit', () => {
    const now = Date.parse('2026-12-14T12:00:00.000Z')
    const at = (hoursAgo: number, minute: number): LogLine => ({
      id: 'a',
      perspective: 'draft',
      rev: `${hoursAgo}-${minute}`,
      actor: 'x',
      operation: 'documents.patch',
      time: new Date(now - hoursAgo * 3_600_000 + minute * 60_000).toISOString(),
    })
    const lines = [at(24 * 40, 0), at(5, 1), at(5, 2), at(5, 3), at(3, 1), at(3, 2), at(1, 1), at(1, 2)]
    expect(retain(lines, 2, 30, now).map((line) => line.rev)).toEqual(['5-3', '3-2', '1-1', '1-2'])
  })

  it('can be turned off', async () => {
    const root = await project()
    const store = open(root, { history: false })
    expect(store.capabilities.history).toBe(false)
    expect(store.history).toBeUndefined()
    await store.write([{ op: 'create', doc: doc('a'), perspective: 'published' }])
    expect(await readdir(path.join(root, '.vandra'))).not.toContain('history')
  })

  it('removes the log of a document that has been gone for longer than the age limit', async () => {
    const root = await project()
    const old = await put(root, '.vandra/history/gone.jsonl', '')
    const kept = await put(root, '.vandra/history/recent.jsonl', '')
    const long = new Date(Date.now() - 40 * 24 * 3_600_000)
    await utimes(old, long, long)
    const store = open(root)
    await store.count()
    await store.write([{ op: 'create', doc: doc('a'), perspective: 'published' }])
    expect(await exists(old)).toBe(false)
    expect(await exists(kept)).toBe(true)
  })
})

describe('Markdown written against an older revision', () => {
  const schema = defineSchema({
    types: [defineType({ name: 'post', fields: { title: f.string().required(), body: f.richText() } })],
  })
  const editor: Actor = { id: 'test:editor', kind: 'person', claims: {} }

  it('is merged with what the writer read, using the log', async () => {
    const store = open(await project())
    const core = createCore({ schema, store })
    const call = ((name: string, input: unknown) =>
      core.call(name, input, { actor: editor })) as typeof core.call
    await call('documents.create', {
      type: 'post',
      id: 'article',
      document: { title: 'Article', body: 'First paragraph.\n\nSecond paragraph.' },
      richText: 'markdown',
    })
    const read = await call('documents.get', { id: 'article', richText: 'markdown', perspective: 'draft' })
    // Someone else changes the title after the agent has read the article.
    await call('documents.patch', { id: 'article', patch: [{ set: { path: ['title'], value: 'Renamed' } }] })
    await call('documents.patch', {
      id: 'article',
      ifRev: read.document!._rev,
      patch: [{ set: { path: ['body'], value: (read.document!.body as string).replace('Second', 'Last') } }],
      richText: 'markdown',
    })
    const now = await call('documents.get', { id: 'article', richText: 'markdown', perspective: 'draft' })
    expect(now.document).toMatchObject({ title: 'Renamed' })
    expect(now.document!.body).toContain('Last paragraph.')
    expect(now.document!.body).toContain('First paragraph.')
  })

  it('brings back an old revision through documents.restore', async () => {
    const store = open(await project())
    const core = createCore({ schema, store })
    const call = ((name: string, input: unknown) =>
      core.call(name, input, { actor: editor })) as typeof core.call
    const made = await call('documents.create', { type: 'post', id: 'a', document: { title: 'Good' } })
    await call('documents.patch', { id: 'a', patch: [{ set: { path: ['title'], value: 'Bad' } }] })
    const { entries } = await call('documents.history', { id: 'a' })
    expect(entries.map((entry) => entry.actor)).toEqual(['test:editor', 'test:editor'])
    await call('documents.restore', { id: 'a', rev: made.document._rev })
    expect((await call('documents.get', { id: 'a', perspective: 'draft' })).document).toMatchObject({
      title: 'Good',
    })
  })
})

describe('the revision', () => {
  it('does not change when a file is reformatted or its line endings are converted', async () => {
    const root = await project()
    const store = open(root, { watch: false })
    const rev = revFrom(
      await store.write([
        { op: 'create', doc: doc('a', 'post', { title: 'T', list: [1, 2] }), perspective: 'published' },
      ]),
    )
    const file = path.join(root, 'content', 'post', 'a.json')
    const text = await readFile(file, 'utf8')
    await writeFile(file, text.replaceAll('\n', '\r\n'))
    expect((await store.get(['a']))[0]!._rev).toBe(rev)
    await writeFile(file, JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(text)).reverse())))
    expect((await store.get(['a']))[0]!._rev).toBe(rev)
    // So a write made against the revision from before still applies.
    const next = await store.write([
      { op: 'replace', doc: doc('a', 'post', { title: 'U' }), perspective: 'published', ifRev: rev },
    ])
    expect(next.ok).toBe(true)
  })

  it('changes when the content changes', async () => {
    const root = await project()
    const store = open(root, { watch: false })
    const rev = revFrom(
      await store.write([{ op: 'create', doc: doc('a', 'post', { title: 'T' }), perspective: 'published' }]),
    )
    await put(root, 'content/post/a.json', doc('a', 'post', { title: 'U' }))
    expect((await store.get(['a']))[0]!._rev).not.toBe(rev)
  })
})

describe('a write that was cut short', () => {
  /** The folders as a process killed half way through publishing "a" would leave them. */
  async function halfPublished(root: string): Promise<void> {
    await put(root, 'content/post/a.json', doc('a', 'post', { title: 'Old' }))
    await put(root, 'content/post/.a.0badc0de.tmp', doc('a', 'post', { title: 'New' }))
    await put(root, '.vandra/drafts/post/a.json', doc('a', 'post', { title: 'New' }))
    await put(
      root,
      '.vandra/store.journal',
      JSON.stringify({
        puts: [{ perspective: 'published', type: 'post', id: 'a', temp: '.a.0badc0de.tmp' }],
        removals: [{ perspective: 'draft', type: 'post', id: 'a' }],
      }),
    )
  }

  it('is finished before the next read', async () => {
    const root = await project()
    await halfPublished(root)
    const store = open(root)
    expect((await store.get(['a']))[0]).toMatchObject({ title: 'New' })
    expect(await store.get(['a'], { perspective: 'draft' })).toEqual([null])
    expect(await readdir(path.join(root, 'content', 'post'))).toEqual(['a.json'])
    expect(await readdir(path.join(root, '.vandra'))).not.toContain('store.journal')
  })

  it('is finished before the next write, and again does no harm when it was nearly done', async () => {
    const root = await project()
    await halfPublished(root)
    // The rename had already happened when the process died.
    await rm(path.join(root, 'content/post/.a.0badc0de.tmp'))
    const store = open(root, { watch: false })
    const result = await store.write([{ op: 'create', doc: doc('b'), perspective: 'published' }])
    expect(result.ok).toBe(true)
    expect((await store.get(['a']))[0]).toMatchObject({ title: 'Old' })
    expect(await store.count()).toEqual({ published: 2, drafts: 0 })
  })

  it('ignores a note that points outside the folders', async () => {
    const root = await project()
    const outside = await put(root, 'keep.json', { keep: true })
    await put(
      root,
      '.vandra/store.journal',
      JSON.stringify({
        puts: [{ perspective: 'published', type: 'post', id: 'a', temp: '../../keep.json' }],
        removals: [{ perspective: 'published', type: '..', id: 'keep' }],
      }),
    )
    const store = open(root)
    expect(await store.count()).toEqual({ published: 0, drafts: 0 })
    expect(await exists(outside)).toBe(true)
  })

  it('a write to several files leaves no note behind', async () => {
    const root = await project()
    const store = open(root)
    await store.write([
      { op: 'create', doc: doc('a'), perspective: 'published' },
      { op: 'create', doc: doc('b'), perspective: 'published' },
      { op: 'create', doc: doc('c'), perspective: 'draft' },
    ])
    expect((await readdir(path.join(root, '.vandra'))).sort()).toEqual(['drafts', 'history', 'stamps.json'])
  })
})

describe('the lock', () => {
  const long = new Date(Date.now() - 10 * 60_000)

  it('is never taken from a process that is still running, however old it is', async () => {
    const root = await project()
    // The parent of the test worker is alive for as long as this test runs.
    const lock = await put(
      root,
      '.vandra/store.lock',
      JSON.stringify({ pid: process.ppid, host: hostname(), token: 'theirs' }),
    )
    await utimes(lock, long, long)
    const store = open(root, { lockTimeoutMs: 150 })
    const error = await store.write([{ op: 'create', doc: doc('a'), perspective: 'published' }]).then(
      () => undefined,
      (caught) => caught,
    )
    expect(error).toMatchObject({ code: 'conflict' })
    expect(JSON.parse(await readFile(lock, 'utf8'))).toMatchObject({ token: 'theirs' })
    expect(await exists(path.join(root, 'content/post/a.json'))).toBe(false)
  })

  it('is taken over from another machine only once it has gone quiet', async () => {
    const root = await project()
    const lock = await put(root, '.vandra/store.lock', JSON.stringify({ pid: 1, host: 'elsewhere' }))
    const store = open(root, { lockTimeoutMs: 150 })
    const write = () => store.write([{ op: 'create', doc: doc('a'), perspective: 'published' }])
    await expect(write()).rejects.toMatchObject({ code: 'conflict' })
    await utimes(lock, long, long)
    expect((await write()).ok).toBe(true)
  })

  it('is taken over when it was left empty long ago', async () => {
    const root = await project()
    const lock = await put(root, '.vandra/store.lock', '')
    await utimes(lock, long, long)
    const result = await open(root).write([{ op: 'create', doc: doc('a'), perspective: 'published' }])
    expect(result.ok).toBe(true)
  })

  it('is not removed on release once it is someone else’s', async () => {
    const root = await project()
    const lock = path.join(root, 'store.lock')
    const release = await acquireLock(lock, 100)
    await writeFile(lock, JSON.stringify({ pid: process.ppid, host: hostname(), token: 'theirs' }))
    await release()
    expect(await exists(lock)).toBe(true)
  })
})
