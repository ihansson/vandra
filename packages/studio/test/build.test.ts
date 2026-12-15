import { cp, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildStudio } from '../src/build.js'

const fixture = path.join(import.meta.dirname, 'fixtures', 'plugin-project')
let projectDir: string

beforeAll(async () => {
  projectDir = await mkdtemp(path.join(tmpdir(), 'vandra-studio-build-'))
  await cp(fixture, projectDir, { recursive: true })
})
afterAll(async () => {
  await rm(projectDir, { recursive: true, force: true })
})

async function bundleText(outDir: string): Promise<string> {
  const files = await readdir(path.join(outDir, 'assets'))
  const texts = await Promise.all(
    files
      .filter((file) => file.endsWith('.js'))
      .map((file) => readFile(path.join(outDir, 'assets', file), 'utf8')),
  )
  return texts.join('\n')
}

describe('buildStudio', () => {
  it('bundles vandra.studio.tsx with its plugins, and the theme in the page head', async () => {
    const outDir = path.join(projectDir, 'out')
    const build = await buildStudio({ projectDir, studioConfig: 'vandra.studio.tsx', outDir })
    expect(build.first.error).toBeUndefined()
    const html = await readFile(path.join(outDir, 'index.html'), 'utf8')
    expect(html).toContain('<title>Acme Studio</title>')
    // The theme's light page background, set before the Studio renders.
    expect(html).toMatch(/html \{ background: #fdf6e3;/)
    expect(html).toContain('data-vs-scheme')
    const js = await bundleText(outDir)
    expect(js).toContain('word-count')
    expect(js).toContain('stats-tool')
    await expect(readFile(path.join(outDir, 'THIRD-PARTY-NOTICES.md'), 'utf8')).resolves.toContain(
      '## @base-ui/react',
    )
  }, 60_000)

  it('reports a broken config as a failed build that names the file', async () => {
    const broken = path.join(projectDir, 'broken.studio.tsx')
    await writeFile(broken, "import { missing } from './nowhere'\nexport default missing\n")
    await expect(
      buildStudio({ projectDir, studioConfig: broken, outDir: path.join(projectDir, 'broken-out') }),
    ).rejects.toThrow(/The Studio build from broken\.studio\.tsx failed/)
  }, 60_000)
})
