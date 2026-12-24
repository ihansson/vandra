/**
 * Type-level check, run by `tsc` in `pnpm typecheck`: every document type in
 * `expected.d.ts`, which `vandra typegen` wrote for `schema.ts`, has the
 * shape `Doc<Schema, Name>` infers. Symbol keys are left out of the
 * comparison, since the file's `Ref` carries its own phantom symbol.
 */
import type { AnyDoc, Doc, DocInput, LocaleOf, TypeName } from '@vandracms/core'
import type * as Generated from './expected.js'
import type { Schema } from './schema.js'

type Shape<T> = T extends readonly (infer I)[]
  ? Array<Shape<I>>
  : T extends object
    ? { [K in keyof T as K extends string ? K : never]: Shape<T[K]> }
    : T

type Equal<A, B> = (<X>() => X extends A ? 1 : 2) extends <X>() => X extends B ? 1 : 2 ? true : false
type Same<A, B> = Equal<Shape<A>, Shape<B>>
type Assert<T extends true> = T

type EachType = {
  [N in TypeName<Schema>]: Same<Generated.Documents[N], Doc<Schema, N>>
}

export type Checks = [
  Assert<Equal<Generated.TypeName, TypeName<Schema>>>,
  Assert<Equal<Generated.Locale, LocaleOf<Schema>>>,
  Assert<Equal<EachType[TypeName<Schema>], true>>,
  Assert<Same<Generated.AnyDoc, AnyDoc<Schema>>>,
  Assert<Same<Generated.DocInput<'blogPost'>, DocInput<Schema, 'blogPost'>>>,
  Assert<Same<Generated.DocInput<'page'>, DocInput<Schema, 'page'>>>,
  // Spot checks that the comparison is not vacuous.
  Assert<Equal<Same<Generated.Person, Doc<Schema, 'page'>>, false>>,
  Assert<Equal<Generated.BlogPost['status'], 'idea' | 'writing' | 'done'>>,
  Assert<Equal<Generated.RefDoc['_type'], 'ref'>>,
]
