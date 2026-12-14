/**
 * The locale rules of spec section 05, in one place.
 */
import type { StoredDocument } from '../document.js'
import type { LocaleForm } from '../query/form.js'
import type { AnySchema } from '../schema/schema.js'
import { bad, isObj } from './util.js'

export interface LocaleContext {
  code: string
  /**
   * The locales tried in order: the requested one, the caller's fallbacks,
   * then the default locale. Only the requested one when fallback is off.
   */
  chain: readonly string[]
  /** `fallback: false`: the requested locale or nothing. */
  strict: boolean
  includeFallback: boolean
}

export function checkLocale(schema: AnySchema, form: unknown): LocaleContext {
  const path = ['locale']
  if (!isObj(form)) bad('"locale" must be an object with a "code".', path)
  for (const key of Object.keys(form))
    if (key !== 'code' && key !== 'fallback' && key !== 'includeFallback')
      bad(`"${key}" is not a locale option.`, [...path, key])
  const locales = schema.locales as readonly string[]
  if (locales.length === 0) bad('The schema declares no locales, so a query cannot ask for one.', path)
  const known = (value: unknown, at: string[]): string => {
    if (typeof value !== 'string' || !locales.includes(value))
      bad(`"${String(value)}" is not a locale of the schema. The locales are ${locales.join(', ')}.`, at)
    return value
  }
  const code = known(form.code, [...path, 'code'])
  const { fallback, includeFallback } = form as unknown as LocaleForm
  if (includeFallback !== undefined && typeof includeFallback !== 'boolean')
    bad('"includeFallback" must be true or false.', [...path, 'includeFallback'])
  const chain = [code]
  if (fallback !== false) {
    if (fallback !== undefined && !Array.isArray(fallback))
      bad('"fallback" must be a list of locales or false.', [...path, 'fallback'])
    for (const item of fallback ?? []) chain.push(known(item, [...path, 'fallback']))
    if (schema.defaultLocale !== undefined) chain.push(schema.defaultLocale as string)
  }
  return {
    code,
    chain: [...new Set(chain)],
    strict: fallback === false,
    includeFallback: includeFallback === true,
  }
}

/** One value out of a localised field's map, following the chain. */
export function collapse(value: unknown, locale: LocaleContext): unknown {
  if (!isObj(value)) return undefined
  for (const code of locale.chain) if (value[code] !== undefined) return value[code]
  return undefined
}

/** The locale of a version of a document-localised type. A missing `_locale` counts as the default. */
export function localeOfDoc(schema: AnySchema, doc: StoredDocument): string | undefined {
  return doc._locale ?? (schema.defaultLocale as string | undefined)
}

/** Documents that are translations of each other share this. */
export function translationGroup(doc: StoredDocument): string {
  return doc._translationKey ?? doc._id
}

/**
 * The list rule for a document-localised type: the requested locale only, plus,
 * with `includeFallback`, one version from the chain for each document that
 * has none in the requested locale.
 */
export function pickVersions(
  schema: AnySchema,
  docs: readonly StoredDocument[],
  locale: LocaleContext,
): StoredDocument[] {
  const wanted = docs.filter((doc) => localeOfDoc(schema, doc) === locale.code)
  if (!locale.includeFallback || locale.chain.length < 2) return wanted
  const have = new Set(wanted.map(translationGroup))
  const groups = new Map<string, StoredDocument[]>()
  for (const doc of docs) {
    const key = translationGroup(doc)
    if (have.has(key)) continue
    const group = groups.get(key)
    if (group) group.push(doc)
    else groups.set(key, [doc])
  }
  for (const group of groups.values()) {
    const found = pickVersion(schema, group, locale.chain)
    if (found) wanted.push(found)
  }
  return wanted
}

/** The first version of a translation group found along `chain`. */
export function pickVersion(
  schema: AnySchema,
  versions: readonly StoredDocument[],
  chain: readonly string[],
): StoredDocument | undefined {
  for (const code of chain) {
    const found = versions.find((doc) => localeOfDoc(schema, doc) === code)
    if (found) return found
  }
  return undefined
}
