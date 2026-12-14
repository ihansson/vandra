import { type Path, VandraError } from '../errors.js'
import type { FieldDef } from '../schema/fields.js'
import type { AnySchema } from '../schema/schema.js'
import type { AnyTypeDef } from '../schema/type.js'

export type Obj = Record<string, unknown>

export function isObj(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Throw the one error every query check raises. */
export function bad(message: string, path: Path): never {
  throw new VandraError('invalid_query', message, { path })
}

export function typeOf(schema: AnySchema, name: string): AnyTypeDef | undefined {
  return Object.hasOwn(schema.types, name) ? (schema.types[name] as AnyTypeDef) : undefined
}

export function own<T>(record: Record<string, T> | undefined, key: string): T | undefined {
  return record && Object.hasOwn(record, key) ? record[key] : undefined
}

/** System fields a filter or a selection may name, with the kind each behaves as. */
export const SYSTEM_FIELDS: Readonly<Record<string, 'id' | 'type' | 'datetime'>> = Object.freeze({
  _id: 'id',
  _type: 'type',
  _rev: 'id',
  _createdAt: 'datetime',
  _updatedAt: 'datetime',
  _updatedBy: 'id',
  _locale: 'id',
  _translationKey: 'id',
})

/** System fields every whole document carries, in output order. */
export const DOC_SYSTEM_FIELDS = ['_id', '_type', '_rev', '_createdAt', '_updatedAt', '_updatedBy'] as const
export const LOCALE_SYSTEM_FIELDS = ['_locale', '_translationKey'] as const

export function isReferenceField(def: Readonly<FieldDef>): boolean {
  return def.kind === 'reference' || (def.kind === 'array' && def.of?.def.kind === 'reference')
}

/** The ids a stored reference field value points at. Handles arrays and localised maps. */
export function refIds(def: Readonly<FieldDef>, value: unknown): string[] {
  if (value === undefined) return []
  if (def.localized && isObj(value)) {
    const plain = { ...def, localized: false }
    return Object.values(value).flatMap((item) => refIds(plain, item))
  }
  if (def.kind === 'array')
    return Array.isArray(value) ? value.flatMap((item) => (def.of ? refIds(def.of.def, item) : [])) : []
  return isObj(value) && typeof value._ref === 'string' ? [value._ref] : []
}

export function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

export function fromBase64Url(text: string): string {
  const binary = atob(text.replaceAll('-', '+').replaceAll('_', '/'))
  return new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)))
}
