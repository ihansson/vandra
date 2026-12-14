import type { Perspective, StoredDocument } from '../../document.js'
import { READ_DOCUMENTS } from '../access.js'
import { defineOperation, type OperationContext } from '../define.js'
import { s } from '../input.js'
import { idInput } from './schemas.js'
import { loadCopies, notFound, readableIds } from './shared.js'

/**
 * Every document that holds a reference to `id` anywhere inside it, as the
 * perspective shows it: in `draft`, the draft copy where one exists and the
 * published copy otherwise.
 */
async function referencing(
  ctx: OperationContext,
  id: string,
  perspective: Perspective,
): Promise<Array<{ doc: StoredDocument; draft: boolean }>> {
  const indexed = await ctx.engine.referencing(id, perspective)
  if (indexed) return indexed
  // The index cannot vouch for a store it does not hear from, so the documents are read.
  const holds = (value: unknown): boolean => {
    if (Array.isArray(value)) return value.some(holds)
    if (typeof value !== 'object' || value === null) return false
    const record = value as Record<string, unknown>
    return record._ref === id || Object.values(record).some(holds)
  }
  const found = new Map<string, { doc: StoredDocument; draft: boolean }>()
  const seen = new Set<string>()
  if (perspective === 'draft')
    for await (const doc of ctx.store.list(null, { perspective: 'draft' })) {
      seen.add(doc._id)
      if (holds(doc)) found.set(doc._id, { doc, draft: true })
    }
  for await (const doc of ctx.store.list(null, { perspective: 'published' }))
    if (!seen.has(doc._id) && holds(doc)) found.set(doc._id, { doc, draft: false })
  return [...found.values()]
}

const TITLE_NAMES = ['title', 'name', 'label', 'heading', 'filename']

/**
 * The text a document is known by, picked as the Studio picks it: the field
 * `studio.title` names, else a string field called title, name, label,
 * heading or filename, else the first string field. A localised value gives
 * the document's locale or the default one.
 */
function titleOf(ctx: OperationContext, doc: StoredDocument): string | undefined {
  type Fields = Record<string, { def: { kind: string } }>
  const types = ctx.schema.types as Record<string, { fields: Fields; studio?: { title?: string } }>
  const type = Object.hasOwn(types, doc._type) ? types[doc._type] : undefined
  if (!type) return undefined
  const strings = Object.keys(type.fields).filter((name) => type.fields[name]!.def.kind === 'string')
  const field = type.studio?.title ?? TITLE_NAMES.find((name) => strings.includes(name)) ?? strings[0]
  if (field === undefined) return undefined
  const value = (doc as Record<string, unknown>)[field]
  if (typeof value === 'string') return value
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const byLocale = value as Record<string, unknown>
  const wanted = [doc._locale, ctx.schema.defaultLocale as string | undefined, ...Object.keys(byLocale)]
  for (const code of wanted)
    if (code !== undefined && typeof byLocale[code] === 'string') return byLocale[code] as string
  return undefined
}

export const usedBy = defineOperation({
  name: 'documents.usedBy',
  description:
    'The documents that reference a document or an asset, anywhere inside them: in a reference or asset field, in a list, an object, a block or rich text. Returns only documents the caller can read, with the title each type names.',
  input: s.object({
    id: idInput(),
    perspective: s
      .enum(['published', 'draft'])
      .optional()
      .describe(
        'Defaults to draft, which looks at drafts where they exist and needs the permission to read them.',
      ),
    limit: s.number().int().min(1).max(200).optional().describe('Defaults to 50.'),
  }),
  output: s.object({
    items: s.array(
      s.object({
        _id: s.string(),
        _type: s.string(),
        _status: s.enum(['draft', 'published']).optional(),
        _locale: s.string().optional(),
        title: s.string().optional(),
      }),
    ),
    more: s.boolean(),
  }),
  permission: READ_DOCUMENTS,
  mutates: false,
  idempotent: true,
  readsDrafts: (input) => input.perspective !== 'published',
  async run(ctx, input) {
    const perspective: Perspective =
      input.perspective !== 'published' && ctx.capabilities.drafts ? 'draft' : 'published'
    const [copies] = await loadCopies(ctx, [input.id])
    const target = perspective === 'draft' ? copies?.current : copies?.published
    if (!target || !(await readableIds(ctx, [target], perspective)).has(input.id)) throw notFound(input.id)

    const holders = (await referencing(ctx, input.id, perspective)).filter(({ doc }) => doc._id !== input.id)
    const visible = await readableIds(
      ctx,
      holders.map(({ doc }) => doc),
      perspective,
    )
    const readable = holders
      .filter(({ doc }) => visible.has(doc._id))
      .sort((a, b) =>
        a.doc._type === b.doc._type ? (a.doc._id < b.doc._id ? -1 : 1) : a.doc._type < b.doc._type ? -1 : 1,
      )
    const limit = input.limit ?? 50
    return {
      items: readable.slice(0, limit).map(({ doc, draft }) => {
        const title = titleOf(ctx, doc)
        return {
          _id: doc._id,
          _type: doc._type,
          ...(perspective === 'draft'
            ? { _status: draft ? ('draft' as const) : ('published' as const) }
            : {}),
          ...(doc._locale !== undefined ? { _locale: doc._locale } : {}),
          ...(title !== undefined ? { title } : {}),
        }
      }),
      more: readable.length > limit,
    }
  },
})
