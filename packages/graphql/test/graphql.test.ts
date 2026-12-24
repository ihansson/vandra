import {
  type Actor,
  type AssetStore,
  createHost,
  definePlugin,
  defineSchema,
  defineType,
  f,
  VandraError,
} from '@vandracms/core'
import { createHandler } from '@vandracms/server'
import { memoryStore } from '@vandracms/store-memory'
import { describe, expect, it } from 'vitest'
import {
  buildGraphQLSchema,
  executeGraphQL,
  graphql,
  graphqlSchemaOf,
  printGraphQLSchema,
} from '../src/index.js'

const person = defineType({
  name: 'person',
  fields: { name: f.string().required(), photo: f.asset() },
})
const organisation = defineType({ name: 'organisation', fields: { legalName: f.string().required() } })
const post = defineType({
  name: 'post',
  fields: {
    title: f.string().required(),
    views: f.number(),
    publishedAt: f.datetime(),
    status: f.enum(['draft', 'live']),
    mood: f.enum(['in-progress', 'done']),
    tags: f.array(f.string()),
    author: f.reference('person'),
    owner: f.reference(['person', 'organisation']),
    cover: f.asset({ fields: { caption: f.string() } }),
    seo: f.object({ title: f.string() }),
    blocks: f.array(
      f.union({
        hero: f.object({ heading: f.string().required() }),
        quote: f.object({ text: f.string(), by: f.reference('person') }),
      }),
    ),
    body: f.richText(),
  },
})
const settings = defineType({ name: 'settings', singleton: true, fields: { siteName: f.string() } })
const schema = defineSchema({ types: [person, organisation, post, settings] })

const editor: Actor = { id: 'test:editor', kind: 'person', name: 'Ada', claims: {} }

function memoryAssets(): AssetStore {
  const files = new Map<string, Uint8Array>()
  return {
    name: 'memory-assets',
    capabilities: {},
    async put(key, body) {
      files.set(key, body instanceof Uint8Array ? body : new Uint8Array())
    },
    async get() {
      return null
    },
    async delete(key) {
      files.delete(key)
    },
    async url(key) {
      return `https://cdn.example.com/${key}`
    },
  }
}

/** Requests with `x-test-actor: editor` sign in as the editor; others are anonymous. */
const testAuth = definePlugin({
  name: 'test-auth',
  auth: {
    authenticate(request) {
      const who = request.headers.get('x-test-actor')
      if (who === 'wrong') throw new VandraError('unauthenticated', 'That is not a valid test actor.')
      return who === 'editor' ? editor : null
    },
  },
})

