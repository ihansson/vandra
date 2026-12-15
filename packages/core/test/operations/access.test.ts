import { describe, expect, it } from 'vitest'
import {
  type AccessPolicy,
  type Actor,
  ANONYMOUS_ACTOR,
  combineAccess,
  createQueryApi,
  defaultAccess,
  READ_DRAFTS,
  type WriteTarget,
} from '../../src/index.js'
import type { schema } from '../fixtures/schema.js'
import { bytes, sha256, testAssets } from './assets-store.js'
import { ada, doc, draftToken, editor, failure, grace, hello, readToken, setup } from './helpers.js'

/** Logged in, on a private site: may read published content and nothing else. */
const viewer: Actor = { id: 'test:viewer', kind: 'person', claims: { role: 'viewer' } }
const contractor: Actor = { id: 'ada', kind: 'person', claims: { role: 'contractor' } }

/** The policy of spec section 08, with the role checks spelled out. */
const roles: AccessPolicy = {
  permits(actor, permission) {
    if (actor.claims.role === 'viewer') return permission === 'documents.read'
    if (actor.id === ANONYMOUS_ACTOR.id) return permission === 'documents.read'
    return true
  },
  read(actor, type, { perspective }) {
    if (perspective === 'draft' && actor.claims.role === 'viewer') return false
    if (type === 'organisation') return actor.claims.role === 'admin'
    if (actor.claims.role === 'contractor' && type === 'post') return { author: actor.id }
    return true
  },
  write(actor, operation) {
    if (operation === 'documents.publish') return actor.claims.role !== 'contractor'
    return true
  },
}

const secret = doc('secret', 'post', {
  _locale: 'en',
  _translationKey: 'secret',
  title: 'Unannounced',
  slug: 'secret',
  author: { _ref: 'grace' },
})
const helloDraft = { ...hello, _rev: 'draft-hello', _baseRev: 'rev-hello', title: 'Hello, draft' }

describe('the default policy', () => {
  const { permits, read, write } = combineAccess([])
  const target: WriteTarget = { id: 'a', type: 'post', stored: null, proposed: null }

  it('lets anyone read published content and nothing more', () => {
    expect(permits(ANONYMOUS_ACTOR, 'documents.read')).toBe(true)
    for (const permission of [
      READ_DRAFTS,
      'documents.patch',
      'documents.publish',
      'schema.read',
      'seo.audit',
    ])
      expect(permits(ANONYMOUS_ACTOR, permission)).toBe(false)
  })

  it('lets an authenticated person do everything', () => {
    for (const permission of [READ_DRAFTS, 'documents.delete', 'seo.audit'])
      expect(permits(editor, permission)).toBe(true)
  })

  it('scopes tokens by action', () => {
    expect(permits(readToken, 'documents.read')).toBe(true)
    expect(permits(readToken, READ_DRAFTS)).toBe(false)
    expect(permits(draftToken, READ_DRAFTS)).toBe(true)
    expect(permits(draftToken, 'documents.patch')).toBe(true)
    for (const permission of ['documents.publish', 'documents.unpublish', 'documents.delete'])
      expect(permits(draftToken, permission)).toBe(false)
    const writeToken: Actor = { id: 't', kind: 'agent', claims: { scope: 'write' } }
    expect(permits(writeToken, 'documents.delete')).toBe(true)
    expect(permits({ id: 't', kind: 'agent', claims: { scope: 'unknown' } }, 'documents.read')).toBe(false)
  })

  it('scopes tokens by type', () => {
    const posts: Actor = { id: 't', kind: 'agent', claims: { scope: 'write', types: ['post'] } }
    expect(read(posts, 'post', { perspective: 'published' })).toBe(true)
    expect(read(posts, 'person', { perspective: 'published' })).toBe(false)
    expect(write(posts, 'documents.patch', target)).toBe(true)
    expect(write(posts, 'documents.patch', { ...target, type: 'person' })).toBe(false)
  })

  it('keeps a token to its types whatever policies are configured', () => {
    const posts: Actor = { id: 't', kind: 'agent', claims: { scope: 'write', types: ['post'] } }
    // An access plugin that grants everything and knows nothing of tokens.
    const open = combineAccess([{ permits: () => true, read: () => true, write: () => true }])
    expect(open.read(posts, 'post', { perspective: 'published' })).toBe(true)
    expect(open.read(posts, 'person', { perspective: 'published' })).toBe(false)
    expect(open.write(posts, 'documents.patch', target)).toBe(true)
    expect(open.write(posts, 'documents.patch', { ...target, type: 'person' })).toBe(false)
    expect(open.read(editor, 'person', { perspective: 'published' })).toBe(true)
    const filtering = combineAccess([{ read: () => ({ status: 'done' }) }])
    expect(filtering.read(posts, 'post', { perspective: 'draft' })).toEqual({ status: 'done' })
    expect(filtering.read(posts, 'person', { perspective: 'draft' })).toBe(false)
  })

  it('still decides permissions when a configured policy does not', () => {
    const combined = combineAccess([{ read: () => true }])
    expect(combined.permits(ANONYMOUS_ACTOR, READ_DRAFTS)).toBe(false)
    expect(combined.permits(editor, READ_DRAFTS)).toBe(true)
  })

  it('combines policies by intersection', () => {
    const combined = combineAccess([
      defaultAccess(),
      { read: (_actor, type) => (type === 'post' ? { status: 'done' } : true), write: () => false },
      { read: (_actor, type) => (type === 'post' ? { featured: true } : type !== 'person') },
    ])
    expect(combined.read(editor, 'post', { perspective: 'published' })).toEqual({
      $and: [{ status: 'done' }, { featured: true }],
    })
    expect(combined.read(editor, 'person', { perspective: 'published' })).toBe(false)
    expect(combined.read(editor, 'page', { perspective: 'published' })).toBe(true)
    expect(combined.write(editor, 'documents.patch', target)).toBe(false)
  })
})

