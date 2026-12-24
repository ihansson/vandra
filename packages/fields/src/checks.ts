/**
 * The rules behind each field type, as plain functions. Validation on the
 * server and the hints in the Studio both call these, so the two never
 * disagree. Each check returns a message, or `undefined` when the value is
 * fine. An absent value is left to `required()`.
 */
import type { StandardSchemaV1 } from '@vandracms/core'

/** Wrap a check as a Standard Schema validator, which is what core's `.validate()` takes. */
export function standard(check: (value: string) => string | undefined): StandardSchemaV1<string> {
  return {
    '~standard': {
      version: 1,
      vendor: 'vandra-fields',
      validate(value) {
        if (value === undefined || value === null) return { value: value as unknown as string }
        if (typeof value !== 'string') return { issues: [{ message: 'Must be text.' }] }
        const message = check(value)
        return message ? { issues: [{ message }] } : { value }
      },
    },
  }
}

// ---------------------------------------------------------------------------
// Slug
// ---------------------------------------------------------------------------

export interface SlugRules {
  /** Longest slug allowed, counted in characters (code points). */
  maxLength?: number
  segments?: boolean
  /** Allow letters and digits of any script, such as `привет-мир` or `你好`. Default false: `a` to `z` and digits only. */
  unicode?: boolean
}

const SLUG_PART = '[a-z0-9]+(?:-[a-z0-9]+)*'
const SLUG = new RegExp(`^${SLUG_PART}$`)
const SLUG_PATH = new RegExp(`^${SLUG_PART}(?:/${SLUG_PART})*$`)
// A word starts with a letter or digit. Marks may follow, which Devanagari, Thai and other scripts need.
const UNICODE_WORD = '[\\p{L}\\p{N}][\\p{L}\\p{N}\\p{M}]*'
const UNICODE_PART = `${UNICODE_WORD}(?:-${UNICODE_WORD})*`
const UNICODE_SLUG = new RegExp(`^${UNICODE_PART}$`, 'u')
const UNICODE_SLUG_PATH = new RegExp(`^${UNICODE_PART}(?:/${UNICODE_PART})*$`, 'u')

/** Characters as a person counts them, so a letter outside the Basic Multilingual Plane is one. */
const count = (value: string) => [...value].length

export function checkSlug(value: string, rules: SlugRules = {}): string | undefined {
  const { maxLength, segments = false, unicode = false } = rules
  if (value === '') return 'Must not be empty.'
  if (unicode) {
    // One stored form for each slug: lowercase and composed (NFC), so two that look alike compare equal.
    if (
      !(segments ? UNICODE_SLUG_PATH : UNICODE_SLUG).test(value) ||
      value !== value.toLowerCase() ||
      value !== value.normalize('NFC')
    )
      return segments
        ? 'Use lowercase letters and digits of any script and single hyphens, with / between parts, such as docs/getting-started.'
        : 'Use lowercase letters and digits of any script and single hyphens, such as hello-world.'
  } else if (!(segments ? SLUG_PATH : SLUG).test(value))
    return segments
      ? 'Use lowercase letters, digits and single hyphens, with / between parts, such as docs/getting-started.'
      : 'Use lowercase letters, digits and single hyphens, such as hello-world.'
  if (maxLength !== undefined && count(value) > maxLength) return `Must be at most ${maxLength} characters.`
  return undefined
}

/** Letters that Unicode normalisation does not split into a base letter and an accent. */
const LETTERS: Record<string, string> = {
  ß: 'ss',
  æ: 'ae',
  ø: 'o',
  œ: 'oe',
  đ: 'd',
  ð: 'd',
  þ: 'th',
  ł: 'l',
  ı: 'i',
  '&': ' and ',
}

/**
 * Turn any text into a slug: `"Über uns & Team!"` becomes `uber-uns-and-team`.
 * Accents are dropped, anything that is not a letter or digit becomes a
 * hyphen, and a long result is cut at a hyphen where it can be. With
 * `segments`, `/` is kept between parts. The result can be empty, for text
 * with no Latin letters or digits in it.
 *
 * With `unicode`, letters and digits of every script are kept as written,
 * accents included, in lowercase and composed form: `"Привет, мир!"` becomes
 * `привет-мир` and `"Über uns"` becomes `über-uns`. Nothing is transliterated.
 */
