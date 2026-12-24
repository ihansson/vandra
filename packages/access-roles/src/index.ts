/**
 * `@vandracms/access-roles`: named roles with per-type and per-operation rules
 * (spec section 08). It is a server plugin with an `access` policy and
 * nothing else, built only on the public plugin API.
 *
 * An actor's roles come from its claims (`claims.roles`, `claims.role`, as
 * `actorRoles` reads them), from `members` and from `assign`. A role grants
 * permissions; its `types` rules narrow what it may read and write per type.
 * An actor with several roles may do what any one of them allows.
 */
import {
  type AccessPolicy,
  type Actor,
  actorRoles,
  builtinOperations,
  CORE_PREFIXES,
  type Core,
  defaultAccess,
  definePlugin,
  isAnonymous,
  isPreviewActor,
  OPERATION_NAME_PATTERN,
  type Perspective,
  READ_DOCUMENTS,
  READ_DRAFTS,
  type ServerPlugin,
  SYSTEM_INFO,
  VandraError,
  type WhereForm,
  type WriteTarget,
} from '@vandracms/core'

/**
 * A permission or operation name (`documents.publish`), every name under a
 * prefix (`documents.*`), or every name (`*`).
 */
export type Grant = string

/** What a role may do with the documents of one type. */
export interface TypeRuleObject {
  /**
   * `true` (the default) reads every document of the type, `false` none,
   * `'published'` only the published perspective, `'own'` only the documents
   * whose owner field holds the actor's id.
   */
  read?: boolean | 'published' | 'own'
  /**
   * `true` (the default) writes any document of the type, `false` none,
   * `'own'` only documents whose owner field holds the actor's id, before and
   * after the write.
   */
  write?: boolean | 'own'
  /** The operations the role may run on this type, by operation or permission name. Others are refused. */
  only?: readonly Grant[]
  /** Operations the role may not run on this type, by operation or permission name. */
  except?: readonly Grant[]
  /** The top-level string field holding the owner's actor id. Defaults to the plugin's `owner` option. */
  owner?: string
}

/**
 * A rule for one type. The shorthands: `false` neither reads nor writes,
 * `'read'` reads and does not write, `'published'` reads only published
 * documents and does not write, `'own'` reads every document and writes only
 * its own.
 */
export type TypeRule = false | 'read' | 'published' | 'own' | TypeRuleObject

export interface RoleDef {
  description?: string
  /**
   * Roles whose grants and type rules this one starts from. A role may
   * extend the built-in role of its own name, to change it.
   */
  extends?: string | readonly string[]
  /** Permissions this role holds, on top of what it extends. */
  can?: readonly Grant[]
  /** Permissions this role does not hold, even when a role it extends does. `can` wins over this. */
  cannot?: readonly Grant[]
  /**
   * Rules per document type, keyed by type name, with `'*'` for every type
   * not listed. A role's own rules, `'*'` included, replace those of the
   * roles it extends. A type with no rule is read and written as the
   * permissions allow.
   */
  types?: Readonly<Record<string, TypeRule>>
}

export interface RolesOptions {
  /** Your roles, by name. A role named like a built-in one replaces it. */
  roles?: Readonly<Record<string, RoleDef>>
  /** Roles for actors by id, such as `{ 'github:1234': 'admin' }`. */
  members?: Readonly<Record<string, string | readonly string[]>>
  /** Roles for an actor worked out from it, such as from an email domain. Unknown names are an error. */
  assign?: (actor: Actor) => string | readonly string[] | undefined
  /**
   * The roles of a request without credentials. Defaults to `public`, which
   * reads published content. `false` for none. A private site
   * (`publicRead: false`) refuses such requests whatever this says.
   */
  anonymous?: string | readonly string[] | false
  /**
   * Roles every signed-in person or agent carries, besides its own. Defaults
   * to none, so an actor with no role holds nothing: not even what an
   * anonymous request may do, because a role that narrows reads (such as
   * `read: 'own'`) would mean nothing beside one that reads everything.
   */
  signedIn?: string | readonly string[]
  /** The roles of the local user of a local server. Defaults to `admin`. */
  local?: string | readonly string[] | false
  /** The field `'own'` rules read the owner from, unless a rule names its own. Defaults to `owner`. */
  owner?: string
}

const READING = [READ_DOCUMENTS, 'schema.read', 'system.read', 'actors.read']
const DRAFTING = [
  READ_DRAFTS,
  'documents.create',
  'documents.createTranslation',
  'documents.patch',
  'documents.patchMany',
  'documents.validate',
  'documents.discardDraft',
  'documents.history',
  'documents.preview',
  'assets.upload',
]

