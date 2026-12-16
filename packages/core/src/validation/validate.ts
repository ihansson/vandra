/**
 * Document validation (spec section 04). One synchronous pass over the value
 * checks shape and, at the complete level, the limits. It collects what needs
 * outside data (references, uniqueness) and what may be asynchronous (custom
 * Standard Schema validators), which run afterwards.
 */
import { ASSET_TYPE, isDate, isDatetime, isValidId, singletonId } from '../document.js'
import {
  DEFAULT_RICH_TEXT_DECORATORS,
  DEFAULT_RICH_TEXT_LISTS,
  DEFAULT_RICH_TEXT_STYLES,
} from '../portable-text.js'
import { matchesCondition } from '../schema/condition.js'
import type { AnyField, FieldsRecord, StandardSchemaV1 } from '../schema/fields.js'
import type { AnySchema } from '../schema/schema.js'
import type { AnyTypeDef } from '../schema/type.js'
import type {
  IssuePath,
  IssueRule,
  SkippedCheck,
  ValidateOptions,
  ValidationIssue,
  ValidationLevel,
  ValidationLookups,
  ValidationResult,
} from './types.js'

/** An array item `_key`: letters, digits, `_` and `-`, up to 64 characters. */
export const KEY_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/

export function isValidKey(value: unknown): value is string {
  return typeof value === 'string' && KEY_PATTERN.test(value)
}

/** System fields a stored document may carry. Everything else starting with `_` is rejected. */
const SYSTEM_FIELDS = new Set(['_id', '_type', '_rev', '_createdAt', '_updatedAt', '_updatedBy', '_baseRev'])
const LOCALE_FIELDS = new Set(['_locale', '_translationKey'])

interface PendingRef {
  path: IssuePath
  id: string
  to: readonly string[]
  weak: boolean
  accept?: string
}

interface PendingCustom {
  path: IssuePath
  value: unknown
  validators: readonly StandardSchemaV1[]
  /** Issues from these validators are warnings. */
  warn?: true
}

interface PendingUnique {
  path: IssuePath
  field: string
  value: unknown
}

type Obj = Record<string, unknown>

