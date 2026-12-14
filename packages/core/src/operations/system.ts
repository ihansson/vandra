import type { SchemaManifest } from '../schema/manifest.js'
import type { StoreCapabilities } from '../store.js'
import { defineOperation } from './define.js'
import { s } from './input.js'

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
