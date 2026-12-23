import { describe, expect, it } from 'vitest'
import type { DocumentEvent, PatchConflictDetails, StoredDocument } from '../../src/index.js'
import { ada, doc, failure, grace, hello, setup } from './helpers.js'

const asset = (id: string) =>
  doc(id, 'vandra.asset', { filename: 'a.jpg', mimeType: 'image/jpeg', size: 10, hash: 'sha256:aa' })

describe('documents.create', () => {
  it('creates a draft, with defaults, keys and stored datetimes', async () => {
    const { ed, store } = setup({ documents: [ada] })
    const made = await ed.call('documents.create', {
      type: 'post',
      id: 'first',
      document: {
        title: 'First',
        tags: ['a'],
        blocks: [{ _type: 'quote', text: 'Hi' }],
        author: { _ref: 'ada' },
      },
    })
    const stored = store.copies('first')
    expect(stored.published).toBeUndefined()
    expect(stored.draft).toMatchObject({
      _id: 'first',
      _type: 'post',
      _locale: 'en',
      _translationKey: 'first',
      _createdAt: '2026-06-01T12:00:00.000Z',
      _updatedAt: '2026-06-01T12:00:00.000Z',
      _updatedBy: 'test:editor',
      title: 'First',
    })
    expect(made.document._rev).toBe(stored.draft!._rev)
    // The default is written into the document, in the stored datetime form.
    expect(stored.draft!.publishedAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/)
    expect((stored.draft!.blocks as Array<{ _key: string }>)[0]!._key).toMatch(/^[a-z0-9]{8}$/)
  })

  it('accepts an incomplete draft and says what is missing', async () => {
    const { ed } = setup()
    const made = await ed.call('documents.create', { type: 'post', document: { title: 'Only a title' } })
    expect(made.document._id).toBe('gen1')
    expect(made.incomplete).toBe(true)
    expect(made.issues.map((issue) => [issue.path.join('.'), issue.rule]).sort()).toEqual([
      ['author', 'required'],
      ['slug', 'required'],
    ])
  })

  it('normalises datetimes given with an offset', async () => {
    const { ed } = setup()
    const made = await ed.call('documents.create', {
      type: 'post',
      document: { publishedAt: '2026-12-01T10:00:00+01:00' },
    })
    expect(made.document.publishedAt).toBe('2026-12-01T09:00:00.000Z')
  })

  it('rejects structural problems even in a draft', async () => {
    const { ed } = setup()
    const unknown = await failure(ed.call('documents.create', { type: 'post', document: { nope: 1 } }))
    expect(unknown).toMatchObject({ code: 'validation', path: ['nope'] })
    const missing = await failure(
      ed.call('documents.create', { type: 'post', document: { author: { _ref: 'nobody' } } }),
    )
    expect(missing.details).toMatchObject({ issues: [{ rule: 'reference_missing', path: ['author'] }] })
    const system = await failure(ed.call('documents.create', { type: 'post', document: { _rev: 'x' } }))
    expect(system.code).toBe('validation')
    expect((await failure(ed.call('documents.create', { type: 'nope' }))).code).toBe('validation')
    expect((await failure(ed.call('documents.create', { type: 'post', id: 'Not Valid' }))).path).toEqual([
      'id',
    ])
    expect((await failure(ed.call('documents.create', { type: 'vandra.asset' }))).message).toMatch(
      /uploading/,
    )
  })

  it('keeps ids unique across types and copies', async () => {
    const { ed } = setup({ documents: [ada] })
    await ed.call('documents.create', { type: 'person', id: 'bob', document: { name: 'Bob' } })
    expect((await failure(ed.call('documents.create', { type: 'person', id: 'bob' }))).code).toBe(
      'already_exists',
    )
    const other = await failure(ed.call('documents.create', { type: 'organisation', id: 'ada' }))
    expect(other).toMatchObject({ code: 'already_exists' })
    expect(other.message).toMatch(/unique across all types/)
  })

  it('does not write on a dry run', async () => {
    const { ed, store } = setup()
    const made = await ed.call('documents.create', {
      type: 'person',
      document: { name: 'Bob' },
      dryRun: true,
    })
    expect(made.document.name).toBe('Bob')
    expect(store.writes).toBe(0)
  })

  it('on a store without drafts, creates published and needs complete validation', async () => {
    const { ed, store } = setup({ capabilities: { drafts: false } })
    const error = await failure(ed.call('documents.create', { type: 'person', id: 'bob' }))
    expect(error.details).toMatchObject({ issues: [{ rule: 'required', path: ['name'] }] })
    await ed.call('documents.create', { type: 'person', id: 'bob', document: { name: 'Bob' } })
    expect(store.copies('bob').published).toMatchObject({ name: 'Bob' })
  })
})