function isObject(value: unknown): value is Obj {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function isJson(value: unknown): boolean {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (Array.isArray(value)) return value.every(isJson)
  if (isObject(value)) return Object.values(value).every(isJson)
  return false
}

function describeValue(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'an array'
  if (typeof value === 'object') return 'an object'
  if (typeof value === 'string')
    return `the string ${JSON.stringify(value.length > 40 ? `${value.slice(0, 40)}…` : value)}`
  return `${typeof value} ${String(value)}`
}

function list(values: readonly string[]): string {
  return values.join(', ')
}

function mimeMatches(pattern: string, mimeType: string): boolean {
  return pattern
    .split(',')
    .map((p) => p.trim().toLowerCase())
    .some((p) => {
      const type = mimeType.toLowerCase()
      if (p === '*/*' || p === '*') return true
      if (p.endsWith('/*')) return type.startsWith(p.slice(0, -1))
      return p === type
    })
}

const EXPECTED = {
  string: 'a string',
  number: 'a finite number',
  boolean: 'true or false',
  datetime: 'a UTC datetime in the form YYYY-MM-DDTHH:mm:ss.sssZ',
  date: 'a date in the form YYYY-MM-DD',
  json: 'a JSON value',
  object: 'an object',
  array: 'an array',
  reference: 'a reference, { "_ref": "<id>" }',
  asset: 'an asset, { "_ref": "<asset id>" }',
  richText: 'rich text, an array of Portable Text blocks',
} as const

class Walker {
  readonly issues: ValidationIssue[] = []
  readonly warnings: ValidationIssue[] = []
  /** The document's top-level fields, which `$document` in a `requiredWhen` reads. */
  document: Obj = {}
  readonly refs: PendingRef[] = []
  readonly customs: PendingCustom[] = []
  readonly uniques: PendingUnique[] = []
  readonly complete: boolean

  constructor(
    readonly schema: AnySchema,
    level: ValidationLevel,
  ) {
    this.complete = level === 'complete'
  }

  issue(path: IssuePath, rule: IssueRule, message: string, expected?: string): void {
    const level: ValidationLevel = COMPLETE_RULES.has(rule) ? 'complete' : 'structural'
    const issue: ValidationIssue = { path, rule, level, message }
    if (expected !== undefined) issue.expected = expected
    this.issues.push(issue)
  }

  /** A warning from a `.warn()` validator. Never blocks. */
  warning(path: IssuePath, message: string): void {
    this.warnings.push({ path, rule: 'custom', level: 'complete', message })
  }

  /** Whether a field must be present to publish, given the values beside it. */
  required(field: AnyField, siblings: Obj | undefined): 'always' | 'when' | false {
    const def = field.def
    if (def.required) return 'always'
    if (
      def.requiredWhen &&
      siblings &&
      matchesCondition(def.requiredWhen, { values: siblings, document: this.document })
    )
      return 'when'
    return false
  }

  /** Check the user fields of an object. `allowed` are the `_` keys this object may carry. */
  fields(fields: FieldsRecord, value: Obj, path: IssuePath, allowed: ReadonlySet<string>): void {
    for (const key of Object.keys(value)) {
      if (key in fields || allowed.has(key)) continue
      const known = Object.keys(fields)
      this.issue(
        [...path, key],
        'unknown_field',
        key.startsWith('_')
          ? `"${key}" is not a field that can be stored here.`
          : `"${key}" is not a field of this object.`,
        known.length ? `one of: ${list(known)}` : 'no fields',
      )
    }
    for (const [name, field] of Object.entries(fields)) this.field(field, value[name], [...path, name], value)
  }

  /** A field as it appears in an object, localised or not. `siblings` is that object. */
  field(field: AnyField, value: unknown, path: IssuePath, siblings?: Obj): void {
    const def = field.def
    const required = this.complete ? this.required(field, siblings) : false
    if (this.absent(field, value, path, required)) return
    if (!def.localized) {
      this.value(field, value, path, false)
      return
    }
    const locales = this.schema.locales as readonly string[]
    if (!isObject(value)) {
      this.issue(
        path,
        'type',
        `Expected an object keyed by locale, got ${describeValue(value)}.`,
        `an object with keys from: ${list(locales)}`,
      )
      return
    }
    for (const [locale, item] of Object.entries(value)) {
      const here = [...path, locale]
      if (!locales.includes(locale)) {
        this.issue(
          here,
          'locale',
          `"${locale}" is not one of the schema's locales.`,
          `one of: ${list(locales)}`,
        )
        continue
      }
      if (item === undefined) continue
      if (item === null) {
        this.issue(here, 'null', 'null is never stored. Leave the locale out instead.')
        continue
      }
      this.value(field, item, here, false)
    }
    const defaultLocale = this.schema.defaultLocale as string | undefined
    if (required && defaultLocale !== undefined && value[defaultLocale] === undefined)
      this.issue(
        [...path, defaultLocale],
        'required',
        required === 'when'
          ? `This field is required to publish in the default locale, "${defaultLocale}", given the values beside it.`
          : `This field is required to publish in the default locale, "${defaultLocale}".`,
      )
  }

  /** Handle a missing or null value. Returns true when there is nothing more to check. */
  absent(
    field: AnyField,
    value: unknown,
    path: IssuePath,
    required: 'always' | 'when' | false = this.complete && field.def.required ? 'always' : false,
  ): boolean {
    if (value === undefined) {
      if (required === 'always') this.issue(path, 'required', 'This field is required to publish.')
      else if (required === 'when')
        this.issue(path, 'required', 'This field is required to publish, given the values beside it.')
      return true
    }
    if (value === null) {
      this.issue(path, 'null', 'null is never stored. Clear a field by leaving it out.')
      return true
    }
    return false
  }

  /** One value of a field, after localisation. `inArray` items carry `_key`. */
  value(field: AnyField, value: unknown, path: IssuePath, inArray: boolean): void {
    if (this.shape(field, value, path, inArray)) this.limits(field, value, path)
  }

  /** Returns whether the shape was right, so that limits and custom validators can run. */
  private shape(field: AnyField, value: unknown, path: IssuePath, inArray: boolean): boolean {
    const def = field.def
    const wrong = (expected: string) => {
      this.issue(path, 'type', `Expected ${expected}, got ${describeValue(value)}.`, expected)
      return false
    }
    switch (def.kind) {
      case 'string':
        return typeof value === 'string' || wrong(EXPECTED.string)
      case 'number':
        return (typeof value === 'number' && Number.isFinite(value)) || wrong(EXPECTED.number)
      case 'boolean':
        return typeof value === 'boolean' || wrong(EXPECTED.boolean)
      case 'datetime':
        return isDatetime(value) || wrong(EXPECTED.datetime)
      case 'date':
        return isDate(value) || wrong(EXPECTED.date)
      case 'enum': {
        const values = def.values ?? []
        if (typeof value === 'string' && values.includes(value)) return true
        this.issue(
          path,
          'enum',
          `Expected one of the allowed values, got ${describeValue(value)}.`,
          `one of: ${list(values)}`,
        )
        return false
      }
      case 'json':
        return isJson(value) || wrong(EXPECTED.json)
      case 'object': {
        if (!isObject(value)) return wrong(EXPECTED.object)
        this.fields(def.fields ?? {}, value, path, inArray ? KEYED : NONE)
        return true
      }
      case 'union': {
        const members = def.members ?? {}
        const tags = Object.keys(members)
        if (!isObject(value)) return wrong(`an object with "_type" set to one of: ${list(tags)}`)
        const tag = value._type
        const member = typeof tag === 'string' && Object.hasOwn(members, tag) ? members[tag] : undefined
        if (!member) {
          this.issue(
            [...path, '_type'],
            tag === undefined ? 'type' : 'enum',
            tag === undefined
              ? 'A union value needs "_type" to say which member it is.'
              : `"${String(tag)}" is not a member of this union.`,
            `one of: ${list(tags)}`,
          )
          return false
        }
        this.fields(member.def.fields ?? {}, value, path, inArray ? KEYED_TYPED : TYPED)
        return true
      }
      case 'reference': {
        if (!isObject(value) || !('_ref' in value)) return wrong(EXPECTED.reference)
        this.extraKeys(value, path, inArray ? REF_KEYED : REF)
        if (!this.id(value._ref, [...path, '_ref'])) return false
        this.refs.push({ path, id: value._ref as string, to: def.to ?? [], weak: def.weak })
        return true
      }
      case 'asset': {
        if (!isObject(value) || !('_ref' in value)) return wrong(EXPECTED.asset)
        this.assetUse(def.fields ?? {}, value, path, inArray)
        if (!this.id(value._ref, [...path, '_ref'])) return false
        const ref: PendingRef = { path, id: value._ref as string, to: [ASSET_TYPE], weak: false }
        if (def.accept !== undefined) ref.accept = def.accept
        this.refs.push(ref)
        return true
      }
      case 'array': {
        if (!Array.isArray(value)) return wrong(EXPECTED.array)
        const item = def.of!
        const keyed = needsKey(item)
        const keys = new Set<string>()
        value.forEach((entry, index) => {
          if (entry === null || entry === undefined) {
            this.issue([...path, index], 'null', 'Arrays cannot hold null or empty items.')
            return
          }
          const here = keyed ? this.key(entry, path, index, keys) : [...path, index]
          if (here) this.value(item, entry, here, keyed)
        })
        return true
      }
      case 'richText': {
        if (!Array.isArray(value)) return wrong(EXPECTED.richText)
        this.richText(field, value, path)
        return true
      }
    }
  }

  /** Check `_key` on an array item and return its path, or undefined when it cannot be addressed. */
  private key(entry: unknown, path: IssuePath, index: number, keys: Set<string>): IssuePath | undefined {
    if (!isObject(entry)) {
      this.issue(
        [...path, index],
        'type',
        `Expected an object with a "_key", got ${describeValue(entry)}.`,
        'an object',
      )
      return undefined
    }
    const key = entry._key
    if (!isValidKey(key)) {
      this.issue(
        [...path, index, '_key'],
        'key',
        key === undefined
          ? 'Every object in an array needs a "_key", unique within the array.'
          : `${describeValue(key)} is not a valid key.`,
        'letters, digits, "_" and "-", up to 64 characters',
      )
      return undefined
    }
    if (keys.has(key)) {
      this.issue([...path, { _key: key }], 'duplicate_key', `The key "${key}" is used twice in this array.`)
      return undefined
    }
    keys.add(key)
    return [...path, { _key: key }]
  }

  private id(value: unknown, path: IssuePath): boolean {
    if (isValidId(value)) return true
    this.issue(
      path,
      'id',
      `${describeValue(value)} is not a valid document id.`,
      'lowercase letters, digits, "_" and "-", starting with a letter or digit, up to 128 characters',
    )
    return false
  }

  private extraKeys(value: Obj, path: IssuePath, allowed: ReadonlySet<string>): void {
    for (const key of Object.keys(value))
      if (!allowed.has(key))
        this.issue(
          [...path, key],
          'unknown_field',
          `"${key}" is not a field that can be stored here.`,
          `only: ${list([...allowed])}`,
        )
  }

  private assetUse(perUse: FieldsRecord, value: Obj, path: IssuePath, inArray: boolean): void {
    // Per-use fields are checked like object fields. The built-ins have fixed shapes.
    this.fields(perUse, value, path, inArray ? ASSET_KEYED : ASSET)
    if (value.alt !== undefined && typeof value.alt !== 'string')
      this.issue(
        [...path, 'alt'],
        'type',
        `Expected a string, got ${describeValue(value.alt)}.`,
        EXPECTED.string,
      )
    this.fractions(value.crop, [...path, 'crop'], ['top', 'bottom', 'left', 'right'])
    this.fractions(value.hotspot, [...path, 'hotspot'], ['x', 'y'])
  }

  private fractions(value: unknown, path: IssuePath, names: readonly string[]): void {
    if (value === undefined) return
    const expected = `an object with ${list(names)}, each a number from 0 to 1`
    if (!isObject(value)) {
      this.issue(path, 'type', `Expected ${expected}, got ${describeValue(value)}.`, expected)
      return
    }
    for (const key of Object.keys(value))
      if (!names.includes(key))
        this.issue([...path, key], 'unknown_field', `"${key}" is not part of this shape.`, expected)
    for (const name of names) {
      const n = value[name]
      if (typeof n !== 'number' || !(n >= 0 && n <= 1))
        this.issue(
          [...path, name],
          'type',
          `Expected a number from 0 to 1, got ${describeValue(n)}.`,
          'a number from 0 to 1',
        )
    }
  }

  private richText(field: AnyField, value: unknown[], path: IssuePath): void {
    const def = field.def
    const blocks = def.blocks ?? {}
    const annotations = def.annotations ?? {}
    const styles: readonly string[] = def.styles ?? DEFAULT_RICH_TEXT_STYLES
    const lists: readonly string[] = def.lists ?? DEFAULT_RICH_TEXT_LISTS
    const decorators: readonly string[] = def.decorators ?? DEFAULT_RICH_TEXT_DECORATORS
    const keys = new Set<string>()
    value.forEach((entry, index) => {
      if (entry === null || entry === undefined) {
        this.issue([...path, index], 'null', 'Rich text cannot hold null or empty blocks.')
        return
      }
      const here = this.key(entry, path, index, keys)
      if (!here) return
      const block = entry as Obj
      if (block._type === 'block') {
        this.textBlock(block, here, { styles, lists, decorators, annotations })
        return
      }
      const tag = block._type
      const member = typeof tag === 'string' && Object.hasOwn(blocks, tag) ? blocks[tag] : undefined
      if (!member) {
        this.issue(
          [...here, '_type'],
          'rich_text',
          tag === undefined
            ? 'A rich text block needs "_type".'
            : `"${String(tag)}" is not a block this field allows.`,
          `one of: ${list(['block', ...Object.keys(blocks)])}`,
        )
        return
      }
      this.fields(member.def.fields ?? {}, block, here, KEYED_TYPED)
    })
  }

  private textBlock(
    block: Obj,
    path: IssuePath,
    allow: {
      styles: readonly string[]
      lists: readonly string[]
      decorators: readonly string[]
      annotations: Record<string, AnyField>
    },
  ): void {
    this.extraKeys(block, path, TEXT_BLOCK_KEYS)
    if (block.style !== undefined && !(typeof block.style === 'string' && allow.styles.includes(block.style)))
      this.issue(
        [...path, 'style'],
        'rich_text',
        `${describeValue(block.style)} is not a style this field allows.`,
        `one of: ${list(allow.styles)}`,
      )
    if (
      block.listItem !== undefined &&
      !(typeof block.listItem === 'string' && allow.lists.includes(block.listItem))
    )
      this.issue(
        [...path, 'listItem'],
        'rich_text',
        `${describeValue(block.listItem)} is not a list type this field allows.`,
        allow.lists.length ? `one of: ${list(allow.lists)}` : 'no lists',
      )
    if (block.level !== undefined && !(Number.isInteger(block.level) && (block.level as number) >= 1))
      this.issue(
        [...path, 'level'],
        'type',
        `Expected a whole number of 1 or more, got ${describeValue(block.level)}.`,
        'a whole number of 1 or more',
      )

    const markKeys = new Set<string>()
    if (block.markDefs !== undefined) {
      if (!Array.isArray(block.markDefs)) {
        this.issue(
          [...path, 'markDefs'],
          'type',
          `Expected an array, got ${describeValue(block.markDefs)}.`,
          EXPECTED.array,
        )
      } else {
        const annotationTags = Object.keys(allow.annotations)
        block.markDefs.forEach((markDef, index) => {
          const here = this.key(markDef, [...path, 'markDefs'], index, markKeys)
          if (!here) return
          const def = markDef as Obj
          const tag = def._type
          const annotation =
            typeof tag === 'string' && Object.hasOwn(allow.annotations, tag)
              ? allow.annotations[tag]
              : undefined
          if (!annotation) {
            markKeys.delete(def._key as string)
            this.issue(
              [...here, '_type'],
              'rich_text',
              `${describeValue(tag)} is not an annotation this field allows.`,
              annotationTags.length ? `one of: ${list(annotationTags)}` : 'no annotations',
            )
            return
          }
          this.fields(annotation.def.fields ?? {}, def, here, KEYED_TYPED)
        })
      }
    }

    const children = block.children
    if (!Array.isArray(children)) {
      this.issue(
        [...path, 'children'],
        'type',
        `Expected an array of spans, got ${describeValue(children)}.`,
        'an array of spans',
      )
      return
    }
    const spanKeys = new Set<string>()
    children.forEach((child, index) => {
      const here = this.key(child, [...path, 'children'], index, spanKeys)
      if (!here) return
      const span = child as Obj
      if (span._type !== 'span') {
        this.issue(
          [...here, '_type'],
          'rich_text',
          `Expected a span, got ${describeValue(span._type)}.`,
          '"span"',
        )
        return
      }
      this.extraKeys(span, here, SPAN_KEYS)
      if (typeof span.text !== 'string')
        this.issue(
          [...here, 'text'],
          'type',
          `Expected a string, got ${describeValue(span.text)}.`,
          EXPECTED.string,
        )
      if (span.marks === undefined) return
      if (!Array.isArray(span.marks)) {
        this.issue(
          [...here, 'marks'],
          'type',
          `Expected an array of marks, got ${describeValue(span.marks)}.`,
          'an array of strings',
        )
        return
      }
      span.marks.forEach((mark, i) => {
        if (typeof mark === 'string' && (allow.decorators.includes(mark) || markKeys.has(mark))) return
        this.issue(
          [...here, 'marks', i],
          'rich_text',
          `${describeValue(mark)} is neither a decorator this field allows nor the key of an annotation in this block.`,
          `a decorator (${list(allow.decorators)}) or a key from this block's markDefs`,
        )
      })
    })
  }

  /** Complete-level checks on a correctly shaped value. */
  private limits(field: AnyField, value: unknown, path: IssuePath): void {
    if (!this.complete) return
    const def = field.def
    if (def.min !== undefined || def.max !== undefined) {
      const measured =
        typeof value === 'string'
          ? { n: [...value].length, unit: 'characters' }
          : typeof value === 'number'
            ? { n: value, unit: '' }
            : Array.isArray(value)
              ? { n: value.length, unit: def.kind === 'richText' ? 'blocks' : 'items' }
              : undefined
      if (measured) {
        const what = (limit: number) => (measured.unit ? `${limit} ${measured.unit}` : String(limit))
        if (def.min !== undefined && measured.n < def.min)
          this.issue(path, 'min', `Must be at least ${what(def.min)}.`, `at least ${what(def.min)}`)
        if (def.max !== undefined && measured.n > def.max)
          this.issue(path, 'max', `Must be at most ${what(def.max)}.`, `at most ${what(def.max)}`)
      }
    }
    if (def.validators?.length) this.customs.push({ path, value, validators: def.validators })
    if (def.warnings?.length) this.customs.push({ path, value, validators: def.warnings, warn: true })
  }
}

const NONE: ReadonlySet<string> = new Set()
const KEYED: ReadonlySet<string> = new Set(['_key'])
const TYPED: ReadonlySet<string> = new Set(['_type'])
const KEYED_TYPED: ReadonlySet<string> = new Set(['_key', '_type'])
const REF: ReadonlySet<string> = new Set(['_ref'])
const REF_KEYED: ReadonlySet<string> = new Set(['_ref', '_key'])
const ASSET: ReadonlySet<string> = new Set(['_ref', 'alt', 'crop', 'hotspot'])
const ASSET_KEYED: ReadonlySet<string> = new Set(['_ref', '_key', 'alt', 'crop', 'hotspot'])
const TEXT_BLOCK_KEYS: ReadonlySet<string> = new Set([
  '_type',
  '_key',
  'style',
  'listItem',
  'level',
  'children',
  'markDefs',
])
const SPAN_KEYS: ReadonlySet<string> = new Set(['_type', '_key', 'text', 'marks'])

const COMPLETE_RULES: ReadonlySet<IssueRule> = new Set<IssueRule>([
  'required',
  'min',
  'max',
  'unique',
  'custom',
  'reference_unpublished',
])

/** Array items that are objects carry `_key`. */
function needsKey(item: AnyField): boolean {
  const kind = item.def.kind
  return kind === 'object' || kind === 'union' || kind === 'reference' || kind === 'asset'
}

// ---------------------------------------------------------------------------
// The asynchronous half
// ---------------------------------------------------------------------------

function standardPath(
  segments: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }> | undefined,
): IssuePath {
  if (!segments) return []
  return segments.map((segment) => {
    const key = typeof segment === 'object' && segment !== null ? segment.key : segment
    return typeof key === 'number' ? key : String(key)
  })
}

