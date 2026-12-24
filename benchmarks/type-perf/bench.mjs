/**
 * The type-performance benchmark (spec sections 04 and 12).
 *
 * Generates reference schemas of 20, 100 and 200 document types, each with the
 * expensive cases included (document-localised types, localised fields,
 * 20-member block unions, rich text with custom blocks, mutual references and
 * plugin types), plus a file of queries against them, and times a full type
 * check of each. Fails when a size goes over its budget.
 *
 * A full check is a stand-in for editor latency, not a measurement of it: the
 * check does all the work an editor does lazily, so it is the upper bound.
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const out = join(here, 'generated')
const SIZES = [20, 100, 200]
/**
 * Seconds of check time allowed per size, less the baseline of an empty program.
 * The 20-type budget was 1s; TypeScript 5.9 measured 0.95 to 1.08s for it, so it
 * failed on noise alone. It is 1.5s to leave headroom. The larger sizes have
 * ample room and keep their budgets.
 */
const BUDGET = { 20: 1.5, 100: 2, 200: 3 }
const BLOCKS = 20

function schemaSource(count) {
  const lines = [
    `import { defineFieldType, defineSchema, defineSchemaPlugin, defineType, f } from '@vandracms/core'`,
    '',
  ]
  lines.push(
    `const seo = () => defineFieldType('seo.group', f.object({ title: f.string().max(60), description: f.string() }))`,
  )
  lines.push(`const blocks = () => f.array(f.union({`)
  for (let b = 0; b < BLOCKS; b++)
    lines.push(
      `  block${b}: f.object({ heading: f.string().required(), text: f.string().localized(), image: f.asset(), link: f.reference('type${b % count}'), items: f.array(f.object({ label: f.string().required(), value: f.number() })) }),`,
    )
  lines.push(`}))`, '')
  const names = []
  for (let i = 0; i < count; i++) {
    const next = `type${(i + 1) % count}`
    const prev = `type${(i + count - 1) % count}`
    const docLocalized = i % 4 === 0
    names.push(`type${i}`)
    lines.push(`export const type${i} = defineType({`)
    lines.push(`  name: 'type${i}',`)
    if (docLocalized) lines.push(`  localized: true,`)
    lines.push(`  fields: {`)
    lines.push(`    title: f.string().required()${docLocalized ? '' : '.localized()'},`)
    lines.push(`    slug: f.string().required().unique(),`)
    lines.push(`    publishedAt: f.datetime(),`)
    lines.push(`    status: f.enum(['draft', 'review', 'live']),`)
    lines.push(`    rank: f.number(),`)
    lines.push(`    next: f.reference('${next}').required(),`)
    lines.push(`    prev: f.reference('${prev}').weak(),`)
    lines.push(`    either: f.reference(['${next}', '${prev}']),`)
    lines.push(`    related: f.array(f.reference('${next}')),`)
    lines.push(`    cover: f.asset({ fields: { caption: f.string() } }),`)
    lines.push(`    seo: seo(),`)
    if (i % 5 === 0) lines.push(`    blocks: blocks(),`)
    if (i % 5 === 1)
      lines.push(
        `    body: f.richText({ annotations: { link: f.object({ target: f.reference('${next}').required() }) }, blocks: { cta: f.object({ label: f.string().required(), page: f.reference('${prev}') }) } }),`,
      )
    lines.push(`  },`, `})`, '')
  }
  lines.push(`const plugin = defineSchemaPlugin({ name: 'bench', prefix: 'bench', types: [`)
  for (let p = 0; p < 5; p++)
    lines.push(
      `  defineType({ name: 'bench.extra${p}', fields: { key: f.string().required(), target: f.reference('type${p}') } }),`,
    )
  lines.push(`] })`, '')
  lines.push(`export const schema = defineSchema({`)
  lines.push(`  locales: ['en', 'de', 'fr', 'es'],`)
  lines.push(`  types: [${names.join(', ')}],`)
  lines.push(`  assetFields: { credit: f.string() },`)
  lines.push(`  plugins: [plugin],`)
  lines.push(`})`, `export type Schema = typeof schema`, '')
  return lines.join('\n')
}