describe('singletons', () => {
  it('gives a singleton its fixed id and refuses a second one', async () => {
    const { ed } = setup()
    const made = await ed.call('documents.create', { type: 'settings', document: { siteName: 'Site' } })
    expect(made.document._id).toBe('settings')
    expect((await failure(ed.call('documents.create', { type: 'settings' }))).code).toBe('already_exists')
    expect((await failure(ed.call('documents.create', { type: 'settings', id: 'other' }))).path).toEqual([
      'id',
    ])
  })

  it('cannot be deleted, but can be unpublished', async () => {
    const { ed } = setup({ documents: [doc('settings', 'settings', { siteName: 'Site' })] })
    expect(await failure(ed.call('documents.delete', { id: 'settings' }))).toMatchObject({
      code: 'validation',
      details: { rule: 'singleton' },
    })
    expect(await ed.call('documents.unpublish', { id: 'settings' })).toMatchObject({ unpublished: true })
  })

  it('keeps one document per locale for a localised singleton', async () => {
    const { ed, store } = setup()
    const en = await ed.call('documents.create', { type: 'homepage', document: { heading: 'Welcome' } })
    expect(en.document).toMatchObject({ _id: 'homepage-en', _locale: 'en', _translationKey: 'homepage' })
    const de = await ed.call('documents.create', {
      type: 'homepage',
      locale: 'de',
      document: { heading: 'Willkommen' },
    })
    expect(de.document).toMatchObject({ _id: 'homepage-de', _locale: 'de', _translationKey: 'homepage' })
    expect((await failure(ed.call('documents.create', { type: 'homepage', locale: 'de' }))).code).toBe(
      'already_exists',
    )
    expect((await failure(ed.call('documents.create', { type: 'homepage', locale: 'xx' }))).path).toEqual([
      'locale',
    ])

    // Each language is published on its own schedule.
    await ed.call('documents.publish', { documents: [{ id: 'homepage-de' }] })
    expect(store.copies('homepage-de').published).toBeDefined()
    expect(store.copies('homepage-en').published).toBeUndefined()

    const fr = await ed.call('documents.createTranslation', { id: 'homepage-de', locale: 'fr' })
    expect(fr.document).toMatchObject({ _id: 'homepage-fr', _locale: 'fr', heading: 'Willkommen' })
    const found = await ed.call('documents.query', {
      from: 'homepage',
      locale: { code: 'fr' },
      perspective: 'draft',
      select: { _id: true },
    })
    expect(found.items).toEqual([{ _id: 'homepage-fr', _status: 'draft' }])
  })

  it('reserves singleton ids for the singleton', async () => {
    const { ed } = setup()
    for (const id of ['settings', 'homepage-de']) {
      const error = await failure(
        ed.call('documents.create', { type: 'person', id, document: { name: 'X' } }),
      )
      expect(error.message).toMatch(/reserved for the singleton/)
    }
  })

  it('takes no locale for a type that is not localised per document', async () => {
    const { ed } = setup()
    expect((await failure(ed.call('documents.create', { type: 'settings', locale: 'de' }))).path).toEqual([
      'locale',
    ])
  })
})

describe('documents.createTranslation', () => {
  it('starts a linked draft named after the source', async () => {
    const { ed, store } = setup({ documents: [ada, hello] })
    const de = await ed.call('documents.createTranslation', {
      id: 'hello',
      locale: 'de',
      document: { title: 'Hallo, Welt' },
    })
    expect(de.document).toMatchObject({
      _id: 'hello-de',
      _locale: 'de',
      _translationKey: 'hello',
      title: 'Hallo, Welt',
      slug: 'hello',
      author: { _ref: 'ada' },
    })
    expect(store.copies('hello-de').draft).toBeDefined()
    // A translation of the translation is still named after the first version.
    const fr = await ed.call('documents.createTranslation', { id: 'hello-de', locale: 'fr' })
    expect(fr.document._id).toBe('hello-fr')
    expect((await failure(ed.call('documents.createTranslation', { id: 'hello', locale: 'de' }))).code).toBe(
      'already_exists',
    )
  })

  it('falls back to a generated id when the name is taken', async () => {
    const { ed } = setup({ documents: [ada, hello, doc('hello-de', 'person', { name: 'Taken' })] })
    const de = await ed.call('documents.createTranslation', { id: 'hello', locale: 'de' })
    expect(de.document._id).toBe('gen1')
  })

  it('is refused for a type with field-level localisation', async () => {
    const { ed } = setup({ documents: [ada] })
    expect((await failure(ed.call('documents.createTranslation', { id: 'ada', locale: 'de' }))).code).toBe(
      'validation',
    )
  })
})

