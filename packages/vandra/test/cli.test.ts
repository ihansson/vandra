import { readdir, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import path from 'node:path'
import { type Actor, type AnyConfig, createHost, defineConfig, definePlugin } from '@vandracms/core'
import { fsStore } from '@vandracms/store-fs'
import { memoryStore } from '@vandracms/store-memory'
import { afterEach, describe, expect, it } from 'vitest'
import {
  type CheckReport,
  MANIFEST_FILE,
  main,
  runCheck,
  runExport,
  runImport,
  type StudioBuildModule,
  type StudioModule,
} from '../src/cli/index.js'
import { actorSlug, importConfigModule, loadProject, localActor } from '../src/cli/project.js'
import { captureIo, cleanupAll, fsProject, schema, tempDir, writeJson } from './helpers.js'

afterEach(cleanupAll)

const ada: Actor = { id: 'local:ada', kind: 'person', name: 'Ada', claims: {} } as Actor

async function seed(config: AnyConfig) {
  const host = createHost(config, { mode: 'local', localActor: ada })
  const call = (name: string, input: unknown) => host.core.call(name, input, { actor: ada })
  await call('documents.create', { type: 'person', id: 'ada', document: { name: 'Ada' } })
  await call('documents.create', {
    type: 'post',
    id: 'hello',
    document: { title: 'Hello', author: { _ref: 'ada' } },
  })
  await call('documents.publish', { documents: [{ id: 'ada' }, { id: 'hello' }] })
  // A draft of a published document, and two new drafts, one not publishable.
  await call('documents.patch', { id: 'hello', patch: [{ set: { path: ['title'], value: 'Hello again' } }] })
  await call('documents.create', { type: 'post', id: 'second', document: { title: 'Second' } })
  await call('documents.create', { type: 'post', id: 'untitled', document: {} })
  return { host, call }
}

describe('arguments', () => {
  it('prints help', async () => {
    const io = captureIo()
    expect(await main(['--help'], { io })).toBe(0)
    expect(io.text).toContain('vandra <command>')
  })

  it('refuses unknown commands and options with exit code 2', async () => {
    const io = captureIo()
    expect(await main(['deploy'], { io })).toBe(2)
    expect(io.text).toContain('Unknown command "deploy"')
    expect(await main(['check', '--port', '3'], { io })).toBe(2)
    expect(io.text).toContain('does not take --port')
    expect(await main(['check', '--nope'], { io })).toBe(2)
  })

  it('says where it looked for the config', async () => {
    const dir = await tempDir()
    const io = captureIo()
    expect(await main(['check'], { io, cwd: dir })).toBe(2)
    expect(io.text).toContain(`No vandra.config.ts in ${dir}`)
  })
})

describe('the project', () => {
  it('loads a TypeScript config with extensionless imports through jiti', async () => {
    const dir = await tempDir()
    await writeFile(path.join(dir, 'helper.ts'), 'export const answer: number = 42\n')
    await writeFile(
      path.join(dir, 'vandra.config.ts'),
      "import { answer } from './helper'\ninterface Shape { answer: number }\nconst value: Shape = { answer }\nexport default value\n",
    )
    const module = (await importConfigModule(path.join(dir, 'vandra.config.ts'))) as {
      default: { answer: number }
    }
    expect(module.default.answer).toBe(42)
  })

  it('refuses a config file without a config', async () => {
    const dir = await tempDir()
    await writeFile(path.join(dir, 'vandra.config.ts'), '')
    await expect(loadProject({ cwd: dir, importModule: async () => ({ default: 42 }) })).rejects.toThrow(
      'must export the config as its default export',
    )
  })

  it('names the local actor from git config or VANDRA_USER', async () => {
    expect(actorSlug('Åda  Lovelace!')).toBe('ada-lovelace')
    const actor = await localActor(await tempDir(), { VANDRA_USER: 'Ada Lovelace' })
    expect(actor).toMatchObject({ id: 'local:ada-lovelace', kind: 'person', name: 'Ada Lovelace' })
  })
})

describe('vandra check', () => {
  it('passes a sound project and counts drafts', async () => {
    const project = await fsProject()
    const { host } = await seed(project.config())
    await host.close()
    const io = captureIo()
    expect(await main(['check'], { io, cwd: project.dir, importModule: project.importModule })).toBe(0)
    expect(io.text).toContain('Checked 2 published documents and 3 drafts.')
    expect(io.text).toContain('3 drafts waiting to be published, 1 of them not yet valid enough to publish.')
    expect(io.text).toContain('No errors.')
  })

  it('reports drift, dangling references and id collisions, and exits 1', async () => {
    const project = await fsProject()
    const { host } = await seed(project.config())
    await host.close()
    const content = path.join(project.dir, 'content')
    // Hand edits: a required field removed, a reference to nobody, an id used twice.
    await writeJson(path.join(content, 'post/broken.json'), {
      _id: 'broken',
      _type: 'post',
      author: { _ref: 'nobody' },
    })
    const io = captureIo()
    expect(
      await main(['check', '--json'], { io, cwd: project.dir, importModule: project.importModule }),
    ).toBe(1)
    const report = JSON.parse(io.stdout.join('\n')) as CheckReport
    expect(report.ok).toBe(false)
    expect(report.errors.map((e) => [e.kind, e.id, e.rule])).toEqual(
      expect.arrayContaining([
        ['drift', 'broken', 'required'],
        ['dangling_reference', 'broken', 'reference_missing'],
      ]),
    )

    await writeJson(path.join(content, 'person/hello.json'), { _id: 'hello', _type: 'person', name: 'Clash' })
    const again = await runCheck(project.config())
    expect(again.errors.some((e) => e.kind === 'store' && /hello/.test(e.message))).toBe(true)
    const text = captureIo()
    expect(await main(['check'], { io: text, cwd: project.dir, importModule: project.importModule })).toBe(1)
    expect(text.text).toContain('Errors (')
    expect(text.text).toContain('content/person/hello.json')
  })

  it('names a list item in a path by its key, not as [object Object]', async () => {
    const project = await fsProject()
    const { host } = await seed(project.config())
    await host.close()
    await writeJson(path.join(project.dir, 'content', 'post/listed.json'), {
      _id: 'listed',
      _type: 'post',
      title: 'Listed',
      links: [{ _key: 'k1', _type: 'object' }],
    })
    const io = captureIo()
    expect(await main(['check'], { io, cwd: project.dir, importModule: project.importModule })).toBe(1)
    expect(io.text).toContain('post/listed at links[k1].label')
    expect(io.text).not.toContain('[object Object]')
  })
})

describe('vandra publish', () => {
  it('publishes every valid draft with --all and leaves the rest', async () => {
    const project = await fsProject()
    const { host } = await seed(project.config())
    await host.close()
    const io = captureIo()
    expect(
      await main(['publish', '--all', '--dry-run'], {
        io,
        cwd: project.dir,
        importModule: project.importModule,
      }),
    ).toBe(0)
    expect(io.text).toContain('Would publish 2 documents: hello, second.')
    expect(io.text).toContain('untitled:')

    const run = captureIo()
    expect(
      await main(['publish', '--all'], { io: run, cwd: project.dir, importModule: project.importModule }),
    ).toBe(0)
    expect(run.text).toContain('Published 2 documents: hello, second.')
    expect(run.text).toContain('Left as 1 draft:')
    const published = JSON.parse(await readFile(path.join(project.dir, 'content/post/hello.json'), 'utf8'))
    expect(published.title).toBe('Hello again')
    expect(published._updatedBy).toBeUndefined()
    const [stored] = await project.config().store.get(['hello'])
    expect(stored?._updatedBy).toBe('local:ada-lovelace')
  })

  it('publishes named drafts, and fails with exit 1 when one cannot be published', async () => {
    const project = await fsProject()
    const { host } = await seed(project.config())
    await host.close()
    const io = captureIo()
    expect(
      await main(['publish', 'second'], { io, cwd: project.dir, importModule: project.importModule }),
    ).toBe(0)
    expect(io.text).toContain('Published 1 document: second.')
    const bad = captureIo()
    expect(
      await main(['publish', 'untitled'], { io: bad, cwd: project.dir, importModule: project.importModule }),
    ).toBe(1)
    expect(bad.text).toContain('Nothing was published.')
    expect(await main(['publish'], { io: bad, cwd: project.dir, importModule: project.importModule })).toBe(2)
  })
})

async function snapshot(config: AnyConfig) {
  const host = createHost(config, { mode: 'local', localActor: ada })
  const query = (perspective: 'published' | 'draft') =>
    host.core.call(
      'documents.query',
      { from: ['post', 'person', 'vandra.asset'], orderBy: [{ field: '_id' }], perspective, raw: true },
      { actor: ada },
    ) as Promise<{ items: Array<Record<string, unknown>> }>
  const strip = (rows: Array<Record<string, unknown>>) => rows.map(({ _rev, _baseRev, ...rest }) => rest)
  const result = {
    published: strip((await query('published')).items),
    draft: strip((await query('draft')).items),
  }
  return { host, result }
}

describe('vandra export and import', () => {
  it('round-trips a file store with drafts and assets into another store with identical query results', async () => {
    const source = await fsProject()
    const { host, call } = await seed(source.config())
    const upload = (await call('assets.upload', { filename: 'cover.png', base64: 'iVBORw0KGgo=' })) as {
      asset: { _id: string }
    }
    await call('documents.patch', {
      id: 'second',
      patch: [{ set: { path: ['cover'], value: { _ref: upload.asset._id } } }],
    })
    await host.close()

    const archive = path.join(await tempDir(), 'backup')
    const io = captureIo()
    expect(await main(['export', archive], { io, cwd: source.dir, importModule: source.importModule })).toBe(
      0,
    )
    expect(io.text).toContain('Exported 2 published documents, 4 drafts and 1 asset file')
    const manifest = JSON.parse(await readFile(path.join(archive, MANIFEST_FILE), 'utf8'))
    expect(manifest).toMatchObject({
      format: 'vandra-export',
      version: 1,
      documents: { published: 2, drafts: 4 },
    })
    expect((await readdir(path.join(archive, 'drafts/post'))).sort()).toEqual([
      'hello.json',
      'second.json',
      'untitled.json',
    ])
    expect(await readFile(path.join(archive, 'content/post/hello.json'), 'utf8')).not.toContain('_rev')

    // A second export into the same folder needs --force.
    expect(await main(['export', archive], { io, cwd: source.dir, importModule: source.importModule })).toBe(
      2,
    )
    expect(io.text).toContain('holds an earlier export')

    const target = await fsProject()
    expect(await main(['import', archive], { io, cwd: target.dir, importModule: target.importModule })).toBe(
      0,
    )
    expect(io.text).toContain('Imported 2 published documents, 4 drafts and 1 asset file')

    const before = await snapshot(source.config())
    const after = await snapshot(target.config())
    expect(after.result).toEqual(before.result)
    const asset = (await after.host.core.call(
      'assets.get',
      { id: upload.asset._id, content: 'base64', perspective: 'draft' },
      { actor: ada },
    )) as {
      base64: string
    }
    expect(asset.base64).toBe('iVBORw0KGgo=')

    // A draft started from the exported published copy still publishes without --force.
    await after.host.core.call('documents.publish', { documents: [{ id: 'hello' }] }, { actor: ada })
    await before.host.close()
    await after.host.close()

    // Importing again is refused unless --overwrite.
    const again = captureIo()
    expect(
      await main(['import', archive], { io: again, cwd: target.dir, importModule: target.importModule }),
    ).toBe(2)
    expect(again.text).toContain('Pass --overwrite')
    expect(
      await main(['import', archive, '--overwrite'], {
        io: again,
        cwd: target.dir,
        importModule: target.importModule,
      }),
    ).toBe(0)
  })

  it('makes the files of published assets public again in an asset store that stages uploads', async () => {
    const source = await fsProject()
    const { host, call } = await seed(source.config())
    const shown = (await call('assets.upload', { filename: 'shown.png', base64: 'iVBORw0KGgo=' })) as {
      asset: { _id: string; hash: string }
    }
    const hidden = (await call('assets.upload', { filename: 'hidden.png', base64: 'R0lGODlhAQAB' })) as {
      asset: { _id: string; hash: string }
    }
    await call('documents.patch', {
      id: 'hello',
      patch: [{ set: { path: ['cover'], value: { _ref: shown.asset._id } } }],
    })
    await call('documents.patch', {
      id: 'second',
      patch: [{ set: { path: ['cover'], value: { _ref: hidden.asset._id } } }],
    })
    await call('documents.publish', { documents: [{ id: 'hello' }] })
    await host.close()
    const served = async (dir: string) => readdir(path.join(dir, 'public/media')).catch(() => [] as string[])
    expect(await served(source.dir)).toHaveLength(1)

    const archive = path.join(await tempDir(), 'backup')
    await runExport(source.config(), archive)
    const target = await fsProject()
    const result = await runImport(target.config(), archive)
    expect(result.assets).toBe(2)
    // The published asset's file is served, and the draft-only one stays private.
    expect(await served(target.dir)).toEqual(await served(source.dir))
  })

  it('imports into a store without drafts by leaving the drafts out', async () => {
    const source = await fsProject()
    const { host } = await seed(source.config())
    await host.close()
    const archive = path.join(await tempDir(), 'backup')
    await runExport(source.config(), archive)
    const target = defineConfig({ schema, store: memoryStore({ capabilities: { drafts: false } }) })
    const result = await runImport(target, archive)
    expect(result).toMatchObject({ published: 2, drafts: 0, skippedDrafts: 3 })
    expect(result.warnings[0]).toContain('3 drafts left out')
  })

  it('refuses an archive whose files disagree with their paths', async () => {
    const archive = await tempDir()
    await writeJson(path.join(archive, MANIFEST_FILE), { format: 'vandra-export', version: 1 })
    await writeJson(path.join(archive, 'content/post/a.json'), { _id: 'b', _type: 'post', title: 'x' })
    await expect(runImport(defineConfig({ schema, store: memoryStore() }), archive)).rejects.toThrow(
      'does not match its path',
    )
    await expect(runImport(defineConfig({ schema, store: memoryStore() }), await tempDir())).rejects.toThrow(
      'is not a Vandra export',
    )
  })
})

function stopper() {
  let stop!: () => void
  const until = new Promise<void>((resolve) => {
    stop = resolve
  })
  return { until, stop }
}

async function waitFor(check: () => boolean) {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 10))
  if (!check()) throw new Error('timed out')
}