/**
 * The roles every config has unless it replaces them.
 *
 * | Role | Can |
 * | --- | --- |
 * | `public` | Read published content |
 * | `viewer` | Read published content, the schema, the capabilities and actor names. Not drafts |
 * | `author` | The above, plus read and write drafts and upload assets. Not publish, unpublish, delete or restore |
 * | `editor` | Every `documents.*` and `assets.*` permission |
 * | `admin` | Everything, plugin permissions such as `authToken.manage` and `system.check` included |
 */
export const BUILTIN_ROLES: Readonly<Record<string, RoleDef>> = Object.freeze({
  public: { description: 'Reads published content.', can: [READ_DOCUMENTS] },
  viewer: { description: 'Reads published content. Does not see drafts.', can: READING },
  author: {
    description: 'Writes drafts. Does not publish, unpublish, delete or restore.',
    extends: 'viewer',
    can: DRAFTING,
  },
  editor: {
    description: 'Does anything with documents and assets.',
    extends: 'author',
    can: ['documents.*', 'assets.*'],
  },
  admin: { description: 'Does everything.', can: ['*'] },
})

/** Each built-in operation's permission, so a write rule can be checked against the role that holds it. */
const OPERATION_PERMISSION: ReadonlyMap<string, string> = new Map(
  builtinOperations.map((operation) => [operation.name, operation.permission]),
)
/** Every name under a core prefix a grant may use: the built-in permissions and operations. */
const CORE_NAMES: ReadonlySet<string> = new Set([
  READ_DOCUMENTS,
  READ_DRAFTS,
  SYSTEM_INFO,
  ...builtinOperations.flatMap((operation) => [operation.name, operation.permission]),
])

const ROLE_NAME = /^[a-zA-Z][a-zA-Z0-9_-]*$/
const PREFIX = /^[a-z][a-zA-Z0-9]*$/
const FIELD_NAME = /^[a-zA-Z][a-zA-Z0-9_]*$/
const TYPE_NAME = /^[a-zA-Z][a-zA-Z0-9_.-]*$/

function invalid(message: string): never {
  throw new VandraError('invalid_schema', `access-roles: ${message}`)
}

function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, at) => at)
  for (let i = 1; i <= a.length; i++) {
    let previous = row[0]!
    row[0] = i
    for (let j = 1; j <= b.length; j++) {
      const kept = row[j]!
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1))
      previous = kept
    }
  }
  return row[b.length]!
}

/** Checks one grant. A name under a core prefix must be a real permission or operation. */
function checkGrant(where: string, grant: unknown): string {
  if (typeof grant !== 'string') invalid(`${where} lists ${JSON.stringify(grant)}, which is not a name.`)
  if (grant === '*') return grant
  if (grant.endsWith('.*')) {
    if (!PREFIX.test(grant.slice(0, -2)))
      invalid(`${where} lists "${grant}", which is no prefix followed by ".*".`)
    return grant
  }
  if (!OPERATION_NAME_PATTERN.test(grant))
    invalid(`${where} lists "${grant}", which is not a permission name such as "documents.publish".`)
  const prefix = grant.slice(0, grant.indexOf('.'))
  if (CORE_PREFIXES.includes(prefix) && !CORE_NAMES.has(grant)) {
    const near = [...CORE_NAMES].sort((x, y) => distance(grant, x) - distance(grant, y))[0]
    invalid(`${where} lists "${grant}", which no operation uses.${near ? ` Did you mean "${near}"?` : ''}`)
  }
  return grant
}

function grants(where: string, list: unknown): readonly string[] {
  if (list === undefined) return []
  if (!Array.isArray(list)) invalid(`${where} must be a list of permission names.`)
  return list.map((grant) => checkGrant(where, grant))
}

function matches(list: readonly string[], name: string): boolean {
  return list.some(
    (grant) =>
      grant === '*' || grant === name || (grant.endsWith('.*') && name.startsWith(grant.slice(0, -1))),
  )
}

function names(value: string | readonly string[] | undefined | false): string[] {
  if (value === undefined || value === false) return []
  return typeof value === 'string' ? [value] : [...value]
}

interface Rule {
  read: boolean | 'published' | 'own'
  write: boolean | 'own'
  only: readonly string[] | undefined
  except: readonly string[]
  owner: string
}

interface Role {
  readonly name: string
  granted(permission: string): boolean
  rule(type: string): Rule | undefined
}

