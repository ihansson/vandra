/**
 * Comment text: plain text with mentions, never HTML. A mention is written
 * `<@actor id>` in the stored text, such as `<@github:1234>`, and shown as
 * the person's name. Shared by the server half and the Studio half, so
 * nothing here touches a store or the DOM.
 */
import type { Path } from '@vandracms/core'

/** The most characters a message holds. */
export const MAX_TEXT = 5000
/** The most people one message mentions. */
export const MAX_MENTIONS = 20
/** The most levels a field path has. */
export const MAX_PATH = 24

/** An actor id as a mention may carry it: no spaces and no angle brackets. */
const ACTOR = '[^\\s<>]{1,200}'
/** Matches every mention in a text. */
export const MENTION = new RegExp(`<@(${ACTOR})>`, 'g')

/** The actor ids a text mentions, each once, in the order they first appear. */
export function mentionsOf(text: string): string[] {
  const found: string[] = []
  for (const match of text.matchAll(MENTION)) if (!found.includes(match[1]!)) found.push(match[1]!)
  return found
}

/** How a mention of this actor is written in the text. */
export function mention(actor: string): string {
  return `<@${actor}>`
}

/** A piece of a message, for showing it: plain words, a mention, or a link. */
export type TextPart =
  { kind: 'text'; text: string } | { kind: 'mention'; actor: string } | { kind: 'link'; href: string }

/** Links are only ever these, written out in full. Anything else stays text. */
const LINK = /\bhttps?:\/\/[^\s<>"']+/gi
/** Characters a link rarely ends with, which belong to the sentence around it. */
const TRAILING = /[.,;:!?)\]}'"]+$/

/**
 * A message split into what it shows: words, mentions and links. A link is
 * only an `http:` or `https:` address written out, and `allowLink` has the
 * last say (the Studio passes core's `linkHref()` check).
 */
export function parseText(text: string, allowLink: (href: string) => boolean = () => true): TextPart[] {
  const parts: TextPart[] = []
  const push = (part: TextPart) => {
    const last = parts.at(-1)
    if (part.kind === 'text' && last?.kind === 'text') last.text += part.text
    else if (part.kind !== 'text' || part.text) parts.push(part)
  }
  const words = (chunk: string) => {
    let at = 0
    for (const match of chunk.matchAll(LINK)) {
      const href = match[0].replace(TRAILING, '')
      push({ kind: 'text', text: chunk.slice(at, match.index) })
      if (allowLink(href)) push({ kind: 'link', href })
      else push({ kind: 'text', text: href })
      at = match.index + href.length
    }
    push({ kind: 'text', text: chunk.slice(at) })
  }
  let at = 0
  for (const match of text.matchAll(MENTION)) {
    words(text.slice(at, match.index))
    push({ kind: 'mention', actor: match[1]! })
    at = match.index + match[0].length
  }
  words(text.slice(at))
  return parts
}

/**
 * The text as it is kept: line ends made `\n`, control characters other
 * than tabs and line ends taken out, and spaces trimmed from both ends.
 * Undefined when nothing is left.
 */
export function cleanText(text: string): string | undefined {
  const clean = text
    .replace(/\r\n?/g, '\n')
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is removed
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f\u2028\u2029]/g, '')
    .trim()
  return clean ? clean : undefined
}

/** Whether a value is a field path: names, and `{ _key }` for an item of a list. */
export function isPath(value: unknown): value is Path {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= MAX_PATH &&
    value.every(
      (segment) =>
        (typeof segment === 'string' && segment.length > 0 && segment.length <= 100) ||
        (typeof segment === 'object' &&
          segment !== null &&
          Object.keys(segment).length === 1 &&
          typeof (segment as { _key?: unknown })._key === 'string' &&
          (segment as { _key: string })._key.length > 0 &&
          (segment as { _key: string })._key.length <= 100),
    )
  )
}

/** A path as one string, to compare and to key by. The same path gives the same string. */
export function pathKey(path: Path | undefined): string {
  if (!path) return ''
  return path.map((segment) => (typeof segment === 'string' ? `.${segment}` : `[${segment._key}]`)).join('')
}