describe('reading drafts', () => {
  const seeded = () => setup({ documents: [ada, grace, hello], drafts: [helloDraft, secret], access: roles })

  it('needs its own permission: being logged in is not enough', async () => {
    const { as } = seeded()
    const published = await as(viewer).call('documents.query', { from: 'post', select: { title: true } })
    expect(published.items).toEqual([{ title: 'Hello, world' }])
    for (const actor of [viewer, ANONYMOUS_ACTOR]) {
      const error = await failure(as(actor).call('documents.query', { from: 'post', perspective: 'draft' }))
      expect(error).toMatchObject({ details: { permission: READ_DRAFTS } })
      expect(error.code).toBe(actor === viewer ? 'forbidden' : 'unauthenticated')
      expect(
        (await failure(as(actor).call('documents.get', { id: 'hello', perspective: 'draft' }))).code,
      ).toBe(error.code)
    }
    expect((await as(viewer).call('documents.get', { id: 'hello' })).document?.title).toBe('Hello, world')
    expect((await as(viewer).call('documents.get', { id: 'secret' })).document).toBeNull()
  })

  it('is refused under the default policy for anonymous callers and read tokens', async () => {
    const { core, as } = setup({ documents: [ada, hello], drafts: [helloDraft] })
    expect((await failure(core.call('documents.get', { id: 'hello', perspective: 'draft' }))).code).toBe(
      'unauthenticated',
    )
    expect(
      (await failure(as(readToken).call('documents.query', { from: 'post', perspective: 'draft' }))).code,
    ).toBe('forbidden')
    const draft = await as(draftToken).call('documents.get', { id: 'hello', perspective: 'draft' })
    expect(draft.document).toMatchObject({ title: 'Hello, draft', _status: 'draft' })
  })

  it('gives a reader without the permission no draft through any operation', async () => {
    // Grant the viewer every permission except reading drafts, which is the
    // worst case: only the draft permission stands between them and a draft.
    const generous: AccessPolicy = {
      permits: (actor, permission) => (actor.id === viewer.id ? permission !== READ_DRAFTS : true),
    }
    const image = bytes('unannounced image')
    const draftAsset = doc('draft-image', 'vandra.asset', {
      filename: 'a.png',
      mimeType: 'image/png',
      size: image.byteLength,
      hash: await sha256(image),
      alt: 'Unannounced',
    })
    const { core, as, store } = setup({
      documents: [ada, grace, hello],
      drafts: [helloDraft, secret, draftAsset],
      access: generous,
      config: { assets: testAssets() },
    })
    const draftOnly = ['Hello, draft', 'Unannounced', 'draft-hello']
    const inputs: Record<string, unknown[]> = {
      'schema.get': [{}],
      'system.capabilities': [{}],
      'system.info': [{}],
      'system.check': [{}],
      'system.permissions': [{}, { id: 'secret' }, { id: 'hello' }],
      'documents.translations': [
        { id: 'hello' },
        { id: 'hello', perspective: 'published' },
        { id: 'secret' },
      ],
      'actors.resolve': [{ ids: ['seed'] }],
      'documents.query': [
        { from: 'post', perspective: 'draft' },
        { from: 'post' },
        {
          from: 'person',
          select: { name: true, post: { $referencedBy: { type: 'post', field: 'author' } } },
        },
      ],
      'documents.get': [{ id: 'hello', perspective: 'draft' }, { id: 'hello' }, { id: 'secret' }],
      'documents.create': [{ type: 'person', id: 'new', document: { name: 'New' } }],
      'documents.createTranslation': [{ id: 'hello', locale: 'de' }],
      'documents.patch': [
        { id: 'hello', patch: [{ set: { path: ['rating'], value: 1 } }] },
        // A conflict error would carry the current draft.
        { id: 'hello', ifRev: 'old', patch: [{ set: { path: ['title'], value: 'x', expect: 'y' } }] },
      ],
      'documents.patchMany': [
        { patches: [{ id: 'secret', patch: [{ set: { path: ['rating'], value: 1 } }] }] },
      ],
      'documents.validate': [
        {
          patch: {
            id: 'secret',
            ifRev: 'old',
            patch: [{ set: { path: ['title'], value: 'x', expect: 'y' } }],
          },
        },
        { document: { type: 'person', document: { name: 'N' } } },
      ],
      'documents.publish': [{ documents: [{ id: 'hello' }], dryRun: true }],
      'documents.unpublish': [{ id: 'hello', ifRev: 'old' }],
      'documents.discardDraft': [{ id: 'hello', ifRev: 'old' }],
      'documents.delete': [{ id: 'hello', ifRev: 'old' }],
      'documents.history': [{ id: 'hello', content: true }],
      'documents.restore': [{ id: 'hello', rev: 'draft-hello' }],
      'documents.usedBy': [{ id: 'hello' }],
      'assets.upload': [{ filename: 'a.png', body: image }],
      'assets.get': [
        { id: 'draft-image', perspective: 'draft' },
        { id: 'draft-image', content: 'base64' },
      ],
    }
    // Every registered operation is covered, so a new one cannot slip past this test.
    expect(Object.keys(inputs).sort()).toEqual(
      core.operations
        .list()
        .map((operation) => operation.name)
        .sort(),
    )
    await as(editor).call('documents.patch', {
      id: 'grace',
      patch: [{ set: { path: ['name'], value: 'Unannounced' } }],
    })
    for (const [name, list] of Object.entries(inputs))
      for (const input of list) {
        let seen: unknown
        try {
          seen = await as(viewer).call(name, input)
        } catch (error) {
          seen = { error, json: (error as { toJSON?: () => unknown }).toJSON?.() }
        }
        const text = JSON.stringify(seen)
        for (const marker of draftOnly) expect(text, `${name} leaked "${marker}"`).not.toContain(marker)
      }
    expect(store.copies('hello').draft?.title).toBe('Hello, draft')
  })

  it('passes the perspective to the read rule', async () => {
    const seen: string[] = []
    const { ed } = setup({
      documents: [ada, hello],
      access: {
        read(_actor, type, { perspective }) {
          seen.push(`${type}:${perspective}`)
          return true
        },
      },
    })
    await ed.call('documents.query', { from: 'person' })
    await ed.call('documents.query', { from: 'person', perspective: 'draft' })
    await ed.call('documents.get', { id: 'hello', perspective: 'draft' })
    expect(new Set(seen)).toEqual(new Set(['person:published', 'person:draft', 'post:draft']))
  })

  it('lets a policy treat the draft perspective differently', async () => {
    const { as } = setup({
      documents: [ada, hello],
      drafts: [helloDraft],
      access: {
        permits: () => true,
        read: (actor, _type, { perspective }) => !(perspective === 'draft' && actor.claims.role === 'viewer'),
      },
    })
    expect((await as(viewer).call('documents.get', { id: 'hello' })).document).not.toBeNull()
    expect(
      (await as(viewer).call('documents.get', { id: 'hello', perspective: 'draft' })).document,
    ).toBeNull()
    expect((await as(viewer).call('documents.query', { from: 'post', perspective: 'draft' })).items).toEqual(
      [],
    )
  })
})

