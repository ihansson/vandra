/**
 * The operation reference (spec section 02), generated while the site builds
 * from the same registry that the HTTP API, OpenAPI and the MCP tool list are
 * built from. Nothing here is written by hand, so the reference cannot
 * describe an operation that does not exist or miss one that does.
 *
 * Core's operations are read from a host with no plugins. Each first-party
 * package that adds operations gets a host of its own with core's, and its
 * entries are what it adds. The store is an in-memory one with every
 * capability, so no operation is left out for want of one; an operation that
 * needs a capability says which.
 */

import { githubAuth } from '@vandracms/auth-github'
import { githubSchema } from '@vandracms/auth-github/schema'
import { oidcAuth } from '@vandracms/auth-oidc'
import { oidcSchema } from '@vandracms/auth-oidc/schema'
import { tokenAuth } from '@vandracms/auth-token'
import { tokenSchema } from '@vandracms/auth-token/schema'
import { comments } from '@vandracms/comments'
import { commentsSchema } from '@vandracms/comments/schema'
import {
  type AssetStore,
  createHost,
  defineSchema,
  defineType,
  f,
  type JsonSchema,
  type OperationInfo,
  type SchemaPlugin,
  type ServerPlugin,
} from '@vandracms/core'
import { releases } from '@vandracms/releases'
import { releasesSchema } from '@vandracms/releases/schema'
import { schedule } from '@vandracms/schedule'
import { scheduleSchema } from '@vandracms/schedule/schema'
import { memoryStore } from '@vandracms/store-memory'
import { webhooks } from '@vandracms/webhooks'
import { webhooksSchema } from '@vandracms/webhooks/schema'

/** One group of the reference: core, or a package that adds operations. */
export interface ReferenceGroup {
  /** The URL path under /reference/, such as "core" or "releases". */
  slug: string
  /** The npm package. */
  package: string
  title: string
  summary: string
  /** The docs page about the feature, when there is one. */
  guide?: string
  operations: ReferenceOperation[]
}

export interface ReferenceOperation extends OperationInfo {
  /** Store capabilities the operation needs. Without them it is not registered. */
  requires: string[]
  /** What else a config needs for core to register it. */
  condition?: string
}

/** A placeholder at least 32 characters long, for options that must be secrets. */
const SECRET = 'reference-docs-placeholder-secret-0000'

const page = defineType({ name: 'page', fields: { title: f.string() } })

interface Source {
  slug: string
  package: string
  title: string
  summary: string
  guide?: string
  plugins: () => ServerPlugin[]
  schemas: () => SchemaPlugin[]
}

/**
 * The first-party packages with operations. A package whose operations
 * depend on another's (releases scheduling through @vandracms/schedule) is read
 * with that one, and only its own operations are listed under it.
 */
const SOURCES: Source[] = [
  {
    slug: 'auth-token',
    package: '@vandracms/auth-token',
    title: 'API tokens',
    summary: 'Make, list and revoke API tokens.',
    guide: 'logins-and-tokens',
    plugins: () => [tokenAuth()],
    schemas: () => [tokenSchema()],
  },
  {
    slug: 'auth-github',
    package: '@vandracms/auth-github',
    title: 'GitHub sign-in',
    summary: 'End the sessions of a person who signed in with GitHub.',
    guide: 'logins-and-tokens',
    plugins: () => [
      githubAuth({
        clientId: 'reference',
        clientSecret: SECRET,
        secret: SECRET,
        allow: { users: ['reference'] },
      }),
    ],
    schemas: () => [githubSchema()],
  },
  {
    slug: 'auth-oidc',
    package: '@vandracms/auth-oidc',
    title: 'OpenID Connect sign-in',
    summary: 'End the sessions of a person who signed in through an OpenID Connect provider.',
    guide: 'oidc-sign-in',
    plugins: () => [
      oidcAuth({
        issuer: 'https://issuer.example',
        clientId: 'reference',
        clientSecret: SECRET,
        secret: SECRET,
        allow: { check: () => false },
      }),
    ],
    schemas: () => [oidcSchema()],
  },
  {
    slug: 'schedule',
    package: '@vandracms/schedule',
    title: 'Scheduled publishing',
    summary: 'Publish or unpublish documents at a set time.',
    guide: 'scheduled-publishing',
    plugins: () => [schedule({ timer: false })],
    schemas: () => [scheduleSchema()],
  },
  {
    slug: 'releases',
    package: '@vandracms/releases',
    title: 'Releases',
    summary: 'Named sets of drafts, previewed and published together.',
    guide: 'releases',
    plugins: () => [releases(), schedule({ timer: false })],
    schemas: () => [releasesSchema(), scheduleSchema()],
  },
  {
    slug: 'comments',
    package: '@vandracms/comments',
    title: 'Comments',
    summary: 'Threads on a document or on one of its fields.',
    guide: 'comments',
    plugins: () => [comments()],
    schemas: () => [commentsSchema()],
  },
  {
    slug: 'webhooks',
    package: '@vandracms/webhooks',
    title: 'Webhooks',
    summary: 'The delivery log, and sending deliveries that are due.',
    guide: 'webhooks',
    plugins: () => [webhooks({ endpoints: [] })],
    schemas: () => [webhooksSchema()],
  },
]

