import { tokenAuth } from '@vandracms/auth-token'
import { tokenSchema } from '@vandracms/auth-token/schema'
import {
  type Actor,
  createHost,
  defineSchema,
  defineType,
  f,
  type HostOptions,
  LOCAL_ACTOR,
  VandraError,
} from '@vandracms/core'
import { memoryStore } from '@vandracms/store-memory'
import { describe, expect, it } from 'vitest'
import { BUILTIN_ROLES, type RolesOptions, roles, rolesPolicy } from '../src/index.js'

const schema = defineSchema({
  types: [
    defineType({ name: 'post', fields: { title: f.string(), owner: f.string() } }),
    defineType({ name: 'settings', fields: { title: f.string() } }),
    defineType({ name: 'form', fields: { email: f.string() } }),
  ],
  plugins: [tokenSchema()],
})

const person = (id: string, claims: Record<string, unknown> = {}): Actor => ({ id, kind: 'person', claims })
const ada = person('test:ada', { roles: ['admin'] })
const grace = person('test:grace', { role: 'editor' })
const alan = person('test:alan', { roles: ['author'] })
const vera = person('test:vera', { roles: ['viewer'] })
const nobody = person('test:nobody')

async function failure(promise: Promise<unknown>): Promise<VandraError> {
  try {
    await promise
  } catch (error) {
    expect(error).toBeInstanceOf(VandraError)
    return error as VandraError
  }
  throw new Error('Expected it to fail.')
}

const throws = (run: () => unknown): string => {
  try {
    run()
  } catch (error) {
    expect(error).toBeInstanceOf(VandraError)
    return (error as Error).message
  }
  throw new Error('Expected it to throw.')
}

async function setup(options: RolesOptions = {}, host: HostOptions & { publicRead?: boolean } = {}) {
  const { publicRead, ...hostOptions } = host
  const created = createHost(
    {
      schema,
      store: memoryStore({ capabilities: { drafts: true } }),
      plugins: [tokenAuth(), roles(options)],
      ...(publicRead === false ? { publicRead: false } : {}),
    },
    { mode: 'hosted', ...hostOptions },
  )
  const as = (actor: Actor) => (name: string, input: unknown) => created.core.call(name, input, { actor })
  // Seed as admin: one published post by alan, one by grace, settings and a form entry.
  const admin = as(ada)
  for (const [type, id, document] of [
    ['post', 'mine', { title: 'Alan', owner: alan.id }],
    ['post', 'theirs', { title: 'Grace', owner: grace.id }],
    ['settings', 'settings', { title: 'Site' }],
    ['form', 'entry', { email: 'a@example.com' }],
  ] as const) {
    await admin('documents.create', { type, id, document })
    await admin('documents.publish', { documents: [{ id }] })
  }
  return { host: created, as }
}

const title = (value: string) => ({ patch: [{ set: { path: ['title'], value } }] })
const ids = (result: unknown) =>
  (result as { items: Array<{ _id: string }> }).items.map((item) => item._id).sort()