function normaliseRule(where: string, rule: unknown, owner: string): Rule {
  const base = { only: undefined, except: [], owner }
  if (rule === false) return { ...base, read: false, write: false }
  if (rule === 'read') return { ...base, read: true, write: false }
  if (rule === 'published') return { ...base, read: 'published', write: false }
  if (rule === 'own') return { ...base, read: true, write: 'own' }
  if (typeof rule !== 'object' || rule === null || Array.isArray(rule))
    invalid(`${where} must be false, "read", "published", "own" or an object.`)
  const def = rule as TypeRuleObject
  for (const key of Object.keys(def))
    if (!['read', 'write', 'only', 'except', 'owner'].includes(key))
      invalid(`${where} has an unknown key "${key}".`)
  const read = def.read ?? true
  if (![true, false, 'published', 'own'].includes(read as never))
    invalid(`${where}.read must be true, false, "published" or "own".`)
  const write = def.write ?? true
  if (![true, false, 'own'].includes(write as never)) invalid(`${where}.write must be true, false or "own".`)
  const field = def.owner ?? owner
  if (typeof field !== 'string' || !FIELD_NAME.test(field) || field.startsWith('_'))
    invalid(`${where}.owner must be the name of a top-level field, not "${String(field)}".`)
  return {
    read,
    write,
    only: def.only === undefined ? undefined : grants(`${where}.only`, def.only),
    except: grants(`${where}.except`, def.except),
    owner: field,
  }
}

/** Resolve every role once, at startup, so that a request only looks things up. */
/** A grant naming a plugin's permission, kept to check once the plugins are in place. */
interface PluginGrant {
  where: string
  grant: string
}

function compileRoles(
  defs: Readonly<Record<string, RoleDef>>,
  owner: string,
  pluginGrants: PluginGrant[],
): Map<string, Role> {
  const compiled = new Map<string, Role>()
  const building = new Set<string>()

  function build(name: string, builtin: boolean, from: string): Role {
    const key = builtin ? `builtin:${name}` : name
    const done = compiled.get(key)
    if (done) return done
    const def = builtin ? BUILTIN_ROLES[name] : defs[name]
    if (!def) invalid(`${from} names the role "${name}", which is not defined.`)
    if (building.has(key)) invalid(`the role "${name}" extends itself through ${[...building].join(', ')}.`)
    building.add(key)
    const where = `The role "${name}"`
    if (typeof def !== 'object' || def === null) invalid(`${where} must be an object.`)
    for (const field of Object.keys(def))
      if (!['description', 'extends', 'can', 'cannot', 'types'].includes(field))
        invalid(`${where} has an unknown key "${field}".`)
    const parents = names(def.extends).map((parent) => {
      if (typeof parent !== 'string') invalid(`${where} must extend role names.`)
      // A role that extends its own name starts from the built-in role of that name.
      const toBuiltin = builtin || parent === name || !Object.hasOwn(defs, parent)
      if (toBuiltin && !Object.hasOwn(BUILTIN_ROLES, parent))
        invalid(`${where} extends "${parent}", which is not defined.`)
      return build(parent, toBuiltin, where)
    })
    const can = grants(`${where} "can"`, def.can)
    const cannot = grants(`${where} "cannot"`, def.cannot)
    if (!builtin)
      for (const [list, key] of [
        [can, 'can'],
        [cannot, 'cannot'],
      ] as const)
        for (const grant of list)
          if (
            grant !== '*' &&
            !grant.endsWith('.*') &&
            !CORE_PREFIXES.includes(grant.slice(0, grant.indexOf('.')))
          )
            pluginGrants.push({ where: `${where} "${key}"`, grant })
    const types = new Map<string, Rule>()
    if (def.types !== undefined) {
      if (typeof def.types !== 'object' || def.types === null || Array.isArray(def.types))
        invalid(`${where} "types" must be an object keyed by type name.`)
      for (const [type, rule] of Object.entries(def.types)) {
        if (type !== '*' && !TYPE_NAME.test(type))
          invalid(`${where} has a rule for "${type}", which is no type name.`)
        types.set(type, normaliseRule(`${where} types.${type}`, rule, owner))
      }
    }
    const role: Role = {
      name,
      granted: (permission) =>
        matches(can, permission) ||
        (!matches(cannot, permission) && parents.some((parent) => parent.granted(permission))),
      rule(type) {
        if (types.size) return types.get(type) ?? types.get('*')
        for (const parent of parents) {
          const found = parent.rule(type)
          if (found) return found
        }
        return undefined
      },
    }
    building.delete(key)
    compiled.set(key, role)
    return role
  }

  for (const name of Object.keys(BUILTIN_ROLES))
    if (!Object.hasOwn(defs, name)) build(name, true, 'access-roles')
  for (const name of Object.keys(defs))
    if (!ROLE_NAME.test(name)) invalid(`"${name}" is not a role name. Use letters, digits, "-" and "_".`)
  for (const name of Object.keys(defs)) build(name, false, 'access-roles')
  // Callers look roles up by name: a defined role wins over the built-in one it replaces.
  const byName = new Map<string, Role>()
  for (const name of Object.keys(BUILTIN_ROLES)) byName.set(name, compiled.get(`builtin:${name}`)!)
  for (const name of Object.keys(defs)) byName.set(name, compiled.get(name)!)
  return byName
}

