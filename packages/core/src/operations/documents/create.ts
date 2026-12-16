import { ASSET_TYPE, isValidId, type StoredDocument, singletonId, translationId } from '../../document.js'
import { VandraError } from '../../errors.js'
import { applyPatchSteps } from '../../patch/index.js'
import type { RichTextFormat } from '../../rich-text/index.js'
import type { AnySchema } from '../../schema/schema.js'
import type { AnyTypeDef } from '../../schema/type.js'
import { defineOperation, type OperationContext } from '../define.js'
import { s } from '../input.js'
import { toStoredForm } from '../walk.js'
import { incomingFields, outgoing, richTextInput } from './markdown.js'
import {
  documentOutput,
  dryRunInput,
  expectedTypeInput,
  fieldsInput,
  idInput,
  issuesOutput,
  warningsOutput,
} from './schemas.js'
import {
  assertType,
  loadCopies,
  loadForWrite,
  stamp,
  typeDef,
  validateForWrite,
  workingPerspective,
  writeFailure,
  writeLevel,
} from './shared.js'

function invalid(message: string, path: string[], details?: Record<string, unknown>): VandraError {
  return new VandraError('validation', message, { path, ...(details ? { details } : {}) })
}

/** The ids singletons hold, which no other document may take (spec section 03). */
export function reservedIds(schema: AnySchema): Map<string, string> {
  const reserved = new Map<string, string>()
  for (const type of Object.values(schema.types as Record<string, AnyTypeDef>)) {
    if (!type.singleton) continue
    if (type.localized)
      for (const locale of schema.locales as readonly string[])
        reserved.set(singletonId(type.name, locale), type.name)
    else reserved.set(singletonId(type.name), type.name)
  }
  return reserved
}

function assertIdAllowed(ctx: OperationContext, id: string, type: AnyTypeDef, path: string[]): void {
  if (!isValidId(id))
    throw invalid(`"${id}" is not a valid document id.`, path, {
      expected:
        'lowercase letters, digits, "_" and "-", starting with a letter or digit, up to 128 characters',
    })
  const owner = reservedIds(ctx.schema).get(id)
  if (owner !== undefined && owner !== type.name)
    throw invalid(`The id "${id}" is reserved for the singleton "${owner}".`, path)
}

function locales(ctx: OperationContext): readonly string[] {
  return ctx.schema.locales as readonly string[]
}

function assertLocale(ctx: OperationContext, locale: string): void {
  if (!locales(ctx).includes(locale))
    throw invalid(`"${locale}" is not one of the schema's locales.`, ['locale'], {
      expected: `one of: ${locales(ctx).join(', ')}`,
    })
}

/** Lay user field values over a base document, cleaning them as a patch would. */
function withFields<D extends StoredDocument>(base: D, fields: Record<string, unknown>, path: string): D {
  for (const name of Object.keys(fields))
    if (name.startsWith('_'))
      throw invalid(`"${name}" is a system field, which core sets. Pass only the fields of the type.`, [
        path,
        name,
      ])
  return applyPatchSteps(
    base,
    Object.entries(fields)
      .filter(([, value]) => value !== undefined)
      .map(([name, value]) => ({ set: { path: [name], value } })),
  )
}

export interface NewDocumentInput {
  type: string
  id?: string | undefined
  locale?: string | undefined
  document?: Record<string, unknown> | undefined
}

/** Build the document `documents.create` would write, without touching the store. */
export function buildNewDocument(ctx: OperationContext, input: NewDocumentInput): StoredDocument {
  const type = typeDef(ctx, input.type)
  if (type.name === ASSET_TYPE)
    throw invalid('An asset document is created by uploading a file, not by documents.create.', ['type'])

  let locale: string | undefined
  if (type.localized) {
    locale = input.locale ?? (ctx.schema.defaultLocale as string | undefined)
    if (locale === undefined) throw invalid(`A "${type.name}" needs a locale.`, ['locale'])
    assertLocale(ctx, locale)
  } else if (input.locale !== undefined) {
    throw invalid(
      `"${type.name}" is not localised per document, so it takes no locale. Its localised fields hold every language.`,
      ['locale'],
    )
  }

  const fixed = type.singleton ? singletonId(type.name, locale) : undefined
  if (fixed !== undefined && input.id !== undefined && input.id !== fixed)
    throw invalid(`"${type.name}" is a singleton, so its id is fixed.`, ['id'], { expected: `"${fixed}"` })
  const id = fixed ?? input.id ?? ctx.generateId()
  assertIdAllowed(ctx, id, type, ['id'])

  const base: StoredDocument = {
    _id: id,
    _type: type.name,
    _rev: '',
    _createdAt: '',
    _updatedAt: '',
    _updatedBy: '',
    ...(locale !== undefined
      ? { _locale: locale, _translationKey: type.singleton ? singletonId(type.name) : id }
      : {}),
  }
  const doc = withFields(base, input.document ?? {}, 'document')
  return stamp(ctx, toStoredForm(ctx.schema, doc, { defaults: true }), true)
}

