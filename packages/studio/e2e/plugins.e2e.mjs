/**
 * Checks a project's own Studio build in a browser: `vandra.studio.tsx` from
 * `test/fixtures/plugin-project` built by `createStudioServer` in watch mode,
 * as `vandra dev` runs it, beside `@vandracms/server`'s routes on one origin.
 * A plugin's tool, document view and slot override are drawn, the theme's
 * page background is set before the Studio renders, and a change to a
 * plugin's file reloads the open page. Run `pnpm build` first.
 */
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { defineSchema, defineType, f } from '@vandracms/core'
import { createHandler } from '@vandracms/server'
import { memoryStore } from '@vandracms/store-memory'
import { chromium } from 'playwright'
import { createStudioServer } from '../dist/serve.js'

const schema = defineSchema({
  types: [defineType({ name: 'note', fields: { title: f.string().required(), text: f.string() } })],
})
const handler = createHandler({ schema, store: memoryStore() }, { mode: 'local' })
const projectDir = await mkdtemp(join(tmpdir(), 'vandra-plugins-e2e-'))
await cp(join(import.meta.dirname, '../test/fixtures/plugin-project'), projectDir, { recursive: true })
const studio = await createStudioServer({
  basePath: '/studio',
  apiBasePath: '/',
  projectDir,
  studioConfig: join(projectDir, 'vandra.studio.tsx'),
  watch: true,
  log: () => {},
})

const server = createServer(async (req, res) => {
  const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : Readable.toWeb(req)
  const request = new Request(`http://localhost${req.url}`, {
    method: req.method,
    headers: req.headers,
    body,
    duplex: 'half',
  })
  const response = (await studio.handle(request)) ?? (await handler(request))
  res.writeHead(response.status, Object.fromEntries(response.headers))
  if (response.body && response.headers.get('content-type') === 'text/event-stream') {
    // The reload stream stays open.
    Readable.fromWeb(response.body).pipe(res)
    return
  }
  res.end(Buffer.from(await response.arrayBuffer()))
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const origin = `http://localhost:${server.address().port}`

const browser = await chromium.launch()
const page = await browser.newPage({ colorScheme: 'light' })
page.setDefaultTimeout(8000)
const problems = []
page.on('pageerror', (error) => problems.push(String(error)))
page.on('console', (m) => process.env.DEBUG_E2E && console.log('console:', m.text()))
let failed = false
try {
  await page.goto(`${origin}/studio/`)
  await page.waitForSelector('[data-testid="plugin-shell"] .vs-rail')
  if ((await page.title()) !== 'Acme Studio') throw new Error(`the page title is "${await page.title()}"`)
  const background = await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor)
  if (background !== 'rgb(253, 246, 227)') throw new Error(`the page background is ${background}`)
  console.log("✓ the project's Studio loads with the plugin's Shell override and the theme's background")

  await page.getByRole('link', { name: 'Stats' }).click()
  await page.waitForSelector('[data-testid="stats-tool"]')
  const types = await page.getByTestId('type-count').textContent()
  if (!/^\d+ types$/.test(types ?? '')) throw new Error(`the tool shows "${types}"`)
  await page.getByRole('button', { name: 'Detail' }).click()
  await page.waitForFunction(() => window.location.hash === '#/tool/stats/detail')
  await page.waitForFunction(
    () => document.querySelector('[data-testid="tool-route"]')?.textContent === 'detail',
  )
  console.log('✓ a plugin tool is on the rail, gets the manifest, and owns the address below it')

  await page.getByRole('link', { name: 'Content', exact: true }).click()
  await page.getByRole('link', { name: /^Note\b/ }).click()
  await page.getByRole('button', { name: 'New note' }).click()
  await page.locator('[data-field="title"] input').pressSequentially('Three little words', { delay: 10 })
  await page.waitForFunction(() => window.location.hash.startsWith('#/doc/'))
  await page.waitForFunction(
    () => document.querySelector('[data-testid="save-state"]')?.textContent === 'Saved',
  )
  await page.getByRole('tab', { name: 'Word count' }).click()
  await page.waitForFunction(() => /^#\/doc\/[^/]+\/view\/word-count$/.test(window.location.hash))
  const count = await page.getByTestId('word-count').textContent()
  if (count !== '3 words') throw new Error(`the view shows "${count}"`)
  await page.getByRole('tab', { name: 'Edit', exact: true }).click()
  await page.waitForSelector('[data-field="title"] input')
  console.log('✓ a plugin view is a tab under the document title, and reads the document')

  const palette = async (query) => {
    await page.keyboard.press('ControlOrMeta+k')
    await page.getByRole('combobox').fill(query)
    // Clicked by name: Enter would run the first match, such as a view whose document title holds the same words.
    await page.getByRole('option', { name: new RegExp(`^${query}`) }).click()
  }
  const toast = (text) =>
    page
      .waitForFunction(
        (want) => [...document.querySelectorAll('.vs-toast')].some((t) => t.textContent?.includes(want)),
        text,
      )
      .catch(async () => {
        const shown = await page.evaluate(() =>
          [...document.querySelectorAll('.vs-toast')].map((t) => t.textContent),
        )
        throw new Error(`no toast "${text}"; shown: ${JSON.stringify(shown)}`)
      })
  await palette('Count words')
  await toast('3 words in the title')
  await palette('Say hello')
  await toast('Hello from notes')
  await palette('Break on purpose')
  await toast('The command “Break on purpose” failed: it broke')
  await page.getByRole('link', { name: 'Stats' }).click()
  await page.waitForSelector('[data-testid="stats-tool"]')
  await page.keyboard.press('ControlOrMeta+k')
  await page.getByRole('combobox').fill('Count words')
  if ((await page.getByRole('option', { name: /Count words/ }).count()) !== 0)
    throw new Error('a document command is offered with no document open')
  await page.keyboard.press('Escape')
  await page.getByRole('link', { name: 'Content', exact: true }).click()
  await page.getByRole('link', { name: /^Note\b/ }).click()
  await page.getByRole('link', { name: /Three little words/ }).click()
  await page.waitForSelector('[data-field="title"] input')
  console.log(
    '✓ plugin commands are in the palette, a document one only with its document open, and a failure is a toast',
  )

  const file = join(projectDir, 'studio', 'WordCount.tsx')
  const source = await readFile(file, 'utf8')
  await page.getByRole('tab', { name: 'Word count' }).click()
  await page.getByTestId('word-count').waitFor()
  await writeFile(file, source.replace('words`', 'words counted`'))
  await page.waitForFunction(
    () => document.querySelector('[data-testid="word-count"]')?.textContent === '3 words counted',
    null,
    { timeout: 15000 },
  )
  console.log('✓ changing a plugin file rebuilds the Studio and reloads the open page')

  if (problems.length) throw new Error(problems.join(' | '))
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
server.closeAllConnections?.()
server.close()
await studio.close()
await rm(projectDir, { recursive: true, force: true })
process.exit(failed ? 1 : 0)