describe('documents.patch', () => {
  it('starts a draft from the published copy and records its revision', async () => {
    const { ed, store } = setup({ documents: [ada, hello] })
    const result = await ed.call('documents.patch', {
      id: 'hello',
      ifRev: 'rev-hello',
      patch: [{ set: { path: ['title'], value: 'Hello again', expect: 'Hello, world' } }],
    })
    expect(result).toMatchObject({ changed: true, merged: false, incomplete: false })
    const { draft, published } = store.copies('hello')
    expect(published!.title).toBe('Hello, world')
    expect(draft).toMatchObject({
      title: 'Hello again',
      _baseRev: 'rev-hello',
      _updatedBy: 'test:editor',
      _createdAt: '2026-01-01T00:00:00.000Z',
    })
    expect(result.document._rev).toBe(draft!._rev)
  })

  it('changes the existing draft and keeps its base revision', async () => {
    const { ed, store } = setup({ documents: [ada, hello] })
    await ed.call('documents.patch', { id: 'hello', patch: [{ set: { path: ['title'], value: 'One' } }] })
    await ed.call('documents.patch', { id: 'hello', patch: [{ set: { path: ['rating'], value: 4 } }] })
    expect(store.copies('hello').draft).toMatchObject({ title: 'One', rating: 4, _baseRev: 'rev-hello' })
  })

  it('merges edits to different fields and reports overlapping ones', async () => {
    const { ed } = setup({ documents: [ada, hello] })
    await ed.call('documents.patch', {
      id: 'hello',
      ifRev: 'rev-hello',
      patch: [{ set: { path: ['title'], value: 'Theirs', expect: 'Hello, world' } }],
    })
    // A second editor who still holds the old revision.
    const merged = await ed.call('documents.patch', {
      id: 'hello',
      ifRev: 'rev-hello',
      patch: [{ set: { path: ['rating'], value: 5, expect: null } }],
    })
    expect(merged).toMatchObject({ merged: true })
    expect(merged.document).toMatchObject({ title: 'Theirs', rating: 5 })

    const conflict = await failure(
      ed.call('documents.patch', {
        id: 'hello',
        ifRev: 'rev-hello',
        patch: [{ set: { path: ['title'], value: 'Mine', expect: 'Hello, world' } }],
      }),
    )
    expect(conflict.code).toBe('conflict')
    const details = conflict.details as PatchConflictDetails
    expect(details.paths).toEqual([['title']])
    expect(details.current.title).toBe('Theirs')
  })

  it('validates the result structurally and writes nothing when it fails', async () => {
    const { ed, store } = setup({ documents: [ada, hello] })
    const error = await failure(
      ed.call('documents.patch', { id: 'hello', patch: [{ set: { path: ['rating'], value: 'five' } }] }),
    )
    expect(error).toMatchObject({ code: 'validation', path: ['rating'] })
    expect(store.copies('hello').draft).toBeUndefined()
    // Clearing a required field is fine in a draft, and is reported.
    const cleared = await ed.call('documents.patch', { id: 'hello', patch: [{ unset: { path: ['title'] } }] })
    expect(cleared.incomplete).toBe(true)
    expect(cleared.issues).toMatchObject([{ path: ['title'], rule: 'required' }])
  })

  it('writes nothing for a patch that changes nothing, or on a dry run', async () => {
    const { ed, store } = setup({ documents: [ada, hello] })
    const same = await ed.call('documents.patch', {
      id: 'hello',
      patch: [{ set: { path: ['title'], value: 'Hello, world' } }],
    })
    expect(same.changed).toBe(false)
    const dry = await ed.call('documents.patch', {
      id: 'hello',
      patch: [{ set: { path: ['title'], value: 'New' } }],
      dryRun: true,
    })
    expect(dry.document.title).toBe('New')
    expect(store.writes).toBe(0)
    expect((await failure(ed.call('documents.patch', { id: 'nope', patch: [] }))).code).toBe('not_found')
  })

  it('applies again when another write lands between its read and its write', async () => {
    const { core, store, ed } = setup({ documents: [ada, hello] })
    await ed.call('documents.patch', { id: 'hello', patch: [{ set: { path: ['rating'], value: 1 } }] })
    const write = store.write.bind(store)
    let raced = false
    store.write = async (mutations, opts) => {
      if (!raced) {
        raced = true
        const draft = store.copies('hello').draft!
        await write([{ op: 'replace', doc: { ...draft, featured: true }, perspective: 'draft' }])
      }
      return write(mutations, opts)
    }
    const result = await ed.call('documents.patch', {
      id: 'hello',
      patch: [{ set: { path: ['title'], value: 'Raced' } }],
    })
    expect(result.document).toMatchObject({ title: 'Raced', featured: true })
    await core.close()
  })

  it('on a store without drafts, writes live after complete validation', async () => {
    const { ed, store } = setup({ documents: [ada, hello], capabilities: { drafts: false } })
    const error = await failure(
      ed.call('documents.patch', { id: 'hello', patch: [{ unset: { path: ['title'] } }] }),
    )
    expect(error.details).toMatchObject({ issues: [{ rule: 'required' }] })
    await ed.call('documents.patch', { id: 'hello', patch: [{ set: { path: ['title'], value: 'Live' } }] })
    expect(store.copies('hello').published!.title).toBe('Live')
  })
})

