/**
 * `@vandracms/auth-token`: API and agent tokens (spec sections 07, 08 and 10).
 *
 * A token is sent as `Authorization: Bearer vat_...`. It carries an action
 * scope (`read`, `draft` or `write`) and optionally the document types it is
 * limited to. The default access policy reads both from the actor's claims.
 * It also carries the roles its creator held, so that a role plugin holds it
 * to the same rules as them.
 * Tokens are stored hashed, as documents of the plugin's own type, and new
 * tokens default to `draft`.
 *
 * ```ts
 * // vandra.config.ts
 * plugins: [tokenAuth()]
 * // schema.ts
 * plugins: [tokenSchema()]   // from '@vandracms/auth-token/schema'
 * ```
 */
import {
  type Actor,
  type ActorProfile,
  type AuthProvider,
  defineOperation,
  definePlugin,
  type OperationContext,
  pluginActor,
  READ_DOCUMENTS,
  READ_DRAFTS,
  ROLES_CLAIM,
  type ServerPlugin,
  type StoredDocument,
  s,
  VandraError,
} from '@vandracms/core'
import { PLUGIN_NAME, PREFIX, SCHEMA_IMPORT, SCOPES, TOKEN_TYPE, type TokenScope } from './schema.js'
import {
  hashToken,
  newToken,
  newTokenId,
  parseToken,
  sameHash,
  TOKEN_ID_PATTERN,
  TOKEN_PREFIX,
} from './token.js'

export { SCOPES, TOKEN_TYPE, type TokenScope } from './schema.js'
export { hashToken, newToken, newTokenId, parseToken, TOKEN_PREFIX } from './token.js'

/** Managing tokens: creating, listing and revoking them. Never held by a token. */
export const MANAGE_TOKENS = 'authToken.manage'
/** The id of the actor a token stands for is this and the token's id. */
export const ACTOR_PREFIX = 'token:'

/** A token kept in the config, usually read from the environment, for stores you cannot write to. */
export interface StaticToken {
  /** Lowercase letters, digits and `-`. It is the middle part of the token. */
  id: string
  /** Shown in history. */
  name: string
  /** `hashToken(token)`. */
  hash: string
  scope: TokenScope
  types?: readonly string[]
}

export interface TokenAuthOptions {
  /**
   * Keep tokens as documents, made with the `authToken.create` operation.
   * Needs `tokenSchema()` in `schema.ts`. Defaults to `true`. With `false`,
   * only `tokens` are accepted and the plugin has no operations.
   */
  stored?: boolean
  /** Tokens from the config. Checked before stored ones. */
  tokens?: readonly StaticToken[]
  /** The clock, in milliseconds. For tests. */
  now?: () => number
}

/** A stored or static token, as the plugin works with it. */
interface TokenRecord {
  id: string
  name: string
  hash: string
  scope: TokenScope
  types?: string[]
  roles?: string[]
  createdBy?: string
  createdAt?: string
  expiresAt?: string
  revokedAt?: string
}

const SELF = pluginActor(PLUGIN_NAME).id

function refused(): never {
  // One message for every reason, so a caller learns nothing about which part was wrong.
  throw new VandraError('unauthenticated', 'The API token is not valid. It may have been revoked or expired.')
}

function isScope(value: unknown): value is TokenScope {
  return typeof value === 'string' && (SCOPES as readonly string[]).includes(value)
}

function strings(value: readonly unknown[]): string[] {
  return value.filter((item): item is string => typeof item === 'string')
}

function fromDocument(doc: StoredDocument): TokenRecord | undefined {
  if (doc._type !== TOKEN_TYPE || typeof doc.hash !== 'string' || !isScope(doc.scope)) return undefined
  return {
    id: doc._id,
    name: typeof doc.name === 'string' ? doc.name : doc._id,
    hash: doc.hash,
    scope: doc.scope,
    ...(Array.isArray(doc.types) ? { types: strings(doc.types) } : {}),
    ...(Array.isArray(doc.roles) ? { roles: strings(doc.roles) } : {}),
    ...(typeof doc.createdBy === 'string' ? { createdBy: doc.createdBy } : {}),
    ...(doc._createdAt ? { createdAt: doc._createdAt } : {}),
    ...(typeof doc.expiresAt === 'string' ? { expiresAt: doc.expiresAt } : {}),
    ...(typeof doc.revokedAt === 'string' ? { revokedAt: doc.revokedAt } : {}),
  }
}