describe('built-in roles', () => {
  it('lets a viewer read published content but not drafts', async () => {
    const { as } = await setup()
    expect(ids(await as(vera)('documents.query', { from: 'post' }))).toEqual(['mine', 'theirs'])
    expect((await failure(as(vera)('documents.query', { from: 'post', perspective: 'draft' }))).code).toBe(
      'forbidden',
    )
    expect((await failure(as(vera)('documents.patch', { id: 'mine', ...title('x') }))).code).toBe('forbidden')
  })

  it('lets an author write drafts but not publish, unpublish or delete', async () => {
    const { as } = await setup()
    await as(alan)('documents.patch', { id: 'mine', ...title('Edited') })
    await as(alan)('documents.create', { type: 'post', document: { title: 'New' } })
    for (const [name, input] of [
      ['documents.publish', { documents: [{ id: 'mine' }] }],
      ['documents.unpublish', { id: 'mine' }],
      ['documents.delete', { id: 'mine' }],
    ] as const)
      expect((await failure(as(alan)(name, input))).code).toBe('forbidden')
  })

  it('lets an editor publish, and only an admin manage tokens or run system.check', async () => {
    const { as } = await setup()
    await as(grace)('documents.patch', { id: 'mine', ...title('Edited') })
    await as(grace)('documents.publish', { documents: [{ id: 'mine' }] })
    expect((await failure(as(grace)('authToken.create', { name: 'x' }))).code).toBe('forbidden')
    expect((await failure(as(grace)('system.check', {}))).code).toBe('forbidden')
    await as(ada)('authToken.create', { name: 'x' })
    await as(ada)('system.check', {})
  })

  it('gives a signed-in actor with no role nothing, and ignores roles it does not define', async () => {
    const { as } = await setup()
    const stranger = person('test:x', { roles: ['superuser'] })
    for (const actor of [nobody, stranger]) {
      expect((await failure(as(actor)('documents.query', { from: 'post' }))).code).toBe('forbidden')
      expect((await failure(as(actor)('documents.patch', { id: 'mine', ...title('x') }))).code).toBe(
        'forbidden',
      )
    }
    const floor = await setup({ signedIn: 'public' })
    expect(ids(await floor.as(nobody)('documents.query', { from: 'post' }))).toEqual(['mine', 'theirs'])
  })

  it('lets anonymous requests read published content by default, and nothing with anonymous: false', async () => {
    const open = await setup()
    expect(ids(await open.host.core.call('documents.query', { from: 'post' }))).toEqual(['mine', 'theirs'])
    const closed = await setup({ anonymous: false })
    expect((await failure(closed.host.core.call('documents.query', { from: 'post' }))).code).toBe(
      'unauthenticated',
    )
    expect(ids(await closed.as(vera)('documents.query', { from: 'post' }))).toEqual(['mine', 'theirs'])
  })

  it('keeps a private site private', async () => {
    const { host, as } = await setup({}, { publicRead: false })
    expect((await failure(host.core.call('documents.query', { from: 'post' }))).code).toBe('unauthenticated')
    expect(ids(await as(vera)('documents.query', { from: 'post' }))).toEqual(['mine', 'theirs'])
  })

  it('makes the local user an admin on a local server, unless told otherwise', async () => {
    const { as } = await setup({}, { mode: 'local' })
    await as(LOCAL_ACTOR)('documents.publish', { documents: [{ id: 'mine' }] })
    const narrow = await setup({ local: 'viewer' }, { mode: 'local' })
    expect(
      (await failure(narrow.as(LOCAL_ACTOR)('documents.patch', { id: 'mine', ...title('x') }))).code,
    ).toBe('forbidden')
  })
})

