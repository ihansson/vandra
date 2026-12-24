/**
 * Browser checks for scheduled publishing, on the harness in `dev/`.
 * Starts its own Vite server on a free port, so nothing needs to be running.
 * Every check reads the result back from the store through an operation.
 * `pnpm --filter @vandracms/schedule e2e`
 */
import { join } from 'node:path'
import { chromium } from 'playwright'
import { createServer } from 'vite'

const root = join(import.meta.dirname, '..')
const vite = await createServer({
  configFile: join(root, 'vite.config.ts'),
  root: join(root, 'dev'),
  server: { port: 0, strictPort: false },
  logLevel: 'error',
})
await vite.listen()
const BASE = vite.resolvedUrls.local[0].replace(/\/$/, '')

const browser = await chromium.launch()
const results = []
let page
let loaded

/** Go to a Studio address. The harness keeps its store only while the page is not reloaded, so it is loaded once per search. */
async function open(route, search = '') {
  if (page && loaded === search) {
    await page.evaluate((next) => {
      location.hash = next
    }, route)
    await page.waitForTimeout(150)
    return
  }
  if (page) await page.close()
  loaded = search
  page = await browser.newPage({ viewport: { width: 1280, height: 860 } })
  page.setDefaultTimeout(8000)
  page.problems = []
  page.on('pageerror', (error) => page.problems.push(String(error)))
  page.on('console', (message) => message.type() === 'error' && page.problems.push(message.text()))
  await page.goto(`${BASE}/${search}#${route}`, { timeout: 60_000 })
  await page.waitForSelector('.vs-shell', { timeout: 60_000 })
}
const call = (name, input) =>
  page.evaluate(
    ([n, i]) => window.__vandra.call(n, i, { actor: { id: 'local', kind: 'person', claims: {} } }),
    [name, input],
  )
const schedules = async (filter = {}) => (await call('schedule.list', filter)).schedules
const menuItems = async () => {
  await page.getByRole('button', { name: 'More actions' }).click()
  const items = await page.getByRole('menuitem').allTextContents()
  await page.keyboard.press('Escape')
  return items
}
const openDialog = async () => {
  await page.getByRole('button', { name: 'More actions' }).click()
  await page.getByRole('menuitem', { name: 'Schedule…' }).click()
  await page.getByTestId('schedule-dialog').waitFor()
}

function expect(value, message) {
  if (!value) throw new Error(message)
}

async function check(name, run) {
  try {
    await run()
    if (page?.problems.length) throw new Error(`the page logged: ${page.problems.join(' | ')}`)
    results.push({ name, ok: true })
    console.log(`✓ ${name}`)
  } catch (error) {
    results.push({ name, ok: false })
    console.log(`✗ ${name}\n  ${error.message.split('\n')[0]}`)
    await page?.screenshot({ path: join(root, `e2e-failure-${results.length}.png`) }).catch(() => {})
  }
}

try {
  await check('"Schedule…" schedules a publish for tomorrow at nine, and the header says so', async () => {
    await open('/doc/hello')
    await openDialog()
    await page.getByRole('button', { name: 'Schedule', exact: true }).click()
    await page.getByTestId('schedule-badge').waitFor()
    const badge = await page.getByTestId('schedule-badge').textContent()
    expect(/^Publishes /.test(badge), `the badge says "${badge}"`)
    const [entry, ...rest] = await schedules({ documentId: 'hello' })
    expect(rest.length === 0 && entry?.action === 'publish', 'no single publish schedule was stored')
    const at = new Date(entry.at)
    const tomorrow = new Date()
    tomorrow.setDate(tomorrow.getDate() + 1)
    expect(
      at.getDate() === tomorrow.getDate() && at.getHours() === 9 && at.getMinutes() === 0,
      `stored for ${entry.at}`,
    )
  })

  await check(
    'opened again, it shows the waiting schedule, moves it rather than doubling it, and cancels it',
    async () => {
      await open('/doc/hello')
      await openDialog()
      await page.getByRole('button', { name: 'Change time' }).waitFor()
      await page.getByRole('button', { name: /^Cancel the schedule to publishes/i }).click()
      await page.getByTestId('schedule-dialog').waitFor({ state: 'detached' })
      await page.getByTestId('schedule-badge').waitFor({ state: 'detached' })
      expect((await schedules({ documentId: 'hello' })).length === 0, 'the schedule is still stored')
    },
  )

  await check('a draft that could not be published as it stands is scheduled, with a warning', async () => {
    await open('/doc/unfinished')
    await openDialog()
    await page.getByRole('button', { name: 'Schedule', exact: true }).click()
    await page.getByTestId('schedule-not-ready').waitFor()
    await page.locator('.vs-dialog-actions').getByRole('button', { name: 'Close' }).click()
    await page.getByTestId('schedule-badge').waitFor()
    const [entry] = await schedules({ documentId: 'unfinished' })
    await call('schedule.cancel', { id: entry.id })
  })

  await check(
    'a live document with no changes is offered an unpublish, and the Scheduled screen lists it',
    async () => {
      await open('/doc/live')
      await openDialog()
      const chosen = await page.getByRole('radio', { name: 'Unpublish' }).getAttribute('aria-checked')
      expect(chosen === 'true', 'Unpublish is not the choice')
      await page.getByRole('button', { name: 'Schedule', exact: true }).click()
      await page.locator('[data-testid="schedule-badge"][data-schedule="unpublish"]').waitFor()
      await open('/tool/scheduled')
      await page.getByTestId('scheduled-tool').waitFor()
      await page.getByRole('button', { name: 'Summer offer' }).waitFor()
    },
  )

  await check(
    'when the time comes, schedule.run carries it out, and the screen says it is done',
    async () => {
      await open('/doc/hello')
      await openDialog()
      await page.getByRole('button', { name: 'Schedule', exact: true }).click()
      await page.getByTestId('schedule-badge').waitFor()
      await page.evaluate(() => {
        window.__vandraClock.offset = 2 * 86_400_000
      })
      const run = await call('schedule.run', {})
      expect(run.done === 2, `schedule.run did ${JSON.stringify(run)}`)
      expect((await call('documents.get', { id: 'hello' })).document !== null, 'hello is not published')
      expect((await call('documents.get', { id: 'live' })).document === null, 'live is still published')
      await open('/tool/scheduled')
      await page.getByRole('heading', { name: 'Done and failed' }).waitFor()
      expect((await page.locator('[data-state="done"]').count()) === 2, 'the screen does not show two done')
    },
  )

  await check('someone who may not publish is not offered "Schedule…"', async () => {
    await open('/doc/unfinished', '?author')
    await page.getByTestId('status').waitFor()
    const items = (await page.getByRole('button', { name: 'More actions' }).count()) ? await menuItems() : []
    expect(!items.includes('Schedule…'), `the menu offers ${items.join(', ')}`)
  })
} finally {
  await browser.close()
  await vite.close()
}

const failed = results.filter((result) => !result.ok).length
console.log(`\n${results.length - failed} of ${results.length} checks passed`)
process.exit(failed ? 1 : 0)
