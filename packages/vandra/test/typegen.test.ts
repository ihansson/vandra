import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { generateTypes, main, typeIdentifier } from '../src/cli/index.js'
import { captureIo, cleanupAll, fsProject } from './helpers.js'
import { schema } from './typegen/schema.js'

afterEach(cleanupAll)

describe('generateTypes', () => {
  it('writes the file test/typegen/equivalence.ts checks against Doc', async () => {
    // `vitest -u` writes it again. tsc then checks it against the inferred types.
    await expect(generateTypes(schema.toJSON())).toMatchFileSnapshot('./typegen/expected.d.ts')
  })

  it('gives the same text for the same manifest', () => {
    expect(generateTypes(schema.toJSON())).toBe(generateTypes(JSON.parse(JSON.stringify(schema.toJSON()))))
  })

  it('names types in PascalCase and avoids its own names', () => {
    expect(typeIdentifier('blogPost')).toBe('BlogPost')
    expect(typeIdentifier('vandra.asset')).toBe('VandraAsset')
    expect(typeIdentifier('redirects.rule')).toBe('RedirectsRule')
    const text = generateTypes(schema.toJSON())
    expect(text).toContain("export interface RefDoc extends SystemFields<'ref'>")
    expect(text).toContain("'pt-BR'?: string")
    expect(text).not.toMatch(/^import /m)
  })

  it('refuses a manifest of another version', () => {
    expect(() => generateTypes({ ...schema.toJSON(), manifestVersion: 2 } as never)).toThrow(/version 1/)
  })
})

describe('vandra typegen', () => {
  it('writes vandra.types.d.ts, and --check says whether it is current', async () => {
    const project = await fsProject()
    const run = (args: string[]) => {
      const io = captureIo()
      return main(args, { io, cwd: project.dir, importModule: project.importModule }).then((code) => ({
        code,
        io,
      }))
    }
    const file = path.join(project.dir, 'vandra.types.d.ts')

    let { code, io } = await run(['typegen', '--check'])
    expect(code).toBe(1)
    expect(io.text).toContain('does not exist')

    ;({ code, io } = await run(['typegen']))
    expect(code).toBe(0)
    expect(io.text).toContain('Wrote vandra.types.d.ts: 3 document types.')
    expect(await readFile(file, 'utf8')).toContain("export interface Post extends SystemFields<'post'>")

    ;({ code, io } = await run(['typegen', '--check']))
    expect(code).toBe(0)
    expect(io.text).toContain('is up to date')

    await writeFile(file, '// stale\n')
    ;({ code, io } = await run(['typegen', '--check']))
    expect(code).toBe(1)
    expect(io.text).toContain('out of date')

    ;({ code, io } = await run(['typegen', '--out', 'types/cms.d.ts']))
    expect(code).toBe(0)
    expect(await readFile(path.join(project.dir, 'types/cms.d.ts'), 'utf8')).toContain('export type AnyDoc')

    ;({ code, io } = await run(['typegen', '--out', '-']))
    expect(code).toBe(0)
    expect(io.stdout.join('\n')).toContain('export interface Documents')

    ;({ code, io } = await run(['typegen', '--out', '-', '--check']))
    expect(code).toBe(2)
  })
})
