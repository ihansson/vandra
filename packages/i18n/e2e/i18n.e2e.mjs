/**
 * Browser checks for the translation workflow, on the harness in `dev/`.
 * Starts its own Vite server on a free port, so nothing needs to be running.
 * Every check reads the result back from the store through an operation.
 * `pnpm --filter @vandracms/i18n e2e`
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

async function open(route, scheme = 'light') {
  if (page) await page.close()
  page = await browser.newPage({ viewport: { width: 1200, height: 900 }, colorScheme: scheme })
  page.setDefaultTimeout(8000)
  page.problems = []
  page.on('pageerror', (error) => page.problems.push(String(error)))
  page.on('console', (message) => message.type() === 'error' && page.problems.push(message.text()))
  await page.goto(`${BASE}/#${route}`)
  await page.waitForSelector('.vs-shell')
}
const call = (name, input) =>
  page.evaluate(
    ([n, i]) => window.__vandra.call(n, i, { actor: { id: 'local', kind: 'person', claims: {} } }),
    [name, input],
  )
const get = async (id) => (await call('documents.get', { id, perspective: 'draft' })).document
const stateOf = (locale) =>
  page
    .getByRole('row')
    .filter({ has: page.getByText(locale, { exact: true }) })
    .locator('[data-state]')
    .first()
    .getAttribute('data-state')
const waitState = (locale, state) =>
  page.waitForFunction(
    ([l, s]) =>
      [...document.querySelectorAll('[data-testid="translations-view"] tbody tr')].some(
        (row) => row.textContent.includes(l) && row.querySelector(`[data-state="${s}"]`),
      ),
    [locale, state],
  )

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
  await check('the Translations tab is on translated types only', async () => {
    await open('/doc/about-de')
    await page.getByRole('tab', { name: 'Translations' }).waitFor()
    await open('/doc/ada')
    await page.getByRole('tab', { name: 'Edit' }).waitFor()
    if (await page.getByRole('tab', { name: 'Translations' }).count())
      throw new Error('a person has a Translations tab')
  })

  await check('a translation shows every language, and is out of date after its source changed', async () => {
    await open('/doc/about-de/view/translations')
    await page.getByTestId('translations-view').waitFor()
    for (const [locale, state] of [
      ['EN', 'source'],
      ['DE', 'stale'],
      ['FR', 'missing'],
    ]) {
      const found = await stateOf(locale.toLowerCase())
      if (found !== state) throw new Error(`${locale} is ${found}, not ${state}`)
    }
    await page.getByText('The English version changed after this translation did.').waitFor()
  })

  await check(
    'editing the target beside the source saves it, and the translation is up to date',
    async () => {
      await open('/doc/about-de/view/translations')
      const compare = page.getByTestId('translations-compare')
      await compare.waitFor()
      if ((await compare.getAttribute('data-target')) !== 'de') throw new Error('German is not the target')
      const intro = page.getByRole('textbox', { name: 'Intro in German' })
      await intro.fill('Wer wir sind, und was wir tun.')
      await intro.blur()
      await compare.getByText('Saved', { exact: true }).waitFor()
      const doc = await get('about-de')
      if (doc.intro !== 'Wer wir sind, und was wir tun.') throw new Error(`intro is "${doc.intro}"`)
      await waitState('de', 'done')
    },
  )

  await check('copy source fills the target with the source text', async () => {
    await open('/doc/about-de/view/translations')
    await page.getByRole('button', { name: 'Copy the English title' }).click()
    await page.getByTestId('translations-compare').getByText('Saved', { exact: true }).waitFor()
    const doc = await get('about-de')
    if (doc.title !== 'About us') throw new Error(`title is "${doc.title}"`)
  })

  await check('a missing language is translated from the tab, and opens beside its source', async () => {
    await open('/doc/about/view/translations')
    await page
      .getByRole('row')
      .filter({ hasText: 'French' })
      .getByRole('button', { name: 'Translate' })
      .click()
    await waitState('fr', 'done')
    const fr = await get('about-fr')
    if (fr?._locale !== 'fr' || fr._translationKey !== 'about') throw new Error('no French version')
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="translations-compare"]')?.getAttribute('data-target') === 'fr',
    )
    await page.getByRole('textbox', { name: 'Title in French' }).waitFor()
  })

  await check('localised fields show the empty ones, and are filled in place', async () => {
    await open('/doc/settings/view/translations')
    await page.getByTestId('translations-view').waitFor()
    if ((await stateOf('de')) !== 'partial') throw new Error('German is not incomplete')
    const tagline = page.getByRole('textbox', { name: 'Tagline in German' })
    await tagline.fill('Wir machen Dinge')
    await tagline.blur()
    await waitState('de', 'done')
    const doc = await get('settings')
    if (doc.tagline?.de !== 'Wir machen Dinge' || doc.tagline?.en !== 'We make things')
      throw new Error(`tagline is ${JSON.stringify(doc.tagline)}`)
  })

  await check(
    'the Translations screen lists what needs work and keeps its filter in the address',
    async () => {
      await open('/')
      await page.locator('.vs-rail a[href="#/tool/translations"]').first().click()
      await page.getByTestId('translations-tool').waitFor()
      await page.getByTestId('translations-summary').waitFor()
      await page.getByRole('button', { name: 'Pricing' }).waitFor()
      await page.getByRole('combobox', { name: 'Language' }).click()
      await page.getByRole('option', { name: 'French (fr)' }).click()
      await page.waitForFunction(() => window.location.hash === '#/tool/translations/todo/fr')
      await page.getByRole('combobox', { name: 'Show' }).click()
      await page.getByRole('option', { name: 'Missing' }).click()
      await page.waitForFunction(() => window.location.hash === '#/tool/translations/missing/fr')
      await page.getByRole('button', { name: 'Pricing' }).click()
      await page.waitForFunction(() => window.location.hash === '#/doc/pricing/view/translations')
      await page.getByTestId('translations-view').waitFor()
    },
  )

  await check('both colour schemes draw the screens without errors', async () => {
    await open('/tool/translations/all', 'dark')
    await page.getByTestId('translations-tool').waitFor()
    await page.getByRole('button', { name: 'About us' }).waitFor()
    await open('/doc/about-de/view/translations', 'dark')
    await page.getByTestId('translations-compare').waitFor()
  })
} finally {
  await browser.close()
  await vite.close()
}

const failed = results.filter((result) => !result.ok).length
console.log(`\n${results.length - failed} of ${results.length} checks passed`)
process.exit(failed ? 1 : 0)