describe('documents.patchMany', () => {
  const patches = [
    { id: 'ada', patch: [{ set: { path: ['name'], value: 'Ada L.' } }] },
    { id: 'grace', patch: [{ set: { path: ['name'], value: 7 } }] },
  ]

  it('is all or nothing on a store with transactions', async () => {
    const { ed, store } = setup({ documents: [ada, grace] })
    const error = await failure(ed.call('documents.patchMany', { patches }))
    expect(error).toMatchObject({ code: 'validation', details: { id: 'grace' } })
    expect(store.writes).toBe(0)
    const done = await ed.call('documents.patchMany', {
      patches: [patches[0]!, { id: 'grace', patch: [{ set: { path: ['name'], value: 'Grace H.' } }] }],
    })
    expect(done.atomic).toBe(true)
    expect(done.results.map((entry) => entry.ok)).toEqual([true, true])
    expect(store.writes).toBe(1)
    expect(store.copies('grace').draft!.name).toBe('Grace H.')
  })

  it('reports per document on a store without transactions', async () => {
    const { ed, store } = setup({ documents: [ada, grace], capabilities: { transactions: false } })
    const done = await ed.call('documents.patchMany', { patches })
    expect(done.atomic).toBe(false)
    expect(done.results).toMatchObject([
      { id: 'ada', ok: true, changed: true },
      { id: 'grace', ok: false, error: { code: 'validation' } },
    ])
    expect(store.copies('ada').draft!.name).toBe('Ada L.')
  })

  it('refuses the same document twice', async () => {
    const { ed } = setup({ documents: [ada] })
    expect(
      (await failure(ed.call('documents.patchMany', { patches: [patches[0]!, patches[0]!] }))).code,
    ).toBe('validation')
  })
})

describe('documents.validate', () => {
  it('checks a new document or a patch without writing', async () => {
    const { ed, store } = setup({ documents: [ada, hello] })
    expect(
      await ed.call('documents.validate', { document: { type: 'post', document: { title: 'T' } } }),
    ).toMatchObject({
      ok: true,
      publishable: false,
    })
    const bad = await ed.call('documents.validate', {
      patch: { id: 'hello', patch: [{ set: { path: ['rating'], value: 'x' } }] },
    })
    expect(bad).toMatchObject({
      ok: false,
      publishable: false,
      issues: [{ path: ['rating'], level: 'structural' }],
    })
    expect(store.writes).toBe(0)
    expect((await failure(ed.call('documents.validate', {}))).code).toBe('validation')
  })
})

