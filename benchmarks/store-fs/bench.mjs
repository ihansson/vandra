/**
 * The file store benchmark (spec sections 06 and 12, M1).
 *
 * Writes a content folder of 10,000 documents, then measures what the spec
 * asks for: a filtered, sorted query after warm-up (target: under 50 ms), the
 * memory the index takes, and how long the index takes to build. It also times
 * the candidates for the on-disk cache of the index, which is the decision the
 * spec leaves to this benchmark.
 *
 * Each measurement of the engine runs in its own process, so the memory
 * figures are not disturbed by the documents generated here.
 *
 *   pnpm bench:store            # build, then run
 *   node bench.mjs --docs 2000  # another size
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { cpus, tmpdir, totalmem } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deserialize, serialize } from 'node:v8'
import { createQueryEngine, defineSchema, defineType, f } from '@vandracms/core'
import { fsStore } from '@vandracms/store-fs'

const TARGET_MS = 50
const args = process.argv.slice(2)
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined)
const DOCS = Number(flag('--docs') ?? 10_000)

// ---------------------------------------------------------------------------
// The schema: a typical marketing site
// ---------------------------------------------------------------------------

const hero = f.object({ heading: f.string().required(), text: f.string(), image: f.asset() })
const quote = f.object({ text: f.string().required(), by: f.string() })
const features = f.object({
  title: f.string(),
  items: f.array(f.object({ label: f.string().required(), text: f.string() })),
})
const callToAction = f.object({ label: f.string().required(), page: f.reference('page') })

const schema = defineSchema({
  locales: ['en', 'de'],
  defaultLocale: 'en',
  types: [
    defineType({
      name: 'person',
      fields: { name: f.string().required(), role: f.string(), photo: f.asset(), bio: f.richText() },
    }),
    defineType({ name: 'category', fields: { title: f.string().required().localized(), slug: f.string() } }),
    defineType({
      name: 'post',
      fields: {
        title: f.string().required(),
        slug: f.string().required(),
        excerpt: f.string(),
        publishedAt: f.datetime(),
        status: f.enum(['idea', 'writing', 'done']),
        rating: f.number(),
        featured: f.boolean(),
        tags: f.array(f.string()),
        author: f.reference('person').required(),
        categories: f.array(f.reference('category')),
        cover: f.asset(),
        body: f.richText({ blocks: { callToAction } }),
      },
    }),
    defineType({
      name: 'page',
      fields: {
        title: f.string().required().localized(),
        slug: f.string().required(),
        parent: f.reference('page'),
        blocks: f.array(f.union({ hero, quote, features, callToAction })),
      },
    }),
  ],
})

// ---------------------------------------------------------------------------
// Content
// ---------------------------------------------------------------------------

/** A small deterministic generator, so every run writes the same folder. */
function random(seed) {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const WORDS =
  'content site page launch product team customer story design build ship learn grow price plan feature update release guide report people market brand open source simple fast clear local draft publish review schema query type field asset image'.split(
    ' ',
  )

function generate(total) {
  const next = random(42)
  const int = (max) => Math.floor(next() * max)
  const words = (count) => Array.from({ length: count }, () => WORDS[int(WORDS.length)]).join(' ')
  const sentence = (count) => {
    const text = words(count)
    return `${text[0].toUpperCase()}${text.slice(1)}.`
  }
  const key = () => next().toString(36).slice(2, 10)
  const pad = (value, size = 5) => String(value).padStart(size, '0')
  const system = (id, type, at) => ({
    _id: id,
    _type: type,
    _rev: '',
    _createdAt: new Date(Date.UTC(2024, 0, 1) + at * 3_600_000).toISOString(),
    _updatedAt: new Date(Date.UTC(2025, 0, 1) + at * 3_600_000).toISOString(),
    _updatedBy: 'bench:1',
  })
  const block = (style, sentences) => ({
    _type: 'block',
    _key: key(),
    style,
    children: [{ _type: 'span', _key: key(), text: sentence(sentences * 12), marks: [] }],
    markDefs: [],
  })

  const counts = {
    asset: Math.round(total * 0.04),
    person: Math.round(total * 0.03),
    category: Math.round(total * 0.01),
    page: Math.round(total * 0.12),
  }
  counts.post = total - counts.asset - counts.person - counts.category - counts.page
  const docs = []
  for (let at = 0; at < counts.asset; at++)
    docs.push({
      ...system(`asset-${pad(at)}`, 'vandra.asset', at),
      filename: `${words(1)}-${at}.jpg`,
      mimeType: 'image/jpeg',
      size: 100_000 + int(900_000),
      hash: `sha256:${pad(at, 16)}`,
      width: 2400,
      height: 1600,
      lqip: `data:image/webp;base64,${'A'.repeat(600)}`,
      alt: sentence(6),
    })
  const asset = () => ({ _ref: `asset-${pad(int(counts.asset))}`, alt: sentence(5) })
  for (let at = 0; at < counts.person; at++)
    docs.push({
      ...system(`person-${pad(at)}`, 'person', at),
      name: `${['Ada', 'Grace', 'Alan', 'Edsger', 'Barbara', 'Donald'][at % 6]} ${words(1)} ${at}`,
      role: words(2),
      photo: asset(),
      bio: [block('normal', 3)],
    })
  for (let at = 0; at < counts.category; at++)
    docs.push({
      ...system(`category-${pad(at)}`, 'category', at),
      title: { en: `Category ${at}`, de: `Kategorie ${at}` },
      slug: `category-${at}`,
    })
  for (let at = 0; at < counts.page; at++) {
    const blocks = [{ _type: 'hero', _key: key(), heading: sentence(5), text: sentence(20), image: asset() }]
    for (let b = 0; b < 3 + int(6); b++) {
      const kind = int(3)
      if (kind === 0) blocks.push({ _type: 'quote', _key: key(), text: sentence(25), by: words(2) })
      else if (kind === 1)
        blocks.push({
          _type: 'features',
          _key: key(),
          title: sentence(4),
          items: Array.from({ length: 3 + int(4) }, () => ({
            _key: key(),
            label: words(2),
            text: sentence(18),
          })),
        })
      else
        blocks.push({
          _type: 'callToAction',
          _key: key(),
          label: words(2),
          page: { _ref: `page-${pad(int(counts.page))}` },
        })
    }
    docs.push({
      ...system(`page-${pad(at)}`, 'page', at),
      title: { en: sentence(4), de: sentence(4) },
      slug: `page-${at}`,
      ...(at > 0 ? { parent: { _ref: `page-${pad(int(at))}` } } : {}),
      blocks,
    })
  }
  for (let at = 0; at < counts.post; at++) {
    const body = []
    for (let section = 0; section < 2 + int(5); section++) {
      body.push(block('h2', 0.5))
      for (let p = 0; p < 2 + int(4); p++) body.push(block('normal', 3 + int(5)))
    }
    if (at % 4 === 0)
      body.push({
        _type: 'callToAction',
        _key: key(),
        label: words(2),
        page: { _ref: `page-${pad(int(counts.page))}` },
      })
    docs.push({
      ...system(`post-${pad(at)}`, 'post', at),
      title: sentence(6),
      slug: `post-${at}`,
      excerpt: sentence(30),
      publishedAt: new Date(Date.UTC(2025, 0, 1) + int(700) * 86_400_000 + int(86_400) * 1000).toISOString(),
      status: ['idea', 'writing', 'done', 'done'][int(4)],
      rating: int(10),
      ...(int(10) === 0 ? { featured: true } : {}),
      tags: Array.from({ length: 1 + int(4) }, () => WORDS[int(12)]),
      author: { _ref: `person-${pad(int(counts.person))}` },
      categories: Array.from({ length: 1 + int(3) }, () => ({
        _key: key(),
        _ref: `category-${pad(int(counts.category))}`,
      })),
      cover: asset(),
      body,
    })
  }
  return docs
}

// ---------------------------------------------------------------------------
// The queries
// ---------------------------------------------------------------------------

const listing = {
  from: 'post',
  where: { status: 'done', rating: { gte: 5 } },
  orderBy: [{ field: 'publishedAt', direction: 'desc' }],
  limit: 20,
}

const QUERIES = [
  {
    name: 'Filtered, sorted, first 20, listing fields',
    note: 'The M1 criterion',
    criterion: true,
    query: () => ({ ...listing, select: { title: true, slug: true, excerpt: true, publishedAt: true } }),
  },
  {
    name: 'The same with a count and the author expanded',
    query: () => ({ ...listing, count: true, select: { title: true, author: { name: true } } }),
  },
  {
    name: 'The same returning whole documents, page already read',
    note: 'Rich text comes from the cache of documents read back',
    query: () => ({ ...listing }),
  },
  {
    name: 'The same returning whole documents, page read from disk',
    note: '20 files are read for each run',
    query: (run) => ({ ...listing, offset: 20 + ((run * 20) % 1500) }),
  },
  {
    name: 'Filter through a reference, with a tag and a date range',
    query: () => ({
      from: 'post',
      where: {
        author: { name: { startsWith: 'Ada' } },
        tags: { contains: 'launch' },
        publishedAt: { gte: '2025-06-01T00:00:00.000Z' },
      },
      select: { title: true, publishedAt: true },
      orderBy: [
        { field: 'rating', direction: 'desc' },
        { field: 'publishedAt', direction: 'desc' },
      ],
      limit: 20,
      count: true,
    }),
  },
  {
    name: 'People with their five newest posts',
    note: 'A reverse lookup for each of 20 rows',
    query: () => ({
      from: 'person',
      orderBy: [{ field: 'name' }],
      limit: 20,
      select: {
        name: true,
        posts: {
          $referencedBy: {
            type: 'post',
            field: 'author',
            select: { title: true },
            orderBy: [{ field: 'publishedAt', direction: 'desc' }],
            limit: 5,
          },
        },
      },
    }),
  },
  {
    name: 'Pages in German, sorted by title',
    query: () => ({
      from: 'page',
      locale: { code: 'de' },
      select: { title: true, slug: true },
      orderBy: [{ field: 'title' }],
      limit: 50,
    }),
  },
  {
    name: 'Every post, sorted, no limit, listing fields',
    note: 'The whole type in one response',
    runs: 30,
    query: () => ({
      from: 'post',
      select: { title: true, slug: true },
      orderBy: [{ field: 'publishedAt', direction: 'desc' }],
    }),
  },
  {
    name: 'Text search over every post',
    note: 'Not a target. Reads every file, as the basic text match has no index',
    runs: 5,
    warmup: 1,
    query: () => ({ from: 'post', search: 'launch brand', select: { title: true }, limit: 20 }),
  },
]

const quantile = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))]
const mb = (bytes) => bytes / 1024 / 1024