describe('type rules', () => {
  const options: RolesOptions = {
    roles: {
      author: { extends: 'author', types: { post: 'own', settings: 'read', form: false } },
      contractor: {
        extends: 'author',
        types: { post: { read: 'own', write: 'own' }, '*': false },
      },
      reviewer: {
        extends: 'viewer',
        can: ['documents.readDrafts', 'documents.publish'],
        types: { settings: 'published' },
      },
      fixer: {
        extends: 'editor',
        types: { post: { only: ['documents.patch'] }, settings: { except: ['documents.publish'] } },
      },
    },
  }

  it('limits an author to writing their own posts and reading settings', async () => {
    const { as } = await setup(options)
    await as(alan)('documents.patch', { id: 'mine', ...title('Mine') })
    expect((await failure(as(alan)('documents.patch', { id: 'theirs', ...title('x') }))).code).toBe(
      'forbidden',
    )
    // Giving a post away is a write to someone else's post.
    expect(
      (
        await failure(
          as(alan)('documents.patch', { id: 'mine', patch: [{ set: { path: ['owner'], value: grace.id } }] }),
        )
      ).code,
    ).toBe('forbidden')
    await as(alan)('documents.create', { type: 'post', document: { title: 'New', owner: alan.id } })
    expect(
      (
        await failure(
          as(alan)('documents.create', { type: 'post', document: { title: 'New', owner: grace.id } }),
        )
      ).code,
    ).toBe('forbidden')
    expect(ids(await as(alan)('documents.query', { from: 'settings' }))).toEqual(['settings'])
    expect((await failure(as(alan)('documents.patch', { id: 'settings', ...title('x') }))).code).toBe(
      'forbidden',
    )
    expect(ids(await as(alan)('documents.query', { from: 'form' }))).toEqual([])
  })

  it("filters reads to the actor's own documents, before the query runs", async () => {
    const { as } = await setup(options)
    const contractor = person('test:carl', { roles: ['contractor'] })
    const admin = as(ada)
    await admin('documents.create', {
      type: 'post',
      id: 'carls',
      document: { title: 'Carl', owner: contractor.id },
    })
    await admin('documents.publish', { documents: [{ id: 'carls' }] })
    const listed = (await as(contractor)('documents.query', { from: 'post', count: true })) as {
      count: number
    }
    expect(ids(listed)).toEqual(['carls'])
    expect(listed.count).toBe(1)
    expect(await as(contractor)('documents.get', { id: 'mine' })).toEqual({ document: null })
    expect(ids(await as(contractor)('documents.query', { from: 'settings' }))).toEqual([])
    expect(ids(await as(contractor)('documents.query', { from: 'post', perspective: 'draft' }))).toEqual([
      'carls',
    ])
  })

  it('reads only published settings under a "published" rule', async () => {
    const { as } = await setup(options)
    const reviewer = person('test:rev', { roles: ['reviewer'] })
    expect(ids(await as(reviewer)('documents.query', { from: 'post', perspective: 'draft' }))).toEqual([
      'mine',
      'theirs',
    ])
    expect(ids(await as(reviewer)('documents.query', { from: 'settings', perspective: 'draft' }))).toEqual([])
  })

  it('narrows operations per type with only and except', async () => {
    const { as } = await setup(options)
    const fixer = person('test:fix', { roles: ['fixer'] })
    await as(fixer)('documents.patch', { id: 'mine', ...title('Fixed') })
    expect((await failure(as(fixer)('documents.publish', { documents: [{ id: 'mine' }] }))).code).toBe(
      'forbidden',
    )
    await as(fixer)('documents.patch', { id: 'settings', ...title('Fixed') })
    expect((await failure(as(fixer)('documents.publish', { documents: [{ id: 'settings' }] }))).code).toBe(
      'forbidden',
    )
    await as(fixer)('documents.delete', { id: 'entry' })
  })

  it('does not let two roles add up to more than either', async () => {
    const { as } = await setup({
      roles: {
        // May publish, but posts are read-only to it.
        publisher: {
          extends: 'viewer',
          can: ['documents.readDrafts', 'documents.publish'],
          types: { post: 'read' },
        },
        // May write posts, but not publish.
        writer: { extends: 'author' },
      },
    })
    const both = person('test:both', { roles: ['publisher', 'writer'] })
    await as(both)('documents.patch', { id: 'mine', ...title('x') })
    expect((await failure(as(both)('documents.publish', { documents: [{ id: 'mine' }] }))).code).toBe(
      'forbidden',
    )
    await as(both)('documents.patch', { id: 'settings', ...title('x') })
    await as(both)('documents.publish', { documents: [{ id: 'settings' }] })
  })

  it('answers system.permissions from the roles', async () => {
    const { as } = await setup(options)
    const answer = (await as(alan)('system.permissions', { id: 'theirs' })) as {
      permissions: string[]
      types: Array<{ name: string; read: string; readDrafts?: string }>
      document: { operations: Record<string, boolean> }
    }
    expect(answer.permissions).toContain('documents.patch')
    expect(answer.permissions).not.toContain('documents.publish')
    expect(answer.document.operations['documents.patch']).toBe(false)
    expect(answer.types.find((type) => type.name === 'form')).toEqual({
      name: 'form',
      read: 'none',
      readDrafts: 'none',
    })
    const mine = (await as(alan)('system.permissions', { id: 'mine' })) as typeof answer
    expect(mine.document.operations['documents.patch']).toBe(true)
  })
})

describe('where roles come from', () => {
  it('reads members, assign and signedIn as well as claims', async () => {
    const policy = rolesPolicy({
      members: { 'test:m': 'editor' },
      assign: (actor) => (actor.id.endsWith('@corp') ? ['author'] : undefined),
      signedIn: 'viewer',
    })
    expect(policy.rolesOf(person('test:m'))).toEqual(['editor', 'viewer'])
    expect(policy.rolesOf(person('x@corp'))).toEqual(['viewer', 'author'])
    expect(policy.rolesOf(person('test:n', { role: 'admin', roles: ['author', 'nope'] }))).toEqual([
      'author',
      'admin',
      'viewer',
    ])
    const { as } = await setup({ members: { [nobody.id]: 'editor' } })
    await as(nobody)('documents.publish', { documents: [{ id: 'mine' }] })
  })

  it('refuses a role assign returns that is not defined', () => {
    const policy = rolesPolicy({ assign: () => 'nope' })
    expect(() => policy.permits!(nobody, 'documents.read')).toThrow('"assign" returned the role "nope"')
  })
})

