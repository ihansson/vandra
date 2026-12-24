/**
 * The Studio half of `@vandracms/fields` (spec section 08). Register it in the
 * Studio config:
 *
 * ```ts
 * import { fieldsStudio } from '@vandracms/fields/studio'
 * export default defineStudio({ plugins: [fieldsStudio()] })
 * ```
 *
 * It depends on React and on core's plugin contract, never on
 * `@vandracms/studio`, which nothing may depend on (spec section 11).
 */
import { defineStudioPlugin, type StudioPlugin } from '@vandracms/core'
import type { ComponentType } from 'react'
import { FIELD_TYPES } from '../index.js'
import { ColourInput, SeoTextInput, SlugInput, UrlInput } from './inputs.js'
import { FIELDS_ENGLISH } from './shell.js'

export { ColourInput, SeoTextInput, SlugInput, UrlInput } from './inputs.js'
export { FIELDS_ENGLISH, type FieldInputProps, type FieldsStringKey } from './shell.js'

/** The Studio plugin with an input for every field type in this package. */
export function fieldsStudio(): StudioPlugin<ComponentType<any>> {
  return defineStudioPlugin<ComponentType<any>>({
    name: 'fields',
    inputs: {
      [FIELD_TYPES.slug]: SlugInput,
      [FIELD_TYPES.colour]: ColourInput,
      [FIELD_TYPES.url]: UrlInput,
      [FIELD_TYPES.seoText]: SeoTextInput,
    },
    strings: { en: FIELDS_ENGLISH },
  })
}
