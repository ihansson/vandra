import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { StoredDocument, WriteResult } from '@vandracms/core'
import { afterEach, describe, expect, it } from 'vitest'
import { FILE_ACTOR, type FsStore, type FsStoreOptions, fsStore } from '../src/index.js'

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

async function all(store: FsStore, perspective: 'published' | 'draft' = 'published') {
  const out: StoredDocument[] = []
  for await (const item of store.list(null, { perspective })) out.push(item)
  return out
}

async function until(condition: () => boolean, timeoutMs = 5000): Promise<boolean> {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    if (condition()) return true
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  return condition()
}

afterEach(async () => {
  await Promise.all(stores.splice(0).map((store) => store.close?.()))
  await Promise.all(folders.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('the folder layout', () => {
  it('writes published documents to content/<type>/<id>.json and drafts to .vandra/drafts', async () => {
    const root = await project()
    const store = open(root)
    await store.write([
      { op: 'create', doc: doc('hello-world', 'post', { title: 'Hello' }), perspective: 'published' },
      { op: 'create', doc: doc('second-post', 'post', { title: 'Second' }), perspective: 'draft' },
    ])
    expect(await readdir(path.join(root, 'content', 'post'))).toEqual(['hello-world.json'])
    expect(await readdir(path.join(root, '.vandra', 'drafts', 'post'))).toEqual(['second-post.json'])
    expect(store.contentDir).toBe(path.join(root, 'content'))
    expect(store.draftsDir).toBe(path.join(root, '.vandra', 'drafts'))
  })

  it('writes pretty-printed JSON with sorted keys, a final newline, no revision and no stamps', async () => {
    const root = await project()
    const store = open(root)
    await store.write([
      {
        op: 'create',
        doc: doc('a', 'post', {
          title: 'T',
          body: [{ _type: 'block', _key: 'k1' }],
          author: { _ref: 'ada' },
        }),
        perspective: 'published',
      },
    ])
    const text = await readFile(path.join(root, 'content', 'post', 'a.json'), 'utf8')
    expect(text).toBe(
      `${JSON.stringify(
        {
          _createdAt: TIME,
          _id: 'a',
          _type: 'post',
          author: { _ref: 'ada' },
          body: [{ _key: 'k1', _type: 'block' }],
          title: 'T',
        },
        null,
        2,
      )}\n`,
    )
  })

  it('leaves no temporary files or lock behind', async () => {
    const root = await project()
    const store = open(root)
    await store.write([{ op: 'create', doc: doc('a'), perspective: 'published' }])
    await store.write([{ op: 'replace', doc: doc('a', 'post', { n: 1 }), perspective: 'published' }])
    expect(await readdir(path.join(root, 'content', 'post'))).toEqual(['a.json'])
    expect(await readdir(path.join(root, '.vandra'))).not.toContain('store.lock')
  })

  it('publishing moves a document from the drafts folder to the content folder', async () => {
    const root = await project()
    const store = open(root)
    const created = await store.write([
      { op: 'create', doc: doc('a', 'post', { n: 1 }), perspective: 'draft' },
    ])
    const rev = revFrom(created)
    const result = await store.write([
      { op: 'create', doc: doc('a', 'post', { n: 1 }), perspective: 'published' },
      { op: 'delete', id: 'a', perspective: 'draft', ifRev: rev },
    ])
    expect(result.ok).toBe(true)
    expect(await readdir(path.join(root, 'content', 'post'))).toEqual(['a.json'])
    expect(await readdir(path.join(root, '.vandra', 'drafts', 'post'))).toEqual([])
    expect(await store.count()).toEqual({ published: 1, drafts: 0 })
  })

  it('counts the drafts waiting to be published', async () => {
    const root = await project()
    await put(root, 'content/post/a.json', { title: 'A' })
    await put(root, '.vandra/drafts/post/a.json', { title: 'A2' })
    await put(root, '.vandra/drafts/page/b.json', { title: 'B' })
    expect(await open(root).count()).toEqual({ published: 1, drafts: 2 })
  })

  it('keeps drafts in a folder of the project when asked, and ignores it as content', async () => {
    const root = await project()
    const store = open(root, { drafts: { dir: path.join(root, 'content', '.drafts') } })
    await store.write([
      { op: 'create', doc: doc('a'), perspective: 'published' },
      { op: 'create', doc: doc('b'), perspective: 'draft' },
    ])
    expect(await readdir(path.join(root, 'content', '.drafts', 'post'))).toEqual(['b.json'])
    expect((await all(store)).map((d) => d._id)).toEqual(['a'])
    expect((await all(store, 'draft')).map((d) => d._id)).toEqual(['b'])
  })

  it('with drafts off, has no draft perspective', async () => {
    const root = await project()
    const store = open(root, { drafts: false })
    expect(store.capabilities.drafts).toBe(false)
    expect(store.draftsDir).toBeUndefined()
    await expect(store.get(['a'], { perspective: 'draft' })).rejects.toMatchObject({ code: 'unsupported' })
  })

  it('refuses ids and types that cannot name a file', async () => {
    const store = open(await project())
    await expect(
      store.write([{ op: 'create', doc: doc('../escape'), perspective: 'published' }]),
    ).rejects.toMatchObject({ code: 'validation' })
    await expect(
      store.write([{ op: 'create', doc: doc('a', '../up'), perspective: 'published' }]),
    ).rejects.toMatchObject({ code: 'validation' })
  })
})

describe('files edited outside the store', () => {
  it('reads a hand-written file, filling in the system fields it leaves out', async () => {
    const root = await project()
    await put(root, 'content/person/ada-lovelace.json', { name: 'Ada Lovelace' })
    const store = open(root)
    const [ada] = await store.get(['ada-lovelace'])
    expect(ada).toMatchObject({
      _id: 'ada-lovelace',
      _type: 'person',
      _updatedBy: FILE_ACTOR,
      name: 'Ada Lovelace',
    })
    expect(ada!._rev).toMatch(/^[0-9a-f]{16}$/)
    expect(Date.parse(ada!._createdAt)).not.toBeNaN()
    expect(Date.parse(ada!._updatedAt)).not.toBeNaN()
  })

  it('gives an edited file a new revision, so a stale `ifRev` is a conflict', async () => {
    const root = await project()
    const store = open(root)
    const created = await store.write([
      { op: 'create', doc: doc('a', 'post', { n: 1 }), perspective: 'published' },
    ])
    const rev = revFrom(created)
    await put(root, 'content/post/a.json', doc('a', 'post', { n: 2 }))
    const [edited] = await store.get(['a'])
    expect(edited!.n).toBe(2)
    expect(edited!._rev).not.toBe(rev)
    const stale = await store.write([
      { op: 'replace', doc: doc('a', 'post', { n: 3 }), perspective: 'published', ifRev: rev },
    ])
    expect(stale.results[0]).toMatchObject({ ok: false, code: 'conflict', currentRev: edited!._rev })
  })

  it('ignores a `_rev` written into a file', async () => {
    const root = await project()
    await put(root, 'content/post/a.json', { ...doc('a'), _rev: 'made-up' })
    const [found] = await open(root).get(['a'])
    expect(found!._rev).not.toBe('made-up')
  })

  it('ignores files that are not documents', async () => {
    const root = await project()
    await put(root, 'content/README.md', '# Content')
    await put(root, 'content/post/.DS_Store', 'x')
    await put(root, 'content/post/notes.txt', 'x')
    await put(root, 'content/post/a.json', doc('a'))
    expect((await all(open(root))).map((d) => d._id)).toEqual(['a'])
  })

  it('reports a change made by another program to watchers', async () => {
    const root = await project()
    const store = open(root)
    await store.write([{ op: 'create', doc: doc('a', 'post', { n: 1 }), perspective: 'published' }])
    const seen: string[] = []
    store.watch!((ids) => seen.push(...ids))
    const before = await store.version!()
    await new Promise((resolve) => setTimeout(resolve, 300))
    seen.length = 0

    await put(root, 'content/post/a.json', doc('a', 'post', { n: 2 }))
    expect(await until(() => seen.includes('a'))).toBe(true)
    expect(await store.version!()).not.toBe(before)

    await put(root, 'content/page/new-page.json', doc('new-page', 'page'))
    expect(await until(() => seen.includes('new-page'))).toBe(true)
    expect((await store.get(['new-page']))[0]?._type).toBe('page')

    await rm(path.join(root, 'content', 'post', 'a.json'))
    seen.length = 0
    expect(await until(() => seen.includes('a'))).toBe(true)
    expect(await store.get(['a'])).toEqual([null])
  })

  it('does not keep the process alive while watching', async () => {
    const watchers = () =>
      process.getActiveResourcesInfo().filter((name) => /FSEvent|StatWatcher/i.test(name)).length
    const before = watchers()
    const root = await project()
    const store = open(root)
    const seen: string[] = []
    store.watch!((ids) => seen.push(...ids))
    await all(store)
    // The watcher is running: it reports a change made by another program.
    await put(root, 'content/post/a.json', doc('a'))
    expect(await until(() => seen.includes('a'))).toBe(true)
    // And it is not among the things the process would wait for.
    expect(watchers()).toBe(before)
  })

  it('does not report its own writes twice', async () => {
    const root = await project()
    const store = open(root)
    const seen: string[][] = []
    store.watch!((ids) => seen.push(ids))
    await store.write([{ op: 'create', doc: doc('a'), perspective: 'published' }])
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(seen).toEqual([['a']])
  })

  it('without watching, still finds files that appear later', async () => {
    const root = await project()
    const store = open(root, { watch: false })
    expect(store.capabilities.watch).toBe(false)
    expect(await store.get(['a'])).toEqual([null])
    await put(root, 'content/post/a.json', doc('a'))
    expect((await store.get(['a']))[0]?._id).toBe('a')
    await put(root, 'content/post/b.json', doc('b'))
    expect((await all(store)).map((d) => d._id)).toEqual(['a', 'b'])
  })
})

describe('the id collision check', () => {
  it('refuses to list when two files share an id, and names both', async () => {
    const root = await project()
    const first = await put(root, 'content/page/about.json', doc('about', 'page'))
    const second = await put(root, 'content/post/about.json', doc('about', 'post'))
    const store = open(root)
    const error = await all(store).then(
      () => undefined,
      (caught) => caught,
    )
    expect(error).toMatchObject({ code: 'conflict' })
    expect(error.message).toContain(first)
    expect(error.message).toContain(second)
    await expect(store.get(['about'])).rejects.toMatchObject({ code: 'conflict' })
    expect(await store.check()).toMatchObject([{ kind: 'id_collision', id: 'about', files: [first, second] }])
  })

  it('recovers once the collision is fixed', async () => {
    const root = await project()
    await put(root, 'content/page/about.json', doc('about', 'page'))
    const second = await put(root, 'content/post/about.json', doc('about', 'post'))
    const store = open(root, { watch: false })
    await expect(all(store)).rejects.toMatchObject({ code: 'conflict' })
    await rm(second)
    expect((await all(store)).map((d) => d._type)).toEqual(['page'])
  })

  it('refuses a draft whose type differs from the published copy', async () => {
    const root = await project()
    await put(root, 'content/page/about.json', doc('about', 'page'))
    await put(root, '.vandra/drafts/post/about.json', doc('about', 'post'))
    const store = open(root)
    await expect(all(store)).rejects.toMatchObject({ code: 'conflict' })
    expect((await store.check())[0]).toMatchObject({ kind: 'type_mismatch', id: 'about' })
  })

  it('does not create a document whose id another type already uses', async () => {
    const root = await project()
    const store = open(root)
    await store.write([{ op: 'create', doc: doc('about', 'page'), perspective: 'published' }])
    const result = await store.write([{ op: 'create', doc: doc('about', 'post'), perspective: 'draft' }])
    expect(result.results[0]).toMatchObject({ ok: false, code: 'already_exists' })
    expect(await store.count()).toEqual({ published: 1, drafts: 0 })
  })

  it('sees a collision another program made, when it writes', async () => {
    const root = await project()
    const store = open(root, { watch: false })
    await store.write([{ op: 'create', doc: doc('about', 'page'), perspective: 'published' }])
    await put(root, 'content/post/about.json', doc('about', 'post'))
    await expect(
      store.write([{ op: 'replace', doc: doc('about', 'page', { n: 1 }), perspective: 'published' }]),
    ).rejects.toMatchObject({ code: 'conflict' })
  })

  it('reports badly named, unreadable and mislabelled files through `check`', async () => {
    const root = await project()
    const bad = await put(root, 'content/post/Hello World.json', doc('hello'))
    const broken = await put(root, 'content/post/broken.json', '{ "title": <<<<<<< HEAD')
    const wrong = await put(root, 'content/post/wrong.json', doc('other', 'post'))
    await put(root, 'content/post/fine.json', doc('fine'))
    const store = open(root)
    const problems = await store.check()
    expect(problems.map((problem) => [problem.kind, problem.files[0]])).toEqual([
      ['invalid_name', bad],
      ['invalid_json', broken],
      ['invalid_document', wrong],
    ])
    await expect(all(store)).rejects.toMatchObject({ code: 'conflict' })
  })

  it('fails a read of a file that is not valid JSON, naming the file', async () => {
    const root = await project()
    const broken = await put(root, 'content/post/broken.json', '{ "title": ')
    const error = await open(root)
      .get(['broken'])
      .then(
        () => undefined,
        (caught) => caught,
      )
    expect(error).toMatchObject({ code: 'validation' })
    expect(error.message).toContain(broken)
  })
})

describe('writing from more than one place', () => {
  it('two stores on one folder take turns and see each other through `ifRev`', async () => {
    const root = await project()
    const one = open(root, { watch: false })
    const two = open(root, { watch: false })
    const created = await one.write([
      { op: 'create', doc: doc('a', 'post', { n: 0 }), perspective: 'published' },
    ])
    const rev = revFrom(created)
    const [first, second] = await Promise.all([
      one.write([{ op: 'replace', doc: doc('a', 'post', { n: 1 }), perspective: 'published', ifRev: rev }]),
      two.write([{ op: 'replace', doc: doc('a', 'post', { n: 2 }), perspective: 'published', ifRev: rev }]),
    ])
    expect([first.ok, second.ok].sort()).toEqual([false, true])
    const loser = first.ok ? second : first
    expect(loser.results[0]).toMatchObject({ ok: false, code: 'conflict' })
  })

  it('many writes at once all land', async () => {
    const root = await project()
    const store = open(root)
    const results = await Promise.all(
      Array.from({ length: 50 }, (_unused, at) =>
        store.write([{ op: 'create', doc: doc(`doc-${at}`), perspective: 'published' }]),
      ),
    )
    expect(results.every((result) => result.ok)).toBe(true)
    expect(await store.count()).toEqual({ published: 50, drafts: 0 })
  })

  it('takes over a lock left by a process that is gone', async () => {
    const root = await project()
    await put(
      root,
      '.vandra/store.lock',
      JSON.stringify({ pid: 2 ** 22 + 12345, host: (await import('node:os')).hostname() }),
    )
    const store = open(root)
    const result = await store.write([{ op: 'create', doc: doc('a'), perspective: 'published' }])
    expect(result.ok).toBe(true)
  })

  it('gives up with a clear error when the lock is held', async () => {
    const root = await project()
    const lock = await put(
      root,
      '.vandra/store.lock',
      JSON.stringify({ pid: process.pid, host: 'elsewhere' }),
    )
    const store = open(root, { lockTimeoutMs: 100 })
    const error = await store.write([{ op: 'create', doc: doc('a'), perspective: 'published' }]).then(
      () => undefined,
      (caught) => caught,
    )
    expect(error).toMatchObject({ code: 'conflict' })
    expect(error.message).toContain(lock)
    await rm(lock)
  })

  it('a failed write changes nothing on disk', async () => {
    const root = await project()
    const store = open(root)
    await store.write([{ op: 'create', doc: doc('a', 'post', { n: 1 }), perspective: 'published' }])
    const result = await store.write([
      { op: 'replace', doc: doc('a', 'post', { n: 2 }), perspective: 'published' },
      { op: 'create', doc: doc('b'), perspective: 'published' },
      { op: 'delete', id: 'missing', perspective: 'published' },
    ])
    expect(result.ok).toBe(false)
    expect(await readdir(path.join(root, 'content', 'post'))).toEqual(['a.json'])
    expect((await store.get(['a']))[0]?.n).toBe(1)
  })
})

describe('who last changed a document, kept beside the file', () => {
  it('reads back the stamps it was given, from another store on the same folders too', async () => {
    const root = await project()
    const store = open(root)
    await store.write([
      {
        op: 'create',
        doc: doc('a', 'post', { _updatedAt: '2026-12-02T10:00:00.000Z', _updatedBy: 'local:ada' }),
        perspective: 'published',
      },
    ])
    const text = await readFile(path.join(root, 'content', 'post', 'a.json'), 'utf8')
    expect(text).not.toContain('_updatedAt')
    expect(text).not.toContain('local:ada')
    for (const reader of [store, open(root, { watch: false })]) {
      const [read] = await reader.get(['a'])
      expect(read?._updatedAt).toBe('2026-12-02T10:00:00.000Z')
      expect(read?._updatedBy).toBe('local:ada')
    }
  })

  it('two branches that edit one document change different lines only', async () => {
    const root = await project()
    const store = open(root)
    await store.write([
      { op: 'create', doc: doc('a', 'post', { title: 'One', n: 1 }), perspective: 'published' },
    ])
    const before = await readFile(path.join(root, 'content', 'post', 'a.json'), 'utf8')
    await store.write([
      {
        op: 'replace',
        doc: doc('a', 'post', {
          title: 'Two',
          n: 1,
          _updatedAt: '2026-12-03T00:00:00.000Z',
          _updatedBy: 'local:ben',
        }),
        perspective: 'published',
      },
    ])
    const after = await readFile(path.join(root, 'content', 'post', 'a.json'), 'utf8')
    const changed = after.split('\n').filter((line, index) => line !== before.split('\n')[index])
    expect(changed).toEqual(['  "title": "Two"'])
  })

  it('a file changed outside the store gets its stamps from the file, not from an older write', async () => {
    const root = await project()
    const store = open(root, { watch: false })
    await store.write([
      { op: 'create', doc: doc('a', 'post', { _updatedBy: 'local:ada' }), perspective: 'published' },
    ])
    await put(root, 'content/post/a.json', { _id: 'a', _type: 'post', _createdAt: TIME, title: 'By hand' })
    const [read] = await store.get(['a'])
    expect(read?.title).toBe('By hand')
    expect(read?._updatedBy).toBe(FILE_ACTOR)
    expect(read?._updatedAt).not.toBe(TIME)
  })

  it('a write that changes only the stamps is recorded and reported', async () => {
    const root = await project()
    const store = open(root)
    const rev = revFrom(await store.write([{ op: 'create', doc: doc('a'), perspective: 'published' }]))
    const heard: string[][] = []
    store.watch!((ids) => heard.push(ids))
    const again = await store.write([
      { op: 'replace', doc: doc('a', 'post', { _updatedBy: 'local:cleo' }), perspective: 'published' },
    ])
    expect(revFrom(again)).toBe(rev)
    expect((await store.get(['a']))[0]?._updatedBy).toBe('local:cleo')
    expect(heard).toContainEqual(['a'])
  })

  it('still reads files that hold the stamps, as files written before they moved out do', async () => {
    const root = await project()
    await put(root, 'content/post/a.json', {
      _id: 'a',
      _type: 'post',
      _createdAt: TIME,
      _updatedAt: '2026-12-05T00:00:00.000Z',
      _updatedBy: 'github:1',
    })
    const store = open(root)
    const [read] = await store.get(['a'])
    expect(read?._updatedAt).toBe('2026-12-05T00:00:00.000Z')
    expect(read?._updatedBy).toBe('github:1')
  })

  it('upgrade() moves the stamps out of old files and points drafts at the new revision', async () => {
    const root = await project()
    const old = {
      _id: 'a',
      _type: 'post',
      _createdAt: TIME,
      _updatedAt: '2026-12-05T00:00:00.000Z',
      _updatedBy: 'github:1',
      title: 'Old',
    }
    await put(root, 'content/post/a.json', old)
    await put(root, 'content/post/b.json', { _id: 'b', _type: 'post', _createdAt: TIME, title: 'New' })
    const store = open(root, { watch: false })
    const [published] = await store.get(['a'])
    await put(root, '.vandra/drafts/post/a.json', { ...old, title: 'Draft', _baseRev: published!._rev })

    const dry = await store.upgrade({ dryRun: true })
    expect(dry.files.map((file) => path.relative(root, file))).toEqual([
      path.join('content', 'post', 'a.json'),
      path.join('.vandra', 'drafts', 'post', 'a.json'),
    ])
    expect(await readFile(path.join(root, 'content/post/a.json'), 'utf8')).toContain('_updatedAt')

    await store.upgrade()
    const text = await readFile(path.join(root, 'content/post/a.json'), 'utf8')
    expect(text).not.toContain('_updatedAt')
    const [after] = await store.get(['a'])
    expect(after?._updatedAt).toBe('2026-12-05T00:00:00.000Z')
    expect(after?._updatedBy).toBe('github:1')
    const [draft] = await store.get(['a'], { perspective: 'draft' })
    expect(draft?._baseRev).toBe(after?._rev)
    expect(draft?._updatedBy).toBe('github:1')
    expect((await store.upgrade()).files).toEqual([])

    // The rewritten copies are in the history, so the next write does not record them as outside edits.
    await store.write([
      { op: 'replace', doc: { ...after!, title: 'Edited' }, perspective: 'published', ifRev: after!._rev },
    ])
    const history = []
    for await (const entry of store.history!('a')) history.push(entry)
    expect(history.map((entry) => [entry.operation, entry.actor])).toEqual([
      ['store.replace', 'github:1'],
      ['store.upgrade', 'system:upgrade'],
      ['store.upgrade', 'system:upgrade'],
    ])
  })
})
