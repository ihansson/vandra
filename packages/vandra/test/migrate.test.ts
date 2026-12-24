import { chmod, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { type Actor, createHost, MIGRATION_TYPE, migrationRecordId } from '@vandracms/core'
import { afterEach, describe, expect, it } from 'vitest'
import { diffLines, main, migrationFiles } from '../src/cli/index.js'
import { importConfigModule } from '../src/cli/project.js'
import { captureIo, cleanupAll, type Fixture, fsProject } from './helpers.js'

afterEach(cleanupAll)

const ada: Actor = { id: 'local:ada', kind: 'person', name: 'Ada', claims: {} } as Actor

/**
 * A migration file. It builds what `defineMigration` returns by hand, since a
 * file in a temporary folder cannot import `vandra`; the CLI only checks the
 * `~vandra` marker, so any copy of core is accepted.
 */
function migrationFile(name: string, types: string[], up: string): string {
  return `export default { name: ${JSON.stringify(name)}, types: ${JSON.stringify(types)}, '~vandra': 'migration', up: ${up} }\n`
}

async function project(): Promise<
  Fixture & { run(args: string[]): Promise<{ code: number; io: ReturnType<typeof captureIo> }> }
> {
  const fixture = await fsProject()
  const host = createHost(fixture.config(), { mode: 'local', localActor: ada })
  const call = (name: string, input: unknown) => host.core.call(name, input, { actor: ada })
  await call('documents.create', { type: 'person', id: 'ada', document: { name: 'ada lovelace' } })
  await call('documents.create', { type: 'person', id: 'alan', document: { name: 'alan turing' } })
  await call('documents.publish', { documents: [{ id: 'ada' }, { id: 'alan' }] })
  // A draft started from the published copy.
  await call('documents.patch', { id: 'ada', patch: [{ set: { path: ['name'], value: 'ada king' } }] })
  await host.close()
  await mkdir(path.join(fixture.dir, 'migrations'))
  const importModule = (file: string) =>
    path.basename(file).startsWith('vandra.config') ? fixture.importModule() : importConfigModule(file)
  return {
    ...fixture,
    async run(args) {
      const io = captureIo()
      const code = await main(args, { io, cwd: fixture.dir, importModule })
      return { code, io }
    },
  }
}

const capitalise = `(doc) => ({ ...doc, name: String(doc.name).replace(/\\b[a-z]/g, (c) => c.toUpperCase()) })`

describe('vandra migrate', () => {
  it('says so when there are no migrations', async () => {
    const p = await project()
    const { code, io } = await p.run(['migrate'])
    expect(code).toBe(0)
    expect(io.text).toContain('No migrations to run')
  })

  it('checks a project it cannot write to, and still says an upgrade is waiting', async () => {
    const p = await project()
    await writeFile(
      path.join(p.dir, 'content', 'person', 'grace.json'),
      `${JSON.stringify({ _id: 'grace', _type: 'person', _createdAt: '2026-12-01T00:00:00.000Z', _updatedAt: '2026-12-02T00:00:00.000Z', _updatedBy: 'local:grace', name: 'Grace' }, null, 2)}\n`,
    )
    // Every folder read-only, as a checkout mounted that way is.
    const folders = [p.dir]
    for (const entry of await readdir(p.dir, { recursive: true, withFileTypes: true }))
      if (entry.isDirectory()) folders.push(path.join(entry.parentPath, entry.name))
    for (const folder of folders) await chmod(folder, 0o555)
    try {
      const { code, io } = await p.run(['check'])
      expect(io.text).toContain('No errors.')
      expect(io.text).toContain('1 file written by an older version of Vandra')
      expect(code).toBe(0)
      const status = await p.run(['migrate', '--status'])
      expect(status.code).toBe(0)
      expect(status.io.text).toContain('pending  store upgrade of 1 file')
    } finally {
      for (const folder of folders) await chmod(folder, 0o755)
    }
  })

  it('moves _updatedAt and _updatedBy out of files written before they were kept beside them', async () => {
    const p = await project()
    const file = path.join(p.dir, 'content/person/grace.json')
    await writeFile(
      file,
      `${JSON.stringify({ _id: 'grace', _type: 'person', _createdAt: '2026-12-01T00:00:00.000Z', _updatedAt: '2026-12-02T00:00:00.000Z', _updatedBy: 'local:grace', name: 'Grace' }, null, 2)}\n`,
    )
    // check and --status say an upgrade is waiting, since nothing else would.
    let { code, io } = await p.run(['check'])
    expect(io.text).toContain('1 file written by an older version of Vandra')
    ;({ code, io } = await p.run(['migrate', '--status']))
    expect(io.text).toContain('pending  store upgrade of 1 file')

    ;({ code, io } = await p.run(['migrate', '--dry-run']))
    expect(code).toBe(0)
    expect(io.text).toContain('Would move _updatedAt and _updatedBy out of 1 file')
    expect(io.text).toContain(path.join('content', 'person', 'grace.json'))
    expect(await readFile(file, 'utf8')).toContain('_updatedBy')

    ;({ code, io } = await p.run(['migrate']))
    expect(code).toBe(0)
    expect(io.text).toContain('Moved _updatedAt and _updatedBy out of 1 file')
    expect(await readFile(file, 'utf8')).not.toContain('_updatedBy')
    const [doc] = await p.config().store.get(['grace'])
    expect(doc?._updatedBy).toBe('local:grace')

    ;({ code, io } = await p.run(['migrate']))
    expect(io.text).not.toContain('_updatedAt')
    ;({ code, io } = await p.run(['check']))
    expect(io.text).not.toContain('older version')
  })

  it('previews with --dry-run, applies, records, and skips what has run', async () => {
    const p = await project()
    await writeFile(
      path.join(p.dir, 'migrations/2026-12-20-capitalise.mjs'),
      migrationFile('capitalise', ['person'], capitalise),
    )
    await writeFile(path.join(p.dir, 'migrations/README.md'), 'not a migration\n')

    let { code, io } = await p.run(['migrate', '--status'])
    expect(code).toBe(0)
    expect(io.text).toContain('pending  capitalise')

    ;({ code, io } = await p.run(['migrate', '--dry-run']))
    expect(code).toBe(0)
    expect(io.text).toContain('Would apply capitalise: would change 3 copies of 2 documents.')
    expect(io.text).toContain('person ada (draft)')
    expect(io.text).toContain('- name: "ada king"')
    expect(io.text).toContain('+ name: "Ada King"')
    expect(io.text).toContain('Dry run: nothing was written.')
    expect(io.text).not.toContain('_updatedAt')

    ;({ code, io } = await p.run(['migrate']))
    expect(code).toBe(0)
    expect(io.text).toContain('Applied capitalise: changed 3 copies of 2 documents.')

    const store = p.config().store
    const [published] = await store.get(['ada'], { perspective: 'published' })
    const [draft] = await store.get(['ada'], { perspective: 'draft' })
    expect(published?.name).toBe('Ada Lovelace')
    expect(draft?.name).toBe('Ada King')
    expect(draft?._baseRev).toBe(published?._rev)
    const [record] = await store.get([migrationRecordId('capitalise')], { perspective: 'published' })
    expect(record?._type).toBe(MIGRATION_TYPE)

    ;({ code, io } = await p.run(['migrate']))
    expect(code).toBe(0)
    expect(io.text).toContain('capitalise: already applied')
    expect(io.text).toContain('Nothing to run')

    ;({ code, io } = await p.run(['migrate', '--status', '--json']))
    expect(JSON.parse(io.stdout.join('\n'))[0]).toMatchObject({ name: 'capitalise', record: { changed: 3 } })
  })

  it('writes nothing when a copy would not pass, exits 1 and names it', async () => {
    const p = await project()
    await writeFile(
      path.join(p.dir, 'migrations/01-clear.mjs'),
      migrationFile('clear', ['person'], '(doc) => ({ ...doc, name: undefined })'),
    )
    await writeFile(
      path.join(p.dir, 'migrations/02-later.mjs'),
      migrationFile('later', ['person'], capitalise),
    )
    const { code, io } = await p.run(['migrate'])
    expect(code).toBe(1)
    expect(io.text).toContain('clear cannot run, so nothing was written for it:')
    expect(io.text).toContain('ada (published): The published copy would not pass complete validation.')
    expect(io.text).toContain('later: not tried, because clear cannot run.')
    const [published] = await p.config().store.get(['ada'], { perspective: 'published' })
    expect(published?.name).toBe('ada lovelace')

    const json = await p.run(['migrate', '--json'])
    expect(json.code).toBe(1)
    expect(JSON.parse(json.io.stdout.join('\n'))).toMatchObject({ ok: false })
  })

  it('refuses a file that does not export a migration, and unknown options', async () => {
    const p = await project()
    await writeFile(path.join(p.dir, 'migrations/01-bad.mjs'), 'export default { name: "bad" }\n')
    let { code, io } = await p.run(['migrate'])
    expect(code).toBe(2)
    expect(io.text).toContain('01-bad.mjs must export a migration as its default export')
    ;({ code, io } = await p.run(['migrate', '--force']))
    expect(code).toBe(2)
    ;({ code, io } = await p.run(['migrate', '--status', '--dry-run']))
    expect(code).toBe(2)
  })
})

describe('migrationFiles', () => {
  it('lists scripts in file order and skips the rest', async () => {
    const p = await fsProject()
    const dir = path.join(p.dir, 'migrations')
    await mkdir(dir)
    for (const name of ['b.ts', 'a.mjs', 'types.d.ts', '_helper.ts', 'a.test.ts', 'notes.md', '10-x.js'])
      await writeFile(path.join(dir, name), '')
    expect((await migrationFiles(dir)).map((file) => path.basename(file))).toEqual([
      '10-x.js',
      'a.mjs',
      'b.ts',
    ])
    expect(await migrationFiles(path.join(p.dir, 'none'))).toEqual([])
  })
})

describe('diffLines', () => {
  it('lists changed paths and leaves out system fields', () => {
    expect(
      diffLines(
        { _id: 'a', _updatedAt: '1', name: 'x', seo: { title: 't', keep: 1 }, gone: 1 },
        { _id: 'a', _updatedAt: '2', name: 'y', seo: { title: 'u', keep: 1 }, added: [1] },
      ),
    ).toEqual([
      '- name: "x"',
      '+ name: "y"',
      '- seo.title: "t"',
      '+ seo.title: "u"',
      '- gone: 1',
      '+ added: [1]',
    ])
  })
})
