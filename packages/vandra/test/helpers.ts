import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fsAssets } from '@vandracms/assets-fs'
import { type AnyConfig, defineConfig, defineSchema, defineType, f } from '@vandracms/core'
import { fsStore } from '@vandracms/store-fs'
import { memoryStore } from '@vandracms/store-memory'
import type { Io } from '../src/cli/index.js'

export const schema = defineSchema({
  types: [
    defineType({
      name: 'post',
      fields: {
        title: f.string().required(),
        author: f.reference('person'),
        cover: f.asset(),
        links: f.array(f.object({ label: f.string().required() })),
      },
    }),
    defineType({ name: 'person', fields: { name: f.string().required() } }),
  ],
})

export interface Captured extends Io {
  stdout: string[]
  stderr: string[]
  readonly text: string
}

export function captureIo(
  env: Record<string, string | undefined> = { VANDRA_USER: 'Ada Lovelace' },
): Captured {
  const stdout: string[] = []
  const stderr: string[] = []
  return {
    stdout,
    stderr,
    out: (text) => stdout.push(text),
    err: (text) => stderr.push(text),
    env,
    get text() {
      return [...stdout, ...stderr].join('\n')
    },
  }
}

export interface Fixture {
  dir: string
  /** A fresh config on the folder, as loading vandra.config.ts would make it. */
  config(): AnyConfig
  /** Pass as `importModule`: returns `config()` for the placeholder config file. */
  importModule(): Promise<unknown>
  cleanup(): Promise<void>
}

const roots: string[] = []

export async function tempDir(): Promise<string> {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'vandra-cli-')))
  roots.push(dir)
  return dir
}

export async function cleanupAll(): Promise<void> {
  process.chdir(path.dirname(new URL(import.meta.url).pathname))
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
}

/** A project folder with a file store, an asset store and a placeholder config file. */
export async function fsProject(): Promise<Fixture> {
  const dir = await tempDir()
  await writeFile(path.join(dir, 'vandra.config.ts'), 'export default {}\n')
  await mkdir(path.join(dir, 'content'), { recursive: true })
  const config = () =>
    defineConfig({
      schema,
      store: fsStore({ dir: path.join(dir, 'content'), watch: false }),
      assets: fsAssets({
        dir: path.join(dir, 'public/media'),
        stagingDir: path.join(dir, '.vandra/assets'),
        baseUrl: '/media',
      }),
    })
  return {
    dir,
    config,
    importModule: async () => ({ default: config() }),
    cleanup: () => rm(dir, { recursive: true, force: true }),
  }
}

export function memoryConfig(): AnyConfig {
  return defineConfig({ schema, store: memoryStore() })
}

export async function writeJson(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`)
}