describe('a store without drafts', () => {
  it('has no drafts to protect, so the draft perspective reads the published copies', async () => {
    const { core } = setup({ documents: [ada], capabilities: { drafts: false } })
    const found = await core.call('documents.query', {
      from: 'person',
      select: { name: true },
      perspective: 'draft',
    })
    expect(found.items).toEqual([{ name: 'Ada Lovelace', _status: 'published' }])
  })
})

describe('read filters', () => {
  const posts = Array.from({ length: 25 }, (_, n) =>
    doc(`post-${String(n).padStart(2, '0')}`, 'post', {
      _locale: 'en',
      _translationKey: `post-${n}`,
      title: `Post ${n}`,
      slug: `post-${n}`,
      author: { _ref: n % 5 === 0 ? 'ada' : 'grace' },
    }),
  )
  const seeded = () =>
    setup({
      documents: [ada, grace, doc('acme', 'organisation', { legalName: 'Acme' }), ...posts],
      access: roles,
    })

  it('returns full pages and a correct count under a restrictive filter', async () => {
    const { as } = seeded()
    const mine = as(contractor)
    const first = await mine.call('documents.query', {
      from: 'post',
      select: { _id: true },
      orderBy: [{ field: '_id' }],
      limit: 2,
      count: true,
    })
    // 5 of the 25 posts are the contractor's: full pages of them, and a count of 5.
    expect(first.items).toEqual([{ _id: 'post-00' }, { _id: 'post-05' }])
    expect(first.count).toBe(5)
    const second = await mine.call('documents.query', {
      from: 'post',
      select: { _id: true },
      orderBy: [{ field: '_id' }],
      limit: 2,
      cursor: first.cursor!,
      count: true,
    })
    expect(second.items).toEqual([{ _id: 'post-10' }, { _id: 'post-15' }])
    expect(second.count).toBe(5)
    const everything = await as(editor).call('documents.query', { from: 'post', count: true, limit: 1 })
    expect(everything.count).toBe(25)
  })

  it('applies to lookups by id, hidden types and reference expansion', async () => {
    const { as } = seeded()
    const mine = as(contractor)
    expect((await mine.call('documents.get', { id: 'post-05' })).document?._id).toBe('post-05')
    expect((await mine.call('documents.get', { id: 'post-01' })).document).toBeNull()
    expect((await mine.call('documents.get', { id: 'acme' })).document).toBeNull()
    expect((await mine.call('documents.query', { from: 'organisation', count: true })).count).toBe(0)
    const names = (await mine.call('schema.get', {})).types.map((type) => type.name)
    expect(names).not.toContain('organisation')
  })

  it('works through the typed query builder', async () => {
    const { core } = seeded()
    const vandra = createQueryApi<typeof schema>(core.executor({ actor: contractor }))
    const mine = await vandra.from('post').select({ title: true }).limit(50)
    expect(mine).toHaveLength(5)
    expect(await vandra.from('post').count()).toBe(5)
    const anonymous = createQueryApi<typeof schema>(core.executor())
    const error = await failure((async () => await anonymous.from('post').perspective('draft'))())
    expect(error.code).toBe('unauthenticated')
  })

  it('hides what cannot be read from writes too', async () => {
    const { as, store } = seeded()
    const mine = as(contractor)
    const patch = [{ set: { path: ['title'], value: 'Mine now' } }]
    for (const call of [
      mine.call('documents.patch', { id: 'post-01', patch }),
      mine.call('documents.delete', { id: 'post-01' }),
      mine.call('documents.unpublish', { id: 'post-01' }),
      mine.call('documents.publish', { documents: [{ id: 'post-01' }] }),
      mine.call('documents.history', { id: 'post-01' }),
      mine.call('documents.validate', { patch: { id: 'post-01', patch } }),
    ])
      expect((await failure(call)).code).toBe('not_found')
    await mine.call('documents.patch', { id: 'post-05', patch })
    expect(store.copies('post-05').draft!.title).toBe('Mine now')
    expect(store.copies('post-01').draft).toBeUndefined()
  })
})

