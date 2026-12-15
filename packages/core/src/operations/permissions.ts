/**
 * What roles need from core (M3): the list of every permission and the
 * operations that need it, the roles an actor carries, and an operation the
 * Studio asks "what may I do?" with, so it can hide what would be refused.
 *
 * The answers are hints for drawing a screen. Every operation still checks
 * its permission and the write rule when it runs.
 */
import type { Actor, StoredDocument } from '../document.js'
import { isAnonymous, READ_DOCUMENTS, READ_DRAFTS, SYSTEM_INFO, type WriteTarget } from './access.js'
import { type AnyOperation, defineOperation } from './define.js'
import { idInput } from './documents/schemas.js'
import { loadCopies, notFound, readableIds, workingPerspective } from './documents/shared.js'
import { s } from './input.js'
import type { OperationRegistry } from './registry.js'

/** The claim an auth plugin puts an actor's roles in: a list of role names. */
export const ROLES_CLAIM = 'roles'

/**
 * The roles an actor carries: `claims.roles` when it is a list of strings,
 * plus `claims.role` when it is one string. Role plugins read roles through
 * this, so an auth plugin may use either form.
 */
export function actorRoles(actor: Actor): string[] {
  const roles = new Set<string>()
  const list = actor.claims[ROLES_CLAIM]
  if (Array.isArray(list)) for (const role of list) if (typeof role === 'string' && role) roles.add(role)
  const one = actor.claims.role
  if (typeof one === 'string' && one) roles.add(one)
  return [...roles]
}

/** A permission and the operations that need it. */
export interface PermissionInfo {
  permission: string
  /** The registered operations whose permission it is. */
  operations: string[]
  /** Set for `documents.readDrafts`: the operations that also need it whenever they can return drafts. */
  alsoNeededBy?: string[]
}

/**
 * Every permission the registered operations use, with those operations, in
 * registration order. `documents.read`, `documents.readDrafts` and
 * `system.info` are always listed. A role plugin checks its grants against
 * this list, so a misspelt permission is an error at startup.
 */
export function listPermissions(registry: OperationRegistry): PermissionInfo[] {
  const byPermission = new Map<string, PermissionInfo>()
  const entry = (permission: string) => {
    const found = byPermission.get(permission)
    if (found) return found
    const created: PermissionInfo = { permission, operations: [] }
    byPermission.set(permission, created)
    return created
  }
  entry(READ_DOCUMENTS)
  entry(READ_DRAFTS).alsoNeededBy = []
  entry(SYSTEM_INFO)
  for (const operation of registry.list()) {
    entry(operation.permission).operations.push(operation.name)
    if (operation.readsDrafts) byPermission.get(READ_DRAFTS)!.alsoNeededBy!.push(operation.name)
  }
  return [...byPermission.values()]
}

type Reach = 'all' | 'some' | 'none'

const reachOutput = s.enum(['all', 'some', 'none'])

/** The document operations `system.permissions` answers for one document, with the write each would make. */
const DOCUMENT_WRITES: ReadonlyArray<{
  operation: string
  target(copies: {
    draft: StoredDocument | null
    published: StoredDocument | null
    current: StoredDocument
  }): {
    stored: StoredDocument | null
    proposed: StoredDocument | null
  }
}> = [
  { operation: 'documents.patch', target: (c) => ({ stored: c.current, proposed: c.current }) },
  {
    operation: 'documents.publish',
    target: (c) => ({ stored: c.published, proposed: c.draft ?? c.current }),
  },
  { operation: 'documents.unpublish', target: (c) => ({ stored: c.published ?? c.current, proposed: null }) },
  {
    operation: 'documents.discardDraft',
    target: (c) => ({ stored: c.draft ?? c.current, proposed: c.published }),
  },
  { operation: 'documents.delete', target: (c) => ({ stored: c.current, proposed: null }) },
  { operation: 'documents.restore', target: (c) => ({ stored: c.current, proposed: c.current }) },
  { operation: 'documents.createTranslation', target: (c) => ({ stored: null, proposed: c.current }) },
]