export function slugify(text: string, rules: SlugRules = {}): string {
  const { maxLength, segments = false, unicode = false } = rules
  const part = unicode
    ? (piece: string) =>
        piece
          .normalize('NFKC')
          .toLowerCase()
          .normalize('NFC')
          .replace(/[^\p{L}\p{N}\p{M}]+/gu, '-')
          // A mark with no letter before it has nothing to sit on.
          .replace(/(^|-)\p{M}+/gu, '$1')
          .replace(/-{2,}/g, '-')
          .replace(/^-+|-+$/g, '')
    : (piece: string) =>
        piece
          .toLowerCase()
          .replace(/[ßæøœđðþłı&]/g, (letter) => LETTERS[letter] ?? letter)
          .normalize('NFKD')
          .replace(/\p{M}+/gu, '')
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '')
  let out = segments
    ? text
        .split('/')
        .map(part)
        .filter((piece) => piece !== '')
        .join('/')
    : part(text)
  if (maxLength !== undefined && count(out) > maxLength) {
    out = [...out].slice(0, maxLength).join('')
    const cut = Math.max(out.lastIndexOf('-'), out.lastIndexOf('/'))
    // Cut at a word boundary unless that throws away more than half.
    if (cut > maxLength / 2) out = out.slice(0, cut)
    out = out.replace(/[-/]+$/, '')
    // The cut may have left a base letter without the mark that followed it, which is still a slug.
  }
  return out
}

// ---------------------------------------------------------------------------
// Colour
// ---------------------------------------------------------------------------

export interface ColourRules {
  alpha?: boolean
}

export function checkColour(value: string, rules: ColourRules = {}): string | undefined {
  const pattern = rules.alpha ? /^#[0-9a-f]{6}([0-9a-f]{2})?$/ : /^#[0-9a-f]{6}$/
  if (pattern.test(value)) return undefined
  if (/^#[0-9a-fA-F]+$/.test(value) && pattern.test(value.toLowerCase())) return 'Use lowercase hex digits.'
  return rules.alpha
    ? 'Use a hex colour, #rrggbb or #rrggbbaa, such as #1f5fd0.'
    : 'Use a hex colour, #rrggbb, such as #1f5fd0.'
}

/**
 * Read what someone typed as a colour and give it in stored form: `F00`,
 * `#f00` and `#FF0000` all become `#ff0000`. Returns `undefined` for
 * anything else. A transparency (`#rgba`, `#rrggbbaa`) is kept only with
 * `alpha`, and a fully opaque one is dropped.
 */
export function normalizeColour(input: string, rules: ColourRules = {}): string | undefined {
  let hex = input.trim().toLowerCase()
  if (hex.startsWith('#')) hex = hex.slice(1)
  if (!/^[0-9a-f]+$/.test(hex)) return undefined
  if (hex.length === 3 || hex.length === 4) hex = [...hex].map((digit) => digit + digit).join('')
  if (hex.length === 8) {
    if (hex.endsWith('ff')) hex = hex.slice(0, 6)
    else if (!rules.alpha) return undefined
  }
  return hex.length === 6 || hex.length === 8 ? `#${hex}` : undefined
}

// ---------------------------------------------------------------------------
// URL
// ---------------------------------------------------------------------------

export interface UrlRules {
  /** Lowercase, without the colon. Default `['https', 'http']`. */
  schemes?: readonly string[]
  relative?: boolean
}

export function checkUrl(value: string, rules: UrlRules = {}): string | undefined {
  const { schemes = ['https', 'http'], relative = false } = rules
  const full = relative
    ? 'Use a full address, such as https://example.com, or a path such as /pricing.'
    : 'Use a full address, such as https://example.com.'
  if (value.trim() !== value || /\s/.test(value)) {
    // "see our site" is not an address with a stray space, so say what an address is.
    const start = value.trim()
    return /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(start) || /^[/?#]/.test(start) ? 'Must not contain spaces.' : full
  }
  if (value === '') return 'Must not be empty.'
  if (/^[/?#]/.test(value)) {
    if (!relative) return 'Use a full address, such as https://example.com.'
    if (value.startsWith('//')) return 'Start a path with a single /.'
    return undefined
  }
  const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(value)?.[1]?.toLowerCase()
  if (!scheme || !URL.canParse(value)) return full
  if (!schemes.includes(scheme)) return `Addresses starting ${scheme}: are not allowed here.`
  if ((scheme === 'http' || scheme === 'https') && !/^https?:\/\/[^/?#]/i.test(value))
    return 'The address needs a host, such as https://example.com.'
  return undefined
}
