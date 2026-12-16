/**
 * Type-level tests for the presentation and warning modifiers: none of them
 * changes what a field infers. Checked by `tsc`, never run.
 */
import { expectTypeOf } from 'vitest'
import { type Doc, defineSchema, defineType, f, type StandardSchemaV1 } from '../src/index.js'

declare const check: StandardSchemaV1<string>

const page = defineType({
  name: 'page',
  fields: {
    kind: f.enum(['a', 'b']),
    plain: f.string(),
    url: f.string().hidden({ kind: 'a' }).requiredWhen({ kind: 'b' }),
    locked: f.string().readOnly(),
    title: f.string().required().readOnly().warn(check),
  },
})
const schema = defineSchema({ types: [page], studio: { typeGroups: [{ name: 'g', types: ['page'] }] } })
type Page = Doc<typeof schema, 'page'>

expectTypeOf<Page['url']>().toEqualTypeOf<Page['plain']>()
expectTypeOf<Page['locked']>().toEqualTypeOf<Page['plain']>()
expectTypeOf<Page['title']>().toEqualTypeOf<string>()
// @ts-expect-error a condition is an object, not a function
f.string().hidden(() => true)