async function runCustom(walker: Walker): Promise<void> {
  for (const pending of walker.customs) {
    for (const validator of pending.validators) {
      const report = (path: IssuePath, message: string) =>
        pending.warn ? walker.warning(path, message) : walker.issue(path, 'custom', message)
      let result: Awaited<ReturnType<StandardSchemaV1['~standard']['validate']>>
      try {
        result = await validator['~standard'].validate(pending.value)
      } catch (error) {
        report(
          pending.path,
          `A custom ${pending.warn ? 'warning' : 'validator'} failed: ${error instanceof Error ? error.message : String(error)}`,
        )
        continue
      }
      for (const issue of result.issues ?? [])
        report([...pending.path, ...standardPath(issue.path)], issue.message)
    }
  }
}

async function runReferences(
  walker: Walker,
  lookups: ValidationLookups,
  self?: { id: string; type: string },
): Promise<void> {
  const ids = new Set(walker.refs.filter((ref) => !ref.weak).map((ref) => ref.id))
  if (self) ids.add(self.id)
  if (ids.size === 0) return
  const found = await lookups.documents([...ids])
  if (self) {
    const existing = found.get(self.id)
    if (existing && existing._type !== self.type)
      walker.issue(
        ['_id'],
        'id_taken',
        `The id "${self.id}" already belongs to a document of type "${existing._type}". Ids are unique across all types.`,
      )
  }
  for (const ref of walker.refs) {
    if (ref.weak) continue
    const target = found.get(ref.id)
    const allowed = ref.to.includes(ASSET_TYPE) ? 'an asset' : `a document of type ${list(ref.to)}`
    if (!target) {
      walker.issue(
        ref.path,
        'reference_missing',
        `No document has the id "${ref.id}".`,
        `the id of ${allowed}`,
      )
      continue
    }
    if (!ref.to.includes(target._type)) {
      walker.issue(
        ref.path,
        'reference_type',
        `"${ref.id}" is a "${target._type}", which this field cannot point at.`,
        allowed,
      )
      continue
    }
    if (
      ref.accept !== undefined &&
      target.mimeType !== undefined &&
      !mimeMatches(ref.accept, target.mimeType)
    )
      walker.issue(
        ref.path,
        'asset_type',
        `The asset is ${target.mimeType}, which this field does not accept.`,
        ref.accept,
      )
    if (walker.complete && !target.published)
      walker.issue(ref.path, 'reference_unpublished', `"${ref.id}" has no published copy. Publish it first.`)
  }
}

