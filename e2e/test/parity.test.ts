/**
 * M2 exit criterion (spec section 12): "`vandra export` from any store
 * followed by `vandra import` into any other produces identical query
 * results." Every first-party document store that runs without a network,
 * against every other: memory, local files, SQLite and Postgres (PGlite, or
 * the server VANDRA_TEST_POSTGRES_URL names).
 *
 * Content is written once into a memory store through the operations, with
 * drafts over published copies, a draft that was never published, references,
 * rich text and an uploaded image. It is exported, imported into each store,
 * exported from there, and imported into a fresh store of every kind. Each of
 * those answers a fixed set of queries, in both perspectives, exactly as the
 * first store did.
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { fsAssets } from '@vandracms/assets-fs'
import { createClient, referencedBy } from '@vandracms/client'
import {
  createHost,
  type DocumentStore,
  defineConfig,
  defineSchema,
  defineType,
  f,
  LOCAL_ACTOR,
} from '@vandracms/core'
import { fsStore } from '@vandracms/store-fs'
import { memoryStore } from '@vandracms/store-memory'
import { type PgPool, postgresStore } from '@vandracms/store-postgres'
import { sqliteStore } from '@vandracms/store-sqlite'
import { runExport, runImport } from 'vandra/cli'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { POSTGRES_URL } from './harness.ts'

const schema = defineSchema({
  types: [
    defineType({
      name: 'author',
      fields: { name: f.string().required(), bio: f.string() },
    }),
    defineType({
      name: 'post',
      fields: {
        title: f.string().required(),
        slug: f.string().required().unique(),
        views: f.number(),
        featured: f.boolean(),
        publishedOn: f.date(),
        status: f.enum(['news', 'guide', 'note']),
        tags: f.array(f.string()),
        author: f.reference('author'),
        related: f.array(f.reference('post')),
        cover: f.asset({ accept: 'image/*' }),
        body: f.richText(),
      },
    }),
  ],
})
type Schema = typeof schema

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
)

// ---------------------------------------------------------------------------
// Stores

type Kind = 'memory' | 'files' | 'sqlite' | 'postgres'
const KINDS: Kind[] = ['memory', 'files', 'sqlite', 'postgres']

let work: string
let made = 0
let pglite: Promise<PGlite> | undefined

/** PGlite has one connection, so a transaction keeps everything else waiting until it ends. */
function pglitePool(db: PGlite): PgPool {
  let tail: Promise<unknown> = Promise.resolve()
  let held = false
  const query = async (text: string, values?: unknown[]) => {
    const result = await db.query(text, values)
    return { rows: result.rows as any[], rowCount: result.affectedRows ?? 0 }
  }
  return {
    async query(text, values) {
      while (held) await tail
      return query(text, values)
    },
    async connect() {
      let release!: () => void
      const mine = new Promise<void>((resolve) => {
        release = resolve
      })
      const before = tail
      tail = before.then(() => mine)
      await before
      held = true
      return {
        query,
        release() {
          held = false
          release()
        },
      }
    },
  }
}

async function newStore(kind: Kind, dir: string): Promise<DocumentStore> {
  switch (kind) {
    case 'memory':
      return memoryStore()
    case 'files':
      return fsStore({ dir: path.join(dir, 'content'), stateDir: path.join(dir, '.vandra'), watch: false })
    case 'sqlite':
      return sqliteStore({ path: path.join(dir, 'content.db') })
    case 'postgres': {
      const tablePrefix = `p${process.pid}_${made}_`
      if (POSTGRES_URL) return postgresStore({ url: POSTGRES_URL, tablePrefix })
      pglite ??= PGlite.create()
      return postgresStore({ pool: pglitePool(await pglite), tablePrefix })
    }
  }
}

interface Site {
  kind: Kind
  config: ReturnType<typeof defineConfig<Schema>>
  close(): Promise<void>
}

/** An empty store of a kind, with its own asset folders. */
async function site(kind: Kind): Promise<Site> {
  const dir = path.join(work, `${kind}-${++made}`)
  const store = await newStore(kind, dir)
  const config = defineConfig({
    schema,
    store,
    assets: fsAssets({
      dir: path.join(dir, 'media'),
      stagingDir: path.join(dir, 'staging'),
      baseUrl: '/media',
    }),
  })
  return { kind, config, close: async () => store.close?.() }
}

