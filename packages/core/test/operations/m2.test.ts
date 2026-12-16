/** The operations added for M2: actor names, the whole-store check, direct uploads and preview. */
import { describe, expect, it } from 'vitest'
import type { Actor, AssetStore, PreviewOptions, SignedUpload } from '../../src/index.js'
import { bytes, sha256, testAssets } from './assets-store.js'
import { ada, doc, draftToken, editor, failure, hello, readToken, setup } from './helpers.js'

const secret = 's'.repeat(32)

describe('actors.resolve', () => {
  const resolveActors = async (ids: readonly string[]) =>
    [
      { id: 'github:1', name: 'Ada', avatarUrl: 'https://a.example/1.png', email: 'ada@example.com' },
      { id: 'github:2' },
      { id: 'github:9', name: 'Not asked for' },
    ].filter((profile) => profile.id === 'github:9' || ids.includes(profile.id))

  it('returns the profiles of the ids asked for, with nothing but id, name and avatar', async () => {
    const { ed } = setup({ config: { resolveActors } })
    expect(await ed.call('actors.resolve', { ids: ['github:1', 'github:2', 'nobody', 'github:1'] })).toEqual({
      actors: [{ id: 'github:1', name: 'Ada', avatarUrl: 'https://a.example/1.png' }, { id: 'github:2' }],
    })
  })

  it('knows nobody without a host, and needs its own permission', async () => {
    const { ed, as, core } = setup()
    expect(await ed.call('actors.resolve', { ids: ['github:1'] })).toEqual({ actors: [] })
    expect(await as(draftToken).call('actors.resolve', { ids: [] })).toEqual({ actors: [] })
    expect((await failure(as(readToken).call('actors.resolve', { ids: [] }))).code).toBe('forbidden')
    expect((await failure(core.call('actors.resolve', { ids: [] }))).code).toBe('unauthenticated')
    expect((await failure(ed.call('actors.resolve', { ids: Array(101).fill('x') }))).code).toBe('validation')
  })
})

describe('documents.usedBy', () => {
  it('lists the documents that reference one, drafts first-hand, and only those the caller reads', async () => {
    const { ed, as } = setup({
      documents: [
        ada,
        hello,
        doc('old', 'post', { _locale: 'en', title: 'Old', slug: 'old', author: { _ref: 'ada' } }),
      ],
      drafts: [
        // The draft of "old" no longer points at ada, and a new draft does.
        doc('old', 'post', { _locale: 'en', title: 'Old', slug: 'old' }),
        doc('wip', 'post', { _locale: 'en', title: 'Working', slug: 'wip', author: { _ref: 'ada' } }),
      ],
    })
    const drafts = await ed.call('documents.usedBy', { id: 'ada' })
    expect(drafts.more).toBe(false)
    // The post type names no title field, so the string field called `title` is used.
    expect(drafts.items.map((item) => item.title)).toEqual(['Hello, world', 'Working'])
    expect(drafts.items.map((item) => [item._id, item._type, item._status])).toEqual([
      ['hello', 'post', 'published'],
      ['wip', 'post', 'draft'],
    ])
    const live = await ed.call('documents.usedBy', { id: 'ada', perspective: 'published' })
    expect(live.items.map((item) => item._id)).toEqual(['hello', 'old'])
    expect(live.items[0]).not.toHaveProperty('_status')
    expect((await ed.call('documents.usedBy', { id: 'ada', limit: 1 })).more).toBe(true)
    // A read token has no drafts, and gets the published answer only when it asks for it.
    expect((await failure(as(readToken).call('documents.usedBy', { id: 'ada' }))).code).toBe('forbidden')
    const token = await as(readToken).call('documents.usedBy', { id: 'ada', perspective: 'published' })
    expect(token.items.map((item) => item._id)).toEqual(['hello', 'old'])
    expect((await failure(ed.call('documents.usedBy', { id: 'nobody' }))).code).toBe('not_found')
  })
})

