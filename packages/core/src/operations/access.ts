/**
 * Access control (spec section 08). A policy has a read half and a write half,
 * because reading and writing need different shapes of rule, plus the
 * permissions an actor holds. Several policies combine by intersection.
 *
 * Core ships no login. An actor arrives from an auth plugin, or is the
 * anonymous actor when the request carried no credentials.
 */
import type { Actor, Perspective, StoredDocument } from '../document.js'
import type { ReadRule } from '../engine/index.js'
import { VandraError } from '../errors.js'
import type { WhereForm } from '../query/form.js'

/** The actor for a request with no credentials. */
export const ANONYMOUS_ACTOR: Actor = Object.freeze({
  id: 'anonymous',
  kind: 'person',
  claims: Object.freeze({}),
}) as Actor

export function isAnonymous(actor: Actor): boolean {
  return actor.id === ANONYMOUS_ACTOR.id
}

/**
 * Whether the actor stands for a preview link (`operations/preview.ts`, which
 * imports this file, has the public form of this check).
 */
function isPreviewLink(actor: Actor): boolean {
  return actor.id.startsWith('preview:') && typeof actor.claims.preview === 'string'
}

/**
 * What a preview link holds under the default policy: what an anonymous
 * request holds, plus the draft perspective, where core shows it its one draft.
 */
function previewPermits(permission: string): boolean {
  return permission === READ_DOCUMENTS || permission === READ_DRAFTS
}

/** Reading the draft perspective needs this permission. Being logged in is not enough. */
export const READ_DRAFTS = 'documents.readDrafts'
/** Reading published content. */
export const READ_DOCUMENTS = 'documents.read'

/**
 * Asking what the server is and how to sign in. Everyone holds it, whatever
 * the policies say, because a login screen is drawn before anyone has signed in.
 */
export const SYSTEM_INFO = 'system.info'

/** The document a write affects, both as stored and as proposed. */
export interface WriteTarget {
  id: string
  type: string
  /** The copy the write starts from, or `null` when it creates the document. */
  stored: StoredDocument | null
  /** The copy the write would leave, or `null` when it removes the document. */
  proposed: StoredDocument | null
}

export interface AccessPolicy {
  name?: string
  /**
   * The roles this policy gives the actor, as `system.permissions` reports
   * them, such as roles a role plugin assigns by id. When no policy answers,
   * the roles are read from the actor's claims (`actorRoles`).
   */
  roles?(actor: Actor): readonly string[]
  /**
   * Whether the actor holds a permission, such as `documents.publish` or
   * `documents.readDrafts`. A policy without this leaves the question to the
   * other policies, and to the default policy when none of them answers.
   */
  permits?(actor: Actor, permission: string): boolean
  /**
   * Reads: may this actor read this type at all, and if so, which documents?
   * Returns `true`, `false` or a filter in the query `where` form.
   */
  read?(actor: Actor, type: string, context: { perspective: Perspective }): boolean | WhereForm
  /** Writes: may this actor run this operation on this document? */
  write?(actor: Actor, operation: string, doc: WriteTarget): boolean
}

const TOKEN_READ = new Set([READ_DOCUMENTS, 'schema.read', 'system.read'])
const TOKEN_DRAFT = new Set([
  ...TOKEN_READ,
  READ_DRAFTS,
  'documents.create',
  'documents.createTranslation',
  'documents.patch',
  'documents.patchMany',
  'documents.validate',
  'documents.discardDraft',
  'documents.history',
  'documents.restore',
  'documents.preview',
  'actors.read',
  'assets.upload',
])

function tokenTypes(actor: Actor): string[] | undefined {
  const types = actor.claims.types
  return Array.isArray(types) ? types.filter((type) => typeof type === 'string') : undefined
}

/**
 * The policy used when no access plugin is configured (spec section 08).
 *
 * | Actor | Can do |
 * | --- | --- |
 * | Unauthenticated | Read published content |
 * | A preview link | The above, plus the one draft it was made for |
 * | Any authenticated person | Everything |
 * | `claims.scope: 'read'` | Read published content of its types |
 * | `claims.scope: 'draft'` | The above, plus read and write drafts |
 * | `claims.scope: 'write'` | The above, plus publish, unpublish and delete |
 *
 * `claims.types`, when present, limits a token to those document types.
 */