async function storeNew(
  ctx: OperationContext,
  doc: StoredDocument,
  dryRun: boolean | undefined,
  format?: RichTextFormat,
) {
  const [existing] = await loadCopies(ctx, [doc._id])
  if (existing?.current) {
    const same = existing.current._type === doc._type
    throw new VandraError(
      'already_exists',
      same
        ? `A "${doc._type}" with the id "${doc._id}" already exists.`
        : `The id "${doc._id}" already belongs to a document of type "${existing.current._type}". Ids are unique across all types.`,
      { path: ['id'], details: { id: doc._id } },
    )
  }
  ctx.access.assertWrite(ctx.operation, { id: doc._id, type: doc._type, stored: null, proposed: doc })
  const { issues, warnings } = await validateForWrite(ctx, doc, writeLevel(ctx))
  let document = doc
  if (!dryRun) {
    const result = await ctx.write([{ op: 'create', doc, perspective: workingPerspective(ctx) }])
    const first = result.results[0]
    if (!result.ok || !first?.ok) throw writeFailure(result, ctx.operation)
    document = { ...doc, _rev: first.rev ?? '' }
    ctx.emit('document.created', document, document._rev)
  }
  return {
    document: await outgoing(ctx, document, format),
    incomplete: issues.length > 0,
    issues,
    warnings,
  }
}

const createdOutput = s.object({
  document: documentOutput,
  incomplete: s.boolean().describe('True while the document does not yet pass complete validation.'),
  issues: issuesOutput.describe('What is left before it can be published.'),
  warnings: warningsOutput(),
})

export const create = defineOperation({
  name: 'documents.create',
  description:
    'Create a document as a draft, applying field defaults. A draft may be incomplete: required fields can be filled in later, and the result lists what is still missing before it can be published. On a store without drafts the document is created published and must pass complete validation.',
  input: s.object({
    type: s.string().describe('The document type, as named in the schema.'),
    id: idInput().optional().describe('Leave out for a generated id. A singleton always has its fixed id.'),
    locale: s
      .string()
      .optional()
      .describe('For a type localised per document. Defaults to the default locale.'),
    document: fieldsInput.optional(),
    richText: richTextInput(),
    dryRun: dryRunInput(),
  }),
  output: createdOutput,
  permission: 'documents.create',
  mutates: true,
  readsDrafts: true,
  async run(ctx, input) {
    const fields = await incomingFields(ctx, input.type, input.document, input.richText)
    return storeNew(ctx, buildNewDocument(ctx, { ...input, document: fields }), input.dryRun, input.richText)
  },
})

export const createTranslation = defineOperation({
  name: 'documents.createTranslation',
  description:
    'Start a new language version of a document whose type is localised per document. The new draft starts as a copy of the source, linked to it by the shared _translationKey, and is then drafted and published on its own.',
  input: s.object({
    id: idInput().describe('The document to translate from.'),
    type: expectedTypeInput(),
    locale: s.string().describe('The locale of the new version.'),
    newId: idInput()
      .optional()
      .describe(
        'Leave out to use the source id with the locale appended, or a generated id when that is taken.',
      ),
    document: fieldsInput.optional().describe('Field values that replace the copied ones.'),
    richText: richTextInput(),
    dryRun: dryRunInput(),
  }),
  output: createdOutput,
  permission: 'documents.createTranslation',
  mutates: true,
  readsDrafts: true,
  async run(ctx, input) {
    const source = (await loadForWrite(ctx, input.id)).current!
    assertType(source, input.type)
    const type = typeDef(ctx, source._type)
    if (!type.localized)
      throw invalid(
        `"${type.name}" is not localised per document, so "${source._id}" has no translations. Its localised fields hold every language.`,
        ['id'],
      )
    assertLocale(ctx, input.locale)
    const key = typeof source._translationKey === 'string' ? source._translationKey : source._id

    for (const perspective of ctx.capabilities.drafts
      ? (['published', 'draft'] as const)
      : (['published'] as const))
      for await (const other of ctx.store.list(type.name, { perspective }))
        if (other._translationKey === key && other._locale === input.locale)
          throw new VandraError(
            'already_exists',
            `"${source._id}" already has a version in "${input.locale}": "${other._id}".`,
            { path: ['locale'], details: { id: other._id } },
          )

    let id: string
    if (type.singleton) {
      id = singletonId(type.name, input.locale)
      if (input.newId !== undefined && input.newId !== id)
        throw invalid(`"${type.name}" is a singleton, so its id is fixed.`, ['newId'], {
          expected: `"${id}"`,
        })
    } else if (input.newId !== undefined) {
      id = input.newId
    } else {
      // The translation key is the id of the first version, so every version is named after it.
      const candidate = translationId(isValidId(key) ? key : source._id, input.locale)
      const free =
        isValidId(candidate) &&
        !reservedIds(ctx.schema).has(candidate) &&
        !(await loadCopies(ctx, [candidate]))[0]?.current
      id = free ? candidate : ctx.generateId()
    }
    assertIdAllowed(ctx, id, type, ['newId'])

    const copied: Record<string, unknown> = {}
    for (const [name, value] of Object.entries(source)) if (!name.startsWith('_')) copied[name] = value
    const base: StoredDocument = {
      ...copied,
      _id: id,
      _type: type.name,
      _rev: '',
      _createdAt: '',
      _updatedAt: '',
      _updatedBy: '',
      _locale: input.locale,
      _translationKey: key,
    }
    const fields = await incomingFields(ctx, type.name, input.document, input.richText)
    const doc = stamp(ctx, toStoredForm(ctx.schema, withFields(base, fields ?? {}, 'document')), true)
    return storeNew(ctx, doc, input.dryRun, input.richText)
  },
})