function owns(doc: WriteTarget, field: string, actor: Actor): boolean {
  const own = (copy: WriteTarget['stored']) =>
    copy === null || (copy as unknown as Record<string, unknown>)[field] === actor.id
  return (doc.stored !== null || doc.proposed !== null) && own(doc.stored) && own(doc.proposed)
}

function readRule(role: Role, actor: Actor, type: string, perspective: Perspective): boolean | WhereForm {
  if (!role.granted(perspective === 'draft' ? READ_DRAFTS : READ_DOCUMENTS)) return false
  const rule = role.rule(type)
  if (!rule || rule.read === true) return true
  if (rule.read === false) return false
  if (rule.read === 'published') return perspective === 'published'
  return { [rule.owner]: actor.id }
}

function writeRule(role: Role, actor: Actor, operation: string, doc: WriteTarget): boolean {
  // A built-in operation needs its permission from the same role whose rules
  // allow the write, so two roles cannot add up to more than either.
  // A plugin's operation was already checked against all the actor's roles.
  const permission = OPERATION_PERMISSION.get(operation)
  if (permission !== undefined && !role.granted(permission)) return false
  const rule = role.rule(doc.type)
  if (!rule) return true
  if (rule.write === false) return false
  const named = (list: readonly string[]) =>
    matches(list, operation) || (permission !== undefined && matches(list, permission))
  if (rule.only && !named(rule.only)) return false
  if (named(rule.except)) return false
  return rule.write !== 'own' || owns(doc, rule.owner, actor)
}

/** Reserved actor ids only core makes (`checkActor` refuses them from auth plugins). */
const isSystem = (actor: Actor) => actor.id === 'system' || actor.id.startsWith('system:')
const isPreview = (actor: Actor) => isPreviewActor(actor)
const isLocal = (actor: Actor) => actor.id === 'local' || actor.id.startsWith('local:')
/** Any actor with a `claims.scope`, which core's default policy reads as a token scope. */
const hasScope = (actor: Actor) => typeof actor.claims.scope === 'string'
/**
 * An API token, such as one from `@vandracms/auth-token`: an agent with a
 * scope. With no role it does what its scope allows, and with a role this
 * config does not define it holds nothing. A person with a scope
 * claim is held to its roles as well, so a claim copied from an identity
 * provider cannot stand in for a role.
 */
const isToken = (actor: Actor) => actor.kind === 'agent' && hasScope(actor)