describe('documents.publish', () => {
  it('replaces the published copy with the draft and removes the draft', async () => {
    const { ed, store } = setup({ documents: [ada, hello] })
    await ed.call('documents.patch', { id: 'hello', patch: [{ set: { path: ['title'], value: 'Second' } }] })
    const result = await ed.call('documents.publish', { documents: [{ id: 'hello' }] })
    const { draft, published } = store.copies('hello')
    expect(draft).toBeUndefined()
    expect(published).toMatchObject({ title: 'Second', _updatedBy: 'test:editor' })
    expect(published).not.toHaveProperty('_baseRev')
    expect(result.published).toEqual([{ id: 'hello', rev: published!._rev }])
    // Publishing again is harmless.
    expect(await ed.call('documents.publish', { documents: [{ id: 'hello' }] })).toEqual(result)
  })

  it('needs complete validation and lists every issue', async () => {
    const { ed, store } = setup()
    await ed.call('documents.create', { type: 'post', id: 'p', document: { title: 'T' } })
    const error = await failure(ed.call('documents.publish', { documents: [{ id: 'p' }] }))
    expect(error.code).toBe('validation')
    const issues = (error.details as { issues: Array<{ id: string; rule: string }> }).issues
    expect(issues.map((issue) => [issue.id, issue.rule])).toEqual([
      ['p', 'required'],
      ['p', 'required'],
    ])
    expect(store.copies('p').published).toBeUndefined()
  })

  it('publishes documents that reference each other together, and says what to add', async () => {
    const { ed, store } = setup()
    await ed.call('documents.create', { type: 'person', id: 'bob', document: { name: 'Bob' } })
    await ed.call('documents.create', {
      type: 'organisation',
      id: 'acme',
      document: { legalName: 'Acme', founder: { _ref: 'bob' } },
    })
    await ed.call('documents.patch', {
      id: 'bob',
      patch: [{ set: { path: ['employer'], value: { _ref: 'acme' } } }],
    })

    const alone = await failure(ed.call('documents.publish', { documents: [{ id: 'bob' }] }))
    expect(alone.details).toMatchObject({
      publishWith: ['acme'],
      issues: [{ id: 'bob', rule: 'reference_unpublished', path: ['employer'] }],
    })
    expect(store.copies('bob').published).toBeUndefined()

    const both = await ed.call('documents.publish', { documents: [{ id: 'bob' }, { id: 'acme' }] })
    expect(both.published.map((entry) => entry.id)).toEqual(['bob', 'acme'])
    expect(store.copies('acme').published).toBeDefined()
    expect(store.writes).toBe(4)
  })

  it('applies uniqueness across the documents published together', async () => {
    const { ed } = setup({ documents: [ada] })
    for (const id of ['one', 'two'])
      await ed.call('documents.create', {
        type: 'post',
        id,
        document: { title: id, slug: 'same', author: { _ref: 'ada' } },
      })
    const error = await failure(ed.call('documents.publish', { documents: [{ id: 'one' }, { id: 'two' }] }))
    expect(error.details).toMatchObject({ issues: [{ rule: 'unique', path: ['slug'] }, { rule: 'unique' }] })
    await ed.call('documents.publish', { documents: [{ id: 'one' }] })
    expect(
      (await failure(ed.call('documents.publish', { documents: [{ id: 'two' }] }))).details,
    ).toMatchObject({
      issues: [{ id: 'two', rule: 'unique' }],
    })
  })

  it('is a conflict when the published copy changed under the draft, until forced', async () => {
    const { ed, store } = setup({ documents: [ada, hello] })
    await ed.call('documents.patch', { id: 'hello', patch: [{ set: { path: ['title'], value: 'Mine' } }] })
    // A colleague's change arrives, for example through git pull.
    await store.write([{ op: 'replace', doc: { ...hello, title: 'Theirs' }, perspective: 'published' }])
    const error = await failure(ed.call('documents.publish', { documents: [{ id: 'hello' }] }))
    expect(error).toMatchObject({
      code: 'conflict',
      details: { reason: 'base_changed', draft: { title: 'Mine' }, published: { title: 'Theirs' } },
    })
    await ed.call('documents.publish', { documents: [{ id: 'hello' }], force: true })
    expect(store.copies('hello').published!.title).toBe('Mine')
  })

  it('checks ifRev against the draft', async () => {
    const { ed } = setup({ documents: [ada, hello] })
    await ed.call('documents.patch', { id: 'hello', patch: [{ set: { path: ['title'], value: 'Mine' } }] })
    expect(
      (await failure(ed.call('documents.publish', { documents: [{ id: 'hello', ifRev: 'old' }] }))).code,
    ).toBe('conflict')
  })

  it('publishes an unpublished asset with the first document that uses it', async () => {
    const { ed, store } = setup({ drafts: [asset('img1')] })
    await ed.call('documents.create', {
      type: 'person',
      id: 'bob',
      document: { name: 'Bob', photo: { _ref: 'img1', alt: 'Bob' } },
    })
    const result = await ed.call('documents.publish', { documents: [{ id: 'bob' }] })
    expect(result.published.map((entry) => entry.id).sort()).toEqual(['bob', 'img1'])
    expect(store.copies('img1')).toMatchObject({ draft: undefined, published: { filename: 'a.jpg' } })
  })

  it('writes nothing when one of several fails, or on a dry run', async () => {
    const { ed, store } = setup({ documents: [ada] })
    await ed.call('documents.create', { type: 'person', id: 'bob', document: { name: 'Bob' } })
    await ed.call('documents.create', { type: 'person', id: 'eve' })
    const before = store.writes
    await failure(ed.call('documents.publish', { documents: [{ id: 'bob' }, { id: 'eve' }] }))
    await ed.call('documents.publish', { documents: [{ id: 'bob' }], dryRun: true })
    expect(store.writes).toBe(before)
    expect(store.copies('bob').published).toBeUndefined()
  })
})