// ---------------------------------------------------------------------------
// Content

const AUTHORS = [
  { id: 'ada', name: 'Ada', bio: 'Writes the guides.' },
  { id: 'grace', name: 'Grace' },
  { id: 'linus', name: 'Linus', bio: 'Never published anything.' },
]
const STATUSES = ['news', 'guide', 'note'] as const

async function writeContent(target: Site): Promise<void> {
  const host = createHost(target.config, { mode: 'local' })
  const client = createClient<Schema>({ core: host.core, actor: LOCAL_ACTOR })
  try {
    for (const author of AUTHORS) {
      const { id, ...document } = author
      await client.documents.create({ type: 'author', id, document })
    }
    await client.documents.publish({ documents: [{ id: 'ada' }, { id: 'grace' }] })

    const { asset } = await client.assets.upload({ filename: 'cover.png', mimeType: 'image/png', body: PNG })

    for (let n = 1; n <= 30; n++) {
      const id = `post-${String(n).padStart(2, '0')}`
      await client.documents.create({
        type: 'post',
        id,
        document: {
          title: `Post ${n}${n % 7 === 0 ? ' — ünïcödé' : ''}`,
          slug: `post-${n}`,
          views: (n * 37) % 101,
          featured: n % 4 === 0,
          ...(n % 5 !== 0
            ? { publishedOn: `2026-${String((n % 12) + 1).padStart(2, '0')}-${String(n).padStart(2, '0')}` }
            : {}),
          status: STATUSES[n % 3]!,
          tags: ['all', n % 2 ? 'odd' : 'even', ...(n % 3 === 0 ? ['three'] : [])],
          author: { _ref: AUTHORS[n % 2]!.id },
          ...(n > 1 ? { related: [{ _key: 'prev', _ref: `post-${String(n - 1).padStart(2, '0')}` }] } : {}),
          ...(n % 6 === 0 ? { cover: { _ref: asset._id, alt: `Cover of post ${n}` } } : {}),
          body: [
            {
              _key: 'b1',
              _type: 'block',
              style: 'normal',
              markDefs: [],
              children: [{ _key: 's1', _type: 'span', marks: [], text: `Body of post ${n}.` }],
            },
          ],
        },
      })
    }
    // Everything but the last five is published, in pages of ten (each publish is one transaction).
    for (let start = 1; start <= 25; start += 10) {
      const ids = []
      for (let n = start; n < start + 10 && n <= 25; n++)
        ids.push({ id: `post-${String(n).padStart(2, '0')}` })
      await client.documents.publish({ documents: ids })
    }
    // Drafts over published copies.
    for (const n of [2, 9, 16]) {
      const id = `post-${String(n).padStart(2, '0')}`
      await client.documents.patch({ type: 'post', id }, (p) =>
        p.set('title', `Post ${n}, edited`).set('views', 999),
      )
    }
  } finally {
    await host.close()
  }
}

// ---------------------------------------------------------------------------
// Queries

/** `_rev` is the store's own; everything else must survive the move. */
function portable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(portable)
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => key !== '_rev' && key !== '_baseRev')
        .map(([key, inner]) => [key, portable(inner)]),
    )
  return value
}