async function runUnique(
  walker: Walker,
  lookups: ValidationLookups,
  type: AnyTypeDef,
  doc: Obj,
): Promise<void> {
  const isTaken = lookups.isTaken!
  for (const pending of walker.uniques) {
    const scope: Record<string, unknown> = {}
    const field = type.fields[pending.field] as AnyField
    for (const name of field.def.unique?.scope ?? []) scope[name] = doc[name]
    if (type.localized && !field.def.unique?.scope) scope._locale = doc._locale
    const taken = await isTaken({
      type: type.name,
      field: pending.field,
      value: pending.value,
      scope,
      excludeId: doc._id as string,
    })
    if (taken) {
      const within = Object.keys(scope).length ? ` with the same ${list(Object.keys(scope))}` : ''
      walker.issue(
        pending.path,
        'unique',
        `Another ${type.name}${within} already has this value.`,
        'a value no other document has',
      )
    }
  }
}

function finish(walker: Walker, skipped: SkippedCheck[]): ValidationResult {
  return { ok: walker.issues.length === 0, issues: walker.issues, warnings: walker.warnings, skipped }
}

// ---------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------

/**
 * Validate a whole document at the structural or complete level.
 *
 * System fields that core sets on write (`_rev`, `_createdAt`, `_updatedAt`,
 * `_updatedBy`) are checked when present and may be left out. `_id` and
 * `_type` are required, and so are `_locale` and `_translationKey` on a
 * document-localised type.
 */