describe('unpublish, discard and delete', () => {
  it('unpublishing keeps the content as a draft', async () => {
    const { ed, store } = setup({ documents: [ada] })
    const result = await ed.call('documents.unpublish', { id: 'ada' })
    expect(result).toMatchObject({ id: 'ada', unpublished: true })
    expect(store.copies('ada')).toMatchObject({ published: undefined, draft: { name: 'Ada Lovelace' } })
    expect(result.rev).toBe(store.copies('ada').draft!._rev)
    expect(await ed.call('documents.unpublish', { id: 'ada' })).toMatchObject({ unpublished: false })
  })

  it('unpublishing leaves an existing draft untouched', async () => {
    const { ed, store } = setup({ documents: [ada] })
    await ed.call('documents.patch', { id: 'ada', patch: [{ set: { path: ['name'], value: 'Ada' } }] })
    const draft = store.copies('ada').draft
    await ed.call('documents.unpublish', { id: 'ada' })
    expect(store.copies('ada')).toEqual({ published: undefined, draft })
    // With no published copy left, the draft publishes without a base conflict.
    await ed.call('documents.publish', { documents: [{ id: 'ada' }] })
    expect(store.copies('ada').published!.name).toBe('Ada')
  })

  it('refuses to unpublish or delete what published documents reference', async () => {
    const { ed, store } = setup({ documents: [ada, hello] })
    for (const name of ['documents.unpublish', 'documents.delete'] as const) {
      const error = await failure(ed.call(name, { id: 'ada' }))
      expect(error).toMatchObject({
        code: 'conflict',
        details: {
          reason: 'referenced',
          referrers: [{ id: 'hello', type: 'post', perspective: 'published' }],
        },
      })
    }
    await ed.call('documents.delete', { id: 'ada', force: true })
    expect(store.copies('ada')).toEqual({ draft: undefined, published: undefined })
  })

  it('says what an unpublish, a discard or a delete would do without doing it', async () => {
    const { ed, store } = setup({ documents: [ada, hello], drafts: [{ ...hello, title: 'Changed' }] })
    const before = JSON.stringify([store.copies('ada'), store.copies('hello')])
    // What stands in the way of the real call stands in the way of the dry run, with the same detail.
    for (const name of ['documents.unpublish', 'documents.delete'] as const)
      expect(await failure(ed.call(name, { id: 'ada', dryRun: true }))).toMatchObject({
        code: 'conflict',
        details: { referrers: expect.arrayContaining([expect.objectContaining({ id: 'hello' })]) },
      })
    expect(await ed.call('documents.unpublish', { id: 'hello', dryRun: true })).toMatchObject({
      unpublished: true,
    })
    expect(await ed.call('documents.discardDraft', { id: 'hello', dryRun: true })).toEqual({
      id: 'hello',
      discarded: true,
    })
    expect(await ed.call('documents.discardDraft', { id: 'ada', dryRun: true })).toEqual({
      id: 'ada',
      discarded: false,
    })
    expect(await ed.call('documents.delete', { id: 'hello', dryRun: true })).toEqual({
      id: 'hello',
      deleted: true,
    })
    expect(await ed.call('documents.delete', { id: 'ada', force: true, dryRun: true })).toEqual({
      id: 'ada',
      deleted: true,
    })
    expect(JSON.stringify([store.copies('ada'), store.copies('hello')])).toBe(before)
  })

  it('tracks references per copy', async () => {
    const { ed } = setup({ documents: [ada, grace, hello] })
    // The draft stops referencing ada. The published copy still does.
    await ed.call('documents.patch', {
      id: 'hello',
      patch: [{ set: { path: ['author'], value: { _ref: 'grace' } } }],
    })
    expect((await failure(ed.call('documents.delete', { id: 'ada' }))).code).toBe('conflict')
    // grace is referenced by a draft only: she can be unpublished, but not deleted.
    expect(await ed.call('documents.unpublish', { id: 'grace' })).toMatchObject({ unpublished: true })
    const error = await failure(ed.call('documents.delete', { id: 'grace' }))
    expect(error.details).toMatchObject({ referrers: [{ id: 'hello', perspective: 'draft' }] })
  })

  it('exempts weak references and finds references inside blocks and rich text', async () => {
    const page = doc('home', 'page', {
      title: { en: 'Home' },
      slug: 'home',
      featuredPost: { _ref: 'hello' },
      blocks: [{ _key: 'b1', _type: 'teamList', members: [{ _key: 'm1', _ref: 'grace' }] }],
    })
    const linked = doc('linked', 'post', {
      ...hello,
      _id: 'linked',
      _translationKey: 'linked',
      slug: 'linked',
      body: [
        {
          _type: 'block',
          _key: 'k1',
          style: 'normal',
          children: [{ _type: 'span', _key: 's1', text: 'see', marks: ['m1'] }],
          markDefs: [{ _type: 'internalLink', _key: 'm1', target: { _ref: 'home' } }],
        },
      ],
    })
    const fan = doc('fan', 'person', { name: 'Fan', favouritePost: { _ref: 'linked' } })
    const { ed } = setup({ documents: [ada, grace, hello, page, linked, fan] })
    expect((await failure(ed.call('documents.delete', { id: 'grace' }))).details).toMatchObject({
      referrers: [{ id: 'home' }],
    })
    expect((await failure(ed.call('documents.delete', { id: 'home' }))).details).toMatchObject({
      referrers: [{ id: 'linked' }],
    })
    // Only a weak reference points at "linked".
    expect(await ed.call('documents.delete', { id: 'linked' })).toEqual({ id: 'linked', deleted: true })
  })

  it("finds referrers through the engine's index when the store keeps it current", async () => {
    const { ed, store } = setup({ documents: [ada, grace, hello], capabilities: { version: true } })
    let listed = 0
    const list = store.list.bind(store)
    store.list = (...args) => {
      listed++
      return list(...args)
    }
    const error = await failure(ed.call('documents.delete', { id: 'ada' }))
    expect(error.details).toMatchObject({
      reason: 'referenced',
      referrers: [{ id: 'hello', type: 'post', perspective: 'published' }],
    })
    // The index was read once per copy. After that a check lists nothing.
    const afterFirst = listed
    await failure(ed.call('documents.delete', { id: 'ada' }))
    expect(listed).toBe(afterFirst)

    // The index follows writes: the draft moves to grace, the published copy still points at ada.
    await ed.call('documents.patch', {
      id: 'hello',
      patch: [{ set: { path: ['author'], value: { _ref: 'grace' } } }],
    })
    expect((await failure(ed.call('documents.delete', { id: 'grace' }))).details).toMatchObject({
      referrers: [{ id: 'hello', perspective: 'draft' }],
    })
    expect((await failure(ed.call('documents.delete', { id: 'ada' }))).details).toMatchObject({
      referrers: [{ id: 'hello', perspective: 'published' }],
    })
    await ed.call('documents.publish', { documents: [{ id: 'hello' }] })
    expect(await ed.call('documents.delete', { id: 'ada' })).toEqual({ id: 'ada', deleted: true })
  })

  it('discarding a draft leaves the published copy as it was', async () => {
    const { ed, store } = setup({ documents: [ada] })
    await ed.call('documents.patch', { id: 'ada', patch: [{ set: { path: ['name'], value: 'Changed' } }] })
    // Someone who expects another published copy than the one that would be left is refused.
    const kept = await failure(ed.call('documents.discardDraft', { id: 'ada', ifPublishedRev: 'seen' }))
    expect(kept).toMatchObject({
      code: 'conflict',
      details: { reason: 'published_changed', publishedRev: 'rev-ada' },
    })
    expect(await ed.call('documents.discardDraft', { id: 'ada' })).toEqual({ id: 'ada', discarded: true })
    expect(store.copies('ada')).toEqual({ draft: undefined, published: ada })
    expect(await ed.call('documents.discardDraft', { id: 'ada' })).toEqual({ id: 'ada', discarded: false })
  })

  it('discarding a never-published document checks what references it', async () => {
    const { ed, store } = setup()
    await ed.call('documents.create', { type: 'person', id: 'bob', document: { name: 'Bob' } })
    await ed.call('documents.create', {
      type: 'organisation',
      id: 'acme',
      document: { founder: { _ref: 'bob' } },
    })
    expect((await failure(ed.call('documents.discardDraft', { id: 'bob' }))).code).toBe('conflict')
    await ed.call('documents.discardDraft', { id: 'acme' })
    await ed.call('documents.discardDraft', { id: 'bob' })
    expect(store.copies('bob')).toEqual({ draft: undefined, published: undefined })
  })

  it('deletes both copies, checking ifRev against what the caller saw', async () => {
    const { ed, store } = setup({ documents: [ada] })
    const patched = await ed.call('documents.patch', {
      id: 'ada',
      patch: [{ set: { path: ['name'], value: 'A' } }],
    })
    expect((await failure(ed.call('documents.delete', { id: 'ada', ifRev: 'rev-ada' }))).code).toBe(
      'conflict',
    )
    await ed.call('documents.delete', { id: 'ada', ifRev: patched.document._rev })
    expect(store.copies('ada')).toEqual({ draft: undefined, published: undefined })
    expect((await failure(ed.call('documents.delete', { id: 'ada' }))).code).toBe('not_found')
  })
})