async function setup(options: { drafts?: boolean; plugin?: ReturnType<typeof graphql> } = {}) {
  const store = memoryStore({ capabilities: { drafts: options.drafts ?? false } })
  const host = createHost(
    {
      schema,
      store,
      assets: memoryAssets(),
      plugins: [testAuth, options.plugin ?? graphql({ onError: () => {} })],
    },
    { mode: 'hosted' },
  )
  const handler = createHandler(host)
  const call = (name: string, input: unknown) => host.core.call(name, input, { actor: editor })

  await call('documents.create', { type: 'person', id: 'ada', document: { name: 'Ada Lovelace' } })
  await call('documents.create', { type: 'person', id: 'grace', document: { name: 'Grace Hopper' } })
  await call('documents.create', { type: 'organisation', id: 'acme', document: { legalName: 'Acme Ltd' } })
  const uploaded = (await call('assets.upload', {
    filename: 'cover.png',
    mimeType: 'image/png',
    base64: btoa('not really a png'),
    id: 'cover',
  })) as { asset: { _id: string } }
  const posts = [
    { id: 'one', title: 'One', views: 10, author: 'ada', owner: 'acme', tags: ['a', 'b'], status: 'live' },
    { id: 'two', title: 'Two', views: 30, author: 'ada', owner: 'grace', tags: ['b'], status: 'draft' },
    { id: 'three', title: 'Three', views: 20, author: 'grace', owner: 'ada', tags: [], status: 'live' },
  ]
  for (const p of posts)
    await call('documents.create', {
      type: 'post',
      id: p.id,
      document: {
        title: p.title,
        views: p.views,
        tags: p.tags,
        status: p.status,
        publishedAt: `2026-12-0${posts.indexOf(p) + 1}T10:00:00.000Z`,
        author: { _ref: p.author },
        owner: { _ref: p.owner },
        seo: { title: `${p.title} | Site` },
        cover: { _ref: uploaded.asset._id, alt: 'A cover', caption: 'Cover' },
        blocks: [
          { _key: 'k1', _type: 'hero', heading: `Hello ${p.title}` },
          { _key: 'k2', _type: 'quote', text: 'Quoted', by: { _ref: 'grace' } },
        ],
        body: [
          {
            _type: 'block',
            _key: 'b1',
            style: 'normal',
            children: [{ _type: 'span', _key: 's1', text: 'Hi' }],
            markDefs: [],
          },
        ],
      },
    })
  await call('documents.create', { type: 'settings', id: 'settings', document: { siteName: 'My site' } })

  const gql = async (
    query: string,
    variables?: Record<string, unknown>,
    headers: Record<string, string> = {},
  ): Promise<{ status: number; body: { data?: any; errors?: any[] }; response: Response }> => {
    const response = await handler(
      new Request('http://localhost/plugins/graphql', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify({ query, variables }),
      }),
    )
    return { status: response.status, body: await response.clone().json(), response }
  }
  return { host, handler, call, gql, store }
}

