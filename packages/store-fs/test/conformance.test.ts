import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { runStoreConformance } from '@vandracms/connector-testkit'
import { afterAll } from 'vitest'
import { fsStore } from '../src/index.js'

const folders: string[] = []

/** A new, empty project folder for each check. */
async function project(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'vandra-store-fs-'))
  folders.push(dir)
  return path.join(dir, 'content')
}

afterAll(async () => {
  await Promise.all(folders.map((dir) => rm(dir, { recursive: true, force: true })))
})

runStoreConformance(async () => fsStore({ dir: await project() }), { name: 'fs' })

runStoreConformance(async () => fsStore({ dir: await project(), drafts: false }), {
  name: 'fs without drafts',
  printCapabilities: false,
})

runStoreConformance(async () => fsStore({ dir: await project(), watch: false }), {
  name: 'fs without watching',
  printCapabilities: false,
})

runStoreConformance(
  async () => {
    const dir = await project()
    return fsStore({ dir, drafts: { dir: path.join(dir, '.drafts') } })
  },
  { name: 'fs with drafts inside the content folder', printCapabilities: false },
)