describe('history and restore', () => {
  it('lists writes and restores an old revision as a new draft', async () => {
    const { ed, store } = setup()
    const made = await ed.call('documents.create', { type: 'person', id: 'bob', document: { name: 'Bob' } })
    await ed.call('documents.publish', { documents: [{ id: 'bob' }] })
    await ed.call('documents.patch', { id: 'bob', patch: [{ set: { path: ['name'], value: 'Robert' } }] })
    const { entries } = await ed.call('documents.history', { id: 'bob' })
    expect(entries.map((entry) => entry.operation)).toEqual([
      'documents.patch',
      'documents.publish',
      'documents.publish',
      'documents.create',
    ])
    expect(entries[0]).toMatchObject({ actor: 'test:editor', patch: [{ set: { path: ['name'] } }] })
    expect(entries[0]).not.toHaveProperty('document')

    const restored = await ed.call('documents.restore', { id: 'bob', rev: made.document._rev })
    expect(restored.document).toMatchObject({ name: 'Bob', _baseRev: store.copies('bob').published!._rev })
    expect(store.copies('bob').draft!.name).toBe('Bob')
    expect((await failure(ed.call('documents.restore', { id: 'bob', rev: 'nope' }))).code).toBe('not_found')
  })

  it('brings back a deleted document as a draft', async () => {
    const { ed, store } = setup()
    const made = await ed.call('documents.create', { type: 'person', id: 'bob', document: { name: 'Bob' } })
    await ed.call('documents.delete', { id: 'bob' })
    await ed.call('documents.restore', { id: 'bob', rev: made.document._rev })
    expect(store.copies('bob').draft).toMatchObject({ name: 'Bob' })
  })
})