describe('system.check', () => {
  it('reports drift, dangling references, asset files and waiting drafts', async () => {
    const assets = testAssets()
    const { ed, as } = setup({
      documents: [
        ada,
        hello,
        doc('broken', 'post', {
          _locale: 'en',
          _translationKey: 'broken',
          title: 'No slug',
          author: { _ref: 'gone' },
        }),
        doc('img', 'vandra.asset', {
          filename: 'a.png',
          mimeType: 'image/png',
          size: 3,
          hash: `sha256:${'0'.repeat(64)}`,
        }),
      ],
      drafts: [doc('wip', 'person', {}), doc('grace', 'person', { name: 'Grace' })],
      config: { assets },
    })
    await assets.put('orphan.png', bytes('x'), { mimeType: 'image/png', size: 1 })
    ;(assets as AssetStore).keys = async function* () {
      yield* assets.held.keys()
    }
    const report = await ed.call('system.check', {})
    expect(report.ok).toBe(false)
    expect(report.documents).toEqual({ published: 4, drafts: 2 })
    expect(report.errors.map((problem) => [problem.kind, problem.id]).sort()).toEqual([
      ['dangling_reference', 'broken'],
      ['drift', 'broken'],
      ['missing_asset_file', 'img'],
    ])
    expect(report.warnings).toEqual([
      {
        kind: 'unused_asset_file',
        message: 'No asset document points at orphan.png.',
        files: ['orphan.png'],
      },
    ])
    expect(report.drafts).toEqual([
      { id: 'grace', type: 'person', publishable: true },
      { id: 'wip', type: 'person', publishable: false },
    ])
    expect((await failure(as(draftToken).call('system.check', {}))).code).toBe('forbidden')
    // A token limited to some types is told nothing about documents of the others.
    const limited: Actor = { id: 'token:posts', kind: 'agent', claims: { scope: 'write', types: ['post'] } }
    const partial = await as(limited).call('system.check', {})
    expect(partial.drafts).toEqual([])
    expect([...partial.errors, ...partial.warnings].filter((problem) => problem.type === 'person')).toEqual(
      [],
    )
    expect(partial.documents).toEqual(report.documents)
  })

  it('passes a sound store and includes what the store says about itself', async () => {
    const { ed, store } = setup({ documents: [ada, hello] })
    expect(await ed.call('system.check', {})).toEqual({
      ok: true,
      documents: { published: 2, drafts: 0 },
      errors: [],
      warnings: [],
      drafts: [],
    })
    store.check = async () => [
      { kind: 'collision', message: 'Two files hold "ada".', id: 'ada', files: ['a', 'b'] },
    ]
    expect((await ed.call('system.check', {})).errors).toEqual([
      { kind: 'store', message: 'Two files hold "ada".', id: 'ada', files: ['a', 'b'] },
    ])
  })
})

/** An asset store that takes direct uploads. `upload` plays the browser's part. */
function signingAssets() {
  const base = testAssets()
  const asked: Array<{ key: string; hash?: string; size: number }> = []
  const store = Object.assign(base, {
    capabilities: { signedUpload: true },
    async signedUploadUrl(
      key: string,
      meta: { hash?: string; size: number; mimeType: string },
    ): Promise<SignedUpload> {
      asked.push({ key, size: meta.size, ...(meta.hash ? { hash: meta.hash } : {}) })
      return {
        url: `https://bucket.example/${key}?sig=1`,
        method: 'PUT',
        headers: { 'content-type': meta.mimeType },
      }
    },
    async stat(key: string) {
      const item = base.held.get(key)
      return item ? { size: item.body.byteLength } : null
    },
  })
  return {
    store,
    asked,
    upload: (key: string, body: Uint8Array) => base.put(key, body, { mimeType: '', size: 0 }),
  }
}

