import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/**
 * The guides show whole example files from examples/, which are typechecked
 * and tested. A code block whose first line is `// <folder>/<file>` must be
 * that example file exactly, so a guide cannot drift from code that runs.
 */
const root = new URL('../', import.meta.url)
const read = (path: string) => readFileSync(new URL(path, root), 'utf8')

type Block = { _type: string; code?: string; markDefs?: Array<{ href: string }> }
const docs = readdirSync(new URL('content/doc/', root)).map(
  (name) => JSON.parse(read(`content/doc/${name}`)) as { slug: string; body: Block[] },
)
const examples = new Map(
  readdirSync(new URL('examples/', root), { recursive: true, encoding: 'utf8' })
    .filter((path) => /\.tsx?$/.test(path))
    .map((path) => [path.split('/').pop()!, path]),
)

describe('guides', () => {
  const shown = docs.flatMap((doc) =>
    doc.body
      .filter((block) => block._type === 'code')
      .flatMap((block) => {
        const name = /^\/\/ [\w.-]+\/([\w.-]+\.tsx?)\n/.exec(block.code ?? '')?.[1]
        return name && examples.has(name) ? [{ doc: doc.slug, name, code: block.code! }] : []
      }),
  )

  it('shows each example file as it is', () => {
    expect(shown.length).toBeGreaterThanOrEqual(10)
    for (const { doc, name, code } of shown) {
      const file = read(`examples/${examples.get(name)}`).trimEnd()
      expect(code.slice(code.indexOf('\n') + 1), `${name} in ${doc}`).toBe(file)
    }
  })

  it('links only to pages that exist', () => {
    const slugs = new Set(docs.map((doc) => doc.slug))
    for (const doc of docs)
      for (const block of doc.body)
        for (const def of block.markDefs ?? []) {
          const slug = /^\/docs\/([\w-]+)\/$/.exec(def.href)?.[1]
          if (slug) expect(slugs, `${def.href} in ${doc.slug}`).toContain(slug)
        }
  })

  it('puts every page in the sidebar', () => {
    const settings = JSON.parse(read('content/settings/settings.json')) as {
      sidebar: Array<{ pages: Array<{ _ref: string }> }>
    }
    expect(settings.sidebar.flatMap((group) => group.pages.map((page) => page._ref)).sort()).toEqual(
      docs.map((doc) => doc.slug).sort(),
    )
  })
})
