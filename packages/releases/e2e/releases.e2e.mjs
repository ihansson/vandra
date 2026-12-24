/**
 * Browser checks for releases, on the harness in `dev/`: the Studio over
 * HTTP to a server with the plugin, as Ada (who may publish) and Ben (who
 * may not). A release started from a document, the header badge, the
 * Releases screen, the publish dialog saying what is not ready and fixing
 * it, publishing three documents that reference each other, a document in a
 * release refused alone, scheduling, one preview link for the whole
 * release, axe on the screen and every dialog in light and dark and both
 * densities, and every word from a catalogue.
 * Starts its own Vite server on a free port, so nothing needs to be running.
 * `pnpm --filter @vandracms/releases e2e`
 */
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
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

const AXE = await readFile(createRequire(join(root, 'package.json')).resolve('axe-core/axe.min.js'), 'utf8')
const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa']

const browser = await chromium.launch()
const results = []
const pages = []

/** A page signed in as one person. Each person's window is a context of its own. */
async function as(who, route, { scheme = 'light', density = 'compact', search = '' } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: scheme })
  await context.addInitScript(
    ([s, d]) => {
      localStorage.setItem('vandra.scheme', s)
      localStorage.setItem('vandra.density', d)
    },
    [scheme, density],
  )
  const page = await context.newPage()
  page.setDefaultTimeout(8000)
  page.problems = []
  page.on('pageerror', (error) => page.problems.push(String(error)))
  page.on('console', (message) => {
    // A refused call shows in the page as a banner, which the checks read; the browser also logs its status.
    // A person has no page to preview, which the Studio asks once and hears 501.
    if (message.type() === 'error' && !/status of (409|501)/.test(message.text()))
      page.problems.push(message.text())
  })
  await page.goto(`${BASE}/?as=${who}${search}#${route}`, { timeout: 60_000 })
  await page.waitForSelector('.vs-shell', { timeout: 60_000 })
  pages.push(page)
  return page
}

async function closeAll() {
  for (const page of pages.splice(0)) await page.context().close()
}

/** Calls the server as Ada, outside any page. */
async function call(name, input, who = 'ada') {
  const response = await fetch(`${BASE}/v1/op/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer dev-${who}` },
    body: JSON.stringify(input),
  })
  const body = await response.json()
  if (!response.ok) throw new Error(`${name}: ${body.error?.message ?? response.status}`)
  return body
}
const releasesNow = async () => (await call('releases.list', {})).releases
const publishedCopy = async (id) => (await call('documents.get', { id, perspective: 'published' })).document

async function axe(page, what) {
  await page.waitForTimeout(200)
  if (!(await page.evaluate(() => 'axe' in window))) await page.addScriptTag({ content: AXE })
  const found = await page.evaluate(
    (tags) =>
      window.axe
        .run(document, { runOnly: { type: 'tag', values: tags }, resultTypes: ['violations'] })
        .then((r) =>
          r.violations.map(
            (v) =>
              `${v.id} (${v.nodes.length}): ${v.help} — ${v.nodes
                .slice(0, 3)
                .map((n) => n.target.join(' '))
                .join(', ')}`,
          ),
        ),
    WCAG,
  )
  if (found.length) throw new Error(`axe on ${what}: ${found.join(' | ')}`)
}

function expect(value, message) {
  if (!value) throw new Error(message)
}

async function check(name, run) {
  try {
    await run()
    for (const page of pages)
      if (page.problems.length) throw new Error(`the page logged: ${page.problems.join(' | ')}`)
    results.push({ name, ok: true })
    console.log(`✓ ${name}`)
  } catch (error) {
    results.push({ name, ok: false })
    console.log(`✗ ${name}\n  ${error.message.split('\n')[0]}`)
    await pages
      .at(-1)
      ?.screenshot({ path: join(root, `e2e-failure-${results.length}.png`) })
      .catch(() => {})
  } finally {
    await closeAll()
  }
}