async function answers(target: Site): Promise<Record<string, unknown>> {
  const host = createHost(target.config, { mode: 'local' })
  try {
    const out: Record<string, unknown> = {}
    for (const perspective of ['published', 'draft'] as const) {
      const q = createClient<Schema>({ core: host.core, actor: LOCAL_ACTOR, perspective })
      const posts = () => q.from('post')
      const queries: Record<string, PromiseLike<unknown>> = {
        everyPost: posts().orderBy('_id'),
        everyAuthor: q.from('author').orderBy('_id'),
        popular: posts()
          .select({ _id: true, views: true })
          .where({ views: { gte: 50 } })
          .orderBy('views', 'desc')
          .orderBy('_id')
          .limit(7)
          .offset(2),
        featuredCount: posts().where({ featured: true }).count(),
        tagged: posts()
          .select({ _id: true })
          .where({ tags: { contains: 'three' } })
          .orderBy('_id'),
        byAuthorName: posts()
          .select({ _id: true })
          .where({ author: { name: 'Ada' } })
          .orderBy('_id'),
        combined: posts()
          .select({ _id: true, status: true })
          .where({
            $or: [{ status: { in: ['guide', 'note'] }, featured: true }, { publishedOn: { exists: false } }],
            $not: { slug: { startsWith: 'post-1' } },
          })
          .orderBy('status')
          .orderBy('_id'),
        dates: posts()
          .select({ _id: true, publishedOn: true })
          .where({ publishedOn: { lt: '2026-06-15' } })
          .orderBy('publishedOn', 'desc')
          .orderBy('_id'),
        expanded: posts()
          .select({
            _id: true,
            title: true,
            author: { name: true, bio: true },
            related: { slug: true },
            cover: true,
          })
          .orderBy('title')
          .orderBy('_id'),
        authorsWithPosts: q
          .from('author')
          .select({
            _id: true,
            postCount: referencedBy('post', 'author', { count: true }),
            latest: referencedBy('post', 'author', {
              select: { _id: true },
              orderBy: ['_id', 'desc'],
              limit: 3,
            }),
          })
          .orderBy('_id'),
        one: posts().byId('post-09'),
        missing: posts().byId('post-99'),
        perMonth: posts()
          .aggregate({
            groupBy: [{ field: 'publishedOn', by: 'month' }, 'status'],
            sum: ['views'],
            avg: ['views'],
            max: ['views'],
          })
          .orderBy('count', 'desc'),
        viewsByAuthor: posts()
          .where({ featured: false })
          .aggregate({ groupBy: ['author'], min: ['views'] }),
        firstUnicode: posts()
          .select({ _id: true, title: true })
          .where({ title: { contains: 'ünïcödé' } })
          .orderBy('_id'),
      }
      for (const [name, promise] of Object.entries(queries))
        out[`${perspective}.${name}`] = portable(await promise)
    }
    return out
  } finally {
    await host.close()
  }
}

// ---------------------------------------------------------------------------

describe('export from any store, import into any other', () => {
  let expected: Record<string, unknown>
  /** An archive exported from each kind of store, after the content was imported into it. */
  const archives = new Map<Kind, string>()

  beforeAll(async () => {
    work = await mkdtemp(path.join(tmpdir(), 'vandra-parity-'))
    const origin = await site('memory')
    await writeContent(origin)
    expected = await answers(origin)
    const first = path.join(work, 'archive-origin')
    await runExport(origin.config, first)
    await origin.close()

    for (const kind of KINDS) {
      const target = await site(kind)
      await runImport(target.config, first)
      const archive = path.join(work, `archive-${kind}`)
      await runExport(target.config, archive)
      archives.set(kind, archive)
      await target.close()
    }
  })

  afterAll(async () => {
    await (await pglite)?.close()
    await rm(work, { recursive: true, force: true })
  })

  test('the content written is what the queries see', () => {
    expect((expected['published.everyPost'] as unknown[]).length).toBe(25)
    expect((expected['draft.everyPost'] as unknown[]).length).toBe(30)
    expect(expected['draft.one']).toMatchObject({ title: 'Post 9, edited', views: 999 })
    expect(expected['published.one']).toMatchObject({ title: 'Post 9' })
    expect((expected['published.everyAuthor'] as unknown[]).length).toBe(2)
    const covered = (expected['published.expanded'] as { cover?: { url?: string } | null }[]).filter(
      (post) => post.cover,
    )
    expect(covered.length).toBe(4)
    expect(covered[0]!.cover!.url).toMatch(/^\/media\//)
  })

  for (const from of KINDS)
    for (const to of KINDS)
      test(`${from} to ${to}`, async () => {
        const target = await site(to)
        try {
          const result = await runImport(target.config, archives.get(from)!)
          expect(result.warnings).toEqual([])
          expect(await answers(target)).toEqual(expected)
        } finally {
          await target.close()
        }
      })
})
