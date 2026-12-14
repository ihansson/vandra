/**
 * Checks the prebuilt Studio against the real HTTP server: the static files
 * from `dist/app` beside `@vandra/server`'s routes on one origin, as `vandra
 * dev` will serve them. Run `pnpm build` first.
 */
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname, join } from 'node:path'
import { Readable } from 'node:stream'
import { defineSchema, defineType, f } from '@vandra/core'
import { createHandler } from '@vandra/server'
import { memoryStore } from '@vandra/store-memory'
import { chromium } from 'playwright'

const schema = defineSchema({
  types: [defineType({ name: 'note', fields: { title: f.string().required(), text: f.string() } })],
})
const store = memoryStore()
const handler = createHandler({ schema, store }, { mode: 'local' })
const app = join(import.meta.dirname, '../dist/app')
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost')
  if (req.method === 'GET' && !url.pathname.startsWith('/v1/')) {
    const file = url.pathname === '/' ? '/index.html' : url.pathname
    try {
      res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' })
      return res.end(await readFile(join(app, file)))
    } catch {
      res.writeHead(404)
      return res.end()
    }
  }
  const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : Readable.toWeb(req)
  const response = await handler(
    new Request(`http://localhost${req.url}`, {
      method: req.method,
      headers: req.headers,
      body,
      duplex: 'half',
    }),
  )
  res.writeHead(response.status, Object.fromEntries(response.headers))
  res.end(Buffer.from(await response.arrayBuffer()))
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const origin = `http://localhost:${server.address().port}`

const browser = await chromium.launch()
const page = await browser.newPage()
page.setDefaultTimeout(8000)
const problems = []
page.on('pageerror', (error) => problems.push(String(error)))
let failed = false
try {
  await page.goto(origin)
  await page.getByRole('button', { name: 'New note' }).click()
  await page.locator('[data-field="title"] input').pressSequentially('Written over HTTP', { delay: 10 })
  await page.waitForFunction(() => window.location.hash.startsWith('#/doc/'))
  await page.waitForFunction(
    () => document.querySelector('[data-testid="save-state"]')?.textContent === 'Saved',
  )
  await page.getByRole('button', { name: 'Publish', exact: true }).click()
  await page.waitForFunction(
    () => document.querySelector('[data-testid="status"]')?.textContent === 'Published',
  )
  const published = store.snapshot().published
  if (published.length !== 1 || published[0].title !== 'Written over HTTP')
    throw new Error(`the store holds ${JSON.stringify(published)}`)
  if (problems.length) throw new Error(problems.join(' | '))
  console.log('✓ the prebuilt Studio creates, saves and publishes through the HTTP server')
} catch (error) {
  failed = true
  console.log(
    `✗ ${String(error.message ?? error)
      .split('\n')
      .slice(0, 3)
      .join(' ')}`,
  )
}
await browser.close()
server.close()
process.exit(failed ? 1 : 0)