function needsDrafts(operation: AnyOperation): boolean {
  return operation.readsDrafts === true || typeof operation.readsDrafts === 'function'
}

export const permissions = defineOperation({
  name: 'system.permissions',
  description:
    'What you may do here: the permissions you hold, the operations you can run, how much of each document type you can read, and, given a document id, which document operations the access rules would let you run on it. Use it to decide what to offer; every operation still checks when it runs. Needs no permission.',
  input: s.object({
    id: idInput()
      .optional()
      .describe('A document to ask about. Its operations are answered against its current copies.'),
  }),
  output: s.object({
    actor: s.object({
      id: s.string(),
      anonymous: s.boolean(),
      roles: s.array(s.string()).describe('From claims.roles and claims.role.'),
    }),
    permissions: s
      .array(s.string())
      .describe('The permissions you hold, out of every one the operations use.'),
    operations: s.array(s.string()).describe('The operations you hold the permission for.'),
    types: s.array(
      s.object({
        name: s.string(),
        read: reachOutput.describe('Published documents: all of them, some (a filter applies) or none.'),
        readDrafts: reachOutput
          .optional()
          .describe('The draft perspective. Left out on a store without drafts.'),
      }),
    ),
    document: s
      .object({
        id: s.string(),
        type: s.string(),
        operations: s
          .custom<Record<string, boolean>>({ jsonSchema: { type: 'object' } })
          .describe('For each document operation registered here, whether you may run it on this document.'),
      })
      .optional(),
  }),
  permission: SYSTEM_INFO,
  mutates: false,
  idempotent: true,
  async run(ctx, input) {
    const { access, actor } = ctx
    const known = listPermissions(ctx.operations)
    const held = known.map((entry) => entry.permission).filter((permission) => access.permits(permission))
    const runnable = ctx.operations.list().filter((operation) => access.permits(operation.permission))
    const draftsHeld = access.permits(READ_DRAFTS)
    const reach = (rule: ReturnType<typeof access.read>): Reach =>
      rule === true ? 'all' : rule === false ? 'none' : 'some'

    const types = Object.keys(ctx.schema.types).map((name) => {
      const read: Reach = access.permits(READ_DOCUMENTS)
        ? reach(access.read(name, { perspective: 'published' }))
        : 'none'
      if (!ctx.capabilities.drafts) return { name, read }
      const readDrafts: Reach = draftsHeld ? reach(access.read(name, { perspective: 'draft' })) : 'none'
      return { name, read, readDrafts }
    })

    let document: { id: string; type: string; operations: Record<string, boolean> } | undefined
    if (input.id !== undefined) {
      const [copies] = await loadCopies(ctx, [input.id])
      const perspective = workingPerspective(ctx)
      const current = copies?.current
      // Asking about a document you cannot read is the same as asking about one that is not there.
      const canRead = perspective === 'draft' ? draftsHeld : access.permits(READ_DOCUMENTS)
      if (!current || !canRead || !(await readableIds(ctx, [current], perspective)).has(input.id))
        throw notFound(input.id)
      const operations: Record<string, boolean> = {}
      const localized = ctx.schema.types[current._type]?.localized === true
      for (const { operation: name, target } of DOCUMENT_WRITES) {
        const operation = ctx.operations.get(name)
        if (!operation) continue
        if (name === 'documents.createTranslation' && !localized) continue
        let allowed =
          access.permits(operation.permission) &&
          (!needsDrafts(operation) || !ctx.capabilities.drafts || draftsHeld)
        if (allowed) {
          const writeTarget: WriteTarget = {
            id: current._id,
            type: current._type,
            ...target({ draft: copies.draft, published: copies.published, current }),
          }
          try {
            access.assertWrite(name, writeTarget)
          } catch {
            allowed = false
          }
        }
        operations[name] = allowed
      }
      document = { id: current._id, type: current._type, operations }
    }

    return {
      actor: { id: actor.id, anonymous: isAnonymous(actor), roles: actorRoles(actor) },
      permissions: held,
      operations: runnable.map((operation) => operation.name),
      types,
      ...(document ? { document } : {}),
    }
  },
})
