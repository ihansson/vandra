/**
 * The Studio's strings: the locale option, translations and plugin strings
 * in `defineStudio`, and two guards over the source: no words written into
 * the components, and no message that nothing shows.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { createStrings } from '@vandracms/ui'
import { parseSync } from 'vite'
import { describe, expect, it } from 'vitest'
import { collectStrings, defineStudio, defineStudioPlugin, resolveLocale } from '../src/define.js'
import { studioStrings } from '../src/strings/index.js'

const plugin = defineStudioPlugin({
  name: 'seo',
  tools: { audit: { title: 'seo.audit', component: () => null } },
  strings: {
    en: { 'seo.audit': 'SEO audit', 'seo.score': 'Score {score}' },
    sv: { 'seo.audit': 'SEO-granskning' },
  },
})

describe('defineStudio locale and strings', () => {
  it('speaks English unless told otherwise', () => {
    expect(resolveLocale(defineStudio({}))).toBe('en')
    expect(resolveLocale(defineStudio({ locale: 'en-gb' }))).toBe('en-GB')
  })

  it('needs messages for a locale other than English', () => {
    expect(() => defineStudio({ locale: 'sv' })).toThrow(/no messages for the locale "sv"/)
    expect(() => defineStudio({ locale: 'not a locale!' })).toThrow(/is not a locale/)
    expect(() =>
      defineStudio({ locale: 'sv', strings: { sv: { 'document.publish': 'Publicera' } } }),
    ).not.toThrow()
    // A plugin's Swedish is enough to choose Swedish.
    expect(() => defineStudio({ locale: 'sv-FI', plugins: [plugin] })).not.toThrow()
  })

  it('refuses a name no message has, and placeholders the English does not give', () => {
    expect(() => defineStudio({ strings: { sv: { 'document.publsh': 'x' } } })).toThrow(
      /"document.publsh"\] is not a Studio message/,
    )
    expect(() => defineStudio({ plugins: [plugin], strings: { sv: { 'seo.nope': 'x' } } })).toThrow(
      /is not a message of the plugin "seo"/,
    )
    expect(() => defineStudio({ strings: { sv: { 'shell.newDocument': 'Ny {type} {name}' } } })).toThrow(
      /uses \{name\}, which the English does not give/,
    )
    // A name from the schema comes as written as well as lowered.
    expect(() => defineStudio({ strings: { de: { 'shell.newDocument': 'Neu: {type}' } } })).not.toThrow()
    // Leaving one out is fine, as a plural's "one" form often does.
    expect(() =>
      defineStudio({ strings: { sv: { 'list.count': { one: 'Ett dokument', other: '{count} dokument' } } } }),
    ).not.toThrow()
  })

  it('merges the built-in English, plugins and the project, the project winning', () => {
    const all = collectStrings(
      defineStudio({
        plugins: [plugin],
        strings: { en: { 'document.publish': 'Go live' }, sv: { 'seo.score': 'Poäng {score}' } },
      }),
    )
    const en = createStrings('en', all)
    expect(en.t('document.publish')).toBe('Go live')
    expect(en.t('seo.audit')).toBe('SEO audit')
    const sv = createStrings('sv', all)
    expect(sv.t('seo.audit')).toBe('SEO-granskning')
    expect(sv.t('seo.score', { score: 3 })).toBe('Poäng 3')
    expect(sv.t('document.save')).toBe('Save')
  })
})

// ---------------------------------------------------------------------------
// The source
// ---------------------------------------------------------------------------

const ROOTS = [join(import.meta.dirname, '../src'), join(import.meta.dirname, '../../ui/src')]
/** Text for developers, not for people editing: build output, server pages, icon paths. */
const DEVELOPER_FILES = new Set(['build.ts', 'serve.ts', 'boot.tsx', 'icons.tsx', 'styles.ts'])
const ATTRIBUTES = new Set([
  'aria-label',
  'title',
  'placeholder',
  'alt',
  'label',
  'description',
  'help',
  'hint',
])
/** Letters drawn as the underline and strikethrough icons. */
const ALLOWED_TEXT = new Set(['U', 'S'])

type Node = { type: string; start: number; [key: string]: unknown }

function sources(): Array<{ file: string; code: string; program: Node }> {
  const files: Array<{ file: string; code: string; program: Node }> = []
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      if (statSync(path).isDirectory()) walk(path)
      else if (/\.tsx?$/.test(name) && !DEVELOPER_FILES.has(name)) {
        const code = readFileSync(path, 'utf8')
        const { program } = parseSync(path, code, { lang: name.endsWith('x') ? 'tsx' : 'ts' })
        files.push({ file: path, code, program: program as unknown as Node })
      }
    }
  }
  for (const root of ROOTS) walk(root)
  return files
}

/** Every node under `node`, depth first. */
function* nodes(node: unknown): Generator<Node> {
  if (Array.isArray(node)) for (const item of node) yield* nodes(item)
  else if (node && typeof node === 'object') {
    if (typeof (node as Node).type === 'string') yield node as Node
    for (const value of Object.values(node)) if (value && typeof value === 'object') yield* nodes(value)
  }
}

describe('the Studio source', () => {
  const files = sources()

  it('writes no words into the components', () => {
    const found: string[] = []
    for (const { file, code, program } of files) {
      const where = (node: Node) =>
        `${relative(join(import.meta.dirname, '../..'), file)}:${code.slice(0, node.start).split('\n').length}`
      for (const node of nodes(program)) {
        if (node.type === 'JSXText') {
          const text = String(node.value).trim()
          if (/[A-Za-z]/.test(text) && !ALLOWED_TEXT.has(text)) found.push(`${where(node)} ${text}`)
        }
        if (node.type === 'JSXAttribute') {
          const name = (node.name as { name?: string }).name ?? ''
          let value = node.value as Node | null
          if (value?.type === 'JSXExpressionContainer') value = value.expression as Node
          if (!ATTRIBUTES.has(name) || !value) continue
          const words =
            value.type === 'Literal'
              ? String(value.value)
              : value.type === 'TemplateLiteral'
                ? (value.quasis as Array<{ value: { raw: string } }>)
                    .map((quasi) => quasi.value.raw)
                    .join(' ')
                : ''
          if (/[A-Za-z]{2}/.test(words)) found.push(`${where(node)} ${name}=${words}`)
        }
      }
    }
    expect(found).toEqual([])
  })

  it('shows every built-in message somewhere', () => {
    const literals = new Set<string>()
    const prefixes: string[] = []
    for (const { file, program } of files) {
      if (file.endsWith(join('strings', 'en.ts')) || file.endsWith('strings.tsx')) continue
      for (const node of nodes(program)) {
        if (node.type === 'Literal' && typeof node.value === 'string') literals.add(node.value)
        if (node.type === 'TemplateLiteral') {
          const quasis = node.quasis as Array<{ value: { cooked: string } }>
          const head = quasis[0]?.value.cooked ?? ''
          if (quasis.length === 1) literals.add(head)
          else if (head.includes('.')) prefixes.push(head)
        }
      }
    }
    const unused = Object.keys(studioStrings).filter(
      (key) => !literals.has(key) && !prefixes.some((prefix) => key.startsWith(prefix)),
    )
    expect(unused).toEqual([])
  })
})
