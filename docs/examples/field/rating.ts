import { defineFieldType, type Field, type FieldOptions, f, type StandardSchemaV1 } from '@vandracms/core'

/** The name the manifest shows and the Studio picks the input by. It starts with the plugin's prefix. */
export const RATING = 'reviews.rating'

export interface RatingOptions extends FieldOptions {
  /** The most stars. Default 5. */
  max?: number
}

/** A whole number. `min` and `max` are core rules, so only this check is custom. */
const wholeNumber: StandardSchemaV1<number> = {
  '~standard': {
    version: 1,
    vendor: 'vandra-plugin-reviews',
    validate(value) {
      if (value === undefined || value === null) return { value: value as unknown as number }
      return Number.isInteger(value)
        ? { value: value as number }
        : { issues: [{ message: 'Use whole stars.' }] }
    },
  },
}

/** A rating from 1 to `max` stars, stored as a number. */
export function rating(options: RatingOptions = {}): Field<'number', number> {
  const { max = 5, studio, ...rest } = options
  return defineFieldType(
    RATING,
    f
      .number({
        description: `From 1 to ${max} stars.`,
        ...rest,
        // Hints are plain data in the manifest, for the input to read.
        studio: { ...studio, stars: max },
      })
      .min(1)
      .max(max)
      .validate(wholeNumber),
  )
}