describe('direct uploads', () => {
  const png = bytes('\x89PNG a large image')

  it('are not registered unless the asset store takes them', async () => {
    const { ed, core } = setup({ config: { assets: testAssets() } })
    expect(core.operations.has('assets.requestUpload')).toBe(false)
    expect(core.operations.has('assets.completeUpload')).toBe(false)
    const error = await failure(
      ed.call('assets.requestUpload', { filename: 'a.png', size: 1, hash: 'sha256:x' }),
    )
    expect(error.code).toBe('unsupported')
    expect(error.message).toContain('does not take direct uploads')
  })

  it('hands out an upload request, then creates the asset once the file is there', async () => {
    const { store: assets, asked, upload } = signingAssets()
    const { ed } = setup({ config: { assets } })
    const hash = await sha256(png)
    const key = `${hash.slice(7)}.png`
    const file = { filename: 'Team.PNG', size: png.byteLength, hash }

    const requested = await ed.call('assets.requestUpload', file)
    expect(requested).toEqual({
      existing: false,
      upload: {
        url: `https://bucket.example/${key}?sig=1`,
        method: 'PUT',
        headers: { 'content-type': 'image/png' },
      },
    })
    expect(asked).toEqual([{ key, size: png.byteLength, hash }])

    const early = await failure(ed.call('assets.completeUpload', file))
    expect(early.code).toBe('not_found')

    await upload(key, png)
    const done = await ed.call('assets.completeUpload', { ...file, fields: { alt: 'The team' } })
    expect(done).toMatchObject({
      existing: false,
      url: `/media/${key}`,
      asset: {
        _id: 'gen1',
        _type: 'vandra.asset',
        filename: 'Team.PNG',
        mimeType: 'image/png',
        size: png.byteLength,
        hash,
        alt: 'The team',
      },
    })
    expect(assets.puts).toBe(1)

    // The same file again needs no upload, and completing twice creates nothing new.
    expect(await ed.call('assets.requestUpload', file)).toMatchObject({
      existing: true,
      asset: { _id: 'gen1' },
      url: `/media/${key}`,
    })
    expect(await ed.call('assets.completeUpload', file)).toMatchObject({
      existing: true,
      asset: { _id: 'gen1' },
    })
    expect(asked).toHaveLength(1)
  })

  it('checks the announced file and the permission', async () => {
    const { store: assets, upload } = signingAssets()
    const { ed, as } = setup({ config: { assets, uploads: { maxSize: 100 } } })
    const hash = await sha256(png)
    const file = { filename: 'a.png', size: png.byteLength, hash }
    expect((await failure(ed.call('assets.requestUpload', { ...file, hash: 'sha256:ABC' }))).path).toEqual([
      'hash',
    ])
    expect((await failure(ed.call('assets.requestUpload', { ...file, size: 101 }))).path).toEqual(['size'])
    expect((await failure(ed.call('assets.requestUpload', { ...file, size: 0 }))).code).toBe('validation')
    expect((await failure(as(readToken).call('assets.requestUpload', file))).code).toBe('forbidden')
    await upload(`${hash.slice(7)}.png`, png)
    const wrong = await failure(ed.call('assets.completeUpload', { ...file, size: png.byteLength + 1 }))
    expect(wrong.code).toBe('validation')
    expect(wrong.message).toContain('bytes that were announced')
  })
})

