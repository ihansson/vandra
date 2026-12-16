import type { SchemaManifest } from '../schema/manifest.js'
import type { StoreCapabilities } from '../store.js'
import { isAnonymous, SYSTEM_INFO } from './access.js'
import { defineOperation, type SystemInfo } from './define.js'
import { s } from './input.js'
import { isPreviewActor } from './preview.js'

export const schemaGet = defineOperation({
  name: 'schema.get',
  description:
    'The schema manifest: every document type you can read, its fields, their descriptions and constraints, and the locales.',
  input: s.object({}),
  output: s.custom<SchemaManifest>({ jsonSchema: { type: 'object' } }),
  permission: 'schema.read',
  mutates: false,
  idempotent: true,
  async run(ctx) {
    const manifest = ctx.schema.toJSON()
    // Types the actor cannot read are absent from its schema (spec section 07).
    return {
      ...manifest,
      types: manifest.types.filter(
        (type) => ctx.access.read(type.name, { perspective: 'published' }) !== false,
      ),
    }
  },
})

export const capabilities = defineOperation({
  name: 'system.capabilities',
  description:
    'What the configured store supports (drafts, history, transactions and so on) and which operations are available because of it.',
  input: s.object({}),
  output: s.object({
    store: s.string(),
    capabilities: s.custom<StoreCapabilities>({ jsonSchema: { type: 'object' } }),
    assets: s.boolean().describe('Whether an asset store is configured.'),
  }),
  permission: 'system.read',
  mutates: false,
  idempotent: true,
  async run(ctx) {
    return { store: ctx.store.name, capabilities: { ...ctx.capabilities }, assets: ctx.assets !== undefined }
  },
})

export const info = defineOperation({
  name: 'system.info',
  description:
    'What this server is and who you are on it: local or hosted, whether published content is public, the ways to sign in, the server plugins (left out for anonymous callers), and the actor this call runs as. Needs no permission.',
  input: s.object({}),
  output: s.custom<
    Omit<SystemInfo, 'plugins'> & {
      /** Left out for anonymous callers: the login screen needs the logins, not a list of what is installed. */
      plugins?: SystemInfo['plugins']
      actor: { id: string; kind: 'person' | 'agent' | 'system'; name?: string; anonymous: boolean }
    }
  >({ jsonSchema: { type: 'object' } }),
  permission: SYSTEM_INFO,
  mutates: false,
  idempotent: true,
  async run(ctx) {
    const { id, kind, name } = ctx.actor
    const anonymous = isAnonymous(ctx.actor)
    // A preview link is told what an anonymous caller is told.
    const outsider = anonymous || isPreviewActor(ctx.actor)
    return {
      mode: ctx.info.mode,
      publicRead: ctx.info.publicRead,
      logins: ctx.info.logins.map((login) => ({ ...login })),
      ...(outsider ? {} : { plugins: ctx.info.plugins.map((plugin) => ({ ...plugin })) }),
      actor: { id, kind, ...(name !== undefined ? { name } : {}), anonymous },
    }
  },
})