describe('hooks and events', () => {
  it('runs before hooks, which can change the input or reject', async () => {
    const { ed, store } = setup({
      config: {
        hooks: [
          {
            operations: ['documents.create'],
            before: ({ input }) => {
              const call = input as { type: string; document?: Record<string, unknown> }
              if (call.type === 'organisation') throw new Error('No organisations today.')
              return { ...call, document: { ...call.document, name: 'From the hook' } }
            },
          },
        ],
      },
    })
    await ed.call('documents.create', { type: 'person', id: 'bob' })
    expect(store.copies('bob').draft!.name).toBe('From the hook')
    await expect(ed.call('documents.create', { type: 'organisation' })).rejects.toThrow('No organisations')
  })

  it('checks what a before hook returns', async () => {
    const { ed } = setup({ config: { hooks: [{ before: () => ({ nonsense: true }) }] } })
    expect((await failure(ed.call('documents.get', { id: 'a' }))).code).toBe('validation')
  })

  it('emits one event per change to after hooks', async () => {
    const events: DocumentEvent[] = []
    const failed: unknown[] = []
    const { ed } = setup({
      documents: [ada],
      config: {
        hooks: [
          { after: (call) => void events.push(...call.events) },
          {
            operations: ['documents.delete'],
            after: () => {
              throw new Error('webhook down')
            },
          },
        ],
        onHookError: (error) => failed.push(error),
      },
    })
    await ed.call('documents.create', { type: 'person', id: 'bob', document: { name: 'Bob' } })
    await ed.call('documents.patch', { id: 'bob', patch: [{ set: { path: ['name'], value: 'Rob' } }] })
    await ed.call('documents.publish', { documents: [{ id: 'bob' }] })
    await ed.call('documents.unpublish', { id: 'bob' })
    // An after hook that fails does not undo or fail the write.
    expect(await ed.call('documents.delete', { id: 'bob' })).toEqual({ id: 'bob', deleted: true })
    await failure(ed.call('documents.delete', { id: 'nope' }))
    expect(events.map((event) => event.type)).toEqual([
      'document.created',
      'document.updated',
      'document.published',
      'document.unpublished',
      'document.deleted',
    ])
    expect(events[0]).toMatchObject({
      id: 'bob',
      documentType: 'person',
      actor: 'test:editor',
      operation: 'documents.create',
      time: '2026-06-01T12:00:00.000Z',
    })
    expect(failed).toHaveLength(1)
  })
})

describe('typed calls', () => {
  it('infers inputs and outputs from the operation definitions', async () => {
    const { ed } = setup({ documents: [ada] })
    const got = await ed.call('documents.get', { id: 'ada' })
    const document: StoredDocument | null = got.document
    expect(document?._id).toBe('ada')
    // @ts-expect-error the id is required
    await failure(ed.call('documents.get', {}))
    // @ts-expect-error not a perspective
    await failure(ed.call('documents.get', { id: 'ada', perspective: 'all' }))
  })
})

describe('naming the expected type', () => {
  it('passes when it matches and refuses a document of another type, writing nothing', async () => {
    const { ed, store } = setup({ documents: [ada, hello] })
    expect((await ed.call('documents.get', { id: 'hello', type: 'post' })).document).toMatchObject({
      _id: 'hello',
    })
    const wrong = await failure(ed.call('documents.get', { id: 'hello', type: 'person' }))
    expect(wrong).toMatchObject({
      code: 'validation',
      path: ['type'],
      details: { expected: 'person', actual: 'post' },
    })

    const step = { set: { path: ['title'], value: 'Changed' } }
    await ed.call('documents.patch', { id: 'hello', type: 'post', patch: [step] })
    expect((await failure(ed.call('documents.patch', { id: 'ada', type: 'post', patch: [step] }))).code).toBe(
      'validation',
    )
    expect(store.copies('ada').draft).toBeUndefined()

    // On a store with transactions the whole batch is refused.
    const many = await failure(
      ed.call('documents.patchMany', {
        patches: [
          { id: 'hello', type: 'post', patch: [{ set: { path: ['title'], value: 'Again' } }] },
          { id: 'ada', type: 'post', patch: [step] },
        ],
      }),
    )
    expect(many).toMatchObject({ code: 'validation', details: { id: 'ada' } })
    expect(store.copies('hello').draft!.title).toBe('Changed')
  })

  it('applies to createTranslation', async () => {
    const { ed } = setup({ documents: [ada, hello] })
    const wrong = await failure(
      ed.call('documents.createTranslation', { id: 'hello', type: 'person', locale: 'de' }),
    )
    expect(wrong).toMatchObject({ code: 'validation', path: ['type'] })
  })
})