function actorFor(token: TokenRecord): Actor {
  return {
    id: `${ACTOR_PREFIX}${token.id}`,
    kind: 'agent',
    name: token.name,
    claims: {
      scope: token.scope,
      token: token.id,
      ...(token.types ? { types: [...token.types] } : {}),
      ...(token.roles ? { [ROLES_CLAIM]: [...token.roles] } : {}),
    },
  }
}

/**
 * The default policy's type limit, for every actor that carries one: this
 * plugin's tokens, and the preview tokens core makes from them.
 */
function withinTypes(actor: Actor, type: string): boolean {
  const types = actor.claims.types
  return Array.isArray(types) ? types.includes(type) : true
}

/** The bearer token of a request, when it is one of ours. Query parameters are never read. */
function bearerOf(request: Request): string | undefined {
  const header = request.headers.get('authorization')
  if (!header) return undefined
  const match = /^Bearer[ \t]+(\S+)[ \t]*$/i.exec(header)
  return match?.[1]?.startsWith(TOKEN_PREFIX) ? match[1] : undefined
}

/** Tokens cannot manage tokens, and nor can anything that is not a person. */
function assertManager(ctx: OperationContext): void {
  if (
    ctx.actor.kind !== 'person' ||
    ctx.actor.claims.token !== undefined ||
    ctx.actor.claims.scope !== undefined
  )
    throw new VandraError(
      'forbidden',
      'Only a person who is signed in can manage API tokens. A token cannot.',
    )
}

/** What the creator of a token of each scope must hold themselves. */
const SCOPE_NEEDS: Record<TokenScope, readonly string[]> = {
  read: [READ_DOCUMENTS],
  draft: [READ_DOCUMENTS, READ_DRAFTS, 'documents.create', 'documents.patch'],
  write: [
    READ_DOCUMENTS,
    READ_DRAFTS,
    'documents.create',
    'documents.patch',
    'documents.publish',
    'documents.delete',
  ],
}

const tokenInfo = s.object({
  id: s.string(),
  name: s.string(),
  scope: s.enum(SCOPES),
  types: s.array(s.string()).optional(),
  roles: s
    .array(s.string())
    .optional()
    .describe("Its creator's roles when it was made, which it is held to."),
  createdBy: s.string().optional(),
  createdAt: s.string().optional(),
  expiresAt: s.string().optional(),
  revokedAt: s.string().optional(),
})

function info(token: TokenRecord) {
  const { hash: _hash, ...rest } = token
  return rest
}

async function loadStored(ctx: OperationContext, id: string): Promise<StoredDocument | undefined> {
  const [doc] = await ctx.store.get([id], { perspective: 'published' })
  return doc && doc._type === TOKEN_TYPE ? doc : undefined
}

