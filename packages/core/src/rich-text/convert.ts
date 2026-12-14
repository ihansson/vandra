/**
 * `richText: 'markdown'` for documents and patches (spec section 07): every
 * rich text field of a document written out as Markdown, Markdown strings in
 * incoming field values parsed, and Markdown in patch steps reconciled with
 * what is stored so that the keys of unchanged blocks survive.
 */
import type { StoredDocument } from '../document.js'
import { type Path, type PathSegment, VandraError } from '../errors.js'
import { applyPatchSteps } from '../patch/index.js'
import type { PatchStep } from '../patch.js'
import type { PortableText } from '../portable-text.js'
import type { AnyField, FieldsRecord } from '../schema/fields.js'
import type { AnySchema } from '../schema/schema.js'
import type { AnyTypeDef } from '../schema/type.js'
import { diffBlocks } from './diff.js'
import {
  fromMarkdown,
  type MarkdownOptions,
  type MarkdownProblem,
  type MarkdownValue,
  reconcileMarkdown,
  toMarkdown,
} from './markdown.js'

type Obj = Record<string, unknown>
type Fields = Record<string, AnyField>

const isObj = (value: unknown): value is Obj =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const keyOf = (value: unknown): string | undefined =>
  isObj(value) && typeof value._key === 'string' ? value._key : undefined

function typeFields(schema: AnySchema, name: unknown): Fields | undefined {
  const types = schema.types as Record<string, AnyTypeDef>
  return typeof name === 'string' && Object.hasOwn(types, name) ? (types[name]!.fields as Fields) : undefined
}

function memberFields(members: Record<string, AnyField> | undefined, value: unknown): Fields | undefined {
  const tag = isObj(value) ? value._type : undefined
  return typeof tag === 'string' && members && Object.hasOwn(members, tag)
    ? ((members[tag]!.def.fields ?? {}) as Fields)
    : undefined
}

// ---------------------------------------------------------------------------
// Walking every rich text value a value holds
// ---------------------------------------------------------------------------

/**
 * Called at each rich text position. Return the replacement, or `undefined`
 * to leave the value and look inside its custom blocks and annotations.
 */
type Visit = (field: AnyField, value: unknown, path: Path) => unknown

function inRecord(record: FieldsRecord | Fields | undefined, value: Obj, path: Path, visit: Visit): Obj {
  if (!record) return value
  const out: Obj = { ...value }
  for (const [name, field] of Object.entries(record as Fields)) {
    if (!Object.hasOwn(value, name) || value[name] === undefined) continue
    out[name] = inField(field, value[name], [...path, name], visit)
  }
  return out
}

/** A field's value, which for a localised field is one value per locale. */
function inField(field: AnyField, value: unknown, path: Path, visit: Visit): unknown {
  if (!field.def.localized) return inValue(field, value, path, visit)
  if (!isObj(value)) return value
  const out: Obj = {}
  for (const [locale, one] of Object.entries(value))
    out[locale] = inValue(field, one, [...path, locale], visit)
  return out
}

function inItem(path: Path, item: unknown): Path {
  const key = keyOf(item)
  return key === undefined ? path : [...path, { _key: key }]
}

function inValue(field: AnyField, value: unknown, path: Path, visit: Visit): unknown {
  const def = field.def
  switch (def.kind) {
    case 'object':
    case 'asset':
      return isObj(value) ? inRecord(def.fields, value, path, visit) : value
    case 'union': {
      const fields = memberFields(def.members, value)
      return fields ? inRecord(fields, value as Obj, path, visit) : value
    }
    case 'array':
      return Array.isArray(value) && def.of
        ? value.map((item) => inValue(def.of!, item, inItem(path, item), visit))
        : value
    case 'richText': {
      const replaced = visit(field, value, path)
      if (replaced !== undefined) return replaced
      return Array.isArray(value)
        ? value.map((block) => inBlock(field, block, inItem(path, block), visit))
        : value
    }
    default:
      return value
  }
}

function inBlock(field: AnyField, block: unknown, path: Path, visit: Visit): unknown {
  if (!isObj(block)) return block
  if (block._type !== 'block') {
    const fields = memberFields(field.def.blocks, block)
    return fields ? inRecord(fields, block, path, visit) : block
  }
  if (!Array.isArray(block.markDefs)) return block
  return {
    ...block,
    markDefs: block.markDefs.map((mark) => {
      const fields = memberFields(field.def.annotations, mark)
      return fields ? inRecord(fields, mark as Obj, inItem([...path, 'markDefs'], mark), visit) : mark
    }),
  }
}

// ---------------------------------------------------------------------------
// Out
// ---------------------------------------------------------------------------

/**
 * A stored document with every rich text field written as Markdown. Rich
 * text inside a custom block stays Portable Text, inside its block's fence.
 */