function queriesSource(count) {
  const lines = [
    `import { createQueryApi, type Doc, referencedBy } from '@vandracms/core'`,
    `import type { Schema } from './schema-${count}.js'`,
    '',
    `declare const vandra: ReturnType<typeof createQueryApi<Schema>>`,
    '',
    `export async function run() {`,
  ]
  // A spread of types, so the check cannot lean on one cached instantiation.
  const step = Math.max(1, Math.floor(count / 20))
  for (let i = 0; i < count; i += step) {
    const next = `type${(i + 1) % count}`
    const blocksType = `type${i - (i % 5)}`
    const bodyType = `type${(i - (i % 5) + 1) % count}`
    lines.push(`  {`)
    lines.push(`    const doc = {} as Doc<Schema, 'type${i}'>`)
    lines.push(`    const title: unknown = doc.title`)
    lines.push(
      `    const rows = await vandra.from('type${i}').locale('de').where({ status: 'live', rank: { gte: 1 }, next: { slug: 'x' } }).select({ title: true, slug: true, next: { title: true, cover: true, next: { slug: true } }, either: { '*': true }, back: referencedBy('type${(i + count - 1) % count}', 'next', { select: { title: true }, limit: 3 }) }).orderBy('publishedAt', 'desc').limit(10)`,
    )
    lines.push(
      `    const page = await vandra.from('${blocksType}').select({ '*': true, blocks: { '*': true, block3: { '*': true, link: { title: true } } } }).first()`,
    )
    lines.push(
      `    const article = await vandra.from('${bodyType}').locale('de', { fallback: false }).select({ title: true, body: { '*': true, cta: { '*': true, page: { slug: true } }, link: { target: { slug: true } } } })`,
    )
    lines.push(`    const mixed = await vandra.from(['type${i}', '${next}']).limit(5)`)
    lines.push(
      `    void [title, rows[0]?.next.next.slug, page?.blocks?.[0]?._type, article[0]?.body, mixed[0]?._type]`,
    )
    lines.push(`  }`)
  }
  lines.push(`}`, '')
  return lines.join('\n')
}

/**
 * The compilers to time. The repository builds with TypeScript 7, but the
 * starters, and so most editors opening a Vandra project, run 5.9, which is
 * several times slower. Both must meet the budget.
 */
const require = createRequire(import.meta.url)
const COMPILERS = [
  // The workspace root's compiler, by path: the 5.9 alias
  // links its own `tsc` into this package's bin folder.
  { name: 'TypeScript 7', command: join(here, '../../node_modules/.bin/tsc'), args: [] },
  { name: 'TypeScript 5.9', command: process.execPath, args: [require.resolve('typescript-5.9/bin/tsc')] },
]

/** Type check the named generated files and return the seconds it took. */
function check(compiler, files) {
  writeFileSync(
    join(out, 'tsconfig.json'),
    JSON.stringify({
      extends: '../../../tsconfig.base.json',
      compilerOptions: {
        noEmit: true,
        declaration: false,
        declarationMap: false,
        sourceMap: false,
        inlineSources: false,
      },
      files,
    }),
  )
  const start = performance.now()
  try {
    execFileSync(compiler.command, [...compiler.args, '-p', 'generated/tsconfig.json'], {
      cwd: here,
      stdio: 'pipe',
    })
  } catch (error) {
    console.error(String(error.stdout ?? error))
    throw new Error(`The generated benchmark program does not type check with ${compiler.name}.`)
  }
  return (performance.now() - start) / 1000
}

mkdirSync(out, { recursive: true })
writeFileSync(join(out, 'empty.ts'), `export {}\n`)
for (const size of SIZES) {
  writeFileSync(join(out, `schema-${size}.ts`), schemaSource(size))
  writeFileSync(join(out, `queries-${size}.ts`), queriesSource(size))
}

let failed = false
for (const compiler of COMPILERS) {
  const version = execFileSync(compiler.command, [...compiler.args, '--version'], { cwd: here })
    .toString()
    .trim()
  const best = (files) => Math.min(check(compiler, files), check(compiler, files))
  const baseline = best(['empty.ts'])
  console.log(`${compiler.name} (${version}), baseline (empty program): ${baseline.toFixed(2)}s`)
  for (const size of SIZES) {
    const schemaOnly = best([`schema-${size}.ts`]) - baseline
    const withQueries = best([`schema-${size}.ts`, `queries-${size}.ts`]) - baseline
    const ok = withQueries <= BUDGET[size]
    if (!ok) failed = true
    console.log(
      `  ${String(size).padStart(3)} types: schema ${schemaOnly.toFixed(2)}s, schema and queries ${withQueries.toFixed(2)}s (budget ${BUDGET[size]}s) ${ok ? 'ok' : 'OVER BUDGET'}`,
    )
  }
}
if (failed) process.exit(1)