describe('the generated schema', () => {
  it('describes documents, references, unions, assets, filters and reverse lookups', () => {
    const sdl = printGraphQLSchema(schema)
    expect(sdl).toContain('interface VandraDocument')
    expect(sdl).toMatch(/type Post implements VandraDocument \{/)
    expect(sdl).toContain('author: Person')
    expect(sdl).toContain('owner: PersonOrOrganisation')
    expect(sdl).toContain('union PersonOrOrganisation = Person | Organisation')
    expect(sdl).toContain('blocks: [Post_Blocks!]')
    expect(sdl).toContain('union Post_Blocks = Post_Blocks_Hero | Post_Blocks_Quote')
    expect(sdl).toContain('cover: Post_Cover')
    expect(sdl).toContain('photo: ResolvedAsset')
    expect(sdl).toContain('status: Post_Status')
    // A value GraphQL cannot name keeps the field a string.
    expect(sdl).toContain('mood: String')
    expect(sdl).toContain('body: JSON')
    const root = graphqlSchemaOf(schema).getQueryType()!.getFields()
    expect(root.post!.args.map((arg) => arg.name)).toEqual(['id', 'perspective'])
    expect(String(root.post!.type)).toBe('Post')
    expect(root.allPost!.args.map((arg) => arg.name)).toEqual([
      'where',
      'orderBy',
      'limit',
      'offset',
      'cursor',
      'perspective',
    ])
    expect(String(root.allPost!.type)).toBe('PostList!')
    expect(String(root.settings!.type)).toBe('Settings')
    expect(root.allSettings).toBeUndefined()
    expect(sdl).toContain('referencedByPostAuthorCount(where: PostWhere): Int!')
    expect(sdl).toContain('referencedByPostAuthorCount(where: PostWhere): Int!')
    expect(sdl).not.toMatch(/type Mutation|type Subscription/)
  })

  it('offers search only when the store has it', () => {
    expect(printGraphQLSchema(schema, { search: true })).toContain('search: String')
    expect(printGraphQLSchema(schema)).not.toContain('search: String')
  })

  it('adds locale arguments when the schema has locales', () => {
    const page = defineType({ name: 'page', localized: true, fields: { title: f.string() } })
    const sdl = printGraphQLSchema(defineSchema({ types: [page], locales: ['en', 'de'] }))
    expect(sdl).toContain('locale: String')
    expect(sdl).toContain('fallback: [String!]')
    expect(sdl).toContain('includeFallback: Boolean')
    expect(sdl).toContain('_locale: String!')
  })

  it('names a clash of GraphQL names instead of building a broken schema', () => {
    const a = defineType({ name: 'seo.page', fields: { title: f.string() } })
    const b = defineType({ name: 'seoPage', fields: { title: f.string() } })
    expect(() => graphqlSchemaOf(defineSchema({ types: [a, b] }))).toThrow(
      /"seo.page" and the type "seoPage"|"seoPage" and the type "seo.page"/,
    )
    const list = defineType({ name: 'postList', fields: { title: f.string() } })
    expect(() => graphqlSchemaOf(defineSchema({ types: [post, person, organisation, list] }))).toThrow(
      /PostList/,
    )
    const asset = defineType({ name: 'resolvedAsset', fields: { title: f.string() } })
    expect(() => graphqlSchemaOf(defineSchema({ types: [asset] }))).toThrow(/GraphQL schema itself/)
  })

  it('is built from the manifest alone', () => {
    const built = buildGraphQLSchema(schema.toJSON())
    expect(built.getQueryType()?.getFields().allPost).toBeDefined()
  })
})

describe('queries', () => {
  it('reads one document with references, assets, unions and objects in one request', async () => {
    const { gql } = await setup()
    const { status, body } = await gql(`{
      post(id: "one") {
        _id
        title
        seo { title }
        author { name }
        owner { __typename ... on Organisation { legalName } ... on Person { name } }
        cover { url alt caption mimeType }
        blocks {
          __typename
          ... on Post_Blocks_Hero { _key heading }
          ... on Post_Blocks_Quote { text by { name } }
        }
        body
      }
    }`)
    expect(status).toBe(200)
    expect(body.errors).toBeUndefined()
    expect(body.data.post).toMatchObject({
      _id: 'one',
      title: 'One',
      seo: { title: 'One | Site' },
      author: { name: 'Ada Lovelace' },
      owner: { __typename: 'Organisation', legalName: 'Acme Ltd' },
      cover: { alt: 'A cover', caption: 'Cover', mimeType: 'image/png' },
      blocks: [
        { __typename: 'Post_Blocks_Hero', _key: 'k1', heading: 'Hello One' },
        { __typename: 'Post_Blocks_Quote', text: 'Quoted', by: { name: 'Grace Hopper' } },
      ],
    })
    expect(body.data.post.cover.url).toMatch(/^https:\/\/cdn\.example\.com\//)
    expect(body.data.post.body[0].children[0].text).toBe('Hi')
  })

  it('returns null for a missing document and for a document of another type', async () => {
    const { gql } = await setup()
    const { body } = await gql('{ missing: post(id: "nope") { title } other: post(id: "ada") { title } }')
    expect(body).toEqual({ data: { missing: null, other: null } })
  })

  it('lists with filters, order, paging and a count', async () => {
    const { gql } = await setup()
    const { body } = await gql(
      `query List($min: Float) {
        allPost(
          where: { views: { gte: $min }, _or: [{ status: { eq: "live" } }, { tags: { contains: "b" } }] }
          orderBy: [{ field: views, direction: DESC }]
          limit: 2
        ) { count items { title views } }
      }`,
      { min: 15 },
    )
    expect(body.errors).toBeUndefined()
    expect(body.data.allPost).toEqual({
      count: 2,
      items: [
        { title: 'Two', views: 30 },
        { title: 'Three', views: 20 },
      ],
    })

    const paged = await gql(
      '{ allPost(orderBy: [{ field: title }], limit: 1, offset: 1) { items { title } } }',
    )
    expect(paged.body.data.allPost.items).toEqual([{ title: 'Three' }])
  })

  it('filters through a reference, one level deep', async () => {
    const { gql } = await setup()
    const { body } = await gql(
      '{ allPost(where: { author: { name: { eq: "Grace Hopper" } } }) { items { title } } }',
    )
    expect(body.errors).toBeUndefined()
    expect(body.data.allPost.items).toEqual([{ title: 'Three' }])
  })

  it('answers reverse lookups, with aliases kept apart', async () => {
    const { gql } = await setup()
    const { body } = await gql(`{
      person(id: "ada") {
        name
        latest: referencedByPostAuthor(orderBy: [{ field: views, direction: DESC }], limit: 1) { title }
        all: referencedByPostAuthor(orderBy: [{ field: title }]) { title }
        referencedByPostAuthorCount
        owned: referencedByPostOwnerCount
      }
    }`)
    expect(body.errors).toBeUndefined()
    expect(body.data.person).toEqual({
      name: 'Ada Lovelace',
      latest: [{ title: 'Two' }],
      all: [{ title: 'One' }, { title: 'Two' }],
      referencedByPostAuthorCount: 2,
      owned: 1,
    })
  })

  it('reads singletons and any document by id', async () => {
    const { gql } = await setup()
    const { body } = await gql(`{
      settings { siteName }
      documentById(id: "acme") { __typename _id ... on Organisation { legalName } }
      none: documentById(id: "nope") { _id }
    }`)
    expect(body.errors).toBeUndefined()
    expect(body.data).toEqual({
      settings: { siteName: 'My site' },
      documentById: { __typename: 'Organisation', _id: 'acme', legalName: 'Acme Ltd' },
      none: null,
    })
  })

  it('honours named fragments, @skip and @include', async () => {
    const { gql } = await setup()
    const { body } = await gql(
      `query Q($withViews: Boolean!) {
        post(id: "two") { ...Bits views @include(if: $withViews) author @skip(if: true) { name } }
      }
      fragment Bits on Post { title seo { title } }`,
      { withViews: false },
    )
    expect(body.errors).toBeUndefined()
    expect(body.data.post).toEqual({ title: 'Two', seo: { title: 'Two | Site' } })
  })

  it('reports query errors from core with their code', async () => {
    const { gql } = await setup()
    const { body } = await gql(
      '{ allPost(where: { _id: { eq: "x" } }, offset: 1, cursor: "abc") { items { title } } }',
    )
    expect(body.errors?.[0]?.extensions?.code).toBe('invalid_query')
    // allPost is non-null, so the error nulls the whole response.
    expect(body.data).toBeNull()
  })

  it('refuses a limit past the maximum', async () => {
    const { gql } = await setup()
    const { body } = await gql('{ allPost(limit: 5000) { items { title } } }')
    expect(body.errors?.[0]?.message).toMatch(/limit/)
  })
})

describe('access', () => {
  it('reads drafts only for callers with the permission', async () => {
    const { gql, call } = await setup({ drafts: true })
    await call('documents.publish', {
      documents: ['ada', 'grace', 'acme', 'one'].map((id) => ({ id })),
    })
    await call('documents.patch', { id: 'one', patch: [{ set: { path: ['title'], value: 'One (edited)' } }] })

    const published = await gql('{ post(id: "one") { title } }')
    expect(published.body.data.post).toEqual({ title: 'One' })

    const anonymous = await gql('{ post(id: "one", perspective: DRAFT) { title } }')
    expect(anonymous.body.errors?.[0]?.extensions?.code).toMatch(/forbidden|unauthenticated/)

    const signedIn = await gql('{ post(id: "one", perspective: DRAFT) { title _status } }', undefined, {
      'x-test-actor': 'editor',
    })
    expect(signedIn.body.errors).toBeUndefined()
    expect(signedIn.body.data.post).toEqual({ title: 'One (edited)', _status: 'draft' })

    // Unpublished documents are not there for the published perspective.
    const list = await gql('{ allPost { items { _id } } }')
    expect(list.body.data.allPost.items).toEqual([{ _id: 'one' }])
  })

  it('answers wrong credentials with 401', async () => {
    const { gql } = await setup()
    const { status, body } = await gql('{ settings { siteName } }', undefined, { 'x-test-actor': 'wrong' })
    expect(status).toBe(401)
    expect(body.errors?.[0]?.extensions?.code).toBe('unauthenticated')
  })
})

describe('HTTP', () => {
  it('takes GET with the query in the URL', async () => {
    const { handler } = await setup()
    const url = new URL('http://localhost/plugins/graphql')
    url.searchParams.set('query', 'query S($id: ID!) { post(id: $id) { title } }')
    url.searchParams.set('variables', JSON.stringify({ id: 'two' }))
    const response = await handler(new Request(url))
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toMatch(/^application\/json/)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({ data: { post: { title: 'Two' } } })
  })

  it('uses status codes for clients that ask for application/graphql-response+json', async () => {
    const { gql } = await setup()
    const legacy = await gql('{ nope }')
    expect(legacy.status).toBe(200)
    expect(legacy.body.errors?.[0]?.message).toMatch(/nope/)
    const modern = await gql('{ nope }', undefined, { accept: 'application/graphql-response+json' })
    expect(modern.status).toBe(400)
    expect(modern.response.headers.get('content-type')).toMatch(/^application\/graphql-response\+json/)
  })

  it('refuses other methods, other content types, bad JSON and large bodies', async () => {
    const { handler } = await setup({ plugin: graphql({ maxBodySize: 200, onError: () => {} }) })
    const at = 'http://localhost/plugins/graphql'
    const put = await handler(new Request(at, { method: 'PUT', body: '{}' }))
    expect(put.status).toBe(405)
    expect(put.headers.get('allow')).toBe('GET, POST')
    const text = await handler(
      new Request(at, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' }),
    )
    expect(text.status).toBe(415)
    const bad = await handler(
      new Request(at, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{' }),
    )
    expect(bad.status).toBe(400)
    const missing = await handler(
      new Request(at, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }),
    )
    expect(missing.status).toBe(400)
    const large = await handler(
      new Request(at, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: `{ settings { siteName } } # ${'x'.repeat(500)}` }),
      }),
    )
    expect(large.status).toBe(413)
  })

  it('has no mutations', async () => {
    const { gql } = await setup()
    const { body } = await gql('mutation { createPost { _id } }')
    expect(body.errors?.[0]?.message).toMatch(/mutation/i)
    expect(body.data).toBeUndefined()
  })
})

describe('limits', () => {
  it('refuses selections nested past the depth limit', async () => {
    const { gql } = await setup({ plugin: graphql({ maxDepth: 3, onError: () => {} }) })
    const { body } = await gql('{ post(id: "one") { blocks { ... on Post_Blocks_Quote { by { name } } } } }')
    expect(body.errors?.[0]?.message).toMatch(/levels deep/)
  })

  it('refuses fragments that multiply, at once', async () => {
    const { gql } = await setup()
    const chain = (count: number) =>
      Array.from({ length: count }, (_, n) =>
        n === count - 1
          ? `fragment F${n} on Post { title }`
          : `fragment F${n} on Post { ...F${n + 1} ...F${n + 1} }`,
      ).join(' ')
    const started = Date.now()
    const { body } = await gql(`{ post(id: "one") { ...F0 } } ${chain(60)}`)
    expect(body.errors?.[0]?.message).toMatch(/once its fragments are written out/)
    expect(Date.now() - started).toBeLessThan(1000)
    // A few levels of the same shape are an ordinary query.
    expect((await gql(`{ post(id: "one") { ...F0 } } ${chain(6)}`)).body.errors).toBeUndefined()
  })

  it('counts the depth of a fragment where it is spread', async () => {
    const { gql } = await setup({ plugin: graphql({ maxDepth: 3, onError: () => {} }) })
    const { body } = await gql(
      '{ post(id: "one") { blocks { ...Q } } } fragment Q on Post_Blocks_Quote { by { name } }',
    )
    expect(body.errors?.[0]?.message).toMatch(/nests 4 levels deep/)
  })

  it('refuses documents past the token limit', async () => {
    const { gql } = await setup({ plugin: graphql({ maxTokens: 20, onError: () => {} }) })
    const { body } = await gql(`{ ${'settings { siteName } '.repeat(10)} }`)
    expect(body.errors?.[0]?.message).toMatch(/token/i)
  })

  it('can turn introspection off', async () => {
    const off = await setup({ plugin: graphql({ introspection: false, onError: () => {} }) })
    expect((await off.gql('{ __schema { queryType { name } } }')).body.errors?.[0]?.message).toMatch(
      /introspection/i,
    )
    const on = await setup()
    expect((await on.gql('{ __schema { queryType { name } } }')).body.data.__schema.queryType.name).toBe(
      'Query',
    )
  })

  it("masks errors that are not core's", async () => {
    const { host } = await setup()
    const reported: unknown[] = []
    const broken = {
      ...host.core,
      call: async () => {
        throw new Error('secret database detail')
      },
    } as typeof host.core
    const output = await executeGraphQL({
      core: broken,
      actor: editor,
      schema: graphqlSchemaOf(schema),
      query: '{ settings { siteName } }',
      onError: (error) => reported.push(error),
    })
    expect(output.body.errors?.[0]).toMatchObject({
      message: 'Internal error.',
      extensions: { code: 'internal' },
    })
    expect(JSON.stringify(output.body)).not.toContain('secret')
    expect(reported).toHaveLength(1)
  })
})

describe('locales', () => {
  const page = defineType({
    name: 'page',
    localized: true,
    fields: { title: f.string().required(), related: f.reference('page') },
  })
  const label = defineType({ name: 'label', fields: { text: f.string().localized().required() } })

  async function localised() {
    const localeSchema = defineSchema({ types: [page, label], locales: ['en', 'de'] })
    const host = createHost(
      {
        schema: localeSchema,
        store: memoryStore({ capabilities: { drafts: false } }),
        plugins: [graphql({ onError: () => {} })],
      },
      { mode: 'local' },
    )
    const call = (name: string, input: unknown) => host.core.call(name, input, { actor: editor })
    await call('documents.create', { type: 'page', id: 'about', locale: 'en', document: { title: 'About' } })
    await call('documents.createTranslation', { id: 'about', locale: 'de', document: { title: 'Über uns' } })
    await call('documents.create', {
      type: 'label',
      id: 'hi',
      document: { text: { en: 'Hello', de: 'Hallo' } },
    })
    const handler = createHandler(host)
    return async (query: string) => {
      const response = await handler(
        new Request('http://localhost/plugins/graphql', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ query }),
        }),
      )
      return (await response.json()) as { data?: any; errors?: any[] }
    }
  }

  it('gives a localised field one value, in the default locale unless asked for another', async () => {
    const gql = await localised()
    const result = await gql('{ en: label(id: "hi") { text } de: label(id: "hi", locale: "de") { text } }')
    expect(result.errors).toBeUndefined()
    expect(result.data).toEqual({ en: { text: 'Hello' }, de: { text: 'Hallo' } })
  })

  it('lists the default locale unless asked for another', async () => {
    const gql = await localised()
    const en = await gql('{ allPage { items { title _locale } } }')
    expect(en.errors).toBeUndefined()
    expect(en.data.allPage.items).toEqual([{ title: 'About', _locale: 'en' }])
    const de = await gql('{ allPage(locale: "de") { items { title _locale } } }')
    expect(de.data.allPage.items).toEqual([{ title: 'Über uns', _locale: 'de' }])
  })

  it('reads a translation by its own id in its own locale', async () => {
    const gql = await localised()
    const all = await gql('{ allPage(locale: "de") { items { _id } } }')
    const id = all.data.allPage.items[0]._id as string
    const one = await gql(`{ page(id: "${id}") { title _locale } }`)
    expect(one.errors).toBeUndefined()
    expect(one.data.page).toEqual({ title: 'Über uns', _locale: 'de' })
  })
})