describe('preview', () => {
  const about = doc('about', 'page', {
    title: { en: 'About' },
    slug: 'about',
    featuredPost: { _ref: 'hello' },
  })
  const preview: PreviewOptions = {
    secret,
    origin: 'https://site.example',
    urls: {
      post: (post) => (post.slug ? `/blog/${post.slug}` : null),
      page: (page) => `/${page.slug}?from=studio`,
    },
  }
  function previewSetup(config: Parameters<typeof setup>[0] = {}) {
    const assets = Object.assign(testAssets(), {
      capabilities: { staging: true },
      async publish() {},
      async unpublish() {},
    })
    const env = setup({
      documents: [ada, hello, about],
      drafts: [
        doc('ada', 'person', { name: 'Ada (draft)' }),
        doc('about', 'page', {
          title: { en: 'About us' },
          slug: 'about',
          featuredPost: { _ref: 'hello' },
          cover: { _ref: 'img' },
        }),
        doc('img', 'vandra.asset', {
          filename: 'a.png',
          mimeType: 'image/png',
          size: 3,
          hash: `sha256:${'1'.repeat(64)}`,
        }),
        doc('other', 'vandra.asset', {
          filename: 'b.png',
          mimeType: 'image/png',
          size: 3,
          hash: `sha256:${'2'.repeat(64)}`,
        }),
        doc('wip', 'page', {
          title: { en: 'Secret launch' },
          slug: 'launch',
          featuredPost: { _ref: 'hello' },
        }),
        doc('nopage', 'post', { _locale: 'en', _translationKey: 'nopage', title: 'No slug yet' }),
      ],
      ...config,
      config: { assets, assetRoute: '/v1/assets/', preview, ...config.config },
    })
    const open = async (id: string, actor: Actor = editor) => {
      const link = await env.as(actor).call('documents.preview', { id })
      return { link, viewer: env.as(await env.core.previewActor(link.token!)) }
    }
    return { ...env, open }
  }

  it('gives the page to open, with a token that expires', async () => {
    const { open } = previewSetup()
    const { link } = await open('about')
    expect(link.token).toMatch(/^vpt_/)
    expect(link.expiresAt).toBe('2026-06-01T13:00:00.000Z')
    const url = new URL(link.url)
    expect(url.origin + url.pathname).toBe('https://site.example/about')
    expect(url.searchParams.get('from')).toBe('studio')
    expect(url.searchParams.get('vandra-preview')).toBe(link.token)
  })

  it('shows the draft of that one document, its new assets, and everything else as published', async () => {
    const { open, core } = previewSetup()
    const { viewer, link } = await open('about')
    const actor = await core.previewActor(link.token!)
    expect(actor).toMatchObject({
      id: 'preview:about',
      kind: 'system',
      claims: { preview: 'about', issuer: 'test:editor' },
    })

    const pages = await viewer.call('documents.query', {
      from: 'page',
      perspective: 'draft',
      select: { _id: true, title: true, cover: true, featuredPost: { author: { name: true } } },
      locale: { code: 'en' },
    })
    expect(pages.items).toMatchObject([
      {
        _id: 'about',
        title: 'About us',
        _status: 'draft',
        featuredPost: { author: { name: 'Ada Lovelace' } },
        cover: { _ref: 'img', url: `/v1/assets/img?vandra-preview=${encodeURIComponent(link.token!)}` },
      },
    ])
    // Other people's drafts stay out of sight, in queries and by id.
    expect(
      (await viewer.call('documents.get', { id: 'about', perspective: 'draft' })).document,
    ).toMatchObject({ _status: 'draft' })
    expect((await viewer.call('documents.get', { id: 'ada', perspective: 'draft' })).document).toMatchObject({
      name: 'Ada Lovelace',
      _status: 'published',
    })
    expect((await viewer.call('documents.get', { id: 'wip', perspective: 'draft' })).document).toBeNull()
    expect((await viewer.call('assets.get', { id: 'other', perspective: 'draft' })).asset).toBeNull()
    expect((await viewer.call('assets.get', { id: 'img', perspective: 'draft' })).asset).toMatchObject({
      _id: 'img',
    })
    const drafts = await viewer.call('documents.query', {
      from: ['page', 'person', 'post', 'vandra.asset'],
      perspective: 'draft',
      where: { _status: 'draft' },
      select: { '*': true },
    })
    expect((drafts.items as Array<{ _id: string }>).map((row) => row._id).sort()).toEqual(['about', 'img'])
    // Published reads are what anyone gets.
    expect(
      (
        await viewer.call('documents.query', {
          from: 'page',
          select: { title: true },
          locale: { code: 'en' },
        })
      ).items,
    ).toEqual([{ title: 'About' }])
  })

  it('shows the drafts of a set of documents with one link, as publishing them together would', async () => {
    const { ed, as, core } = previewSetup()
    const link = await ed.call('documents.preview', { id: 'about', with: ['wip', 'ada', 'about'] })
    const actor = await core.previewActor(link.token!)
    expect(actor).toMatchObject({
      id: 'preview:about',
      claims: { preview: 'about', previewWith: ['wip', 'ada'] },
    })
    const viewer = as(actor)
    const drafts = await viewer.call('documents.query', {
      from: ['page', 'person', 'post', 'vandra.asset'],
      perspective: 'draft',
      where: { _status: 'draft' },
      select: { '*': true },
    })
    // Each one's draft, and the new asset one of them uses. Nothing outside the set.
    expect((drafts.items as Array<{ _id: string }>).map((row) => row._id).sort()).toEqual([
      'about',
      'ada',
      'img',
      'wip',
    ])
    expect((await viewer.call('documents.get', { id: 'ada', perspective: 'draft' })).document).toMatchObject({
      name: 'Ada (draft)',
    })
    expect((await viewer.call('documents.get', { id: 'nopage', perspective: 'draft' })).document).toBeNull()
    // Published reads stay what anyone gets.
    expect((await viewer.call('documents.get', { id: 'ada' })).document).toMatchObject({
      name: 'Ada Lovelace',
    })
  })

  it('makes a set link only of documents its maker can read', async () => {
    const { ed, as } = previewSetup()
    expect(
      (await failure(ed.call('documents.preview', { id: 'about', with: ['missing'] }))).details,
    ).toMatchObject({ id: 'missing' })
    const limited: Actor = {
      id: 'token:pages',
      kind: 'agent',
      claims: { scope: 'draft', types: ['page', 'vandra.asset'] },
    }
    expect((await failure(as(limited).call('documents.preview', { id: 'about', with: ['ada'] }))).code).toBe(
      'not_found',
    )
    const many = Array.from({ length: 51 }, (_, at) => `doc${at}`)
    expect((await failure(ed.call('documents.preview', { id: 'about', with: many }))).code).toBe('validation')
  })

  it('only reads', async () => {
    const { open } = previewSetup()
    const { viewer } = await open('about')
    for (const [name, input] of [
      ['documents.patch', { id: 'about', patch: [] }],
      ['documents.publish', { ids: ['about'] }],
      ['documents.preview', { id: 'wip' }],
      ['documents.history', { id: 'about' }],
      ['system.check', {}],
      ['actors.resolve', { ids: [] }],
      // The schema is for people who have signed in, as it is for an anonymous request.
      ['schema.get', {}],
      ['system.capabilities', {}],
    ] as const) {
      const error = await failure(viewer.call(name as never, input as never))
      expect([name, error.code]).toEqual([name, 'forbidden'])
    }
    expect((await viewer.call('system.info', {})).plugins).toBeUndefined()
  })

  it('refuses tokens that are altered, expired or of another kind', async () => {
    let time = '2026-06-01T12:00:00.000Z'
    const { open, core } = previewSetup({ config: { now: () => time } })
    const { link } = await open('about')
    const token = link.token!
    expect((await failure(core.previewActor(`${token}x`))).code).toBe('unauthenticated')
    expect((await failure(core.previewActor(token.slice(4)))).code).toBe('unauthenticated')
    expect((await failure(core.previewActor('vpt_e30.AAAA'))).code).toBe('unauthenticated')
    time = '2026-06-01T12:59:59.000Z'
    expect((await core.previewActor(token)).id).toBe('preview:about')
    time = '2026-06-01T13:00:00.000Z'
    const expired = await failure(core.previewActor(token))
    expect(expired.code).toBe('unauthenticated')
    expect(expired.message).toContain('expired')
  })

  it('is asked for by someone who may read the draft, and hands on a type limit', async () => {
    const { open, as, core } = previewSetup()
    expect((await failure(as(readToken).call('documents.preview', { id: 'about' }))).code).toBe('forbidden')
    expect((await failure(core.call('documents.preview', { id: 'about' }))).code).toBe('unauthenticated')
    const limited: Actor = {
      id: 'token:pages',
      kind: 'agent',
      claims: { scope: 'draft', types: ['page', 'vandra.asset'] },
    }
    expect((await failure(as(limited).call('documents.preview', { id: 'hello' }))).code).toBe('not_found')
    const { viewer } = await open('about', limited)
    expect((await viewer.call('documents.query', { from: 'person' })).items).toEqual([])
    expect((await viewer.call('documents.query', { from: 'page', perspective: 'draft' })).items).toHaveLength(
      1,
    )
  })

  it('says so when a document has no page, and is absent without settings', async () => {
    const { ed } = previewSetup()
    expect((await failure(ed.call('documents.preview', { id: 'nopage' }))).message).toContain(
      'no page to preview yet',
    )
    expect((await failure(ed.call('documents.preview', { id: 'ada' }))).code).toBe('unsupported')
    expect((await failure(ed.call('documents.preview', { id: 'missing' }))).code).toBe('not_found')
    const bare = setup({ documents: [ada] })
    expect(bare.core.operations.has('documents.preview')).toBe(false)
    expect((await failure(bare.ed.call('documents.preview', { id: 'ada' }))).message).toContain(
      '"preview" settings',
    )
    expect((await failure(bare.core.previewActor('vpt_x.y'))).code).toBe('unauthenticated')
  })

  it('gives a plain path and no token without a secret or an origin', async () => {
    const { ed } = previewSetup({ config: { preview: { urls: { page: () => '/about' } } } })
    expect(await ed.call('documents.preview', { id: 'about' })).toEqual({ url: '/about' })
    const odd = previewSetup({ config: { preview: { urls: { page: () => 'javascript:alert(1)' } } } })
    expect((await failure(odd.ed.call('documents.preview', { id: 'about' }))).code).toBe('internal')
  })
})