function operations(now: () => number) {
  const create = defineOperation({
    name: 'authToken.create',
    description:
      'Create an API token. The token is in the result and is never shown again: only its hash is kept. Scope "read" reads published content, "draft" also reads and writes drafts, "write" also publishes, unpublishes and deletes. The default is "draft". "types" limits the token to those document types.',
    input: s.object({
      name: s.string().min(1).max(200).describe('What the token is for, such as "Build server".'),
      scope: s.enum(SCOPES).optional(),
      types: s.array(s.string().min(1).max(200)).max(100).optional(),
      expiresInDays: s.number().int().min(1).max(3650).optional(),
    }),
    output: s.object({
      token: s.string().describe('The token. Store it now: it cannot be read again.'),
      info: tokenInfo,
    }),
    permission: MANAGE_TOKENS,
    mutates: true,
    async run(ctx, input) {
      assertManager(ctx)
      const types = input.types ? [...new Set(input.types)] : undefined
      for (const type of types ?? [])
        if (!Object.hasOwn(ctx.schema.types, type) || type === TOKEN_TYPE)
          throw new VandraError('validation', `"${type}" is not a document type in the schema.`, {
            path: ['types'],
          })
      const scope = input.scope ?? 'draft'
      // Nobody hands out more than they hold, so a role plugin's limits carry over to the tokens people make.
      for (const permission of SCOPE_NEEDS[scope])
        if (!ctx.access.permits(permission))
          throw new VandraError(
            'forbidden',
            `You cannot create a "${scope}" token without "${permission}" yourself.`,
            {
              path: ['scope'],
            },
          )
      for (const type of types ?? [])
        if (ctx.access.read(type, { perspective: 'published' }) === false)
          throw new VandraError(
            'forbidden',
            `You cannot create a token for "${type}", which you cannot read.`,
            {
              path: ['types'],
            },
          )
      // The permissions above say nothing about rules per type or per owner. The roles do, so the token carries them.
      const roles = ctx.access.roles()
      const id = newTokenId()
      const token = newToken(id)
      const stamp = ctx.now()
      const record: TokenRecord = {
        id,
        name: input.name,
        hash: await hashToken(token),
        scope,
        ...(types ? { types } : {}),
        ...(roles.length ? { roles } : {}),
        createdBy: ctx.actor.id,
        createdAt: stamp,
        ...(input.expiresInDays
          ? { expiresAt: new Date(now() + input.expiresInDays * 86_400_000).toISOString() }
          : {}),
      }
      const { id: _id, createdAt: _at, ...fields } = record
      const doc: StoredDocument = {
        _id: id,
        _type: TOKEN_TYPE,
        _rev: '',
        _createdAt: stamp,
        _updatedAt: stamp,
        _updatedBy: ctx.actor.id,
        ...fields,
      }
      const result = await ctx.write([{ op: 'create', doc, perspective: 'published' }], {
        actor: ctx.actor.id,
        operation: ctx.operation,
      })
      if (!result.ok) throw new VandraError('internal', 'The token could not be stored.')
      return { token, info: info(record) }
    },
  })

  const list = defineOperation({
    name: 'authToken.list',
    description: 'The API tokens, revoked ones included. Tokens themselves are never shown.',
    input: s.object({}),
    output: s.object({ tokens: s.array(tokenInfo) }),
    permission: MANAGE_TOKENS,
    mutates: false,
    idempotent: true,
    async run(ctx) {
      assertManager(ctx)
      const tokens: ReturnType<typeof info>[] = []
      for await (const doc of ctx.store.list(TOKEN_TYPE, { perspective: 'published' })) {
        const record = fromDocument(doc)
        if (record) tokens.push(info(record))
      }
      tokens.sort((a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? '') || a.id.localeCompare(b.id))
      return { tokens }
    },
  })

  const revoke = defineOperation({
    name: 'authToken.revoke',
    description:
      'Revoke an API token by its id. It stops working at once. The record is kept so history still shows its name.',
    input: s.object({ id: s.string().pattern(TOKEN_ID_PATTERN) }),
    output: s.object({ info: tokenInfo }),
    permission: MANAGE_TOKENS,
    mutates: true,
    destructive: true,
    idempotent: true,
    async run(ctx, input) {
      assertManager(ctx)
      const doc = await loadStored(ctx, input.id)
      const record = doc && fromDocument(doc)
      if (!doc || !record)
        throw new VandraError('not_found', `There is no API token with the id "${input.id}".`, {
          details: { id: input.id },
        })
      if (record.revokedAt) return { info: info(record) }
      const stamp = ctx.now()
      const next: StoredDocument = { ...doc, revokedAt: stamp, _updatedAt: stamp, _updatedBy: ctx.actor.id }
      const result = await ctx.write(
        [{ op: 'replace', doc: next, perspective: 'published', ifRev: doc._rev }],
        {
          actor: ctx.actor.id,
          operation: ctx.operation,
        },
      )
      if (!result.ok)
        throw new VandraError('conflict', 'The token changed while it was being revoked. Try again.')
      return { info: info({ ...record, revokedAt: stamp }) }
    },
  })

  return [create, list, revoke]
}