function heap() {
  globalThis.gc()
  globalThis.gc()
  return process.memoryUsage().heapUsed
}

/** Asset URLs without an asset store package: whole documents hold asset fields. */
const assets = {
  name: 'bench-assets',
  capabilities: {},
  async put() {},
  async get() {
    return null
  },
  async delete() {},
  async url(key) {
    return `/media/${key}`
  },
}

// ---------------------------------------------------------------------------
// One measurement, in its own process
// ---------------------------------------------------------------------------

async function measure(dir, lean) {
  // Read every file once first, so the build is timed with the files in the system's cache
  // whichever measurement runs first.
  for (const type of readdirSync(dir))
    for (const name of readdirSync(join(dir, type))) readFileSync(join(dir, type, name))
  const before = heap()
  const store = fsStore({ dir, watch: false })
  const engine = createQueryEngine({ schema, store, assets, index: { lean } })
  const started = performance.now()
  // The first query builds the index: every file is listed, read and reduced.
  await engine.execute({ from: 'category', limit: 1 })
  const build = performance.now() - started
  const index = heap() - before
  const queries = []
  if (lean)
    for (const item of QUERIES) {
      const runs = item.runs ?? 200
      for (let run = 0; run < (item.warmup ?? 5); run++) await engine.execute(item.query(run))
      const times = []
      let rows = 0
      for (let run = 0; run < runs; run++) {
        const query = item.query(run + 5)
        const from = performance.now()
        rows = (await engine.execute(query)).items.length
        times.push(performance.now() - from)
      }
      times.sort((a, b) => a - b)
      queries.push({
        name: item.name,
        note: item.note ?? '',
        criterion: item.criterion === true,
        rows,
        median: quantile(times, 0.5),
        p95: quantile(times, 0.95),
      })
    }
  const after = heap() - before
  engine.close()
  await store.close()
  return { build, index, after, queries }
}