describe('vandra dev', () => {
  it('serves the API on localhost as the local user, with a welcome page when the Studio is absent', async () => {
    const project = await fsProject()
    const { host } = await seed(project.config())
    await host.close()
    const io = captureIo()
    const { until, stop } = stopper()
    const running = main(['dev', '--port', '0'], {
      io,
      cwd: project.dir,
      importModule: project.importModule,
      loadStudio: async () => null,
      until,
    })
    await waitFor(() => io.stderr.some((line) => line.includes('waiting to be published')))
    const url = /running at (\S+)/.exec(io.stderr.join('\n'))![1]!
    expect(io.text).toContain('Studio   not installed')
    expect(io.text).toContain('as Ada Lovelace')
    expect(io.text).toContain('3 drafts waiting to be published')

    const info = await fetch(`${url}/v1/op/system.info`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
    })
    expect(((await info.json()) as { actor: { id: string } }).actor.id).toBe('local:ada-lovelace')
    const home = await fetch(`${url}/`)
    expect(await home.text()).toContain('Vandra is running')
    const mcp = await fetch(`${url}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } },
      }),
    })
    expect(mcp.status).toBe(200)

    stop()
    expect(await running).toBe(0)
  })

  it('mounts the Studio when it is installed', async () => {
    const project = await fsProject()
    const seen: unknown[] = []
    const studio: StudioModule = {
      createStudioServer(options) {
        seen.push(options)
        return {
          async handle(request) {
            const { pathname } = new URL(request.url)
            return pathname.startsWith('/studio/assets/missing') ? null : new Response(`studio ${pathname}`)
          },
        }
      },
    }
    const io = captureIo()
    const { until, stop } = stopper()
    const running = main(['dev', '--port', '0'], {
      io,
      cwd: project.dir,
      importModule: project.importModule,
      loadStudio: async () => studio,
      until,
    })
    await waitFor(() => io.stderr.some((line) => line.includes('API')))
    const url = /running at (\S+)/.exec(io.stderr.join('\n'))![1]!
    expect(seen).toEqual([{ basePath: '/studio', apiBasePath: '/', projectDir: project.dir }])
    expect(await (await fetch(`${url}/studio/`)).text()).toBe('studio /studio/')
    const home = await fetch(`${url}/`, { redirect: 'manual' })
    expect(home.headers.get('location')).toBe('/studio/')
    // What the Studio passes on goes to the API, which does not know it.
    expect((await fetch(`${url}/studio/assets/missing.js`)).status).toBe(404)
    stop()
    expect(await running).toBe(0)
  })

  it('hands the Studio vandra.studio.ts to build and watch', async () => {
    const project = await fsProject()
    await writeFile(path.join(project.dir, 'vandra.studio.ts'), 'export default {}\n')
    const seen: unknown[] = []
    const studio: StudioModule = {
      createStudioServer(options) {
        seen.push(options)
        return { handle: async () => null }
      },
    }
    const io = captureIo()
    const { until, stop } = stopper()
    const running = main(['dev', '--port', '0'], {
      io,
      cwd: project.dir,
      importModule: project.importModule,
      loadStudio: async () => studio,
      until,
    })
    await waitFor(() => io.stderr.some((line) => line.includes('API')))
    expect(seen).toEqual([
      {
        basePath: '/studio',
        apiBasePath: '/',
        projectDir: project.dir,
        studioConfig: path.join(project.dir, 'vandra.studio.ts'),
        watch: true,
      },
    ])
    stop()
    expect(await running).toBe(0)
  })

  it('takes the next port when the default one is busy, but not an explicit one', async () => {
    const blocker = createServer()
    await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', resolve))
    const busy = (blocker.address() as { port: number }).port
    const project = await fsProject()
    const io = captureIo()
    expect(
      await main(['dev', '--port', String(busy)], {
        io,
        cwd: project.dir,
        importModule: project.importModule,
        loadStudio: async () => null,
      }),
    ).toBe(1)
    expect(io.text).toContain(`Port ${busy} is in use`)
    await new Promise((resolve) => blocker.close(resolve))
  })
})

describe('vandra build', () => {
  function fakeBuild(seen: unknown[], error?: Error): StudioBuildModule {
    return {
      async buildStudio(options) {
        seen.push(options)
        if (!error) {
          const { mkdir } = await import('node:fs/promises')
          await mkdir(options.outDir, { recursive: true })
          await writeFile(
            path.join(options.outDir, 'index.html'),
            '<html><head><title>S</title></head></html>',
          )
        }
        return { first: { ms: 5, ...(error ? { error } : {}) }, close: async () => {} }
      },
    }
  }

  it('builds into dist/studio with the project config, and names the API with --api', async () => {
    const project = await fsProject()
    await writeFile(path.join(project.dir, 'vandra.studio.tsx'), 'export default {}\n')
    const seen: unknown[] = []
    const io = captureIo()
    const code = await main(['build', '--api', 'https://cms.example.com'], {
      io,
      cwd: project.dir,
      importModule: project.importModule,
      loadStudioBuild: async () => fakeBuild(seen),
    })
    expect(code).toBe(0)
    const outDir = path.join(project.dir, 'dist', 'studio')
    expect(seen).toEqual([
      { projectDir: project.dir, studioConfig: path.join(project.dir, 'vandra.studio.tsx'), outDir },
    ])
    expect(await readFile(path.join(outDir, 'index.html'), 'utf8')).toContain(
      '<meta name="vandra-api" content="https://cms.example.com" />',
    )
    expect(io.text).toContain('Building the Studio from vandra.studio.tsx')
  })

  it('copies the prebuilt Studio to --out when there is no vandra.studio.ts', async () => {
    const project = await fsProject()
    const seen: unknown[] = []
    const io = captureIo()
    expect(
      await main(['build', '--out', 'public/admin'], {
        io,
        cwd: project.dir,
        importModule: project.importModule,
        loadStudioBuild: async () => fakeBuild(seen),
      }),
    ).toBe(0)
    expect(seen).toEqual([{ projectDir: project.dir, outDir: path.join(project.dir, 'public', 'admin') }])
    expect(io.text).toContain('It talks to the server on its own origin')
  })

  it('fails with the build error, and when the Studio is not installed', async () => {
    const project = await fsProject()
    const io = captureIo()
    const options = { io, cwd: project.dir, importModule: project.importModule }
    expect(
      await main(['build'], { ...options, loadStudioBuild: async () => fakeBuild([], new Error('Boom.')) }),
    ).toBe(1)
    expect(io.text).toContain('Boom.')
    expect(await main(['build'], { ...options, loadStudioBuild: async () => null })).toBe(1)
    expect(io.text).toContain('The Studio is not installed in this project')
    expect(await main(['build', '--api', 'cms.example.com'], options)).toBe(2)
  })
})

describe('a store that cannot list', () => {
  it('reports the store error once', async () => {
    const store = fsStore({ dir: path.join(await tempDir(), 'content'), watch: false })
    const config = defineConfig({ schema, store })
    await writeFile(path.join(store.contentDir, '..', 'x'), '')
    await writeJson(path.join(store.contentDir, 'post/bad.json'), { _id: 'bad' })
    await writeFile(path.join(store.contentDir, 'post/worse.json'), '{ nope')
    const report = await runCheck(config)
    expect(report.ok).toBe(false)
    expect(report.errors.filter((e) => e.kind === 'store').length).toBeGreaterThanOrEqual(1)
  })
})

describe('export and comments', () => {
  it('leaves comment threads out unless asked, since they are not content', async () => {
    const store = memoryStore()
    const config = defineConfig({ schema, store })
    const now = '2026-12-16T10:00:00.000Z'
    const doc = { _rev: '', _createdAt: now, _updatedAt: now, _updatedBy: 'test' }
    await store.write(
      [
        { op: 'create', perspective: 'published', doc: { ...doc, _id: 'p1', _type: 'post', title: 'Hi' } },
        {
          op: 'create',
          perspective: 'published',
          doc: { ...doc, _id: 'c1', _type: 'comments.thread', document: 'p1', messages: [], resolved: false },
        },
      ],
      { actor: 'test', operation: 'test' },
    )
    const without = path.join(await tempDir(), 'plain')
    expect((await runExport(config, without)).documents.published).toBe(1)
    expect(await readdir(path.join(without, 'content'))).toEqual(['post'])
    const kept = path.join(await tempDir(), 'kept')
    expect((await runExport(config, kept, { comments: true })).documents.published).toBe(2)
    expect((await readdir(path.join(kept, 'content'))).sort()).toEqual(['comments.thread', 'post'])
  })

  it('leaves webhook deliveries out unless asked, so an import elsewhere does not send them again', async () => {
    const store = memoryStore()
    const config = defineConfig({ schema, store })
    const now = '2026-12-16T10:00:00.000Z'
    const doc = { _rev: '', _createdAt: now, _updatedAt: now, _updatedBy: 'test' }
    await store.write(
      [
        { op: 'create', perspective: 'published', doc: { ...doc, _id: 'p1', _type: 'post', title: 'Hi' } },
        {
          op: 'create',
          perspective: 'published',
          doc: { ...doc, _id: 'd1', _type: 'webhooks.delivery', endpoint: 'site', status: 'pending' },
        },
      ],
      { actor: 'test', operation: 'test' },
    )
    const without = path.join(await tempDir(), 'plain')
    expect((await runExport(config, without)).documents.published).toBe(1)
    const kept = path.join(await tempDir(), 'kept')
    expect((await runExport(config, kept, { deliveries: true })).documents.published).toBe(2)
    expect((await readdir(path.join(kept, 'content'))).sort()).toEqual(['post', 'webhooks.delivery'])
  })
})

describe('export --force', () => {
  it('replaces an earlier export and refuses any other folder, so it cannot delete content', async () => {
    const project = await fsProject()
    await seed(project.config())
    const run = (...args: string[]) =>
      main(['export', ...args], { io: captureIo(), cwd: project.dir, importModule: project.importModule })

    const archive = path.join(await tempDir(), 'backup')
    expect(await run(archive)).toBe(0)
    await writeFile(path.join(archive, 'stale.txt'), 'old')
    expect(await run(archive, '--force')).toBe(0)
    expect(await readdir(archive)).not.toContain('stale.txt')

    // The content folder, the project and a folder of other files survive.
    const contentBefore = await readdir(path.join(project.dir, 'content'), { recursive: true })
    const io = captureIo()
    for (const target of [path.join(project.dir, 'content'), project.dir, path.dirname(project.dir)]) {
      expect(
        await main(['export', target, '--force'], {
          io,
          cwd: project.dir,
          importModule: project.importModule,
        }),
      ).toBe(2)
    }
    expect(io.text).toContain('is not a Vandra export')
    expect(io.text).toContain('holds the project')
    expect(await readdir(path.join(project.dir, 'content'), { recursive: true })).toEqual(contentBefore)
    expect(await readdir(project.dir)).toContain('vandra.config.ts')

    // A manifest of another format does not count.
    const other = await tempDir()
    await writeJson(path.join(other, MANIFEST_FILE), { format: 'something-else' })
    expect(await run(other, '--force')).toBe(2)
    expect(await readdir(other)).toEqual([MANIFEST_FILE])
  })
})

describe('check and asset files', () => {
  it('reports a missing file as an error when published, a warning as a draft, and unused files as warnings', async () => {
    const project = await fsProject()
    const config = project.config()
    const { call } = await seed(config)
    const kept = (await call('assets.upload', { filename: 'kept.png', base64: 'iVBORw0KGgo=' })) as {
      asset: { _id: string }
    }
    const lost = (await call('assets.upload', { filename: 'lost.png', base64: 'R0lGODlh' })) as {
      asset: { _id: string; hash: string }
    }
    const draftOnly = (await call('assets.upload', { filename: 'draft.png', base64: 'AAAA' })) as {
      asset: { _id: string; hash: string }
    }
    await call('documents.publish', { documents: [{ id: kept.asset._id }, { id: lost.asset._id }] })

    const media = path.join(project.dir, 'public/media')
    const staging = path.join(project.dir, '.vandra/assets')
    const { rm } = await import('node:fs/promises')
    // Published files are in the served folder, unpublished ones in staging.
    for (const asset of [lost.asset, draftOnly.asset])
      for (const folder of [media, staging])
        for (const file of await readdir(folder).catch(() => []))
          if (file.startsWith(asset.hash.replace('sha256:', ''))) await rm(path.join(folder, file))
    await writeFile(path.join(media, 'stray.png'), 'x')
    await writeFile(path.join(media, '.upload.tmp'), 'x')
    await writeFile(path.join(staging, 'staged-stray.png'), 'x')

    const report = await runCheck(project.config())
    const kinds = (problems: CheckReport['errors']) =>
      problems.filter((p) => p.kind.endsWith('asset_file')).map((p) => [p.kind, p.id ?? p.files?.[0]])
    expect(kinds(report.errors)).toEqual([['missing_asset_file', lost.asset._id]])
    expect(kinds(report.warnings)).toEqual([
      ['missing_asset_file', draftOnly.asset._id],
      ['unused_asset_file', 'staged-stray.png'],
      ['unused_asset_file', 'stray.png'],
    ])
    expect(report.ok).toBe(false)
  })

  it('reports a published asset whose file is still in staging, and --fix makes it public', async () => {
    const project = await fsProject()
    const config = project.config()
    const { call } = await seed(config)
    const up = (await call('assets.upload', { filename: 'stuck.png', base64: 'iVBORw0KGgo=' })) as {
      asset: { _id: string; hash: string }
    }
    await call('documents.publish', { documents: [{ id: up.asset._id }] })
    const media = path.join(project.dir, 'public/media')
    const staging = path.join(project.dir, '.vandra/assets')
    const { rename, mkdir } = await import('node:fs/promises')
    // As after a publish whose file move was lost, for example by a merge that left the file behind.
    const [file] = (await readdir(media)).filter((name) =>
      name.startsWith(up.asset.hash.replace('sha256:', '')),
    )
    await mkdir(staging, { recursive: true })
    await rename(path.join(media, file!), path.join(staging, file!))

    const report = await runCheck(project.config())
    expect(report.errors.map((p) => [p.kind, p.id])).toEqual([['unpublished_asset_file', up.asset._id]])
    expect(report.errors[0]?.message).toMatch(/still kept private.*--fix/)
    expect(await readdir(media)).not.toContain(file)

    const fixed = await runCheck(project.config(), { fix: true })
    expect(fixed.ok).toBe(true)
    expect(fixed.fixed.map((p) => p.kind)).toEqual(['unpublished_asset_file'])
    expect(await readdir(media)).toContain(file)
    expect((await runCheck(project.config())).ok).toBe(true)
  })
})

describe('vandra mcp and schema changes', () => {
  it('loads the config again after a change, and says so while it does not load', async () => {
    const { PassThrough } = await import('node:stream')
    const { defineSchema, defineType, f } = await import('@vandracms/core')
    const { mcp, isSchemaCode } = await import('../src/cli/commands/mcp.js')
    const dir = await tempDir()
    const configFile = path.join(dir, 'vandra.config.ts')
    let next: () => unknown = () => ({ default: defineConfig({ schema, store: memoryStore() }) })
    const project = { dir, configFile, config: defineConfig({ schema, store: memoryStore() }) }
    const host = createHost(project.config, { mode: 'local', localActor: ada })
    const session = await mcp(project, host, {
      actor: ada,
      watch: false,
      importModule: async () => next(),
      stdin: new PassThrough(),
      stdout: new PassThrough(),
    })
    try {
      const types = async () =>
        (
          (await (await session.current()).core.call('schema.get', {}, { actor: ada })) as {
            types: { name: string }[]
          }
        ).types
          .map((type) => type.name)
          .filter((type) => !type.startsWith('vandra.'))
      expect(await types()).not.toContain('page')

      next = () => {
        throw new SyntaxError('Unexpected token')
      }
      session.changed()
      await expect(session.current()).rejects.toMatchObject({ code: 'invalid_schema' })
      // Still refused, until the file changes again.
      await expect(session.current()).rejects.toThrow(/no longer loads.*Unexpected token/)

      const withPage = defineSchema({ types: [defineType({ name: 'page', fields: { title: f.string() } })] })
      next = () => ({ default: defineConfig({ schema: withPage, store: memoryStore() }) })
      session.changed()
      expect(await types()).toContain('page')
    } finally {
      await session.close()
    }

    expect(isSchemaCode('schema.ts')).toBe(true)
    expect(isSchemaCode('src/schema/post.mts')).toBe(true)
    expect(isSchemaCode('content/post/hello.json')).toBe(false)
    expect(isSchemaCode('node_modules/x/index.js')).toBe(false)
  })
})

describe('vandra start', () => {
  const TOKEN = 'start-token'
  const tokenAuth = definePlugin({
    name: 'auth-start-test',
    auth: {
      authenticate(request) {
        return request.headers.get('authorization') === `Bearer ${TOKEN}`
          ? { id: 'test:robot', kind: 'agent', name: 'Robot', claims: {} }
          : null
      },
    },
  })

  async function project(config: () => AnyConfig) {
    const dir = await tempDir()
    await writeFile(path.join(dir, 'vandra.config.ts'), 'export default {}\n')
    return { dir, importModule: async () => ({ default: config() }) }
  }

  it('refuses to start without an auth plugin, and names the fix', async () => {
    const p = await project(() => defineConfig({ schema, store: memoryStore() }))
    const io = captureIo()
    expect(
      await main(['start', '--port', '0', '--host', '127.0.0.1'], {
        io,
        cwd: p.dir,
        importModule: p.importModule,
      }),
    ).toBe(1)
    expect(io.text).toMatch(/needs at least one auth plugin/)
  })

  it('serves the API, OpenAPI and MCP behind the auth plugin, and says whether reading is public', async () => {
    const p = await project(() => defineConfig({ schema, store: memoryStore(), plugins: [tokenAuth] }))
    const io = captureIo({})
    const { until, stop } = stopper()
    const running = main(['start', '--port', '0', '--host', '127.0.0.1'], {
      io,
      cwd: p.dir,
      importModule: p.importModule,
      loadStudio: async () => null,
      until,
    })
    await waitFor(() => io.stderr.some((line) => line.includes('Reading')))
    const url = /running at (\S+)/.exec(io.stderr.join('\n'))![1]!.replace(/,$/, '')
    expect(io.text).toContain('published content is public')
    expect(io.text).toContain('MCP      ')

    const asRobot = await fetch(`${url}/v1/op/system.info`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
    })
    expect(await asRobot.json()).toMatchObject({ mode: 'hosted', actor: { id: 'test:robot' } })
    const anonymous = await fetch(`${url}/v1/op/documents.create`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'person', document: { name: 'X' } }),
    })
    expect(anonymous.status).toBe(401)

    const openapi = (await (await fetch(`${url}/v1/openapi.json`)).json()) as {
      paths: Record<string, unknown>
    }
    expect(openapi.paths['/mcp']).toBeDefined()

    const mcpBody = {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } },
    }
    const mcpHeaders = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }
    const refused = await fetch(`${url}/mcp`, {
      method: 'POST',
      headers: mcpHeaders,
      body: JSON.stringify(mcpBody),
    })
    expect(refused.status).toBe(401)
    const mcp = await fetch(`${url}/mcp`, {
      method: 'POST',
      headers: { ...mcpHeaders, authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify(mcpBody),
    })
    expect(mcp.status).toBe(200)
    expect(await mcp.text()).toContain('serverInfo')

    stop()
    expect(await running).toBe(0)
  })

  it('takes PORT, HOST and VANDRA_PUBLIC_URL from the environment', async () => {
    const p = await project(() =>
      defineConfig({ schema, store: memoryStore(), auth: 'none', publicRead: false }),
    )
    const io = captureIo({ PORT: '0', HOST: '127.0.0.1', VANDRA_PUBLIC_URL: 'https://cms.example.com' })
    const { until, stop } = stopper()
    const running = main(['start'], {
      io,
      cwd: p.dir,
      importModule: p.importModule,
      loadStudio: async () => null,
      until,
    })
    await waitFor(() => io.stderr.some((line) => line.includes('Reading')))
    expect(io.text).toContain('reached at https://cms.example.com')
    expect(io.text).toContain('https://cms.example.com/v1/openapi.json')
    expect(io.text).toContain('every request is anonymous')
    expect(io.text).toContain('private: every read needs a login')
    stop()
    expect(await running).toBe(0)
  })

  it('refuses a bad PORT as a usage mistake', async () => {
    const p = await project(() => defineConfig({ schema, store: memoryStore(), auth: 'none' }))
    const io = captureIo({ PORT: 'eighty' })
    expect(await main(['start'], { io, cwd: p.dir, importModule: p.importModule })).toBe(2)
    expect(io.text).toContain('PORT must be a port number')
  })
})