const actions = async (page) => {
  await page.getByRole('button', { name: 'More actions' }).click()
}
const openRelease = async (page, title) => {
  await page.getByTestId('releases-tool').getByRole('button', { name: title, exact: true }).click()
  await page.getByTestId('release-screen').waitFor()
}

try {
  await check('"Add to release…" starts a release, and the header names it', async () => {
    const page = await as('ben', '/doc/home')
    await actions(page)
    await page.getByRole('menuitem', { name: 'Add to release…' }).click()
    const dialog = page.getByTestId('release-dialog')
    await dialog.getByText('There are no open releases. Name a new one.').waitFor()
    await dialog.getByRole('textbox', { name: 'Title' }).fill('Spring launch')
    await page.getByRole('button', { name: 'Add', exact: true }).click()
    await page.getByText('Added to Spring launch').waitFor()
    const badge = page.getByTestId('release-badge')
    await badge.waitFor()
    expect(
      (await badge.textContent()) === 'In Spring launch',
      `the badge reads "${await badge.textContent()}"`,
    )
    const [release] = await releasesNow()
    expect(release?.title === 'Spring launch' && release.documents.join() === 'home', 'saved with the page')
  })

  await check('a second document joins the open release; the dialog then says where it is', async () => {
    const page = await as('ben', '/doc/grace')
    await actions(page)
    await page.getByRole('menuitem', { name: 'Add to release…' }).click()
    await page.getByRole('radio', { name: 'Spring launch' }).waitFor()
    expect(await page.getByRole('radio', { name: 'Spring launch' }).isChecked(), 'the open release is chosen')
    await page.getByRole('button', { name: 'Add', exact: true }).click()
    await page.getByTestId('release-badge').waitFor()
    await actions(page)
    await page.getByRole('menuitem', { name: 'Add to release…' }).click()
    await page.getByText('This document is in Spring launch.').waitFor()
    await page.getByRole('button', { name: 'Open release' }).click()
    await page.getByTestId('release-screen').waitFor()
    expect(page.url().includes('/tool/releases/release-'), `went to ${page.url()}`)
  })

  await check('Ben may not publish: no Publish or Schedule on the release', async () => {
    const page = await as('ben', '/tool/releases')
    await openRelease(page, 'Spring launch')
    await page.getByRole('row', { name: /Home page/ }).waitFor()
    expect((await page.getByRole('button', { name: 'Publish…' }).count()) === 0, 'Ben is offered Publish')
    expect((await page.getByRole('button', { name: 'Schedule…' }).count()) === 0, 'Ben is offered Schedule')
    expect((await page.getByRole('button', { name: 'Preview' }).count()) === 1, 'Ben may preview')
  })

  await check('a document in a release is not published alone; the Studio offers the rest', async () => {
    const page = await as('ada', '/doc/grace')
    await page.getByRole('textbox', { name: 'Name' }).waitFor()
    await page.getByRole('button', { name: 'Publish', exact: true }).click()
    const offer = page.getByRole('button', { name: 'Publish together with 1 linked document' })
    await offer.waitFor()
    await page.getByText('is in the release "Spring launch"', { exact: false }).waitFor()
    expect((await publishedCopy('grace')) === null, 'it was published alone')
  })

  await check('publishing says what is not ready, and adds what is missing', async () => {
    const page = await as('ada', '/tool/releases')
    await openRelease(page, 'Spring launch')
    await page.getByRole('button', { name: 'Publish…' }).click()
    const notReady = page.getByTestId('release-not-ready')
    await notReady.waitFor()
    await notReady.getByRole('button', { name: 'Hello world' }).waitFor()
    expect(
      await page.getByRole('button', { name: 'Publish now' }).isDisabled(),
      'Publish now is offered while not ready',
    )
    await notReady.getByRole('button', { name: 'Add it to the release' }).click()
    await page.getByText('These 3 documents are published together', { exact: false }).waitFor()
    await page.getByRole('button', { name: 'Publish now' }).click()
    await page.getByText('Spring launch published').waitFor()
    await page.getByTestId('release-screen').locator('[data-state="published"]').waitFor()
    for (const id of ['home', 'hello', 'grace']) expect(await publishedCopy(id), `${id} is not published`)
    const doc = await as('ada', '/doc/home')
    await doc.getByRole('textbox', { name: 'Title' }).waitFor()
    expect((await doc.getByTestId('release-badge').count()) === 0, 'a published release leaves no badge')
  })

  await check('schedule a release, see it in the header, and take the time off', async () => {
    const page = await as('ada', '/tool/releases')
    await page.getByRole('button', { name: 'New release' }).click()
    await page.getByTestId('release-details-dialog').getByRole('textbox', { name: 'Title' }).fill('Autumn')
    await page.getByRole('button', { name: 'Create release' }).click()
    await page.getByTestId('release-screen').getByRole('heading', { name: 'Autumn' }).waitFor()
    await page.getByText('No documents yet').waitFor()
    const id = page.url().split('/tool/releases/')[1]
    await call('releases.add', { id, documents: ['alan'] })
    await page.reload()
    await page.getByRole('row', { name: /Alan Turing/ }).waitFor()
    await page.getByRole('button', { name: 'Schedule…' }).click()
    await page.getByTestId('release-schedule-dialog').waitFor()
    await page.getByRole('button', { name: 'Schedule', exact: true }).click()
    await page.getByText('Scheduled to publish', { exact: false }).waitFor()
    await page.getByTestId('release-screen').locator('[data-state="scheduled"]').waitFor()
    const doc = await as('ada', '/doc/alan')
    const badge = doc.getByTestId('release-badge')
    await badge.waitFor()
    expect(
      /^In Autumn, publishes /.test(await badge.textContent()),
      `the badge reads "${await badge.textContent()}"`,
    )
    await page.getByRole('button', { name: 'Unschedule' }).click()
    await page.getByText('Schedule taken off').waitFor()
    await page.getByTestId('release-screen').locator('[data-state="open"]').waitFor()
  })

  await check('cancelling its schedule on the Scheduled screen takes the time off the release', async () => {
    await call('documents.create', { type: 'person', id: 'zoe', document: { name: 'Zoe' } })
    const { release } = await call('releases.create', { title: 'Called off', documents: ['zoe'] })
    await call('releases.schedule', { id: release.id, at: new Date(Date.now() + 3_600_000).toISOString() })
    const page = await as('ada', '/tool/scheduled')
    const row = page.getByTestId('scheduled-tool').getByRole('row').filter({ hasText: 'Zoe' })
    await row.getByRole('button', { name: /cancel/i }).click()
    await row.waitFor({ state: 'detached' })
    await page.evaluate((id) => {
      window.location.hash = `/tool/releases/${id}`
    }, release.id)
    await page.getByTestId('release-screen').waitFor()
    await page.waitForTimeout(500)
    expect(
      (await page.getByTestId('release-screen').locator('[data-state="scheduled"]').count()) === 0,
      'the release still says it is scheduled',
    )
    await call('releases.archive', { id: release.id })
    await call('documents.delete', { id: 'zoe' })
  })

  await check('a release that is not ready cannot be scheduled', async () => {
    const id = (await releasesNow()).find((one) => one.title === 'Autumn').id
    await call('releases.add', { id, documents: ['draft'] })
    const page = await as('ada', `/tool/releases/${id}`)
    await page.getByRole('button', { name: 'Schedule…' }).click()
    await page.getByRole('button', { name: 'Schedule', exact: true }).click()
    await page
      .getByTestId('release-schedule-dialog')
      .getByText('cannot be scheduled', { exact: false })
      .waitFor()
  })

  await check('one preview link shows every draft in the release', async () => {
    const id = (await releasesNow()).find((one) => one.title === 'Autumn').id
    await call('releases.remove', { id, documents: ['draft'] })
    await call('documents.create', {
      type: 'post',
      id: 'sequel',
      document: { title: 'The sequel', slug: 'sequel', author: { _ref: 'alan' } },
    })
    await call('releases.add', { id, documents: ['sequel'] })
    const page = await as('ada', `/tool/releases/${id}`)
    await page.getByRole('button', { name: 'Preview' }).click()
    const dialog = page.getByTestId('release-preview-dialog')
    await dialog.getByText('It opens the page of The sequel.').waitFor()
    const href = await page.getByRole('link', { name: 'Open preview' }).getAttribute('href')
    const token = new URL(href).searchParams.get('vandra-preview')
    expect(href.includes('/site/blog/sequel?'), `the link is ${href}`)
    const read = await fetch(`${BASE}/v1/op/documents.get`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ id: 'alan', perspective: 'draft' }),
    }).then((response) => response.json())
    expect(read.document?.name === 'Alan Turing', 'the link reads the other draft in the release')
  })

  for (const [scheme, density] of [
    ['light', 'compact'],
    ['dark', 'compact'],
    ['light', 'comfortable'],
    ['dark', 'comfortable'],
  ])
    await check(`axe: the screen, its dialogs, the action and the badge, ${scheme}, ${density}`, async () => {
      const page = await as('ada', '/tool/releases', { scheme, density })
      await page.getByTestId('releases-tool').getByRole('table').first().waitFor()
      await page.getByRole('button', { name: /published or archived/ }).click()
      await axe(page, 'the list')
      await openRelease(page, 'Autumn')
      await axe(page, 'a release')
      for (const [button, testid] of [
        ['Publish…', 'release-publish-dialog'],
        ['Schedule…', 'release-schedule-dialog'],
        ['Preview', 'release-preview-dialog'],
        ['Edit details…', 'release-details-dialog'],
        ['Archive…', 'release-archive-dialog'],
      ]) {
        await page.getByRole('button', { name: button, exact: true }).click()
        await page.getByTestId(testid).waitFor()
        await page.waitForTimeout(300)
        await axe(page, `the ${button} dialog`)
        await page.keyboard.press('Escape')
        await page.getByTestId(testid).waitFor({ state: 'detached' })
      }
      const doc = await as('ada', '/doc/sequel', { scheme, density })
      await doc.getByTestId('release-badge').waitFor()
      await axe(doc, 'the header badge')
      await actions(doc)
      await doc.getByRole('menuitem', { name: 'Add to release…' }).click()
      await doc.getByTestId('release-dialog').waitFor()
      await axe(doc, 'the action')
    })

  await check('keyboard only: add a document to a release and take it out', async () => {
    const page = await as('ada', '/doc/draft')
    await page.getByRole('button', { name: 'More actions' }).focus()
    await page.keyboard.press('Enter')
    await page.getByRole('menuitem', { name: 'Add to release…' }).focus()
    await page.keyboard.press('Enter')
    await page.getByTestId('release-dialog').waitFor()
    await page.getByRole('radio', { name: 'Autumn' }).focus()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    expect(
      (await page.evaluate(() => document.activeElement?.textContent)) === 'Add',
      'Tab reaches Add after the choice',
    )
    await page.keyboard.press('Enter')
    await page.getByTestId('release-badge').waitFor()
    const id = (await releasesNow()).find((one) => one.title === 'Autumn').id
    const screen = await as('ada', `/tool/releases/${id}`)
    const out = screen.getByRole('button', { name: 'Take out Half written' })
    await out.focus()
    await screen.keyboard.press('Enter')
    await screen.getByRole('row', { name: /Half written/ }).waitFor({ state: 'detached' })
  })

  await check('every word comes from a catalogue', async () => {
    const id = (await releasesNow()).find((one) => one.title === 'Autumn').id
    const page = await as('ada', `/tool/releases/${id}`, { search: '&locale=pseudo' })
    await page.getByTestId('release-screen').waitFor()
    const content = new Set([
      'Autumn',
      'Spring launch',
      'Ada Lovelace',
      'Alan Turing',
      'The sequel',
      'Grace Hopper',
      'Hello world',
      'Home page',
      'Person',
      'Post',
      'Page',
      'Dec',
      'Jan',
      'AM',
      'PM',
      'Mon',
      'Tue',
      'Wed',
      'Thu',
      'Fri',
      'Sat',
      'Sun',
    ])
    const scopes = ['[data-testid="release-screen"]']
    const missed = async () =>
      page.evaluate(
        ([known, selectors]) => {
          const own = new Set(known)
          const texts = []
          for (const root of document.querySelectorAll(selectors.join(', '))) {
            const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
            while (walker.nextNode()) {
              if (walker.currentNode.parentElement?.closest('style, time')) continue
              texts.push(walker.currentNode.textContent)
            }
            for (const element of root.querySelectorAll('[aria-label], [title], [placeholder]'))
              for (const name of ['aria-label', 'title', 'placeholder'])
                if (element.getAttribute(name)) texts.push(element.getAttribute(name))
          }
          const words = []
          for (const text of texts) {
            let rest = text.replace(/⟦[^⟧]*⟧/g, ' ')
            for (const word of own) rest = rest.split(word).join(' ')
            for (const word of rest.match(/[A-Za-z]{2,}/g) ?? []) words.push(word)
          }
          return [...new Set(words)]
        },
        [[...content], scopes],
      )
    let found = await missed()
    expect(found.length === 0, `words outside the catalogue on the screen: ${found.join(', ')}`)
    for (const testid of [
      'release-publish-dialog',
      'release-schedule-dialog',
      'release-details-dialog',
      'release-archive-dialog',
    ]) {
      await page
        .locator('.vrel-actions button')
        .nth(
          [
            'release-preview-dialog',
            'release-details-dialog',
            'release-schedule-dialog',
            'release-archive-dialog',
            'release-publish-dialog',
          ].indexOf(testid),
        )
        .click()
      await page.getByTestId(testid).waitFor()
      await page.waitForTimeout(300)
      scopes.splice(1, 1, `[data-testid="${testid}"]`)
      found = await missed()
      expect(found.length === 0, `words outside the catalogue in ${testid}: ${found.join(', ')}`)
      await page.keyboard.press('Escape')
      await page.getByTestId(testid).waitFor({ state: 'detached' })
    }
    const list = await as('ada', '/tool/releases', { search: '&locale=pseudo' })
    await list.getByTestId('releases-tool').getByRole('table').first().waitFor()
    scopes.splice(0, scopes.length, '[data-testid="releases-tool"]')
    const words = await list.evaluate(
      (known) => {
        const texts = []
        const root = document.querySelector('[data-testid="releases-tool"]')
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
        while (walker.nextNode())
          if (!walker.currentNode.parentElement?.closest('style, time'))
            texts.push(walker.currentNode.textContent)
        const words = []
        for (const text of texts) {
          let rest = text.replace(/⟦[^⟧]*⟧/g, ' ')
          for (const word of known) rest = rest.split(word).join(' ')
          for (const word of rest.match(/[A-Za-z]{2,}/g) ?? []) words.push(word)
        }
        return [...new Set(words)]
      },
      [...content],
    )
    expect(words.length === 0, `words outside the catalogue on the list: ${words.join(', ')}`)
  })
} finally {
  await browser.close()
  await vite.close()
}

const failed = results.filter((result) => !result.ok)
console.log(`\n${results.length - failed.length} of ${results.length} passed`)
process.exit(failed.length ? 1 : 0)
