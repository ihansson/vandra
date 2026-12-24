import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import {
  type CliIo,
  CreateError,
  commonAncestor,
  createProject,
  detectPackageManager,
  EXAMPLES,
  main,
  packageName,
  STARTERS,
  writeExample,
} from '../src/index.js'

const roots: string[] = []
async function temp(): Promise<string> {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'create-vandra-')))
  roots.push(dir)
  return dir
}
afterAll(async () => {
  for (const dir of roots) await rm(dir, { recursive: true, force: true })
})

async function files(dir: string, prefix = ''): Promise<string[]> {
  const out: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) out.push(...(await files(path.join(dir, entry.name), rel)))
    else out.push(rel)
  }
  return out.sort()
}

describe('createProject', () => {
  it.each(STARTERS)('writes the %s starter with everything the spec lists', async (starter) => {
    const dir = path.join(await temp(), 'My Site')
    const result = await createProject({ dir, starter })
    expect(result.name).toBe('my-site')
    for (const file of [
      'schema.ts',
      'vandra.config.ts',
      'content/page/home.json',
      'content/settings/settings.json',
      '.mcp.json',
      '.gitignore',
      'package.json',
      'README.md',
      'public/media/.gitkeep',
    ])
      expect(result.files).toContain(file)
    expect(result.files.some((file) => file.startsWith('_') || file.includes('/_'))).toBe(false)

    const ignore = await readFile(path.join(dir, '.gitignore'), 'utf8')
    expect(ignore).toMatch(/^\.vandra\/$/m)
    const mcp = JSON.parse(await readFile(path.join(dir, '.mcp.json'), 'utf8'))
    expect(mcp.mcpServers.vandra).toEqual({ command: 'npx', args: ['vandra', 'mcp'] })

    const pkg = JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf8'))
    expect(pkg.scripts.studio).toBe('vandra dev')
    expect(pkg.dependencies.vandra).toMatch(/^\^\d/)
    expect(pkg.devDependencies['@vandracms/studio']).toBe(pkg.dependencies.vandra)
    const readme = await readFile(path.join(dir, 'README.md'), 'utf8')
    expect(readme).not.toMatch(/\{\{/)
    expect(readme).toMatch(/^# my-site$/m)
  })

  it('writes the sample documents as the file store writes them', async () => {
    const dir = await temp()
    await createProject({ dir: path.join(dir, 'site'), starter: 'none' })
    for (const file of ['content/page/home.json', 'content/settings/settings.json']) {
      const text = await readFile(path.join(dir, 'site', file), 'utf8')
      const sorted = (value: unknown): unknown =>
        Array.isArray(value)
          ? value.map(sorted)
          : value && typeof value === 'object'
            ? Object.fromEntries(
                Object.keys(value)
                  .sort()
                  .map((key) => [key, sorted((value as Record<string, unknown>)[key])]),
              )
            : value
      expect(text).toBe(`${JSON.stringify(sorted(JSON.parse(text)), null, 2)}\n`)
    }
  })

  it('refuses a folder that is not empty and leaves it alone', async () => {
    const dir = await temp()
    await writeFile(path.join(dir, 'notes.txt'), 'mine')
    await expect(createProject({ dir, starter: 'next' })).rejects.toBeInstanceOf(CreateError)
    expect(await readdir(dir)).toEqual(['notes.txt'])
  })

  it('accepts a folder holding only .git, and keeps it', async () => {
    const dir = await temp()
    await mkdir(path.join(dir, '.git'))
    await createProject({ dir, starter: 'astro' })
    expect(await readdir(dir)).toContain('.git')
    expect(await readdir(dir)).toContain('astro.config.mjs')
  })

  it('uses the given version spec for Vandra packages only', async () => {
    const dir = path.join(await temp(), 'site')
    await createProject({ dir, starter: 'next', vandraSpec: (name) => `link:/x/${name}` })
    const pkg = JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf8'))
    expect(pkg.dependencies['@vandracms/client']).toBe('link:/x/@vandracms/client')
    expect(pkg.dependencies.next).toMatch(/^\^/)
  })

  it('gives a linked Next.js project a Turbopack root that holds the checkout', async () => {
    const base = await temp()
    const dir = path.join(base, 'sites', 'site')
    const checkout = path.join(base, 'code', 'vandra')
    await createProject({ dir, starter: 'next', linkedCheckout: checkout })
    const config = await readFile(path.join(dir, 'next.config.ts'), 'utf8')
    expect(config).toContain(`turbopack: { root: '${base}' },`)
    await createProject({ dir: path.join(base, 'plain'), starter: 'next' })
    expect(await readFile(path.join(base, 'plain', 'next.config.ts'), 'utf8')).not.toContain('turbopack')
  })

  it('finds the folder two paths share', () => {
    expect(commonAncestor('/a/b/c', '/a/b/d/e')).toBe('/a/b'.split('/').join(path.sep))
    expect(commonAncestor('/a/b', '/a/b/c')).toBe('/a/b'.split('/').join(path.sep))
    expect(commonAncestor('/a', '/b')).toBe(path.sep)
  })
})

describe('the CLI', () => {
  function io(cwd: string, answers: string[] = [], env: Record<string, string> = {}) {
    const out: string[] = []
    const err: string[] = []
    const installs: string[] = []
    const value: CliIo & { out: (t: string) => void } = {
      out: (text) => out.push(text),
      err: (text) => err.push(text),
      env,
      cwd,
      install: async (pm, dir) => {
        installs.push(`${pm} ${dir}`)
        return true
      },
    }
    if (answers.length) value.ask = async () => answers.shift() ?? ''
    return { io: value, out, err, installs }
  }

  it('asks for a name and a starter, installs, and prints two commands', async () => {
    const cwd = await temp()
    const t = io(cwd, ['blog', '2'], { npm_config_user_agent: 'pnpm/12.0.0 node/v24' })
    expect(await main([], t.io)).toBe(0)
    expect(await readdir(path.join(cwd, 'blog'))).toContain('astro.config.mjs')
    expect(t.installs).toEqual([`pnpm ${path.join(cwd, 'blog')}`])
    const text = t.out.join('\n')
    expect(text).toContain('cd blog')
    expect(text).toContain('pnpm studio')
    expect(text).toContain('pnpm dev')
    expect(text).not.toContain('pnpm install')
  })

  it('takes everything from flags, and skips the install with --no-install', async () => {
    const cwd = await temp()
    const t = io(cwd)
    expect(await main(['site', '--starter', 'none', '--no-install'], t.io)).toBe(0)
    expect(t.installs).toEqual([])
    const text = t.out.join('\n')
    expect(text).toContain('npm install')
    expect(text).toContain('npm run studio')
    expect(text).not.toContain('npm run dev')
  })

  it('links a local checkout with the protocol of the package manager', async () => {
    const cwd = await temp()
    expect(await main(['a', '--starter', 'none', '--no-install', '--link', '/repo'], io(cwd).io)).toBe(0)
    expect(
      await main(['b', '--starter', 'none', '--no-install', '--link', '/repo', '--pm', 'pnpm'], io(cwd).io),
    ).toBe(0)
    const a = JSON.parse(await readFile(path.join(cwd, 'a', 'package.json'), 'utf8'))
    const b = JSON.parse(await readFile(path.join(cwd, 'b', 'package.json'), 'utf8'))
    expect(a.dependencies['@vandracms/store-fs']).toBe('file:/repo/packages/store-fs')
    expect(b.dependencies.vandra).toBe('link:/repo/packages/vandra')
  })

  it('refuses an unknown starter with exit code 2', async () => {
    const t = io(await temp())
    expect(await main(['x', '--starter', 'vue'], t.io)).toBe(2)
    expect(t.err.join('\n')).toContain('--starter must be one of next, astro, none')
  })

  it('reports a folder that is not empty with exit code 1', async () => {
    const cwd = await temp()
    await mkdir(path.join(cwd, 'taken'))
    await writeFile(path.join(cwd, 'taken', 'index.html'), '')
    const t = io(cwd)
    expect(await main(['taken', '--starter', 'next', '--no-install'], t.io)).toBe(1)
    expect(t.err.join('\n')).toContain('is not empty')
  })

  it('detects the package manager from the user agent', () => {
    expect(detectPackageManager({ npm_config_user_agent: 'yarn/4.0.0 npm/? node/v24' })).toBe('yarn')
    expect(detectPackageManager({ npm_config_user_agent: 'bun/1.3.0' })).toBe('bun')
    expect(detectPackageManager({})).toBe('npm')
  })

  it('makes valid package names', () => {
    expect(packageName('My Site!')).toBe('my-site')
    expect(packageName('...')).toBe('my-site')
  })
})

describe('the examples', () => {
  const examples = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples')

  it.each(STARTERS)('examples/ holds the %s starter as create-vandra writes it', async (starter) => {
    const fresh = path.join(await temp(), 'example')
    await writeExample(starter, fresh)
    const committed = path.join(examples, EXAMPLES[starter])
    const ignored =
      /^(node_modules|\.next|\.astro|dist|out|\.vandra|\.turbo)\/|^(next-env\.d\.ts|tsconfig\.tsbuildinfo)$/
    const expected = await files(fresh)
    const actual = (await files(committed)).filter((file) => !ignored.test(file))
    expect(actual, 'run `pnpm --filter create-vandra sync-examples`').toEqual(expected)
    for (const file of expected)
      expect(await readFile(path.join(committed, file), 'utf8'), file).toBe(
        await readFile(path.join(fresh, file), 'utf8'),
      )
  })
})