describe('tokens', () => {
  it('keeps a token to its scope, and lets roles on it narrow but not widen it', async () => {
    const { host, as } = await setup()
    const made = (await as(ada)('authToken.create', { name: 'Agent', scope: 'draft' })) as { token: string }
    const actor = await host.authenticate(
      new Request('https://cms.example.com/v1/op/x', { headers: { authorization: `Bearer ${made.token}` } }),
    )
    await as(actor)('documents.patch', { id: 'theirs', ...title('By token') })
    expect((await failure(as(actor)('documents.publish', { documents: [{ id: 'theirs' }] }))).code).toBe(
      'forbidden',
    )
    const narrowed = { ...actor, claims: { ...actor.claims, roles: ['viewer'] } }
    expect((await failure(as(narrowed)('documents.patch', { id: 'theirs', ...title('x') }))).code).toBe(
      'forbidden',
    )
    const widened = { ...actor, claims: { ...actor.claims, roles: ['admin'] } }
    expect((await failure(as(widened)('documents.publish', { documents: [{ id: 'theirs' }] }))).code).toBe(
      'forbidden',
    )
  })

  it('holds a new token to the type and owner rules of whoever made it', async () => {
    const minter = { extends: 'editor', can: ['authToken.manage'] }
    const { host, as } = await setup({
      roles: {
        barred: { ...minter, types: { form: false } },
        published: { ...minter, types: { post: 'published' } },
        readonly: { ...minter, types: { post: 'read' } },
        owned: { ...minter, types: { post: { read: 'own', write: 'own' } } },
      },
      // Roles given by id reach the token too, not only those in the claims.
      members: { 'test:barred': 'barred' },
    })
    const tokenOf = async (maker: Actor) => {
      const made = (await as(maker)('authToken.create', { name: 'x', scope: 'write' })) as { token: string }
      return as(
        await host.authenticate(
          new Request('https://cms.example.com/', { headers: { authorization: `Bearer ${made.token}` } }),
        ),
      )
    }
    const read = async (call: ReturnType<typeof as>, id: string, perspective = 'published') =>
      ((await call('documents.get', { id, perspective })) as { document: unknown }).document

    const barred = await tokenOf(person('test:barred'))
    expect(await read(barred, 'entry')).toBeNull()
    expect(await read(barred, 'mine')).toMatchObject({ title: 'Alan' })

    await as(ada)('documents.patch', { id: 'mine', ...title('Secret draft') })
    const published = await tokenOf(person('test:p', { roles: ['published'] }))
    expect(JSON.stringify(await read(published, 'mine', 'draft'))).not.toContain('Secret draft')

    const readonly = await tokenOf(person('test:r', { roles: ['readonly'] }))
    expect(await read(readonly, 'mine')).toMatchObject({ title: 'Alan' })
    expect((await failure(readonly('documents.patch', { id: 'mine', ...title('x') }))).code).toBe('forbidden')

    const owned = await tokenOf(person('test:o', { roles: ['owned'] }))
    expect(await read(owned, 'mine')).toBeNull()
  })

  it('gives a token nothing when its roles are no longer defined', () => {
    const token: Actor = { id: 'token:abc', kind: 'agent', claims: { scope: 'write', roles: ['renamed'] } }
    const policy = rolesPolicy()
    expect(policy.permits!(token, 'documents.read')).toBe(false)
    expect(policy.read!(token, 'post', { perspective: 'published' })).toBe(false)
    const plain: Actor = { ...token, claims: { scope: 'write' } }
    expect(policy.permits!(plain, 'documents.read')).toBe(true)
  })

  it('holds a person with a scope claim to their roles', async () => {
    const { as } = await setup()
    const claimed = person('test:claimed', { scope: 'write' })
    expect((await failure(as(claimed)('documents.patch', { id: 'mine', ...title('x') }))).code).toBe(
      'forbidden',
    )
    const narrowed = person('test:narrow', { scope: 'read', roles: ['editor'] })
    expect((await failure(as(narrowed)('documents.patch', { id: 'mine', ...title('x') }))).code).toBe(
      'forbidden',
    )
  })

  it('lets a preview link read published content only as an anonymous request could', () => {
    const policy = rolesPolicy({ roles: { public: { can: ['documents.read'], types: { form: false } } } })
    const preview: Actor = { id: 'preview:abc', kind: 'system', claims: { preview: 'entry' } }
    expect(policy.read!(preview, 'form', { perspective: 'published' })).toBe(false)
    expect(policy.read!(preview, 'post', { perspective: 'published' })).toBe(true)
    expect(policy.read!(preview, 'form', { perspective: 'draft' })).toBe(true)
    expect(
      policy.write!(preview, 'documents.patch', { id: 'x', type: 'post', stored: null, proposed: null }),
    ).toBe(false)
  })

  it('does not let an author mint tokens', async () => {
    const { as } = await setup()
    expect((await failure(as(alan)('authToken.create', { name: 'x', scope: 'draft' }))).code).toBe(
      'forbidden',
    )
  })
})