describe('write rules', () => {
  it('see the operation and the document as stored and as proposed', async () => {
    const seen: Array<[string, unknown, unknown]> = []
    const { ed } = setup({
      documents: [ada],
      access: {
        write(_actor, operation, target) {
          seen.push([operation, target.stored?.name ?? null, target.proposed?.name ?? null])
          return true
        },
      },
    })
    await ed.call('documents.create', { type: 'person', id: 'bob', document: { name: 'Bob' } })
    await ed.call('documents.patch', { id: 'ada', patch: [{ set: { path: ['name'], value: 'Ada L.' } }] })
    await ed.call('documents.publish', { documents: [{ id: 'ada' }] })
    await ed.call('documents.unpublish', { id: 'ada' })
    await ed.call('documents.delete', { id: 'ada' })
    expect(seen).toEqual([
      ['documents.create', null, 'Bob'],
      ['documents.patch', 'Ada Lovelace', 'Ada L.'],
      ['documents.publish', 'Ada Lovelace', 'Ada L.'],
      ['documents.unpublish', 'Ada L.', null],
      ['documents.delete', 'Ada L.', null],
    ])
  })

  it('refuse a write the policy does not allow, and nothing is written', async () => {
    const { as, store } = setup({ documents: [ada, hello], access: roles })
    const mine = as(contractor)
    await mine.call('documents.patch', {
      id: 'hello',
      patch: [{ set: { path: ['title'], value: 'Edited' } }],
    })
    const writes = store.writes
    const error = await failure(mine.call('documents.publish', { documents: [{ id: 'hello' }] }))
    expect(error).toMatchObject({
      code: 'forbidden',
      details: { operation: 'documents.publish', id: 'hello' },
    })
    expect(store.writes).toBe(writes)
    expect(store.copies('hello').published!.title).toBe('Hello, world')
  })

  it('check the permission before anything else', async () => {
    const { core, as } = setup({ documents: [ada] })
    const patch = { id: 'ada', patch: [{ set: { path: ['name'], value: 'X' } }] }
    expect(await failure(core.call('documents.patch', patch))).toMatchObject({
      code: 'unauthenticated',
      details: { permission: 'documents.patch' },
    })
    expect((await failure(as(readToken).call('documents.patch', patch))).code).toBe('forbidden')
    expect(
      (await failure(as(draftToken).call('documents.publish', { documents: [{ id: 'ada' }] }))).code,
    ).toBe('forbidden')
    expect((await as(draftToken).call('documents.patch', patch)).changed).toBe(true)
  })
})