/** The candidates for the on-disk cache: the rows of the lean index in three encodings. */
async function cacheFormats(dir) {
  const { leanProjector } = await import(
    new URL('../../packages/core/dist/engine/lean.js', import.meta.url).href
  )
  const project = leanProjector(schema)
  const store = fsStore({ dir, watch: false })
  const rows = []
  const listed = performance.now()
  for await (const doc of store.list(null)) rows.push(project(doc))
  const list = performance.now() - listed
  await store.close()

  const stated = performance.now()
  let files = 0
  for (const type of readdirSync(dir))
    for (const name of readdirSync(join(dir, type))) {
      statSync(join(dir, type, name))
      files++
    }
  const stat = performance.now() - stated

  const file = join(dir, '..', 'cache.bin')
  const formats = [
    {
      name: 'One JSON file',
      write: () => writeFileSync(file, JSON.stringify(rows)),
      read: () => JSON.parse(readFileSync(file, 'utf8')),
    },
    {
      name: 'JSON lines, one row per line',
      write: () => writeFileSync(file, rows.map((row) => JSON.stringify(row)).join('\n')),
      read: () =>
        readFileSync(file, 'utf8')
          .split('\n')
          .map((line) => JSON.parse(line)),
    },
    {
      name: 'V8 serialisation',
      write: () => writeFileSync(file, serialize(rows)),
      read: () => deserialize(readFileSync(file)),
    },
  ]
  const out = []
  for (const format of formats) {
    const time = (work) => {
      const times = []
      for (let run = 0; run < 7; run++) {
        const from = performance.now()
        work()
        times.push(performance.now() - from)
      }
      return quantile(
        times.sort((a, b) => a - b),
        0.5,
      )
    }
    const write = time(format.write)
    const read = time(format.read)
    if (format.read().length !== rows.length) throw new Error(`${format.name} lost rows.`)
    out.push({ name: format.name, write, read, size: statSync(file).size })
  }
  rmSync(file)
  return { list, stat, files, formats: out }
}