export function defaultAccess(): AccessPolicy {
  return {
    name: 'default',
    permits(actor, permission) {
      if (isAnonymous(actor)) return permission === READ_DOCUMENTS
      // A preview link is handed to people outside the team. It is not one of them.
      if (isPreviewLink(actor)) return previewPermits(permission)
      switch (actor.claims.scope) {
        case undefined:
        case 'write':
          return true
        case 'draft':
          return TOKEN_DRAFT.has(permission)
        case 'read':
          return TOKEN_READ.has(permission)
        default:
          // A scope this policy does not know grants nothing.
          return false
      }
    },
    read(actor, type) {
      const types = tokenTypes(actor)
      return types ? types.includes(type) : true
    },
    write(actor, _operation, doc) {
      const types = tokenTypes(actor)
      return types ? types.includes(doc.type) : true
    },
  }
}

/**
 * `claims.types` limits an actor to those document types. It is part of the
 * credential, not of any one policy, so it holds whichever policies are
 * configured: an access plugin that says nothing about types cannot widen it.
 */
function outsideTypes(actor: Actor, type: string): boolean {
  const types = tokenTypes(actor)
  return types !== undefined && !types.includes(type)
}

/** Policies combined by intersection: a request must pass all of them. */
export interface CombinedAccess {
  roles(actor: Actor): string[]
  permits(actor: Actor, permission: string): boolean
  read(actor: Actor, type: string, context: { perspective: Perspective }): boolean | WhereForm
  write(actor: Actor, operation: string, doc: WriteTarget): boolean
}

export function combineAccess(policies: readonly AccessPolicy[]): CombinedAccess {
  const list = policies.length ? [...policies] : [defaultAccess()]
  // Permissions must be granted by someone. If no configured policy speaks
  // about them, the default policy does, so nothing is open by omission.
  const granting = list.filter((policy) => policy.permits)
  const permitters = granting.length ? granting : [defaultAccess()]
  const naming = list.filter((policy) => policy.roles)
  return {
    roles(actor) {
      if (naming.length === 0) return actorRoles(actor)
      const found = new Set<string>()
      for (const policy of naming) for (const role of policy.roles!(actor)) found.add(role)
      return [...found]
    },
    permits: (actor, permission) =>
      permission === SYSTEM_INFO || permitters.every((policy) => policy.permits!(actor, permission)),
    read(actor, type, context) {
      if (outsideTypes(actor, type)) return false
      const filters: WhereForm[] = []
      for (const policy of list) {
        const answer = policy.read ? policy.read(actor, type, context) : true
        if (answer === false) return false
        if (answer !== true) filters.push(answer)
      }
      if (filters.length === 0) return true
      return filters.length === 1 ? filters[0]! : { $and: filters }
    },
    write: (actor, operation, doc) =>
      !outsideTypes(actor, doc.type) &&
      list.every((policy) => (policy.write ? policy.write(actor, operation, doc) : true)),
  }
}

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

/** A combined policy bound to one actor, as operations see it. */
export interface ActorAccess {
  /** The actor's roles, as `CombinedAccess.roles` finds them. */
  roles(): string[]
  permits(permission: string): boolean
  /** Throws `unauthenticated` or `forbidden` when the permission is missing. */
  require(permission: string): void
  /** The read rule, in the form the query engine takes. */
  read: ReadRule
  /** Throws `forbidden` when the write rule refuses. */
  assertWrite(operation: string, doc: WriteTarget): void
}

export function denied(actor: Actor, message: string, details?: Record<string, unknown>): VandraError {
  return new VandraError(
    isAnonymous(actor) ? 'unauthenticated' : 'forbidden',
    isAnonymous(actor) ? `${message} Sign in first.` : message,
    details ? { details } : {},
  )
}

export function bindAccess(access: CombinedAccess, actor: Actor): ActorAccess {
  return {
    roles: () => access.roles(actor),
    permits: (permission) => access.permits(actor, permission),
    require(permission) {
      if (!access.permits(actor, permission))
        throw denied(actor, `This needs the permission "${permission}".`, { permission })
    },
    read: (type, context) => access.read(actor, type, context),
    assertWrite(operation, doc) {
      if (!access.write(actor, operation, doc))
        throw denied(actor, `You may not run ${operation} on "${doc.id}".`, { operation, id: doc.id })
    },
  }
}