function checkStatic(tokens: readonly StaticToken[]): Map<string, TokenRecord> {
  const found = new Map<string, TokenRecord>()
  for (const token of tokens) {
    const where = `tokenAuth: the token "${String(token?.id)}"`
    if (typeof token?.id !== 'string' || !TOKEN_ID_PATTERN.test(token.id))
      throw new VandraError('invalid_schema', `${where} needs an id of lowercase letters, digits and "-".`)
    if (found.has(token.id)) throw new VandraError('invalid_schema', `${where} is listed twice.`)
    if (typeof token.hash !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(token.hash))
      throw new VandraError('invalid_schema', `${where} needs "hash": the value of hashToken(token).`)
    if (!isScope(token.scope))
      throw new VandraError('invalid_schema', `${where} needs a "scope" of read, draft or write.`)
    if (typeof token.name !== 'string' || !token.name.trim())
      throw new VandraError('invalid_schema', `${where} needs a "name".`)
    found.set(token.id, {
      id: token.id,
      name: token.name,
      hash: token.hash,
      scope: token.scope,
      ...(token.types ? { types: [...token.types] } : {}),
    })
  }
  return found
}

/** The token plugin. List `tokenSchema()` in `schema.ts` too, unless `stored` is `false`. */
export function tokenAuth(options: TokenAuthOptions = {}): ServerPlugin {
  const stored = options.stored ?? true
  const now = options.now ?? Date.now
  const statics = checkStatic(options.tokens ?? [])

  const auth: AuthProvider = {
    async authenticate(request, context) {
      const token = bearerOf(request)
      if (token === undefined) return null
      const id = parseToken(token)
      if (id === undefined) refused()
      let record = statics.get(id)
      if (!record && stored) {
        const [doc] = await context.core.store.get([id], { perspective: 'published' })
        record = doc ? fromDocument(doc) : undefined
      }
      // Hash even when there is no record, so a missing id takes as long as a wrong secret.
      const hash = await hashToken(token)
      if (!record || !sameHash(hash, record.hash)) refused()
      if (record.revokedAt) refused()
      if (record.expiresAt && Date.parse(record.expiresAt) <= now()) refused()
      return actorFor(record)
    },
    async resolveActors(ids, context) {
      const wanted = ids
        .filter((id) => id.startsWith(ACTOR_PREFIX))
        .map((id) => id.slice(ACTOR_PREFIX.length))
      const profiles: ActorProfile[] = []
      const missing: string[] = []
      for (const id of wanted) {
        const known = statics.get(id)
        if (known) profiles.push({ id: `${ACTOR_PREFIX}${id}`, name: known.name })
        else if (TOKEN_ID_PATTERN.test(id)) missing.push(id)
      }
      if (stored && missing.length) {
        const docs = await context.core.store.get(missing, { perspective: 'published' })
        for (const doc of docs) {
          const record = doc ? fromDocument(doc) : undefined
          if (record) profiles.push({ id: `${ACTOR_PREFIX}${record.id}`, name: record.name })
        }
      }
      return profiles
    },
  }

  return definePlugin({
    name: PLUGIN_NAME,
    prefix: PREFIX,
    ...(stored ? { schema: { import: SCHEMA_IMPORT }, operations: operations(now) } : {}),
    auth,
    access: {
      // Token documents are the plugin's alone: nobody reads or writes them
      // through documents.*. A token's own type limit is applied here as well,
      // because a plugin's access rules take the place of the default policy's.
      read: (actor, type) => (type === TOKEN_TYPE ? actor.id === SELF : withinTypes(actor, type)),
      write: (actor, _operation, doc) =>
        doc.type === TOKEN_TYPE ? actor.id === SELF : withinTypes(actor, doc.type),
    },
  })
}