describe('incomplete drafts', () => {
  it('marks draft rows that do not pass complete validation', async () => {
    const { ed } = setup({ documents: [ada, hello] })
    await ed.call('documents.create', { type: 'post', id: 'wip', document: { title: 'Work in progress' } })
    await ed.call('documents.create', {
      type: 'post',
      id: 'ready',
      document: { title: 'Ready', slug: 'ready', author: { _ref: 'ada' } },
    })
    const rows = await ed.call('documents.query', {
      from: 'post',
      select: { _id: true },
      orderBy: [{ field: '_id' }],
      perspective: 'draft',
    })
    expect(rows.items).toEqual([
      { _id: 'hello', _status: 'published' },
      { _id: 'ready', _status: 'draft' },
      { _id: 'wip', _status: 'draft', _incomplete: true },
    ])
    expect((await ed.call('documents.get', { id: 'wip', perspective: 'draft' })).document).toMatchObject({
      _status: 'draft',
      _incomplete: true,
    })
    const ready = (await ed.call('documents.get', { id: 'ready', perspective: 'draft' })).document!
    expect(ready._status).toBe('draft')
    expect(ready).not.toHaveProperty('_incomplete')
    // The published perspective never carries either field.
    const published = (await ed.call('documents.get', { id: 'hello' })).document!
    expect(published).not.toHaveProperty('_status')
  })

  it('counts a draft as incomplete while what it references is unpublished or its value is taken', async () => {
    const { ed } = setup({ documents: [ada, hello] })
    await ed.call('documents.create', { type: 'person', id: 'bob', document: { name: 'Bob' } })
    await ed.call('documents.create', {
      type: 'post',
      id: 'by-bob',
      document: { title: 'By Bob', slug: 'by-bob', author: { _ref: 'bob' } },
    })
    const made = await ed.call('documents.create', {
      type: 'post',
      id: 'dupe',
      document: { title: 'Dupe', slug: 'hello', author: { _ref: 'ada' } },
    })
    expect(made.issues).toMatchObject([{ rule: 'unique', path: ['slug'] }])
    const status = async (id: string) =>
      (await ed.call('documents.get', { id, perspective: 'draft' })).document?._incomplete ?? false
    expect(await status('by-bob')).toBe(true)
    expect(await status('dupe')).toBe(true)
    await ed.call('documents.publish', { documents: [{ id: 'bob' }] })
    expect(await status('by-bob')).toBe(false)
    // The same slug in another language is not a clash.
    const de = await ed.call('documents.createTranslation', { id: 'hello', locale: 'de' })
    expect(de.incomplete).toBe(false)
  })
})