if (flag('--measure')) {
  const result = await measure(flag('--dir'), flag('--measure') === 'lean')
  process.stdout.write(JSON.stringify(result))
  process.exit(0)
}
if (flag('--formats')) {
  process.stdout.write(JSON.stringify(await cacheFormats(flag('--dir'))))
  process.exit(0)
}

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

const root = mkdtempSync(join(tmpdir(), 'vandra-bench-'))
const dir = join(root, 'content')
try {
  const docs = generate(DOCS)
  const store = fsStore({ dir, watch: false })
  const writing = performance.now()
  for (let start = 0; start < docs.length; start += 500) {
    const result = await store.write(
      docs.slice(start, start + 500).map((doc) => ({ op: 'create', doc, perspective: 'published' })),
    )
    if (!result.ok) throw new Error(`Writing the content failed: ${JSON.stringify(result.results.at(-1))}`)
  }
  const wrote = performance.now() - writing
  // A few drafts, so the draft folder is part of what is measured.
  await store.write(
    docs.slice(-50).map((doc) => ({ op: 'create', doc: { ...doc, title: 'Draft' }, perspective: 'draft' })),
  )
  const one = performance.now()
  for (let run = 0; run < 20; run++)
    await store.write([{ op: 'replace', doc: { ...docs.at(-1), rating: run }, perspective: 'published' }])
  const single = (performance.now() - one) / 20
  await store.close()

  let bytes = 0
  for (const type of readdirSync(dir))
    for (const name of readdirSync(join(dir, type))) bytes += statSync(join(dir, type, name)).size

  const self = fileURLToPath(import.meta.url)
  const child = (...extra) =>
    JSON.parse(
      execFileSync(process.execPath, ['--expose-gc', self, '--dir', dir, ...extra], {
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
      }),
    )
  const lean = child('--measure', 'lean')
  const whole = child('--measure', 'whole')
  const formats = child('--formats', 'yes')

  const ms = (value) => (value < 10 ? value.toFixed(2) : value.toFixed(1))
  const lines = []
  lines.push(
    `Node ${process.version} on ${process.platform} ${process.arch}, ${cpus()[0].model.trim()}, ` +
      `${Math.round(totalmem() / 1024 ** 3)} GB.`,
    '',
    `The content folder: ${DOCS.toLocaleString('en')} documents, ${mb(bytes).toFixed(1)} MB on disk, ` +
      `${(bytes / DOCS / 1024).toFixed(1)} kB a document on average.`,
    '',
    '### Queries after warm-up',
    '',
    '| Query | Rows | Median | 95th percentile | Note |',
    '| --- | --- | --- | --- | --- |',
    ...lean.queries.map(
      (q) => `| ${q.name} | ${q.rows} | ${ms(q.median)} ms | ${ms(q.p95)} ms | ${q.note} |`,
    ),
    '',
    '### The index',
    '',
    '| | Lean index | Index of whole documents |',
    '| --- | --- | --- |',
    `| Memory after building | ${mb(lean.index).toFixed(1)} MB | ${mb(whole.index).toFixed(1)} MB |`,
    `| Memory for each document | ${(lean.index / DOCS / 1024).toFixed(2)} kB | ${(whole.index / DOCS / 1024).toFixed(2)} kB |`,
    `| Memory after the queries above | ${mb(lean.after).toFixed(1)} MB | |`,
    `| Time to build from the files | ${Math.round(lean.build)} ms | ${Math.round(whole.build)} ms |`,
    '',
    '### Writing',
    '',
    '| | Time |',
    '| --- | --- |',
    `| Writing all ${DOCS.toLocaleString('en')} documents, 500 to a write | ${Math.round(wrote)} ms |`,
    `| One write of one document, with the lock | ${ms(single)} ms |`,
    '',
    '### Candidates for the on-disk cache of the index',
    '',
    `Reading and reducing every file took ${Math.round(formats.list)} ms. ` +
      `Checking the size and time of all ${formats.files.toLocaleString('en')} files, ` +
      `which a cache needs to know it is current, took ${Math.round(formats.stat)} ms.`,
    '',
    '| Format | Size | Write | Read |',
    '| --- | --- | --- | --- |',
    ...formats.formats.map(
      (item) =>
        `| ${item.name} | ${mb(item.size).toFixed(1)} MB | ${ms(item.write)} ms | ${ms(item.read)} ms |`,
    ),
  )
  console.log(lines.join('\n'))

  const criterion = lean.queries.find((q) => q.criterion)
  if (criterion.median > TARGET_MS) {
    console.error(
      `\nFAILED: the criterion query took ${ms(criterion.median)} ms. The target is ${TARGET_MS} ms.`,
    )
    process.exitCode = 1
  } else console.log(`\nThe criterion query is within the ${TARGET_MS} ms target.`)
} finally {
  rmSync(root, { recursive: true, force: true })
}
