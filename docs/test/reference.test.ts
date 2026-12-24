import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { propertyRows, referenceGroups, typeOf } from '../src/lib/reference'

const packages = new URL('../../packages/', import.meta.url)
const docs = new URL('../content/doc/', import.meta.url)

/** First-party packages whose source defines an operation. */
function packagesWithOperations(): string[] {
  return readdirSync(packages)
    .filter((name) => {
      try {
        return readdirSync(new URL(`${name}/src/`, packages), { recursive: true, encoding: 'utf8' }).some(
          (file) =>
            file.endsWith('.ts') &&
            readFileSync(new URL(`${name}/src/${file}`, packages), 'utf8').includes('defineOperation('),
        )
      } catch {
        return false
      }
    })
    .map((name) => `@vandracms/${name}`)
    .sort()
}

describe('operation reference', () => {
  const groups = referenceGroups()

  it('covers every first-party package that defines operations', () => {
    expect(groups.map((group) => group.package).sort()).toEqual(packagesWithOperations())
  })

  it('lists each operation once, in the group of its package', () => {
    const names = groups.flatMap((group) => group.operations.map((operation) => operation.name))
    expect(new Set(names).size).toBe(names.length)
    for (const group of groups) {
      expect(group.operations.length, group.slug).toBeGreaterThan(0)
      if (group.slug === 'core') continue
      const prefixes = new Set(group.operations.map((operation) => operation.name.split('.')[0]))
      expect(prefixes.size, group.slug).toBe(1)
    }
  })

  it('includes the operations core registers only for some configs', () => {
    const core = groups.find((group) => group.slug === 'core')!
    const condition = (name: string) =>
      core.operations.find((operation) => operation.name === name)?.condition
    expect(condition('assets.upload')).toMatch(/asset store/)
    expect(condition('assets.requestUpload')).toMatch(/direct uploads/)
    expect(condition('documents.preview')).toMatch(/preview/)
    expect(condition('documents.query')).toBeUndefined()
  })

  it('links each group to a docs page that exists', () => {
    const slugs = new Set(readdirSync(docs).map((name) => name.replace(/\.json$/, '')))
    for (const group of groups) if (group.guide) expect(slugs, group.slug).toContain(group.guide)
  })

  it('flattens input properties into rows', () => {
    const publish = groups[0]!.operations.find((operation) => operation.name === 'documents.publish')!
    const rows = propertyRows(publish.input)
    expect(rows.find((row) => row.path === 'documents')).toMatchObject({ type: 'object[]', required: true })
    expect(rows.find((row) => row.path === 'documents[].id')).toMatchObject({
      type: 'string',
      required: true,
    })
    expect(rows.find((row) => row.path === 'dryRun')).toMatchObject({ type: 'boolean', required: false })
  })

  it('names types briefly', () => {
    expect(typeOf({ enum: ['a', 'b'] })).toBe('"a" | "b"')
    expect(typeOf({ anyOf: [{ type: 'string' }, { type: 'null' }] })).toBe('string | null')
    expect(typeOf({ type: 'array', items: { type: 'integer' } })).toBe('integer[]')
    expect(typeOf({})).toBe('any')
  })
})
