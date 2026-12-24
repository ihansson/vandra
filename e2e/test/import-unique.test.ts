/**
 * `vandra import` copies an archive as it is: it writes to the store without
 * core, so it does not validate and the SQL stores' check of `.unique()` values
 * inside a write does not run. This pins that, and that `vandra check` is what
 * finds a value an import left on two documents, while a publish through core
 * on the same store is still refused.
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createCore, defineConfig, defineSchema, defineType, f, type StoredDocument } from '@vandracms/core'
import { memoryStore } from '@vandracms/store-memory'
import { sqliteStore } from '@vandracms/store-sqlite'
import { runCheck, runExport, runImport } from 'vandra/cli'
import { afterAll, expect, test } from 'vitest'

const schema = defineSchema({
  types: [defineType({ name: 'page', fields: { slug: f.string().required().unique() } })],
})

const page = (id: string, slug: string): StoredDocument => ({
  _id: id,
  _type: 'page',
  _rev: '',
  _createdAt: '2026-12-01T09:30:00.000Z',
  _updatedAt: '2026-12-01T09:30:00.000Z',
  _updatedBy: 'test:1',
  slug,
})

let dir: string | undefined
afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
})

test('an import leaves a duplicate unique value in a SQL store, and vandra check finds it', async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'vandra-import-unique-'))
  // An archive that holds one slug twice, as a file store edited by hand can.
  const source = memoryStore()
  await source.write(
    [page('a', 'about'), page('b', 'about'), page('c', 'contact')].map((doc) => ({
      op: 'create' as const,
      doc,
      perspective: 'published' as const,
    })),
  )
  const archive = path.join(dir, 'archive')
  await runExport(defineConfig({ schema, store: source }), archive)

  const store = sqliteStore({ path: path.join(dir, 'content.db') })
  const config = defineConfig({ schema, store })
  const imported = await runImport(config, archive)
  expect(imported.published).toBe(3)

  const report = await runCheck(config)
  expect(report.ok).toBe(false)
  expect(report.errors.map((problem) => problem.id).sort()).toEqual(['a', 'b'])

  // Through core, on the same store, the value is refused.
  const core = createCore({ schema, store })
  const actor = { id: 'test:editor', kind: 'person' as const, claims: {} }
  await core.call('documents.create', { type: 'page', id: 'd', document: { slug: 'contact' } }, { actor })
  await expect(core.call('documents.publish', { documents: [{ id: 'd' }] }, { actor })).rejects.toThrow()
  await store.close()
})