export function documentToMarkdown<D extends StoredDocument>(schema: AnySchema, doc: D): D {
  const fields = typeFields(schema, doc._type)
  if (!fields) return doc
  return inRecord(fields, doc, [], (field, value) =>
    Array.isArray(value) ? toMarkdown(field, value as PortableText) : undefined,
  ) as D
}

// ---------------------------------------------------------------------------
// In
// ---------------------------------------------------------------------------

function refuse(path: Path, problems: readonly MarkdownProblem[]): VandraError {
  const first = problems[0]!
  const where = first.line !== undefined ? ` (line ${first.line})` : ''
  const more = problems.length > 1 ? ` And ${problems.length - 1} more.` : ''
  return new VandraError(
    'validation',
    `The Markdown cannot be written as it is${where}: ${first.message}${more}`,
    {
      path,
      details: { rule: 'markdown', problems },
    },
  )
}

function accept(path: Path, result: MarkdownValue): PortableText {
  if (result.problems.length) throw refuse(path, result.problems)
  return result.value
}

/** Parses Markdown strings found where rich text is expected, at any depth. */
function parseInside(options: MarkdownOptions): Visit {
  return (field, value, path) =>
    typeof value === 'string' ? accept(path, fromMarkdown(field, value, options)) : undefined
}

/**
 * Field values for a new document, with each Markdown string given for a
 * rich text field parsed into Portable Text. A value already given as
 * Portable Text is left as it is.
 */
export function fieldsFromMarkdown(
  schema: AnySchema,
  type: string,
  fields: Record<string, unknown>,
  options: MarkdownOptions = {},
): Record<string, unknown> {
  const record = typeFields(schema, type)
  return record ? inRecord(record, fields, [], parseInside(options)) : fields
}

// ---------------------------------------------------------------------------
// Finding what a patch path points at
// ---------------------------------------------------------------------------

type Target =
  /** A rich text value: the field itself, or one locale of it. */
  | { at: 'richText'; field: AnyField; value: unknown }
  /** One block of a rich text value. */
  | { at: 'block'; field: AnyField; block: unknown }
  /** Any other field value. `whole` is true when a localised field's every locale is addressed. */
  | { at: 'value'; field: AnyField; whole: boolean }

function resolve(schema: AnySchema, doc: Obj, path: Path): Target | undefined {
  let record: Fields | undefined = typeFields(schema, doc._type)
  let field: AnyField | undefined
  let block: { field: AnyField } | undefined
  let localePending = false
  let value: unknown = doc

  const step = (seg: PathSegment) => (isObj(value) && typeof seg === 'string' ? value[seg] : undefined)
  const item = (seg: PathSegment) =>
    Array.isArray(value) && typeof seg !== 'string' ? value.find((one) => keyOf(one) === seg._key) : undefined

  for (const seg of path) {
    if (block) {
      // Inside a block, only a custom block's own fields lead to more rich text.
      record = memberFields(block.field.def.blocks, value)
      block = undefined
      field = undefined
      if (!record) return undefined
    }
    if (record) {
      if (typeof seg !== 'string' || !Object.hasOwn(record, seg)) return undefined
      field = record[seg]!
      localePending = field.def.localized === true
      value = step(seg)
      record = undefined
      continue
    }
    if (!field) return undefined
    if (localePending) {
      if (typeof seg !== 'string') return undefined
      localePending = false
      value = step(seg)
      continue
    }
    const def = field.def
    switch (def.kind) {
      case 'object':
      case 'asset':
      case 'union': {
        const fields =
          def.kind === 'union' ? memberFields(def.members, value) : ((def.fields ?? {}) as Fields)
        if (!fields || typeof seg !== 'string' || !Object.hasOwn(fields, seg)) return undefined
        field = fields[seg]!
        localePending = field.def.localized === true
        value = step(seg)
        break
      }
      case 'array':
        if (typeof seg === 'string' || !def.of) return undefined
        value = item(seg)
        field = def.of
        break
      case 'richText':
        if (typeof seg === 'string') return undefined
        value = item(seg)
        block = { field }
        break
      default:
        return undefined
    }
  }
  if (block) return { at: 'block', field: block.field, block: value }
  if (!field) return undefined
  if (field.def.kind === 'richText' && !localePending) return { at: 'richText', field, value }
  return { at: 'value', field, whole: localePending }
}

// ---------------------------------------------------------------------------
// Patches
// ---------------------------------------------------------------------------

export interface ExpandedSteps {
  steps: PatchStep[]
  /**
   * True when Markdown was laid over stored blocks. Those steps are only
   * right against the copy they were worked out from.
   */
  reconciled: boolean
}

type Anchor = { before?: string; after?: string }

