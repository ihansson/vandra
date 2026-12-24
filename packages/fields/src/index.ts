/**
 * The schema half of `@vandracms/fields` (spec section 08): slug, colour, URL and
 * an SEO group. Each is a named composition of core fields made with
 * `defineFieldType`, so stores, queries, validation and inferred types treat
 * it as the core field it is built from. Only the Studio looks at the type
 * name, to pick the input from `@vandracms/fields/studio`.
 *
 * This entry point has no server code and no React, so a frontend can import
 * the schema without pulling either in.
 */
import { defineFieldType, type Field, type FieldOptions, f } from '@vandracms/core'
import { checkColour, checkSlug, checkUrl, standard } from './checks.js'

export {
  type ColourRules,
  checkColour,
  checkSlug,
  checkUrl,
  normalizeColour,
  type SlugRules,
  slugify,
  type UrlRules,
} from './checks.js'

/** The type names this package gives its fields, as the manifest shows them. */
export const FIELD_TYPES = {
  slug: 'fields.slug',
  colour: 'fields.colour',
  url: 'fields.url',
  seo: 'fields.seo',
  seoText: 'fields.seoText',
} as const

const DEFAULT_SLUG_MAX = 96

export interface SlugOptions extends FieldOptions {
  /**
   * The sibling field the Studio fills the slug from, such as `title`. It is
   * only an editing aid: nothing generates a slug on the server.
   */
  source?: string
  /** Longest slug allowed, in characters. Default 96. */
  maxLength?: number
  /** Allow `/` between parts, for nested paths such as `docs/getting-started`. Default false. */
  segments?: boolean
  /**
   * Allow letters and digits of any script, for sites written in Cyrillic,
   * Greek, Arabic, CJK and the like: `привет-мир`. The Studio then fills the
   * slug from the source as written, without dropping accents. Default false:
   * `a` to `z` and digits only.
   */
  unicode?: boolean
}

/**
 * A URL slug: lowercase letters and digits in parts joined by single hyphens,
 * such as `hello-world`. Chain `.required().unique()` as on any string.
 */
export function slug(options: SlugOptions = {}): Field<'string', string> {
  const { source, maxLength = DEFAULT_SLUG_MAX, segments = false, unicode = false, studio, ...rest } = options
  const rules = { maxLength, segments, unicode }
  const hints: Record<string, unknown> = { ...studio, maxLength, segments, ...(unicode ? { unicode } : {}) }
  const letters = unicode ? 'lowercase letters and digits of any script' : 'lowercase letters, digits'
  if (source !== undefined) hints.source = source
  return defineFieldType(
    FIELD_TYPES.slug,
    f
      .string({
        description: segments
          ? `The address path: ${letters} and hyphens, with / between parts, such as docs/getting-started.`
          : `The last part of the address: ${letters} and hyphens, such as hello-world.`,
        ...rest,
        studio: hints,
      })
      .validate(standard((value) => checkSlug(value, rules))),
  )
}

export interface ColourOptions extends FieldOptions {
  /** Allow a transparency, stored as `#rrggbbaa`. Default false. */
  alpha?: boolean
  /** Colours offered as swatches in the Studio, such as the brand palette. Any value is still allowed. */
  presets?: readonly string[]
}

/**
 * A colour, stored as a lowercase hex string: `#rrggbb`, or `#rrggbbaa` when
 * `alpha` is on.
 */
export function colour(options: ColourOptions = {}): Field<'string', string> {
  const { alpha = false, presets, studio, ...rest } = options
  const hints: Record<string, unknown> = { ...studio, alpha }
  if (presets) {
    for (const preset of presets) {
      const problem = checkColour(preset, { alpha })
      if (problem) throw new TypeError(`colour(): the preset "${preset}" is not allowed. ${problem}`)
    }
    hints.presets = [...presets]
  }
  return defineFieldType(
    FIELD_TYPES.colour,
    f
      .string({
        description: alpha
          ? 'A colour as lowercase hex, #rrggbb or #rrggbbaa with transparency, such as #1f5fd0.'
          : 'A colour as lowercase hex, #rrggbb, such as #1f5fd0.',
        ...rest,
        studio: hints,
      })
      .validate(standard((value) => checkColour(value, { alpha }))),
  )
}

export interface UrlOptions extends FieldOptions {
  /** Schemes allowed in a full address, without the colon. Default `['https', 'http']`. */
  schemes?: readonly string[]
  /** Also allow a path on the same site, starting with `/`, `?` or `#`. Default false. */
  relative?: boolean
}

/** A web address. Full addresses are checked by scheme; `relative` also allows `/pricing`. */
export function url(options: UrlOptions = {}): Field<'string', string> {
  const { schemes = ['https', 'http'], relative = false, studio, ...rest } = options
  const rules = { schemes: schemes.map((scheme) => scheme.toLowerCase()), relative }
  const web = rules.schemes.every((scheme) => scheme === 'https' || scheme === 'http')
  const full = web
    ? 'A full address, such as https://example.com'
    : `A full address starting with ${rules.schemes.map((scheme) => `${scheme}:`).join(' or ')}`
  return defineFieldType(
    FIELD_TYPES.url,
    f
      .string({
        description: relative ? `${full}, or a path on this site such as /pricing.` : `${full}.`,
        ...rest,
        studio: { ...studio, schemes: rules.schemes, relative },
      })
      .validate(standard((value) => checkUrl(value, rules))),
  )
}

export interface SeoOptions extends FieldOptions {
  /** Characters a search result usually shows of the title. A guide in the Studio, not a limit. Default 60. */
  titleLength?: number
  /** The same for the description. Default 160. */
  descriptionLength?: number
}

/** The fields of an SEO group. Every one is optional. */
export type SeoFields = {
  title: Field<'string', string>
  description: Field<'string', string>
  image: Field<'asset', {}>
  canonical: Field<'string', string>
  noIndex: Field<'boolean', boolean>
}

/**
 * An SEO group: a title and description for search results and link
 * previews, a share image, a canonical address and a switch to keep the page
 * out of search engines. Add it as a field, for example `seo: seo()`.
 */
export function seo(options: SeoOptions = {}): Field<'object', SeoFields> {
  const { titleLength = 60, descriptionLength = 160, studio, ...rest } = options
  const seoText = (description: string, length: number, multiline: boolean) =>
    defineFieldType(FIELD_TYPES.seoText, f.string({ description, studio: { length, multiline } }))
  const fields: SeoFields = {
    title: seoText(
      `The title in search results and link previews. Leave empty to use the page title. About ${titleLength} characters show.`,
      titleLength,
      false,
    ),
    description: seoText(
      `One or two sentences for search results and link previews. About ${descriptionLength} characters show.`,
      descriptionLength,
      true,
    ),
    image: f.asset({ accept: 'image/*', description: 'The image shown when the page is shared.' }),
    canonical: url({
      description: 'The address search engines should treat as the original, if not this page.',
    }),
    noIndex: f.boolean({ description: 'Ask search engines not to list this page.' }),
  }
  return defineFieldType(
    FIELD_TYPES.seo,
    f.object(fields, {
      description: 'How the page appears in search results and when it is shared.',
      ...rest,
      studio: { title: 'SEO', ...studio },
    }),
  )
}
