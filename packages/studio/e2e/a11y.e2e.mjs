/**
 * Accessibility checks for the Studio on the demo project, against WCAG 2.2
 * AA. `pnpm --filter @vandra/studio e2e:a11y` starts the demo's dev server
 * itself, or uses the one at `STUDIO_URL`. `A11Y_ONLY=<text>` runs the
 * checks whose names contain it.
 *
 * - axe-core on every screen and open overlay, in light and dark, compact
 *   and comfortable. Any violation fails, whatever its impact.
 * - Each editor task with the keyboard alone (no clicks, no `focus()` from
 *   the test): create, edit, publish, restore an old version, resolve a
 *   conflict and delete, with focus checked after each step.
 * - What axe cannot see: every Tab stop on the main screens has a visible
 *   focus indicator and is not covered or off screen (2.4.7, 2.4.11), and
 *   the screens reflow at 320 CSS pixels (1.4.10).
 */
import { chromium } from 'playwright'
import { axe as axeOn } from './axe.mjs'
import { devServer } from './dev-server.mjs'

const server = await devServer()
const BASE = server.base
const ONLY = process.env.A11Y_ONLY

const browser = await chromium.launch()
const results = []
let page

async function open(route, { scheme = 'light', density = 'compact', width = 1200 } = {}) {
  if (page) await page.context().close()
  const context = await browser.newContext({
    viewport: { width, height: 900 },
    colorScheme: scheme,
    reducedMotion: 'reduce',
  })
  await context.addInitScript(
    ([s, d]) => {
      if (!sessionStorage.getItem('a11y-set')) {
        localStorage.setItem('vandra.scheme', s)
        localStorage.setItem('vandra.density', d)
        sessionStorage.setItem('a11y-set', '1')
      }
    },
    [scheme, density],
  )
  page = await context.newPage()
  page.setDefaultTimeout(6000)
  page.problems = []
  page.on('pageerror', (error) => page.problems.push(String(error)))
  page.on('console', (message) => message.type() === 'error' && page.problems.push(message.text()))
  await page.goto(`${BASE}/#${route}`)
  await page.waitForSelector('.vs-shell')
}
const go = async (route) => {
  await page.evaluate((r) => {
    window.location.hash = r
  }, route)
  await page.waitForTimeout(150)
  await page.waitForSelector('.vs-shell')
}
const call = (name, input) =>
  page.evaluate(
    ([n, i]) => window.__vandra.call(n, i, { actor: { id: 'local', kind: 'person', claims: {} } }),
    [name, input],
  )
const get = async (id, perspective = 'draft') => (await call('documents.get', { id, perspective })).document
const saved = () =>
  page.waitForFunction(() => document.querySelector('[data-testid="save-state"]')?.textContent === 'Saved')