export async function validateDocument(
  schema: AnySchema,
  doc: unknown,
  options: ValidateOptions,
): Promise<ValidationResult> {
  const walker = new Walker(schema, options.level)
  if (!isObject(doc)) {
    walker.issue(
      [],
      'type',
      `Expected a document object, got ${describeValue(doc)}.`,
      'an object with "_id" and "_type"',
    )
    return finish(walker, [])
  }
  const types = schema.types as Record<string, AnyTypeDef>
  const typeName = doc._type
  const type = typeof typeName === 'string' && Object.hasOwn(types, typeName) ? types[typeName] : undefined
  if (!type) {
    walker.issue(
      ['_type'],
      'unknown_type',
      typeName === undefined
        ? 'A document needs "_type".'
        : `${describeValue(typeName)} is not a type in the schema.`,
      `one of: ${list(Object.keys(types))}`,
    )
    return finish(walker, [])
  }

  walker.document = doc
  const idOk = systemFields(walker, schema, type, doc)
  walker.fields(type.fields, doc, [], type.localized ? DOC_LOCALIZED_KEYS : DOC_KEYS)

  if (walker.complete)
    for (const [name, field] of Object.entries(type.fields as FieldsRecord))
      if (
        field.def.unique &&
        doc[name] !== undefined &&
        doc[name] !== null &&
        !walker.issues.some((i) => i.path[0] === name)
      )
        walker.uniques.push({ path: [name], field: name, value: doc[name] })

  await runCustom(walker)
  const skipped: SkippedCheck[] = []
  const lookups = options.lookups
  if (lookups)
    await runReferences(walker, lookups, idOk ? { id: doc._id as string, type: type.name } : undefined)
  else if (walker.refs.some((ref) => !ref.weak) || idOk) skipped.push('references')
  if (walker.uniques.length) {
    if (lookups?.isTaken && idOk) await runUnique(walker, lookups, type, doc)
    else skipped.push('unique')
  }
  return finish(walker, skipped)
}

