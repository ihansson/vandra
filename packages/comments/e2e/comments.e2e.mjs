/**
 * Browser checks for comments, on the harness in `dev/`: the Studio over
 * HTTP to a server with the plugin, as Ada, Ben and Cleo. A comment on a
 * field, a reply, a mention, resolving, two people seeing each other's
 * comments through the change feed, axe on the view and the composer in
 * light and dark and both densities, and every word from a catalogue.
 * Starts its own Vite server on a free port, so nothing needs to be running.
 * `pnpm --filter @vandracms/comments e2e`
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
    // The harness has no preview set up; the Studio asks once and hears 501.
    if (message.type() === 'error' && !/501 \(Not Implemented\)/.test(message.text()))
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
const threads = async (document = 'hello') => (await call('comments.list', { document })).threads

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

const marker = (page, field) => page.getByRole('button', { name: new RegExp(`comments? on ${field}$`) })

try {
  await check('a field with open threads has a marker that opens them', async () => {
    const page = await as('ada', '/doc/hello')
    await marker(page, 'Title').click()
    await page.getByTestId('comments-view').waitFor()
    expect(page.url().endsWith('/view/comments'), `went to ${page.url()}`)
    const focused = await page.evaluate(() => document.activeElement?.textContent)
    expect(focused === 'On Title', `focus went to "${focused}"`)
    expect((await page.getByTestId('comments-badge').textContent()) === '1 comment', 'the header counts one')
    expect((await marker(page, 'Intro').count()) === 0, 'Intro has no comments, so no marker')
  })

  await check('comment on a field, reply, and see the marker', async () => {
    const page = await as('ada', '/doc/hello/view/comments')
    await page.getByRole('combobox', { name: 'On' }).click()
    await page.getByRole('option', { name: 'Body, item 2, Caption' }).click()
    await page.getByRole('textbox', { name: 'Write a comment' }).fill('Is this caption right?')
    await page.getByRole('button', { name: 'Comment', exact: true }).click()
    const thread = page.getByTestId('comments-thread').filter({ hasText: 'Is this caption right?' })
    await thread.getByRole('heading', { name: 'On Body, item 2, Caption' }).waitFor()
    await thread.getByRole('button', { name: 'Reply' }).click()
    await page.getByRole('textbox', { name: 'Reply' }).fill('Yes, it is.')
    await page.getByTestId('comments-reply').getByRole('button', { name: 'Reply' }).click()
    // Not the box it was written in, which closes a moment after the reply shows.
    await thread.locator('.vsc-text', { hasText: 'Yes, it is.' }).waitFor()
    await page.getByTestId('comments-reply').waitFor({ state: 'detached' })
    const saved = (await threads()).find((one) => one.messages[0].text === 'Is this caption right?')
    expect(
      saved?.field?.[0] === 'body' && saved.field[1]._key === 'two',
      `saved on ${JSON.stringify(saved?.field)}`,
    )
    expect(saved.messages.length === 2, 'the reply was saved')
    // The item is closed in the form; open it to see its caption's marker.
    await page.getByRole('tab', { name: 'Edit' }).click()
    await page.getByRole('button', { name: /The second picture/ }).click()
    await marker(page, 'Caption').waitFor()
  })

  await check('mention someone who worked on the document', async () => {
    const page = await as('ada', '/doc/hello/view/comments')
    const box = page.getByRole('textbox', { name: 'Write a comment' })
    await box.click()
    await box.pressSequentially('Over to @be')
    const option = page.getByRole('option', { name: /Ben Writer/ })
    await option.waitFor()
    expect(
      (await box.getAttribute('aria-activedescendant')) === (await option.getAttribute('id')),
      'the option is active',
    )
    await page.keyboard.press('Enter')
    await box.pressSequentially('for a look')
    expect(
      (await box.inputValue()) === 'Over to @Ben Writer for a look',
      `the box reads "${await box.inputValue()}"`,
    )
    await page.keyboard.press('Control+Enter')
    await page.getByText('Over to', { exact: false }).locator('.vsc-mention').waitFor()
    const saved = (await threads()).find((one) => one.messages[0].text.startsWith('Over to'))
    expect(
      saved?.messages[0].text === 'Over to <@dev:ben> for a look',
      `kept as "${saved?.messages[0].text}"`,
    )
    expect(saved.messages[0].mentions.join() === 'dev:ben', 'the mention is listed')
  })

  await check('resolve a thread; someone who may not change the document cannot', async () => {
    const cleo = await as('cleo', '/doc/hello/view/comments')
    const first = cleo.getByTestId('comments-thread').filter({ hasText: 'Shorter title?' })
    await first.waitFor()
    expect((await first.getByRole('button', { name: 'Resolve' }).count()) === 0, 'Cleo is offered Resolve')
    const page = await as('ben', '/doc/hello/view/comments')
    const thread = page.getByTestId('comments-thread').filter({ hasText: 'Shorter title?' })
    await thread.getByRole('button', { name: 'Resolve' }).click()
    await page.getByRole('button', { name: /Show 1 resolved thread/ }).waitFor()
    expect(
      (await threads()).find((one) => one.messages[0].text === 'Shorter title?')?.resolved,
      'saved resolved',
    )
    await page.getByRole('tab', { name: 'Edit' }).click()
    await page.getByRole('textbox', { name: 'Title' }).waitFor()
    expect((await marker(page, 'Title').count()) === 0, 'a resolved thread leaves no marker')
  })

  await check('two people see each other’s comments as they are written', async () => {
    const ada = await as('ada', '/doc/quiet/view/comments')
    const ben = await as('ben', '/doc/quiet')
    await ben.getByRole('textbox', { name: 'Title' }).waitFor()
    await ada.getByRole('textbox', { name: 'Write a comment' }).fill('Ben, are you there?')
    await ada.getByRole('button', { name: 'Comment', exact: true }).click()
    // Ben did nothing: the change feed brings the count to his header.
    await ben.getByTestId('comments-badge').waitFor({ timeout: 8000 })
    await ben.getByRole('tab', { name: 'Comments' }).click()
    const thread = ben.getByTestId('comments-thread').filter({ hasText: 'Ben, are you there?' })
    await thread.getByRole('button', { name: 'Reply' }).click()
    await ben.getByRole('textbox', { name: 'Reply' }).fill('Here.')
    await ben.getByTestId('comments-reply').getByRole('button', { name: 'Reply' }).click()
    await ada.getByTestId('comments-thread').getByText('Here.').waitFor({ timeout: 8000 })
  })

  await check('edit your own comment, and only your own', async () => {
    const page = await as('ben', '/doc/quiet/view/comments')
    const thread = page.getByTestId('comments-thread').first()
    await thread.getByText('Here.').waitFor()
    expect(
      (await thread.getByRole('button', { name: /^Edit/ }).count()) === 1,
      'Ben may edit one message, his own',
    )
    await thread.getByRole('button', { name: /^Edit/ }).click()
    const box = page.getByTestId('comments-edit').getByRole('textbox')
    await box.fill('Here, reading now.')
    await page.getByTestId('comments-edit').getByRole('button', { name: 'Save' }).click()
    await thread.getByText('Here, reading now.').waitFor()
    await thread.getByText('(edited)').waitFor()
  })

  for (const [scheme, density] of [
    ['light', 'compact'],
    ['dark', 'compact'],
    ['light', 'comfortable'],
    ['dark', 'comfortable'],
  ])
    await check(`axe: the view and the composer with its people, ${scheme}, ${density}`, async () => {
      const page = await as('ada', '/doc/hello/view/comments', { scheme, density })
      await page.getByTestId('comments-thread').first().waitFor()
      await page.getByRole('button', { name: /resolved thread/ }).click()
      await axe(page, 'the Comments view')
      await page.getByTestId('comments-thread').first().getByRole('button', { name: 'Reply' }).click()
      const box = page.getByRole('textbox', { name: 'Write a comment' })
      await box.click()
      await box.pressSequentially('@')
      await page.getByRole('listbox', { name: 'People to mention' }).waitFor()
      await axe(page, 'the composer with its people')
      await page.getByRole('tab', { name: 'Edit' }).click()
      await page.getByRole('textbox', { name: 'Title' }).waitFor()
      await axe(page, 'the form with markers')
    })

  await check('keyboard only: mention, send, reply and resolve', async () => {
    const page = await as('ada', '/doc/quiet/view/comments')
    await page.getByRole('textbox', { name: 'Write a comment' }).focus()
    await page.keyboard.type('Thanks @ben')
    await page.keyboard.press('Tab')
    await page.keyboard.type('a lot')
    await page.keyboard.press('Control+Enter')
    const thread = page.getByTestId('comments-thread').filter({ hasText: 'Thanks' })
    await thread.waitFor()
    await thread.getByRole('button', { name: 'Reply' }).focus()
    await page.keyboard.press('Enter')
    await page.keyboard.type('And again')
    await page.keyboard.press('Control+Enter')
    // Not the box it was written in, which closes a moment after the reply shows.
    await thread.locator('.vsc-text', { hasText: 'And again' }).waitFor()
    await page.getByTestId('comments-reply').waitFor({ state: 'detached' })
    await thread.getByRole('button', { name: 'Resolve' }).focus()
    await page.keyboard.press('Enter')
    await page.getByRole('button', { name: /resolved thread/ }).waitFor()
  })

  await check('every word comes from a catalogue', async () => {
    const page = await as('ada', '/doc/hello/view/comments', { search: '&locale=pseudo' })
    await page.getByTestId('comments-thread').first().waitFor()
    await page.getByTestId('comments-view').getByRole('button').filter({ hasText: '⟦' }).last().waitFor()
    const content = new Set(
      [
        'Hello world',
        'Ada Lovelace',
        'Ben Writer',
        'Cleo Reader',
        'AL',
        'BW',
        'CR',
        'Title',
        'Intro',
        'Body',
        'Caption',
        'Dec',
        'AM',
        'PM',
      ].concat(
        (await threads()).flatMap((thread) =>
          thread.messages.flatMap((message) => [message.text.replace(/<@[^>]+>/g, ''), message.author.id]),
        ),
      ),
    )
    const missed = await page.evaluate(
      (known) => {
        const own = new Set(known)
        const texts = []
        const scope = document.querySelectorAll(
          '[data-testid="comments-view"], [data-testid="comments-badge"]',
        )
        for (const root of scope) {
          const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
          while (walker.nextNode()) {
            if (walker.currentNode.parentElement?.closest('style, .vsc-text, time')) continue
            texts.push(walker.currentNode.textContent)
          }
          for (const element of root.querySelectorAll('[aria-label], [title], [placeholder]'))
            for (const name of ['aria-label', 'title', 'placeholder'])
              if (element.getAttribute(name)) texts.push(element.getAttribute(name))
        }
        const words = []
        for (const text of texts) {
          let rest = text.replace(/⟦[^⟧]*⟧/g, ' ')
          for (const known of own) rest = rest.split(known).join(' ')
          for (const word of rest.match(/[A-Za-z]{2,}/g) ?? []) words.push(word)
        }
        return [...new Set(words)]
      },
      [...content],
    )
    expect(missed.length === 0, `words outside the catalogue: ${missed.join(', ')}`)
  })
} finally {
  await browser.close()
  await vite.close()
}

const failed = results.filter((result) => !result.ok)
console.log(`\n${results.length - failed.length} of ${results.length} passed`)
process.exit(failed.length ? 1 : 0)