describe('startup checks', () => {
  it('names a misspelt core permission and suggests the right one', () => {
    expect(throws(() => roles({ roles: { x: { can: ['documents.publsh'] } } }))).toMatch(
      /"documents.publsh", which no operation uses. Did you mean "documents.publish"\?/,
    )
    expect(throws(() => roles({ roles: { x: { types: { post: { only: ['documents.pach'] } } } } }))).toMatch(
      'Did you mean "documents.patch"',
    )
    expect(throws(() => roles({ roles: { x: { can: ['publish'] } } }))).toMatch('not a permission name')
    // Plugin permissions cannot be checked before the operations are registered.
    expect(() => roles({ roles: { x: { can: ['authToken.manage', 'seo.*'] } } })).not.toThrow()
  })

  it('checks plugin permissions at startup, once the operations are registered', () => {
    const start = (can: string[], withTokens = true) =>
      createHost(
        {
          schema,
          store: memoryStore(),
          plugins: [...(withTokens ? [tokenAuth()] : []), roles({ roles: { x: { can } } })],
        },
        { mode: 'local' },
      )
    expect(() => start(['authToken.manage', 'seo.*'])).not.toThrow()
    expect(throws(() => start(['authToken.manage'], false))).toMatch(
      /"authToken.manage", which no registered operation uses/,
    )
    expect(throws(() => start(['authToken.manag']))).toMatch('Did you mean "authToken.manage"')
  })

  it('reports the roles it finds in system.permissions', async () => {
    const host = createHost(
      { schema, store: memoryStore(), plugins: [roles({ members: { 'test:nobody': 'editor' } })] },
      { mode: 'local' },
    )
    const { actor } = await host.core.call('system.permissions', {}, { actor: person('test:nobody') })
    expect(actor.roles).toEqual(['editor'])
  })

  it('refuses unknown roles, cycles and unknown keys', () => {
    expect(throws(() => roles({ members: { a: 'boss' } }))).toMatch('"members" for "a" names the role "boss"')
    expect(throws(() => roles({ anonymous: 'boss' }))).toMatch('"anonymous" names the role "boss"')
    expect(throws(() => roles({ roles: { a: { extends: 'b' }, b: { extends: 'a' } } }))).toMatch(
      'extends itself',
    )
    expect(throws(() => roles({ roles: { a: { extends: 'nope' } } }))).toMatch('"nope", which is not defined')
    expect(throws(() => roles({ roles: { a: { allow: [] } as never } }))).toMatch('unknown key "allow"')
    expect(throws(() => roles({ roles: { a: { types: { post: 'write' as never } } } }))).toMatch(
      'must be false, "read", "published", "own" or an object',
    )
    expect(throws(() => roles({ owner: '_updatedBy' }))).toMatch('"owner" must be the name')
  })

  it('lets a role extend the built-in role of its own name', () => {
    const policy = rolesPolicy({ roles: { author: { extends: 'author', cannot: ['documents.create'] } } })
    const author = person('test:a', { role: 'author' })
    expect(policy.permits!(author, 'documents.patch')).toBe(true)
    expect(policy.permits!(author, 'documents.create')).toBe(false)
    expect(Object.keys(BUILTIN_ROLES)).toEqual(['public', 'viewer', 'author', 'editor', 'admin'])
  })
})