/**
 * Validate one field value on its own, such as the value of a deep patch
 * path. `path` is prefixed to every issue. Localisation is not applied: pass
 * the value for one locale.
 */
export async function validateValue(
  schema: AnySchema,
  field: AnyField,
  value: unknown,
  options: ValidateOptions & { path?: IssuePath; inArray?: boolean },
): Promise<ValidationResult> {
  const walker = new Walker(schema, options.level)
  const path = options.path ?? []
  if (!walker.absent(field, value, path)) walker.value(field, value, path, options.inArray ?? false)
  await runCustom(walker)
  const skipped: SkippedCheck[] = []
  if (options.lookups) await runReferences(walker, options.lookups)
  else if (walker.refs.some((ref) => !ref.weak)) skipped.push('references')
  return finish(walker, skipped)
}

const DOC_KEYS: ReadonlySet<string> = SYSTEM_FIELDS
const DOC_LOCALIZED_KEYS: ReadonlySet<string> = new Set([...SYSTEM_FIELDS, ...LOCALE_FIELDS])

/** Returns whether `_id` is well formed. */
function systemFields(walker: Walker, schema: AnySchema, type: AnyTypeDef, doc: Obj): boolean {
  const idOk = isValidId(doc._id)
  if (!idOk) {
    walker.issue(
      ['_id'],
      'id',
      doc._id === undefined
        ? 'A document needs "_id".'
        : `${describeValue(doc._id)} is not a valid document id.`,
      'lowercase letters, digits, "_" and "-", starting with a letter or digit, up to 128 characters',
    )
  }
  for (const name of ['_rev', '_updatedBy', '_baseRev'] as const)
    if (doc[name] !== undefined && typeof doc[name] !== 'string')
      walker.issue([name], 'system', `Expected a string, got ${describeValue(doc[name])}.`, EXPECTED.string)
  for (const name of ['_createdAt', '_updatedAt'] as const)
    if (doc[name] !== undefined && !isDatetime(doc[name]))
      walker.issue(
        [name],
        'system',
        `Expected a UTC datetime, got ${describeValue(doc[name])}.`,
        EXPECTED.datetime,
      )

  const locales = schema.locales as readonly string[]
  if (type.localized) {
    if (typeof doc._locale !== 'string' || !locales.includes(doc._locale))
      walker.issue(
        ['_locale'],
        'locale',
        doc._locale === undefined
          ? `A "${type.name}" is localised per document and needs "_locale".`
          : `${describeValue(doc._locale)} is not one of the schema's locales.`,
        `one of: ${list(locales)}`,
      )
    if (typeof doc._translationKey !== 'string' || doc._translationKey.length === 0)
      walker.issue(
        ['_translationKey'],
        'system',
        `A "${type.name}" is localised per document and needs "_translationKey", shared by its translations.`,
        'a non-empty string',
      )
  }

  if (type.singleton && idOk) {
    const expected = type.localized
      ? typeof doc._locale === 'string'
        ? singletonId(type.name, doc._locale)
        : undefined
      : singletonId(type.name)
    if (expected !== undefined && doc._id !== expected)
      walker.issue(
        ['_id'],
        'singleton',
        `"${type.name}" is a singleton, so its id is fixed.`,
        `"${expected}"`,
      )
  }
  return idOk
}