function anchorOf(step: { before?: string; after?: string }): Anchor {
  return {
    ...(step.before !== undefined ? { before: step.before } : {}),
    ...(step.after !== undefined ? { after: step.after } : {}),
  }
}

/** Insert steps that put `blocks` in order at one place. */
function insertAll(path: Path, blocks: readonly unknown[], anchor: Anchor): PatchStep[] {
  const steps: PatchStep[] = []
  let next = anchor
  for (const block of blocks) {
    steps.push({ insert: { path, value: block, ...next } })
    const key = keyOf(block)
    // Without a key to chain on, each further block goes to the same anchor,
    // which keeps the order only when that anchor is the end of the list.
    if (key !== undefined) next = { after: key }
  }
  return steps
}

/**
 * Rewrites the steps of a patch whose rich text is given as Markdown into
 * steps on Portable Text, against `doc`, the copy the writer saw.
 *
 * - `set` on a rich text field with a Markdown string becomes the fewest
 *   block steps (`remove`, `move`, `insert`, and `set` with `expect`) that
 *   turn the stored blocks into the edited ones. Unchanged blocks are not
 *   mentioned, so they merge with anyone else's edit.
 * - `set` on one block with a Markdown string replaces that block and keeps
 *   its `_key`. Markdown that holds several blocks puts the rest after it.
 * - `insert` into a rich text field with a Markdown string inserts each of
 *   its blocks in order.
 * - Any other `set` or `insert` has Markdown strings inside its value
 *   parsed, wherever the schema expects rich text.
 */
export function expandMarkdownSteps(
  schema: AnySchema,
  doc: StoredDocument,
  steps: readonly PatchStep[],
  options: MarkdownOptions = {},
): ExpandedSteps {
  const visit = parseInside(options)
  const out: PatchStep[] = []
  let reconciled = false
  // Each step is read against the result of the ones before it, as applyPatch does.
  let working: Obj = doc

  for (const step of steps) {
    let expanded: PatchStep[] = [step]
    if ('set' in step && isObj(step.set) && Array.isArray(step.set.path)) {
      const { path, value } = step.set
      const target = resolve(schema, working, path)
      if (target?.at === 'richText' && typeof value === 'string') {
        const stored = Array.isArray(target.value) ? (target.value as PortableText) : []
        if (stored.length > 0) {
          reconciled = true
          const next = accept(path, reconcileMarkdown(target.field, stored, value, options))
          expanded = diffBlocks(path, stored, next)
        } else {
          const next = accept(path, fromMarkdown(target.field, value, options))
          expanded = [{ set: { ...step.set, value: next } }]
        }
      } else if (target?.at === 'block' && typeof value === 'string') {
        const key = keyOf(target.block)
        if (key === undefined)
          throw new VandraError('validation', 'There is no block with this _key to replace.', { path })
        reconciled = true
        const blocks = accept(
          path,
          reconcileMarkdown(target.field, [target.block] as PortableText, value, options),
        )
        const [first, ...rest] = blocks
        if (!first)
          throw new VandraError(
            'validation',
            'The Markdown for this block is empty. Take a block out with a remove step.',
            { path },
          )
        expanded = [
          { set: { path, value: { ...first, _key: key }, expect: structuredClone(target.block) } },
          ...insertAll(path.slice(0, -1), rest, { after: key }),
        ]
      } else if (target?.at === 'richText') {
        expanded = [{ set: { ...step.set, value: inValue(target.field, value, path, visit) } }]
      } else if (target?.at === 'block') {
        expanded = [{ set: { ...step.set, value: inBlock(target.field, value, path, visit) } }]
      } else if (target?.at === 'value') {
        const next = target.whole
          ? inField(target.field, value, path, visit)
          : inValue(target.field, value, path, visit)
        expanded = [{ set: { ...step.set, value: next } }]
      }
    } else if ('insert' in step && isObj(step.insert) && Array.isArray(step.insert.path)) {
      const { path, value } = step.insert
      const target = resolve(schema, working, path)
      if (target?.at === 'richText' && typeof value === 'string') {
        const blocks = accept(path, fromMarkdown(target.field, value, options))
        expanded = insertAll(path, blocks, anchorOf(step.insert))
      } else if (target?.at === 'richText') {
        expanded = [{ insert: { ...step.insert, value: inBlock(target.field, value, path, visit) } }]
      } else if (
        target?.at === 'value' &&
        !target.whole &&
        target.field.def.kind === 'array' &&
        target.field.def.of
      ) {
        expanded = [{ insert: { ...step.insert, value: inValue(target.field.def.of, value, path, visit) } }]
      }
    }
    out.push(...expanded)
    working = applyPatchSteps(working as StoredDocument, expanded)
  }
  return { steps: out, reconciled }
}