/**
 * An asset store that is never called: core registers the asset operations
 * only when a config has one, and direct uploads only when it signs them.
 */
function assetStore(signedUpload: boolean): AssetStore {
  const never = () => Promise.reject(new Error('The reference never stores a file.'))
  return {
    name: 'reference',
    capabilities: { signedUpload },
    put: never,
    get: never,
    delete: never,
    url: never,
    ...(signedUpload ? { signedUploadUrl: never } : {}),
  }
}

interface Setup {
  /** An asset store: none, one that takes files through the server, or one that signs direct uploads. */
  assets?: 'server' | 'direct'
  preview?: boolean
}

function hostOf(plugins: ServerPlugin[], schemas: SchemaPlugin[], setup: Setup) {
  return createHost(
    {
      schema: defineSchema({ types: [page], plugins: schemas }),
      store: memoryStore(),
      ...(setup.assets ? { assets: assetStore(setup.assets === 'direct') } : {}),
      ...(setup.preview
        ? { preview: { secret: SECRET, origin: 'https://site.example', urls: { page: () => '/' } } }
        : {}),
      plugins,
    },
    { mode: 'local' },
  )
}

function operationsOf(plugins: ServerPlugin[], schemas: SchemaPlugin[]): ReferenceOperation[] {
  const host = hostOf(plugins, schemas, { assets: 'direct', preview: true })
  const requires = new Map(
    host.core.operations.list().map((operation) => [operation.name, [...(operation.requires ?? [])]]),
  )
  return host.core.operations
    .describe()
    .map((info) => ({ ...info, requires: requires.get(info.name) ?? [] }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * When a core operation is registered, found by comparing hosts with and
 * without an asset store, direct uploads and preview settings.
 */
function coreConditions(): Map<string, string> {
  const names = (setup: Setup) =>
    new Set(
      hostOf([], [], setup)
        .core.operations.list()
        .map((op) => op.name),
    )
  const bare = names({})
  const assets = names({ assets: 'server' })
  const direct = names({ assets: 'direct' })
  const preview = names({ preview: true })
  const conditions = new Map<string, string>()
  for (const name of assets)
    if (!bare.has(name)) conditions.set(name, 'Registered when the config has an asset store.')
  for (const name of direct)
    if (!assets.has(name)) conditions.set(name, 'Registered when the asset store takes direct uploads.')
  for (const name of preview)
    if (!bare.has(name)) conditions.set(name, 'Registered when the config has `preview` settings.')
  return conditions
}

let cached: ReferenceGroup[] | undefined

/** Every group, core first, then the packages in the order above. */
export function referenceGroups(): ReferenceGroup[] {
  if (cached) return cached
  const conditions = coreConditions()
  const core = operationsOf([], []).map((operation) => {
    const condition = conditions.get(operation.name)
    return condition ? { ...operation, condition } : operation
  })
  const builtIn = new Set(core.map((operation) => operation.name))
  const claimed = new Set(builtIn)
  const groups: ReferenceGroup[] = [
    {
      slug: 'core',
      package: '@vandracms/core',
      title: 'Core',
      summary: 'Documents, assets, the schema, actors and the system. Every server has these.',
      operations: core,
    },
  ]
  for (const source of SOURCES) {
    const own = operationsOf(source.plugins(), source.schemas()).filter(
      (operation) => !claimed.has(operation.name),
    )
    // A package read together with another lists only operations not listed yet,
    // so the helper package (schedule beside releases) comes first in SOURCES.
    for (const operation of own) claimed.add(operation.name)
    const { plugins: _plugins, schemas: _schemas, ...group } = source
    groups.push({ ...group, operations: own })
  }
  cached = groups
  return groups
}

/** One property of an input or output, flattened for a table. */
export interface PropertyRow {
  /** The property's path, such as `where` or `changes[].id`. */
  path: string
  type: string
  required: boolean
  description: string
}

type Schema = Record<string, unknown>

const isSchema = (value: unknown): value is Schema => typeof value === 'object' && value !== null

/** A short type name for a JSON Schema: `string`, `"a" | "b"`, `object[]`, `string | null`. */
export function typeOf(schema: unknown): string {
  if (!isSchema(schema)) return 'any'
  if ('const' in schema) return JSON.stringify(schema.const)
  if (Array.isArray(schema.enum)) return schema.enum.map((value) => JSON.stringify(value)).join(' | ')
  const variants = (schema.anyOf ?? schema.oneOf) as unknown[] | undefined
  if (Array.isArray(variants)) return [...new Set(variants.map(typeOf))].join(' | ')
  const type = schema.type
  if (Array.isArray(type)) return type.join(' | ')
  if (type === 'array') return `${typeOf(schema.items)}[]`
  if (typeof type === 'string') return type
  return 'any'
}

/** Object properties of a schema, looking through `X | null` and arrays of objects. */
function propertiesOf(
  schema: unknown,
): { properties: Record<string, unknown>; required: string[] } | undefined {
  if (!isSchema(schema)) return undefined
  if (isSchema(schema.properties))
    return { properties: schema.properties, required: (schema.required as string[] | undefined) ?? [] }
  if (schema.type === 'array') return propertiesOf(schema.items)
  const variants = (schema.anyOf ?? schema.oneOf) as unknown[] | undefined
  if (Array.isArray(variants)) {
    const objects = variants.filter((variant) => propertiesOf(variant))
    if (objects.length === 1) return propertiesOf(objects[0])
  }
  return undefined
}

/**
 * The properties of a schema as rows, two levels deep. Deeper structure is
 * in the JSON Schema shown below the table.
 */
export function propertyRows(schema: JsonSchema, depth = 2): PropertyRow[] {
  const rows: PropertyRow[] = []
  const walk = (node: unknown, prefix: string, level: number) => {
    const found = propertiesOf(node)
    if (!found) return
    for (const [name, value] of Object.entries(found.properties)) {
      const path = prefix ? `${prefix}.${name}` : name
      const description = isSchema(value) && typeof value.description === 'string' ? value.description : ''
      rows.push({ path, type: typeOf(value), required: found.required.includes(name), description })
      if (level + 1 < depth) {
        const list = isSchema(value) && value.type === 'array'
        walk(value, list ? `${path}[]` : path, level + 1)
      }
    }
  }
  walk(schema, '', 0)
  return rows
}

/** What kind of call it is, as the MCP annotations say it. */
export function behaviour(operation: OperationInfo): string[] {
  const out = [operation.mutates ? 'Writes' : 'Reads only']
  if (operation.destructive) out.push('Destructive')
  if (operation.idempotent) out.push('Idempotent')
  if (operation.binary) out.push('Takes a file')
  return out
}

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

/** Plain text from a description as HTML, with `code` in backticks shown as code. */
export function inline(text: string): string {
  return text.replace(/[&<>"']/g, (char) => ESCAPES[char]!).replace(/`([^`]+)`/g, '<code>$1</code>')
}

/** The id of an operation's section on its group's page. */
export const anchorOf = (name: string) => name.replace(/\./g, '-')