/** The access policy on its own, for tests or for a plugin of your own. */
export function rolesPolicy(options: RolesOptions = {}): AccessPolicy & {
  /** The roles this actor carries, as the policy finds them. */
  rolesOf(actor: Actor): string[]
  /**
   * Check the grants that name a plugin's permission, such as
   * `authToken.manage`, against what the registered operations use. The
   * plugin runs this at startup, once every plugin's operations are in place.
   */
  checkGrants(core: Pick<Core, 'permissions' | 'operations'>): void
} {
  if (typeof options !== 'object' || options === null) invalid('the options must be an object.')
  const owner = options.owner ?? 'owner'
  if (typeof owner !== 'string' || !FIELD_NAME.test(owner) || owner.startsWith('_'))
    invalid(`"owner" must be the name of a top-level field, not "${String(owner)}".`)
  const pluginGrants: PluginGrant[] = []
  const roles = compileRoles(options.roles ?? {}, owner, pluginGrants)
  const known = (where: string, list: readonly string[]) => {
    for (const name of list)
      if (typeof name !== 'string' || !roles.has(name))
        invalid(`${where} names the role "${String(name)}", which is not defined.`)
    return list
  }
  const anonymous = known('"anonymous"', names(options.anonymous ?? 'public'))
  const local = known('"local"', names(options.local ?? 'admin'))
  const signedIn = known('"signedIn"', names(options.signedIn))
  const members = new Map<string, readonly string[]>()
  for (const [id, value] of Object.entries(options.members ?? {}))
    members.set(id, known(`"members" for "${id}"`, names(value)))
  const assign = options.assign
  if (assign !== undefined && typeof assign !== 'function') invalid('"assign" must be a function.')

  function rolesOf(actor: Actor): string[] {
    if (isAnonymous(actor)) return [...anonymous]
    if (isLocal(actor)) return [...local]
    const found = new Set<string>()
    // Roles an identity provider sends that this config does not define grant nothing.
    for (const name of actorRoles(actor)) if (roles.has(name)) found.add(name)
    for (const name of members.get(actor.id) ?? []) found.add(name)
    for (const name of signedIn) found.add(name)
    if (assign)
      for (const name of names(assign(actor) ?? undefined)) {
        if (!roles.has(name))
          throw new VandraError(
            'internal',
            `access-roles: "assign" returned the role "${name}", which is not defined.`,
          )
        found.add(name)
      }
    return [...found]
  }
  const of = (actor: Actor) => rolesOf(actor).map((name) => roles.get(name)!)
  const scopeOnly = (actor: Actor) =>
    isToken(actor) && actorRoles(actor).length === 0 && rolesOf(actor).length === 0
  const scopePermits = defaultAccess().permits!
  const anonymousRoles = anonymous.map((name) => roles.get(name)!)

  function readBy(list: readonly Role[], actor: Actor, type: string, perspective: Perspective) {
    const filters: WhereForm[] = []
    for (const role of list) {
      const answer = readRule(role, actor, type, perspective)
      if (answer === true) return true
      if (answer !== false) filters.push(answer)
    }
    if (filters.length === 0) return false
    return filters.length === 1 ? filters[0]! : { $or: filters }
  }

  function checkGrants(core: Pick<Core, 'permissions' | 'operations'>): void {
    const known = new Set<string>()
    for (const entry of core.permissions()) known.add(entry.permission)
    for (const operation of core.operations.list()) known.add(operation.name)
    for (const { where, grant } of pluginGrants) {
      if (known.has(grant)) continue
      const near = [...known].sort((x, y) => distance(grant, x) - distance(grant, y))[0]
      invalid(
        `${where} lists "${grant}", which no registered operation uses. Add the plugin that defines it to vandra.config, or fix the name.${near && distance(grant, near) <= 3 ? ` Did you mean "${near}"?` : ''}`,
      )
    }
  }

  return {
    name: 'access-roles',
    rolesOf,
    roles: rolesOf,
    checkGrants,
    permits(actor, permission) {
      // Core's own writes and a plugin's own actor are not people with roles.
      if (isSystem(actor)) return true
      // A preview link reads, in the draft perspective for its one document,
      // and otherwise holds what an anonymous request holds.
      if (isPreview(actor))
        return (
          permission === 'documents.read' ||
          permission === 'documents.readDrafts' ||
          anonymousRoles.some((role) => role.granted(permission))
        )
      if (scopeOnly(actor)) return scopePermits(actor, permission)
      const byRoles = of(actor).some((role) => role.granted(permission))
      // A scope narrows the roles; it never widens them.
      return hasScope(actor) ? byRoles && scopePermits(actor, permission) : byRoles
    },
    read(actor, type, { perspective }) {
      if (isSystem(actor) || scopeOnly(actor)) return true
      // A preview link reads its one draft, as core limits it, and published
      // content as an anonymous request would. It does not read with the
      // rights of whoever made it, which core does not hand on.
      if (isPreview(actor)) return perspective === 'draft' || readBy(anonymousRoles, actor, type, perspective)
      return readBy(of(actor), actor, type, perspective)
    },
    write(actor, operation, doc) {
      if (isSystem(actor)) return true
      if (isPreview(actor)) return false
      if (scopeOnly(actor)) return true
      return of(actor).some((role) => writeRule(role, actor, operation, doc))
    },
  }
}

/**
 * Named roles with per-type and per-operation rules.
 *
 * ```ts
 * plugins: [
 *   githubAuth({ clientId, clientSecret }),
 *   roles({
 *     members: { 'github:1234': 'admin', 'github:5678': 'author' },
 *     roles: {
 *       author: { extends: 'author', types: { post: 'own', settings: 'read' } },
 *     },
 *   }),
 * ]
 * ```
 */
export function roles(options: RolesOptions = {}): ServerPlugin {
  const { name, permits, read, write, rolesOf, checkGrants } = rolesPolicy(options)
  return definePlugin({
    name: 'access-roles',
    access: { name, permits, read, write, roles: rolesOf },
    setup: ({ core }) => checkGrants(core),
  })
}