const expect = (actual, expected, what) => {
  if (JSON.stringify(actual) !== JSON.stringify(expected))
    throw new Error(`${what}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
}

/** axe on the whole page; overlays portal inside `.vs-root`, so they are included. */
const axe = (what) => axeOn(page, what)

async function check(name, run) {
  if (ONLY && !name.includes(ONLY)) return
  try {
    await run()
    if (page.problems.length) throw new Error(`console: ${page.problems.splice(0).join(' | ')}`)
    results.push([true, name])
  } catch (error) {
    if (process.env.STUDIO_SHOTS)
      await page
        .screenshot({ path: `${process.env.STUDIO_SHOTS}/a11y-${results.length}.png`, fullPage: true })
        .catch(() => {})
    results.push([false, `${name}: ${String(error.message ?? error)}`])
  }
}

/** Open the palette and wait for its search field: letters typed before it has focus are lost. */
async function openPalette() {
  await page.keyboard.press('ControlOrMeta+k')
  await page.waitForFunction(() => document.activeElement?.matches('.vs-palette-input'))
}

/** What has focus, as a short description: role and accessible name, or the tag. */
const focused = () =>
  page.evaluate(() => {
    const el = document.activeElement
    if (!el || el === document.body) return 'body'
    const name = el.getAttribute('aria-label') ?? el.textContent?.trim().slice(0, 40) ?? ''
    return `${el.getAttribute('role') ?? el.tagName.toLowerCase()}:${name}`
  })
/** The accessible name of what has focus, roughly: its label, else its text. */
const focusName = () =>
  page.evaluate(() => {
    const el = document.activeElement
    if (!el || el === document.body) return ''
    const labelled = el.getAttribute('aria-labelledby')
    const byId = labelled
      ? labelled
          .split(' ')
          .map((id) => document.getElementById(id)?.textContent ?? '')
          .join(' ')
      : ''
    const label = el.id
      ? (document.querySelector(`label[for="${CSS.escape(el.id)}"]`)?.textContent ?? '')
      : ''
    return (el.getAttribute('aria-label') ?? (byId || label || el.textContent || ''))
      .trim()
      .replace(/\s+/g, ' ')
  })
/** Press Tab (or `key`) until what has focus is named `name` (a string or a pattern), at most `limit` times. */
async function tabTo(name, { limit = 80, key = 'Tab' } = {}) {
  const match = (text) => (typeof name === 'string' ? text === name : name.test(text))
  if (match(await focusName())) return
  const passed = []
  for (let i = 0; i < limit; i++) {
    await page.keyboard.press(key)
    const now = await focusName()
    if (match(now)) return
    passed.push(now.slice(0, 24) || (await focused()))
  }
  throw new Error(`${key} never reached ${name}; passed ${passed.join(' | ')}`)
}
/** Focus must not have fallen back to the page itself. */
async function focusKept(what) {
  await page.waitForTimeout(150)
  if ((await focused()) === 'body') throw new Error(`focus was lost to the page after ${what}`)
}

/**
 * Tab through a screen, up to `limit` stops or until focus comes round
 * again, and say which stops fail WCAG 2.4.7 (no visible focus indicator),
 * 2.4.11 (focus hidden behind something else or off screen) or land on
 * something hidden from assistive technology.
 */
async function tabWalk(what, limit = 80) {
  await page.evaluate(() => {
    document.activeElement?.blur?.()
    window.scrollTo(0, 0)
  })
  await page.locator('body').focus()
  const seen = new Set()
  const problems = []
  for (let i = 0; i < limit; i++) {
    await page.keyboard.press('Tab')
    // A tooltip fading out after its trigger lost focus is gone a moment later.
    if (await page.locator('.vs-tooltip').count())
      await page
        .waitForFunction(() => !document.querySelector('.vs-tooltip'), undefined, { timeout: 1000 })
        .catch(() => {})
    const stop = await page.evaluate(() => {
      let el = document.activeElement
      while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement
      if (!el || el === document.body) return { body: true }
      const describe = (n) => {
        const name = (n.getAttribute('aria-label') ?? n.textContent ?? '')
          .trim()
          .replace(/\s+/g, ' ')
          .slice(0, 30)
        return `${n.tagName.toLowerCase()}${n.className && typeof n.className === 'string' ? `.${n.className.trim().split(/\s+/).join('.')}` : ''}${name ? ` "${name}"` : ''}`
      }
      const style = getComputedStyle(el)
      const outline = style.outlineStyle !== 'none' && Number.parseFloat(style.outlineWidth) >= 1
      // An indicator drawn by the element's own box, or a wrapper that styles :focus-within.
      let ringed = outline || style.boxShadow !== 'none'
      for (let n = el.parentElement, depth = 0; !ringed && n && depth < 3; n = n.parentElement, depth++) {
        const s = getComputedStyle(n)
        if ((s.outlineStyle !== 'none' && Number.parseFloat(s.outlineWidth) >= 1) || s.boxShadow !== 'none')
          ringed = n.matches(':focus-within')
      }
      const rect = el.getBoundingClientRect()
      const x = Math.min(Math.max(rect.left + rect.width / 2, 0), innerWidth - 1)
      const y = Math.min(Math.max(rect.top + Math.min(rect.height / 2, 10), 0), innerHeight - 1)
      const top = document.elementFromPoint(x, y)
      const onScreen = rect.bottom > 0 && rect.top < innerHeight && rect.right > 0 && rect.left < innerWidth
      const covered =
        onScreen &&
        top &&
        !(el === top || el.contains(top) || top.contains(el) || top.closest('label')?.contains(el))
      const hidden = el.closest('[aria-hidden="true"], [inert]') !== null
      const key = `${describe(el)}@${Math.round(rect.left)},${Math.round(rect.top + scrollY)}`
      return {
        key,
        what: describe(el),
        ringed,
        onScreen,
        covered: covered ? describe(top) : null,
        hidden,
        zero: rect.width === 0 || rect.height === 0,
      }
    })
    if (stop.body) continue
    if (seen.has(stop.key)) break
    seen.add(stop.key)
    if (!stop.ringed) problems.push(`no focus indicator on ${stop.what}`)
    if (!stop.onScreen || stop.zero) problems.push(`focus off screen on ${stop.what}`)
    if (stop.covered) problems.push(`focus on ${stop.what} is covered by ${stop.covered}`)
    if (stop.hidden) problems.push(`focus inside aria-hidden on ${stop.what}`)
  }
  if (seen.size < 3) problems.push(`only ${seen.size} Tab stops`)
  if (problems.length) throw new Error(`${what}:\n      ${[...new Set(problems)].join('\n      ')}`)
  return seen.size
}

// ---------------------------------------------------------------- axe scans

const COMBOS = [
  { scheme: 'light', density: 'compact' },
  { scheme: 'dark', density: 'compact' },
  { scheme: 'light', density: 'comfortable' },
  { scheme: 'dark', density: 'comfortable' },
]

for (const combo of COMBOS) {
  const tag = `${combo.scheme}, ${combo.density}`
  await open('/', combo)

  await check(`axe, ${tag}: home and type list`, async () => {
    await axe('home')
    await go('/type/post')
    await page.waitForSelector('.vs-documents .vs-rows a')
    await axe('post list')
    await page.getByRole('button', { name: /Filter and sort/ }).click()
    await page.getByLabel('Status', { exact: true }).waitFor()
    await axe('filter popover')
    await page.keyboard.press('Escape')
    await go('/type/page')
    await page.waitForSelector('.vs-documents .vs-rows a')
    await axe('localised list with language marks')
    await page.getByRole('button', { name: 'New page' }).click()
    await page.getByRole('menuitem').first().waitFor()
    await axe('language menu at the plus button')
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Hide content' }).click()
    await page.getByRole('button', { name: 'Hide page list' }).click()
    await axe('hidden panes')
    await page.getByRole('button', { name: 'Show content' }).click()
    await page.getByRole('button', { name: 'Show page list' }).click()
    await go('/media')
    await page.locator('.vs-media a').first().click()
    await page.waitForSelector('.vs-form')
    await axe('a file opened from Media')
  })

  await check(`axe, ${tag}: document editor and its views`, async () => {
    await go('/doc/hello-world')
    await page.waitForSelector('.vs-form')
    await axe('edit')
    for (const view of ['history', 'used-by', 'problems']) {
      await go(`/doc/hello-world/${view}`)
      await page.waitForTimeout(300)
      await axe(view)
    }
    // The preview pane, its address line, and the demo site's click to edit outline and switch.
    await go('/doc/hello-world')
    await page.waitForSelector('.vs-form')
    await page.getByRole('button', { name: 'Preview', exact: true }).click()
    const heading = page.frameLocator('[data-testid="preview"] iframe').locator('h1')
    await heading.waitFor()
    await page.getByRole('textbox', { name: 'Page address' }).waitFor()
    await heading.hover()
    await axe('preview with click to edit')
    await page.getByRole('button', { name: 'Close', exact: true }).click()
    await go('/doc/settings')
    await page.waitForSelector('.vs-form')
    await axe('singleton')
    await go('/new/post/-/a11y')
    await page.waitForSelector('.vs-form')
    await axe('new document')
  })

  await check(`axe, ${tag}: overlays`, async () => {
    await go('/doc/hello-world')
    await page.waitForSelector('.vs-form')
    await openPalette()
    await page.getByRole('combobox').waitFor()
    await axe('command palette')
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'More actions' }).click()
    await page.getByRole('menuitem').first().waitFor()
    await axe('more menu')
    await page.getByRole('menuitem', { name: 'Delete' }).click()
    await page.getByRole('dialog').waitFor()
    await axe('delete dialog')
    await page.keyboard.press('Escape')
    await page.getByRole('dialog').waitFor({ state: 'detached' })
    await openPalette()
    await page.getByRole('combobox').fill('inspect json')
    await page.keyboard.press('Enter')
    await page.getByRole('region', { name: 'The document as JSON' }).waitFor()
    await axe('JSON inspector')
    await page.keyboard.press('Escape')
    await page.getByRole('dialog').waitFor({ state: 'detached' })
  })

  await check(`axe, ${tag}: pickers and field dialogs`, async () => {
    await go('/doc/hello-world')
    await page.waitForSelector('.vs-form')
    const field = (name) => page.locator(`.vs-form-top > [data-field="${name}"]`)
    const closed = () => page.getByRole('dialog').waitFor({ state: 'detached' })
    await field('author').getByRole('button', { name: 'Change' }).click()
    await page.getByRole('dialog').getByLabel('Search').fill('a')
    await page.getByRole('dialog').locator('.vs-pick-active').waitFor()
    await axe('reference picker')
    await page.keyboard.press('Escape')
    await closed()
    await field('cover').getByRole('button', { name: 'Replace' }).click()
    // The open menu covers buttons of the field below it, which axe counts against their target size.
    await page.getByRole('menuitem').first().waitFor()
    await page.getByRole('menuitem', { name: 'Choose from the library' }).click()
    await page
      .getByRole('dialog')
      .getByRole('button', { name: /desk\.svg/ })
      .waitFor()
    await axe('asset picker')
    await page.keyboard.press('Escape')
    await closed()
    if (await field('cover').getByRole('button', { name: 'Crop' }).count()) {
      await field('cover').getByRole('button', { name: 'Crop' }).click()
      await page.locator('.vs-framing-stage img').waitFor()
      await axe('crop dialog')
      await page.keyboard.press('Escape')
      await closed()
    }
    // With the field in the middle of the region, so the pinned toolbar is not drawn over blocks scrolled under it.
    await field('body').evaluate((element) => element.scrollIntoView({ block: 'center' }))
    await field('body').getByLabel('Text style').click()
    await page.getByRole('option').first().waitFor()
    await axe('text style list')
    await page.keyboard.press('Escape')
    await field('body').locator('[contenteditable="true"]').first().click()
    await page.keyboard.press('End')
    await page.keyboard.press('Shift+Home')
    await field('body').getByRole('button', { name: 'Link' }).click()
    await page.getByRole('dialog').waitFor()
    await axe('link dialog')
    await page.getByRole('dialog').getByRole('radio', { name: 'Document' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Choose' }).waitFor()
    await axe('link dialog, to a document')
    await page.keyboard.press('Escape')
    await closed()
    await field('body').getByRole('button', { name: 'Full screen' }).click()
    await page.getByRole('dialog', { name: 'Body' }).waitFor()
    await axe('rich text full screen')
    await page.keyboard.press('Escape')
    await page.getByRole('dialog', { name: 'Body' }).waitFor({ state: 'detached' })
    await field('publishedAt')
      .getByRole('button', { name: /^Choose a date for/ })
      .click()
    await page.getByRole('dialog', { name: 'Calendar' }).waitFor()
    await axe('calendar')
    await page.keyboard.press('Escape')
    await closed()
    await go('/doc/home')
    await page.waitForSelector('.vs-form')
    await axe('block list')
    const blocks = page.locator('.vs-form-top > [data-field="blocks"]')
    await blocks.getByRole('button', { name: 'Add block' }).click()
    await page.getByRole('combobox', { name: 'Search blocks' }).waitFor()
    await axe('add block menu')
    await page.keyboard.press('Escape')
    await blocks
      .getByRole('button', { name: /^Actions for/ })
      .first()
      .click()
    await page.getByRole('menuitem').first().waitFor()
    await axe('block item menu')
    await page.keyboard.press('Escape')
  })

  await check(`axe, ${tag}: media, drafts and history`, async () => {
    await go('/media')
    await page.waitForSelector('.vs-media li')
    await axe('media library')
    await go('/drafts')
    await page.waitForTimeout(300)
    await axe('drafts')
    await go('/doc/ada/history')
    await page.waitForSelector('[data-testid="history"] .vs-timeline')
    await page.locator('.vs-timeline-entry').nth(1).click()
    await page.waitForSelector('[data-testid="compare"]')
    await axe('history comparison')
  })

  await check(`axe, ${tag}: conflict screen`, async () => {
    await go('/doc/grace')
    await page.waitForSelector('.vs-form')
    await page.locator('.vs-form-top > [data-field="role"] input').focus()
    await page.keyboard.press('End')
    await page.keyboard.type(' (mine)')
    await call('documents.patch', { id: 'grace', patch: [{ set: { path: ['role'], value: 'Commodore' } }] })
    await page.waitForSelector('[data-testid="conflict"]')
    await axe('conflict')
    await page.getByRole('button', { name: 'Keep all of theirs' }).click()
  })

  await check(`axe, ${tag}: narrow screen`, async () => {
    await page.setViewportSize({ width: 390, height: 800 })
    await go('/type/post')
    await page.waitForSelector('.vs-documents .vs-rows a')
    await axe('narrow list')
    await go('/doc/hello-world')
    await page.waitForSelector('.vs-form')
    await axe('narrow document')
    await page.setViewportSize({ width: 1200, height: 900 })
  })
}

// --------------------------------------------------------- keyboard only

/**
 * Every task with the keyboard alone: no clicks and no `focus()` from the
 * test, only Tab, arrows, Enter, Space, Escape and typing. After each step
 * focus must be somewhere sensible, never back on the page itself.
 */
await open('/type/person')
await check('keyboard only: the skip link leads past the navigation', async () => {
  await page.waitForSelector('.vs-documents .vs-rows a')
  await page.keyboard.press('Tab')
  expect(await focusName(), 'Skip to the main content', 'the first Tab stop')
  await page.keyboard.press('Enter')
  if (!(await page.evaluate(() => document.activeElement?.closest('main'))))
    throw new Error(`focus is on ${await focused()}, not in the main region`)
})

let created
await check('keyboard only: create a document', async () => {
  await tabTo('New person')
  await page.keyboard.press('Enter')
  await page.waitForSelector('.vs-form')
  await page.waitForFunction(() => document.activeElement?.closest('.vs-form'))
  if (!/^Name/.test(await focusName()))
    throw new Error(`focus starts at ${await focused()}, not the first field`)
  await page.keyboard.type('Katherine Johnson')
  await tabTo(/^Role/)
  await page.keyboard.type('Mathematician')
  await page.waitForFunction(() => window.location.hash.startsWith('#/doc/'))
  await saved()
  created = await page.evaluate(() => window.location.hash.slice('#/doc/'.length))
  const doc = await get(created)
  expect([doc.name, doc.role], ['Katherine Johnson', 'Mathematician'], 'stored')
  await focusKept('creating')
})

await check('keyboard only: publish', async () => {
  await tabTo('Publish', { key: 'Shift+Tab' })
  await page.keyboard.press('Enter')
  await page.waitForFunction(
    () => document.querySelector('[data-testid="status"]')?.textContent === 'Published',
  )
  expect((await get(created, 'published')).name, 'Katherine Johnson', 'published')
  await focusKept('publishing')
})

await check('keyboard only: find a document from the palette and edit it', async () => {
  await openPalette()
  await page.keyboard.type('hello')
  await page
    .getByRole('option', { name: /Hello, world/ })
    .first()
    .waitFor()
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => window.location.hash === '#/doc/hello-world')
  await page.waitForSelector('.vs-form')
  await tabTo(/^Title/)
  // Tab selects the text; the right arrow puts the caret at its end (End does not, on a Mac).
  await page.keyboard.press('ArrowRight')
  await page.keyboard.type(' again')
  await saved()
  expect((await get('hello-world')).title, 'Hello, world again', 'edited')
  await tabTo('Publish')
  await page.keyboard.press('Enter')
  await page.waitForFunction(
    () => document.querySelector('[data-testid="status"]')?.textContent === 'Published',
  )
  await focusKept('publishing')
})

await check('keyboard only: rich text opens full screen and closes on Escape', async () => {
  await tabTo('Full screen')
  await page.keyboard.press('Enter')
  await page.getByRole('dialog', { name: 'Body' }).waitFor()
  await page.waitForFunction(() => document.activeElement?.closest('.vs-rich-full'))
  // Nothing behind it takes focus while it is open.
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press('Tab')
    const outside = await page.evaluate(
      () => document.activeElement !== document.body && !document.activeElement?.closest('.vs-rich-full'),
    )
    if (outside) throw new Error(`Tab reached ${await focused()} behind full screen`)
  }
  await tabTo('Close full screen', { limit: 20 })
  await page.keyboard.press('Enter')
  await page.getByRole('dialog', { name: 'Body' }).waitFor({ state: 'detached' })
  await page.waitForFunction(() => document.activeElement?.closest('[data-field="body"]'))
  await focusKept('closing full screen')
})

await check('keyboard only: a dialog keeps focus inside and gives it back on Escape', async () => {
  await tabTo('More actions')
  await page.keyboard.press('Enter')
  await page.getByRole('menuitem').first().waitFor()
  await tabTo('Delete', { key: 'ArrowDown', limit: 5 })
  await page.keyboard.press('Enter')
  await page.locator('.vs-dialog').waitFor()
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press('Tab')
    // The dialog's focus guards hand focus straight back inside.
    await page.waitForTimeout(50)
    if (!(await page.evaluate(() => document.activeElement?.closest('.vs-dialog'))))
      throw new Error(
        `Tab left the dialog for ${await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 200))}`,
      )
  }
  await page.keyboard.press('Escape')
  await page.locator('.vs-dialog').waitFor({ state: 'detached' })
  expect(await focusName(), 'More actions', 'focus back on the trigger')
  expect((await get('hello-world', 'published'))._id, 'hello-world', 'nothing deleted')
})

await check('keyboard only: restore an old version', async () => {
  await openPalette()
  await page.keyboard.type('show history')
  await page.keyboard.press('Enter')
  await page.waitForSelector('[data-testid="history"] .vs-timeline')
  await focusKept('opening history')
  // The timeline is one Tab stop; arrows move inside it.
  await tabTo(/^.*(Published|Edited|Created).*/)
  await page.keyboard.press('End')
  await page.waitForSelector('[data-testid="compare"]')
  await tabTo('Restore this version')
  await page.keyboard.press('Enter')
  await page.locator('.vs-dialog').waitFor()
  await tabTo('Restore')
  await page.keyboard.press('Enter')
  await page.locator('.vs-toast', { hasText: 'Restored as a draft' }).waitFor()
  await page.waitForFunction(() => window.location.hash === '#/doc/hello-world')
  await page.waitForSelector('.vs-form')
  await focusKept('restoring')
  expect((await get('hello-world', 'published')).title, 'Hello, world again', 'the live copy is left alone')
  if ((await get('hello-world')).title === 'Hello, world again') throw new Error('the draft was not restored')
})

await check('keyboard only: resolve a conflict', async () => {
  await openPalette()
  await page.keyboard.type('grace')
  await page
    .getByRole('option', { name: /Grace Hopper/ })
    .first()
    .waitFor()
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => window.location.hash === '#/doc/grace')
  await page.waitForSelector('.vs-form')
  await tabTo(/^Role/)
  await page.keyboard.press('ArrowRight')
  await page.keyboard.type(' (mine)')
  await call('documents.patch', { id: 'grace', patch: [{ set: { path: ['role'], value: 'Commodore' } }] })
  await page.waitForSelector('[data-testid="conflict"]')
  await page.waitForFunction(() => document.activeElement?.closest('[data-testid="conflict"]'))
  await tabTo(/^Keep theirs/)
  await page.keyboard.press('Space')
  await tabTo('Save these choices')
  await page.keyboard.press('Enter')
  await page.waitForSelector('[data-testid="conflict"]', { state: 'detached' })
  await saved()
  expect((await get('grace')).role, 'Commodore', 'theirs kept')
  await focusKept('resolving the conflict')
})

await check(
  'keyboard only: Tab moves on from rich text; in a list it indents, and Escape then Tab moves on',
  async () => {
    await go('/doc/hello-world')
    await page.waitForSelector('.vs-form')
    await tabTo('Body')
    await page.keyboard.press('Tab')
    if ((await focusName()) === 'Body') throw new Error('Tab stayed in the editor')
    await call('documents.patch', {
      id: 'second-post',
      patch: [
        {
          set: {
            path: ['body'],
            value: [
              {
                _type: 'block',
                _key: 'li1',
                style: 'normal',
                listItem: 'bullet',
                level: 1,
                markDefs: [],
                children: [{ _type: 'span', _key: 's1', text: 'One', marks: [] }],
              },
            ],
          },
        },
      ],
    })
    await go('/doc/second-post')
    await page.waitForSelector('.vs-form .vs-rich-li')
    await tabTo('Body')
    // Into the list item, then Tab indents it and focus stays.
    await page.keyboard.press('ArrowRight')
    // Wait until the caret is really in the list item: on a busy machine a
    // fixed pause was sometimes too short, and Tab then left the editor.
    await page.waitForFunction(() => {
      const node = getSelection()?.anchorNode
      const element = node?.nodeType === 1 ? node : node?.parentElement
      return Boolean(element?.closest('.vs-rich-li'))
    })
    // The editor takes up the caret a moment after it moves.
    await page.waitForTimeout(300)
    await page.keyboard.press('Tab')
    // The editor reports changes in batches, up to a second late, and the
    // save after that can lag under load, so allow well beyond it.
    const level = async () => (await get('second-post')).body[0].level
    for (let i = 0; i < 100 && (await level()) !== 2; i++) await page.waitForTimeout(100)
    expect(await level(), 2, 'indented')
    expect(await focusName(), 'Body', 'focus stays in the list')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Tab')
    if ((await focusName()) === 'Body') throw new Error('Escape then Tab stayed in the editor')
    await page.waitForTimeout(1200)
    expect(await level(), 2, 'not indented again')
  },
)

await check('keyboard only: delete a document', async () => {
  await openPalette()
  await page.keyboard.type('Katherine')
  await page
    .getByRole('option', { name: /Katherine Johnson/ })
    .first()
    .waitFor()
  await page.keyboard.press('Enter')
  await page.waitForSelector('.vs-form')
  await tabTo('More actions')
  await page.keyboard.press('Enter')
  await page.getByRole('menuitem').first().waitFor()
  await tabTo('Unpublish', { key: 'ArrowDown', limit: 5 })
  await page.keyboard.press('Enter')
  await page
    .locator('.vs-dialog')
    .waitFor()
    .catch(() => {})
  if (await page.locator('.vs-dialog').count()) {
    // The dialog takes focus once it has opened; Tab before that is lost.
    await page.waitForFunction(() => document.activeElement?.closest('.vs-dialog:not([data-starting-style])'))
    await tabTo('Unpublish')
    await page.keyboard.press('Enter')
  }
  await page.waitForFunction(
    () => document.querySelector('[data-testid="status"]')?.textContent !== 'Published',
  )
  await focusKept('unpublishing')
  await tabTo('More actions')
  await page.keyboard.press('Enter')
  await page.getByRole('menuitem').first().waitFor()
  await tabTo('Delete', { key: 'ArrowDown', limit: 5 })
  await page.keyboard.press('Enter')
  await page.locator('.vs-dialog').waitFor()
  await page.waitForFunction(() => document.activeElement?.closest('.vs-dialog:not([data-starting-style])'))
  await tabTo(/^Delete/)
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => window.location.hash === '#/type/person')
  await focusKept('deleting')
  if (await get(created)) throw new Error('the document is still there')
})

// ------------------------------------------------------- focus, Tab by Tab

await open('/type/post')
await check('every Tab stop shows its focus and is not hidden: list', async () => {
  await page.waitForSelector('.vs-documents .vs-rows a')
  await tabWalk('post list')
})
await check('every Tab stop shows its focus and is not hidden: document', async () => {
  await go('/doc/hello-world')
  await page.waitForSelector('.vs-form')
  await tabWalk('hello world', 140)
  await go('/doc/home')
  await page.waitForSelector('.vs-form')
  await tabWalk('home blocks', 140)
})
await check('every Tab stop shows its focus and is not hidden: history, media, drafts', async () => {
  await go('/doc/ada/history')
  await page.waitForSelector('[data-testid="history"] .vs-timeline')
  await tabWalk('history')
  await go('/media')
  await page.waitForSelector('.vs-media li')
  await tabWalk('media')
  await go('/drafts')
  await page.waitForTimeout(300)
  await tabWalk('drafts')
})
await check('every Tab stop shows its focus and is not hidden: dark scheme', async () => {
  await open('/doc/hello-world', { scheme: 'dark', density: 'comfortable' })
  await page.waitForSelector('.vs-form')
  await tabWalk('dark document', 140)
})
await check('the page reflows at 320 CSS pixels without scrolling sideways (1.4.10)', async () => {
  await open('/type/post', { width: 320 })
  const wide = []
  for (const route of [
    '/type/post',
    '/doc/hello-world',
    '/doc/home',
    '/doc/ada/history',
    '/media',
    '/drafts',
  ]) {
    await go(route)
    await page.waitForTimeout(400)
    const over = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    )
    if (over > 1) wide.push(`${route} is ${over}px too wide`)
  }
  if (wide.length) throw new Error(wide.join('; '))
})

await browser.close()
await server.close()
for (const [ok, name] of results) console.log(`${ok ? '✓' : '✗'} ${name}`)
const failed = results.filter(([ok]) => !ok).length
console.log(`\n${results.length - failed} of ${results.length} checks passed`)
process.exit(failed ? 1 : 0)
