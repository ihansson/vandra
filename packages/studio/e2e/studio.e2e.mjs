/**
 * Browser checks for the Studio on the demo project. `pnpm --filter
 * @vandracms/studio e2e` starts the demo's dev server itself, or uses the one
 * at `STUDIO_URL`. Every check reads the result back from the store
 * through an operation, not from the page.
 */
import { chromium } from 'playwright'
import { devServer } from './dev-server.mjs'

const server = await devServer()
const BASE = server.base
const browser = await chromium.launch()
const results = []
let page

async function open(route, query = '') {
  if (page) await page.close()
  page = await browser.newPage({ viewport: { width: 1200, height: 900 } })
  page.setDefaultTimeout(6000)
  page.problems = []
  page.on('pageerror', (error) => page.problems.push(String(error)))
  page.on('console', (message) => message.type() === 'error' && page.problems.push(message.text()))
  page.on('dialog', (dialog) => dialog.accept())
  await page.goto(`${BASE}/${query}#${route}`)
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
/**
 * The editor reports typing in batches, up to a second late. The page must say
 * so from the keystroke on: it leaves "Saved" at once and comes back to it.
 */
const richSaved = async () => {
  await page.waitForFunction(
    () => document.querySelector('[data-testid="save-state"]')?.textContent !== 'Saved',
    undefined,
    { timeout: 300 },
  )
  await saved()
}
const status = () => page.textContent('[data-testid="status"]')
const field = (name) => page.locator(`.vs-form-top > [data-field="${name}"]`)
const rows = '.vs-documents .vs-rows a'
/** Runs an action from the menu of one item of a block list. */
async function itemAction(item, action) {
  await item
    .locator(':scope > .vs-item-head')
    .getByRole('button', { name: /^Actions for/ })
    .click()
  // A menu item's name also holds its shortcut, such as "Move up ⌥↑".
  await page.getByRole('menuitem', { name: new RegExp(`^${action}`) }).click()
}
/** Choose an option of a labelled select (a Base UI listbox, not a native select). */
async function choose(label, option) {
  await page.getByLabel(label, { exact: true }).click()
  await page.getByRole('option', { name: option, exact: true }).click()
}
/** Choose an option of a select inside a locator, such as a field. */
async function pick(within, option) {
  await within.getByRole('combobox').first().click()
  await page.getByRole('option', { name: option, exact: true }).click()
}
/** Run one of the open document's actions from its More menu. */
async function more(action) {
  await page.getByRole('button', { name: 'More actions' }).click()
  await page.getByRole('menuitem', { name: action }).click()
}
/** Answer the question an action asks before it runs. */
async function confirm(label) {
  await page.getByRole('dialog').getByRole('button', { name: label, exact: true }).click()
}

async function check(name, run) {
  try {
    await run()
    if (page.problems.length) throw new Error(`console: ${page.problems.splice(0).join(' | ')}`)
    results.push([true, name])
  } catch (error) {
    if (process.env.STUDIO_SHOTS)
      await page
        .screenshot({ path: `${process.env.STUDIO_SHOTS}/${results.length}.png`, fullPage: true })
        .catch(() => {})
    results.push([
      false,
      `${name}: ${String(error.message ?? error)
        .split('\n')
        .slice(0, 4)
        .join(' ')}`,
    ])
  }
}
const expect = (actual, expected, what) => {
  if (JSON.stringify(actual) !== JSON.stringify(expected))
    throw new Error(`${what}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
}

await open('/type/post')

await check('the list shows, searches and counts', async () => {
  await page.waitForSelector(rows)
  expect(await page.locator(rows).count(), 2, 'rows')
  await page.getByLabel('Search').fill('second')
  await page.waitForFunction((r) => document.querySelectorAll(r).length === 1, rows)
  expect(await page.textContent('[data-testid="count"]'), '1 document', 'count')
  await page.getByLabel('Search').fill('')
  await page.getByRole('button', { name: /Filter and sort/ }).click()
  await choose('Status', 'Done')
  await page.keyboard.press('Escape')
  await page.waitForFunction((r) => document.querySelectorAll(r).length === 1, rows)
  expect(await page.locator(`${rows} .vs-row-title`).textContent(), 'Hello, world', 'filtered row')
  if (!(await page.getByRole('button', { name: 'Filter and sort, 1 filter on' }).count()))
    throw new Error('the filter button does not say a filter is on')
})

await check('search, filter and sort stay as they were left for each type, for the session', async () => {
  await page.getByLabel('Search').fill('hello')
  await page.waitForTimeout(400)
  await go('/type/person')
  await page.waitForSelector(rows)
  expect(await page.getByLabel('Search').inputValue(), '', 'another type starts afresh')
  await go('/type/post')
  await page.waitForFunction((r) => document.querySelectorAll(r).length === 1, rows)
  expect(await page.getByLabel('Search').inputValue(), 'hello', 'the search is kept')
  if (!(await page.getByRole('button', { name: 'Filter and sort, 1 filter on' }).count()))
    throw new Error('the filter is not kept')
  await page.reload()
  await page.waitForSelector(rows)
  expect(await page.getByLabel('Search').inputValue(), 'hello', 'kept over a reload')
  await page.getByLabel('Search').fill('')
  await page.getByRole('button', { name: /Filter and sort/ }).click()
  await page.getByRole('button', { name: 'Clear filters' }).click()
  await page.keyboard.press('Escape')
  await page.waitForFunction((r) => document.querySelectorAll(r).length === 2, rows)
})

await check('search waits until typing rests', async () => {
  await page.waitForSelector(rows)
  await page.getByLabel('Search').pressSequentially('second', { delay: 20 })
  // Typed faster than the delay: the list has not searched yet.
  expect(await page.locator(rows).count(), 2, 'rows while typing')
  await page.waitForFunction((r) => document.querySelectorAll(r).length === 1, rows)
  await page.getByLabel('Search').fill('')
  await page.waitForFunction((r) => document.querySelectorAll(r).length === 2, rows)
})

await check('the list sorts and shows more', async () => {
  await go('/type/person')
  await page.waitForSelector(rows)
  expect(await page.textContent('[data-testid="count"]'), '32 documents', 'count')
  await page.getByRole('button', { name: /Filter and sort/ }).click()
  await choose('Sort by', 'Name')
  await choose('Order', 'Ascending')
  await page.keyboard.press('Escape')
  await page.waitForFunction(
    (r) => document.querySelector(`${r} .vs-row-title`)?.textContent === 'Ada Lovelace',
    rows,
  )
  expect(await page.locator(rows).count(), 32, 'every row fits on the first page')
})

await check('a reference opens in place, and the back control returns to where it came from', async () => {
  await go('/doc/hello-world')
  await page.waitForSelector('.vs-form')
  const author = await field('author').locator('.vs-link').textContent()
  await field('author').locator('.vs-link').click()
  await page.waitForFunction(() => window.location.hash !== '#/doc/hello-world')
  await page.getByRole('button', { name: 'Back to Hello, world' }).waitFor()
  expect(await page.textContent('.vs-doc-title h1'), author, 'the referenced document')
  await page.getByRole('button', { name: 'Back to Hello, world' }).click()
  await page.waitForFunction(() => window.location.hash === '#/doc/hello-world')
  await page.waitForSelector('.vs-form')
  expect(await page.locator('.vs-doc-back').count(), 0, 'no back control at the start')
  // The list beside it follows the open document's type.
  expect(await page.locator('.vs-documents .vs-pane-title').textContent(), 'Post', 'list type')
})

await check('the command palette finds documents and runs commands', async () => {
  await page.keyboard.press('ControlOrMeta+k')
  await page.getByRole('combobox').fill('grace')
  await page
    .getByRole('option', { name: /Grace Hopper/ })
    .first()
    .waitFor()
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => window.location.hash === '#/doc/grace')
  await page.waitForSelector('.vs-form')
  // Opened before, so it is a recent document now; and the open one's actions are commands.
  await page.keyboard.press('ControlOrMeta+k')
  await page
    .getByRole('option', { name: /Hello, world/ })
    .first()
    .waitFor()
  await page.getByRole('combobox').fill('show history')
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => window.location.hash === '#/doc/grace/history')
  await page.keyboard.press('ControlOrMeta+k')
  await page.getByRole('combobox').fill('colour scheme dark')
  await page.keyboard.press('Enter')
  await page.waitForSelector('[data-vs-scheme="dark"]')
  await page.keyboard.press('ControlOrMeta+k')
  await page.getByRole('combobox').fill('colour scheme system')
  await page.keyboard.press('Enter')
  await go('/doc/hello-world')
})

await check('letters typed the instant the palette opens reach its search, not the document', async () => {
  // Sent to the browser without waiting for each other, as fast fingers do.
  const keys = await page.context().newCDPSession(page)
  const key = (letter, modifiers = 0) => {
    const at = { key: letter, code: `Key${letter.toUpperCase()}`, modifiers }
    at.windowsVirtualKeyCode = letter.toUpperCase().charCodeAt(0)
    return [
      keys.send('Input.dispatchKeyEvent', {
        ...at,
        type: modifiers ? 'rawKeyDown' : 'keyDown',
        text: modifiers ? undefined : letter,
      }),
      keys.send('Input.dispatchKeyEvent', { ...at, type: 'keyUp' }),
    ]
  }
  const title = field('title').locator('input')
  const before = await title.inputValue()
  for (let round = 0; round < 5; round++) {
    await title.focus()
    await Promise.all([
      ...key('k', process.platform === 'darwin' ? 4 : 2),
      ...[...'grace'].flatMap((l) => key(l)),
    ])
    await page.waitForFunction(() => document.activeElement?.matches('.vs-palette-input'))
    expect(await page.locator('.vs-palette-input').inputValue(), 'grace', `search, round ${round + 1}`)
    expect(await title.inputValue(), before, 'title')
    await page.keyboard.press('Escape')
    await page.waitForSelector('.vs-palette', { state: 'detached' })
    // Closing puts focus back where it was.
    await page.waitForFunction(() => document.activeElement?.closest('[data-field="title"]'))
  }
  await keys.detach()
})

await check('typing saves a draft and leaves the published copy alone', async () => {
  await go('/doc/hello-world')
  await field('title').locator('input').fill('Hello again')
  await saved()
  expect((await get('hello-world')).title, 'Hello again', 'draft title')
  expect((await get('hello-world', 'published')).title, 'Hello, world', 'published title')
  expect(await status(), 'Published, with unpublished changes', 'status')
  expect(await page.getAttribute('[data-testid="draft-count"]', 'aria-label'), '2 unpublished drafts', 'rail')
})

await check('scalars, enums, booleans, dates and plain lists save', async () => {
  await pick(field('status'), 'Writing')
  await field('featured').getByRole('checkbox').uncheck()
  // The date and the time are two text inputs; the time is local and stored in UTC.
  await field('publishedAt').getByRole('textbox', { name: 'Published at', exact: true }).fill('2026-12-24')
  await field('publishedAt').getByRole('textbox', { name: 'Published at time' }).fill('10:30')
  await field('tags').getByRole('textbox').fill('launch')
  await field('tags').getByRole('textbox').press('Enter')
  await field('excerpt').locator('textarea').fill('')
  await saved()
  const doc = await get('hello-world')
  expect(doc.status, 'writing', 'status')
  expect(doc.featured, false, 'featured')
  expect(doc.publishedAt, new Date('2026-12-24T10:30').toISOString(), 'publishedAt')
  expect(doc.tags, ['news', 'launch'], 'tags')
  expect('excerpt' in doc, false, 'cleared excerpt is absent')
})

await check('a reference is chosen from a searchable picker', async () => {
  await field('author').getByRole('button', { name: 'Change' }).click()
  await page.getByRole('dialog').getByLabel('Search').fill('grace')
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /Grace Hopper/ })
    .click()
  await saved()
  expect((await get('hello-world')).author, { _ref: 'grace' }, 'author')
  expect(await field('author').locator('.vs-link').textContent(), 'Grace Hopper', 'shown title')
})

/** Opens the asset picker from a filled asset field's Replace menu. */
async function replaceFromLibrary(asset) {
  await asset.getByRole('button', { name: 'Replace' }).click()
  await page.getByRole('menuitem', { name: 'Choose from the library' }).click()
  await page.getByRole('dialog', { name: 'Choose an asset' }).waitFor()
}

await check(
  'an asset is chosen from a grid of pictures and its alternative text is kept per use',
  async () => {
    await replaceFromLibrary(field('cover'))
    await page.getByRole('dialog').locator('.vs-pick-grid .vs-pick-card').first().waitFor()
    await page
      .getByRole('dialog')
      .getByRole('button', { name: /desk\.svg/ })
      .click()
    await field('cover').getByLabel('Alternative text').fill('A tidy desk')
    await saved()
    expect((await get('hello-world')).cover, { _ref: 'asset-desk', alt: 'A tidy desk' }, 'cover')
  },
)

await check('the picker works from the keyboard: type, move, Enter', async () => {
  await field('author').getByRole('button', { name: 'Change' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Search').fill('a')
  await dialog.locator('.vs-pick-active').waitFor()
  await dialog.getByLabel('Search').fill('ada')
  await dialog.locator('.vs-pick-active', { hasText: 'Ada Lovelace' }).waitFor()
  await page.keyboard.press('Enter')
  await saved()
  expect((await get('hello-world')).author, { _ref: 'ada' }, 'author')
  await field('author').getByRole('button', { name: 'Change' }).click()
  await dialog.getByLabel('Search').fill('grace')
  await dialog.locator('.vs-pick-active', { hasText: 'Grace Hopper' }).waitFor()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await saved()
  expect((await get('hello-world')).author, { _ref: 'grace' }, 'author again')
})

await check('an image use gets its own crop and focus point', async () => {
  await field('cover').getByRole('button', { name: 'Crop' }).click()
  const dialog = page.getByRole('dialog', { name: 'Crop and focus point' })
  await dialog.locator('.vs-framing-stage img').waitFor()
  await dialog.getByLabel('Cut from the top').fill('10')
  await dialog.getByLabel('Cut from the top').press('Tab')
  await dialog.getByRole('button', { name: /^Focus point/ }).focus()
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Shift+ArrowDown')
  await dialog.getByRole('button', { name: 'Apply' }).click()
  await saved()
  const cover = (await get('hello-world')).cover
  expect([cover._ref, cover.alt], ['asset-desk', 'A tidy desk'], 'the use is kept')
  expect(cover.crop, { top: 0.1, bottom: 0, left: 0, right: 0 }, 'crop')
  expect(cover.hotspot, { x: 0.55, y: 0.6 }, 'focus point')
  if (!/cropped/.test(await field('cover').textContent()))
    throw new Error('the field does not say it is cropped')
})

await check('the crop is dragged by its edges and corners on the image, and the numbers follow', async () => {
  await field('cover').getByRole('button', { name: 'Crop' }).click()
  const dialog = page.getByRole('dialog', { name: 'Crop and focus point' })
  await dialog.locator('.vs-framing-stage img').waitFor()
  await dialog.getByRole('button', { name: 'Reset' }).click()
  const stage = await dialog.locator('.vs-framing-stage').boundingBox()
  const drag = async (handle, x, y) => {
    const box = await dialog.locator(`.vs-framing-handle-${handle}`).boundingBox()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(stage.x + stage.width * x, stage.y + stage.height * y, { steps: 4 })
    await page.mouse.up()
  }
  await drag('w', 0.2, 0.5)
  await drag('se', 0.9, 0.75)
  const read = async (side) => Number(await dialog.getByLabel(`Cut from the ${side}`).inputValue())
  const near = (value, want) => Math.abs(value - want) <= 1
  const sides = {
    left: await read('left'),
    right: await read('right'),
    bottom: await read('bottom'),
    top: await read('top'),
  }
  if (!near(sides.left, 20) || !near(sides.right, 10) || !near(sides.bottom, 25) || sides.top !== 0)
    throw new Error(`crop after dragging: ${JSON.stringify(sides)}`)
  await dialog.getByRole('button', { name: 'Apply' }).click()
  await saved()
  const crop = (await get('hello-world')).cover.crop
  if (!near(crop.left * 100, 20) || !near(crop.bottom * 100, 25))
    throw new Error(`stored ${JSON.stringify(crop)}`)
})

await check(
  'a list of strings is tokens: Enter adds, a pasted list splits, Backspace and the cross remove',
  async () => {
    const tags = field('tags')
    const input = tags.getByRole('textbox')
    await input.fill('one')
    await input.press('Enter')
    await input.fill('')
    await page.evaluate(() => navigator.clipboard?.writeText?.('').catch(() => {}))
    await input.evaluate((element) => {
      const data = new DataTransfer()
      data.setData('text', 'two\nthree')
      element.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
      )
    })
    await saved()
    expect((await get('hello-world')).tags, ['news', 'launch', 'one', 'two', 'three'], 'added')
    await input.press('Backspace')
    await tags.getByRole('button', { name: 'Remove one' }).click()
    await saved()
    expect((await get('hello-world')).tags, ['news', 'launch', 'two'], 'removed')
    // What is typed and left is kept.
    await input.fill('typed')
    await input.press('Tab')
    await saved()
    expect((await get('hello-world')).tags.at(-1), 'typed', 'kept on leaving')
    await tags.getByRole('button', { name: 'Remove typed' }).click()
    await tags.getByRole('button', { name: 'Remove two' }).click()
    await saved()
  },
)

await check('a type with groups shows them as sections, with links to each', async () => {
  const sections = await page.locator('.vs-form-section-head h2').allTextContents()
  expect(sections, ['Content', 'Details', 'Search'], 'sections')
  const nav = page.getByRole('navigation', { name: 'Sections of the form' })
  await nav.getByRole('button', { name: 'Details' }).click()
  await page.waitForFunction(() => document.activeElement?.closest('[data-section="details"]'))
})

await check(
  'a section the schema collapses starts closed, opens, and shows a warning that does not block',
  async () => {
    const toggle = page.locator('[data-section-toggle="search"]')
    expect(await toggle.getAttribute('aria-expanded'), 'false', 'starts closed')
    if (await field('seoTitle').isVisible()) throw new Error('the closed section shows its field')
    await toggle.click()
    expect(await toggle.getAttribute('aria-expanded'), 'true', 'opens')
    await field('seoTitle').getByRole('textbox').fill('x'.repeat(61))
    await saved()
    await field('seoTitle').locator('.vs-field-warnings').waitFor()
    expect(await field('seoTitle').locator('.vs-field-errors').count(), 0, 'no error')
    await page.getByRole('tab', { name: /Problems/ }).click()
    await page.getByRole('list', { name: 'Warnings' }).waitFor()
    await page.getByRole('tab', { name: /Edit/ }).click()
    await field('seoTitle').getByRole('textbox').fill('')
    await saved()
  },
)

await check('a field hidden by a condition appears, required, when the condition holds', async () => {
  if ((await field('linkUrl').count()) !== 0) throw new Error('the link field shows on an article')
  await pick(field('kind'), 'Link')
  await field('linkUrl').waitFor()
  if (!/\*/.test(await field('linkUrl').textContent()))
    throw new Error('the link field is not marked required')
  await saved()
  await pick(field('kind'), 'Article')
  await saved()
  await page.waitForFunction(() => !document.querySelector('.vs-form-top > [data-field="linkUrl"]'))
})

await check("the type list shows the schema's type groups", async () => {
  await page.locator('.vs-type-group-head', { hasText: 'Site' }).waitFor()
  const inSite = await page.locator('#vs-type-group-site a').allTextContents()
  expect(inSite.length, 2, 'types in the group')
})

const editable = () => field('body').locator('[contenteditable="true"]')
const bodyText = async () =>
  (await get('hello-world')).body.map((b) => (b.children ?? []).map((c) => c.text).join('')).join('|')

await check('rich text: typing, a new paragraph and bold', async () => {
  await editable().locator('p').first().click()
  await page.keyboard.press('End')
  await page.waitForTimeout(1200)
  expect(
    await page.textContent('[data-testid="save-state"]'),
    'Saved',
    'opening and clicking changes nothing',
  )
  await page.keyboard.type(' Really.')
  await page.keyboard.press('Enter')
  await page.keyboard.type('A new paragraph')
  await richSaved()
  expect(await bodyText(), 'Pricing|See the full list before you choose. Really.|A new paragraph|', 'text')
  // The editor follows the browser's selection a moment behind, so keys go in at a person's pace.
  for (let i = 0; i < 9; i++) {
    await page.keyboard.press('Shift+ArrowLeft')
    await page.waitForTimeout(60)
  }
  await page.waitForTimeout(150)
  await field('body').getByRole('button', { name: 'Bold' }).click()
  await richSaved()
  const block = (await get('hello-world')).body[2]
  expect(
    block.children.map((c) => [c.text, c.marks]),
    [
      ['A new ', []],
      ['paragraph', ['strong']],
    ],
    'spans',
  )
  const keys = (await get('hello-world')).body.flatMap((b) => [
    b._key,
    ...(b.children ?? []).map((c) => c._key),
  ])
  if (keys.some((key) => typeof key !== 'string' || !key)) throw new Error('a block or span has no _key')
})

await check('rich text: a style, a list and a link with its own fields', async () => {
  await field('body').getByLabel('Text style').click()
  await page.getByRole('option', { name: 'Heading 3', exact: true }).click()
  await richSaved()
  expect((await get('hello-world')).body[2].style, 'h3', 'style')
  await field('body').getByRole('button', { name: 'Bulleted list' }).click()
  await richSaved()
  expect((await get('hello-world')).body[2].listItem, 'bullet', 'list')
  await field('body').getByRole('button', { name: 'Link' }).click()
  // The link's `href` reads as "Address", and a link with a reference beside it may go to a document instead.
  await page.getByRole('dialog').getByRole('textbox', { name: 'Address' }).fill('/docs')
  await page.getByRole('dialog').getByRole('button', { name: 'Add' }).click()
  await richSaved()
  const block = (await get('hello-world')).body[2]
  expect(
    block.markDefs.map((m) => [m._type, m.href]),
    [['link', '/docs']],
    'markDefs',
  )
  if (!block.children.at(-1).marks.includes(block.markDefs[0]._key))
    throw new Error('the span does not carry the link')
  // Pointing the same link at a document drops the address.
  await editable().locator('.vs-rich-annotation').last().click()
  await field('body').getByRole('button', { name: 'Link' }).click()
  const dialog = page.getByRole('dialog', { name: 'Edit link' })
  await dialog.getByRole('radio', { name: 'Document' }).click()
  await dialog.getByRole('button', { name: 'Choose' }).click()
  await page
    .getByRole('dialog', { name: /^Choose/ })
    .getByRole('button', { name: /Sign up/ })
    .click()
  await dialog.getByRole('button', { name: 'Save' }).click()
  await richSaved()
  const [def] = (await get('hello-world')).body[2].markDefs
  if (def.href !== undefined || typeof def.document?._ref !== 'string')
    throw new Error(`the link should hold a document and no address, got ${JSON.stringify(def)}`)
})

await check('rich text: undo and redo buttons, and full screen', async () => {
  const before = (await get('hello-world')).body.length
  await editable().click()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Undo me')
  await richSaved()
  expect((await get('hello-world')).body.length, before + 1, 'typed a paragraph')
  // Undo until the paragraph is gone: the editor groups typing into steps of its own.
  for (let tries = 0; tries < 5 && (await get('hello-world')).body.length > before; tries++) {
    await field('body').getByRole('button', { name: 'Undo' }).click()
    await richSaved()
  }
  expect((await get('hello-world')).body.length, before, 'undone')
  await field('body').getByRole('button', { name: 'Redo' }).click()
  await richSaved()
  if ((await get('hello-world')).body.length <= before)
    throw new Error('redo did not bring the paragraph back')
  for (let tries = 0; tries < 5 && (await get('hello-world')).body.length > before; tries++) {
    await field('body').getByRole('button', { name: 'Undo' }).click()
    await richSaved()
  }

  await field('body').getByRole('button', { name: 'Full screen' }).click()
  const full = page.getByRole('dialog', { name: 'Body' })
  await full.waitFor()
  const box = await full.boundingBox()
  const viewport = page.viewportSize()
  if (!box || box.width < viewport.width - 1 || box.height < viewport.height - 1)
    throw new Error('full screen does not cover the window')
  // The rest of the page cannot be reached while it is open.
  if (!(await page.evaluate(() => document.querySelector('.vs-doc-head')?.closest('[inert]') !== null)))
    throw new Error('the page behind full screen is not inert')
  await page.keyboard.press('Escape')
  await full.waitFor({ state: 'detached' })
  if (await page.evaluate(() => document.querySelector('[inert]') !== null))
    throw new Error('something stayed inert after full screen closed')
})

await check('rich text: a custom block is inserted and edited with the generated form', async () => {
  await field('body').getByRole('button', { name: 'Insert call to action' }).click()
  await richSaved()
  const before = (await get('hello-world')).body.filter((b) => b._type === 'callToAction')
  expect(before.length, 2, 'call to action blocks')
  // The new block went in at the caret, above the one that was there.
  await editable().getByRole('button', { name: 'Edit' }).first().click()
  const dialog = page.getByRole('dialog', { name: 'Edit call to action' })
  await dialog.getByLabel(/Label/).fill('Begin')
  await dialog.getByRole('button', { name: 'Choose' }).click()
  await page
    .getByRole('dialog', { name: /Choose/ })
    .getByRole('button', { name: /Home/ })
    .click()
  await dialog.getByRole('button', { name: 'Save' }).click()
  await richSaved()
  const first = (await get('hello-world')).body.find((b) => b._type === 'callToAction')
  expect([first.label, first.page], ['Begin', { _ref: 'home' }], 'edited block')
})

await check('publish makes the draft live', async () => {
  await page.getByRole('button', { name: 'Publish', exact: true }).click()
  await page.waitForFunction(
    () => document.querySelector('[data-testid="status"]')?.textContent === 'Published',
  )
  const live = await get('hello-world', 'published')
  expect([live.title, live.author], ['Hello again', { _ref: 'grace' }], 'published copy')
})

await check('publishing right after typing in rich text takes the last words along', async () => {
  for (const [words, publish] of [
    [' By button.', () => page.getByRole('button', { name: 'Publish', exact: true }).click()],
    [' By keys.', () => page.keyboard.press('ControlOrMeta+Alt+p')],
  ]) {
    await editable().locator('p').first().click()
    await page.keyboard.press('End')
    await page.waitForTimeout(150)
    await page.keyboard.type(words)
    const before = (await get('hello-world', 'published'))._rev
    await publish()
    // The status said "Published" before too, so the store tells when it is done.
    let live = await get('hello-world', 'published')
    for (let i = 0; i < 40 && live._rev === before; i++) {
      await page.waitForTimeout(100)
      live = await get('hello-world', 'published')
    }
    if (!JSON.stringify(live.body).includes(words)) throw new Error(`the published copy lacks "${words}"`)
    await page.waitForFunction(
      () => document.querySelector('[data-testid="status"]')?.textContent === 'Published',
    )
    if (!(await editable().textContent()).includes(words)) throw new Error(`the editor lost "${words}"`)
    expect((await get('hello-world'))._status, 'published', 'no draft left behind')
  }
})

await check('the palette never puts a destructive command first', async () => {
  await page.keyboard.press('ControlOrMeta+k')
  await page.getByRole('option').first().waitFor()
  const first = await page.getByRole('option').first().textContent()
  if (/Unpublish|Delete|Discard/.test(first ?? '')) throw new Error(`first command: ${first}`)
  const all = await page.getByRole('option').allTextContents()
  const at = (word) => all.findIndex((text) => text.startsWith(word))
  if (at('Unpublish') < at('Show history')) throw new Error(`order: ${all.join(' / ')}`)
  await page.keyboard.press('Escape')
})

await check('the palette opens the document as JSON, draft and published', async () => {
  const live = (await get('hello-world', 'published')).title
  await field('title').locator('input').fill('Inspect me')
  await saved()
  await page.keyboard.press('ControlOrMeta+k')
  await page.getByRole('combobox').fill('inspect json')
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Document JSON' })
  await dialog.getByRole('region', { name: 'The document as JSON' }).waitFor()
  const read = async () => JSON.parse((await dialog.locator('pre').textContent()) ?? '')
  expect((await read()).title, 'Inspect me', 'draft')
  await dialog.getByRole('tab', { name: 'Published' }).click()
  await page.waitForFunction(() => !document.querySelector('.vs-json')?.textContent?.includes('Inspect me'))
  expect((await read()).title, live, 'published')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  await field('title').locator('input').fill(live)
  await saved()
})

await check('a draft typed back to the published copy is not a change', async () => {
  await field('title').locator('input').fill('Hello again!')
  await saved()
  expect(await status(), 'Published, with unpublished changes', 'status after a change')
  await field('title').locator('input').fill('Hello again')
  await saved()
  await page.waitForFunction(
    () => document.querySelector('[data-testid="status"]')?.textContent === 'Published',
  )
  expect((await get('hello-world'))._status, 'published', 'no draft left')
  expect(await page.getByRole('button', { name: 'Publish', exact: true }).isDisabled(), true, 'Publish')
})

await check('discarding a draft brings the published version back', async () => {
  await field('title').locator('input').fill('Scrap this')
  await saved()
  await more('Discard draft')
  await confirm('Discard draft')
  await page.waitForFunction(
    () => document.querySelector('[data-testid="status"]')?.textContent === 'Published',
  )
  expect(await field('title').locator('input').inputValue(), 'Hello again', 'title')
})

await check('blocks: add, fill in, move, duplicate and remove', async () => {
  await go('/doc/home')
  const blocks = field('blocks')
  await blocks.getByRole('button', { name: 'Add block' }).click()
  await page.getByRole('combobox', { name: 'Search blocks' }).fill('quo')
  await page.keyboard.press('Enter')
  await blocks.locator('.vs-item').last().getByLabel(/Text/).fill('Added here')
  await itemAction(blocks.locator('.vs-item').last(), 'Move up')
  await saved()
  const types = async () => (await get('home')).blocks.map((b) => `${b._type}:${b.heading ?? b.text}`)
  expect(await types(), ['hero:Welcome', 'quote:It works.', 'quote:Added here', 'features:Why'], 'after move')
  await itemAction(blocks.locator('.vs-item').nth(2), 'Duplicate')
  await itemAction(blocks.locator('.vs-item').first(), 'Remove')
  await saved()
  expect(
    await types(),
    ['quote:It works.', 'quote:Added here', 'quote:Added here', 'features:Why'],
    'after duplicate and remove',
  )
  const keys = (await get('home')).blocks.map((b) => b._key)
  expect(new Set(keys).size, 4, 'distinct keys')
})

await check('blocks: Alt and an arrow key move the focused block', async () => {
  const blocks = field('blocks')
  const types = async () => (await get('home')).blocks.map((b) => `${b._type}:${b.heading ?? b.text}`)
  const before = await types()
  await blocks.locator(':scope .vs-list > .vs-item').first().locator('.vs-item-toggle').focus()
  await page.keyboard.press('Alt+ArrowDown')
  await saved()
  expect(await types(), [before[1], before[0], ...before.slice(2)], 'moved down')
  await page.keyboard.press('Alt+ArrowUp')
  await saved()
  expect(await types(), before, 'moved back')
})

await check('blocks: dragged by the handle to any place, and Escape puts it back', async () => {
  const blocks = field('blocks')
  const types = async () => (await get('home')).blocks.map((b) => `${b._type}:${b.heading ?? b.text}`)
  const before = await types()
  const items = blocks.locator(':scope .vs-list > .vs-item')
  const dragTo = async (from, to, cancel = false) => {
    const handle = await items.nth(from).locator('.vs-item-handle').boundingBox()
    const target = await items.nth(to).boundingBox()
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2)
    await page.mouse.down()
    await page.mouse.move(handle.x, target.y + target.height - 3, { steps: 6 })
    if (cancel) await page.keyboard.press('Escape')
    await page.mouse.up()
  }
  await dragTo(0, 2)
  await saved()
  expect(await types(), [...before.slice(1, 3), before[0], ...before.slice(3)], 'first dragged to third')
  await dragTo(2, 0, true)
  await page.waitForTimeout(300)
  expect(await types(), [...before.slice(1, 3), before[0], ...before.slice(3)], 'Escape drops nothing')
  await itemAction(items.nth(2), 'Move up')
  await itemAction(items.nth(1), 'Move up')
  await saved()
  expect(await types(), before, 'moved back from the menu')
})

await check('blocks: added between others, by the insert point or from the keyboard', async () => {
  const blocks = field('blocks')
  const types = async () => (await get('home')).blocks.map((b) => b._type)
  const before = await types()
  const items = blocks.locator(':scope .vs-list > .vs-item')
  // The pointer: the insert point above the second item opens the menu there.
  await items.nth(1).hover()
  const second = await items.nth(1).boundingBox()
  await page.mouse.move(second.x + second.width / 2, second.y - 2)
  await items.nth(1).locator(':scope > .vs-insert').click()
  await page.getByRole('combobox', { name: 'Search blocks' }).fill('hero')
  await page.getByRole('option', { name: 'Hero' }).click()
  await saved()
  expect(await types(), [before[0], 'hero', ...before.slice(1)], 'inserted second')
  // The keyboard: the item's menu, Add below, then type and Enter in the menu.
  await items
    .nth(1)
    .getByRole('button', { name: /^Actions for/ })
    .focus()
  await page.keyboard.press('Enter')
  await page.getByRole('menuitem', { name: 'Add below' }).waitFor()
  await page.getByRole('menuitem', { name: 'Add below' }).press('Enter')
  const search = page.getByRole('combobox', { name: 'Search blocks' })
  await search.waitFor()
  await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'combobox')
  await page.keyboard.type('feat')
  await page.keyboard.press('Enter')
  await saved()
  expect(await types(), [before[0], 'hero', 'features', ...before.slice(1)], 'inserted third')
  await itemAction(items.nth(2), 'Remove')
  await itemAction(items.nth(1), 'Remove')
  await saved()
  expect(await types(), before, 'back as it was')
})

await check('blocks: the add menu searches, and says when nothing matches', async () => {
  const blocks = field('blocks')
  await blocks.getByRole('button', { name: 'Add block' }).click()
  const search = page.getByRole('combobox', { name: 'Search blocks' })
  await search.fill('zzz')
  await page.getByText('No block matches “zzz”').waitFor()
  await search.fill('')
  expect(await page.getByRole('option').count(), 3, 'every kind')
  await page.keyboard.press('Escape')
  await page.getByRole('listbox', { name: 'Kinds of block' }).waitFor({ state: 'detached' })
})

await check('blocks: a list inside a block', async () => {
  const features = field('blocks').locator(':scope > .vs-field-set > .vs-list > .vs-item').last()
  await features.getByRole('button', { name: /^Features/ }).click()
  await features.getByRole('button', { name: 'Add item' }).click()
  await features.locator('.vs-item').last().getByLabel(/Title/).fill('Fast')
  await saved()
  expect(
    (await get('home')).blocks.at(-1).items.map((i) => i.title),
    ['Typed', 'Fast'],
    'items',
  )
})

await check('a translation starts from the source and is its own document', async () => {
  await more('Translate to de')
  await page.waitForFunction(() => window.location.hash === '#/doc/home-de')
  await page.waitForSelector('.vs-form')
  const de = await get('home-de')
  expect([de._locale, de._translationKey, de.title], ['de', 'home', 'Home'], 'translation')
})

let createdId
await check('a new document is created by the first change, and says what is missing', async () => {
  await go('/type/post')
  await page.getByRole('button', { name: 'New post' }).click()
  await page.waitForSelector('.vs-form')
  expect(await status(), 'New', 'status')
  await field('title').locator('input').pressSequentially('Made in the Studio', { delay: 15 })
  await page.waitForFunction(() => window.location.hash.startsWith('#/doc/'))
  await saved()
  createdId = await page.evaluate(() => window.location.hash.slice('#/doc/'.length))
  expect((await get(createdId)).title, 'Made in the Studio', 'title')
  expect(
    await field('title').locator('input').inputValue(),
    'Made in the Studio',
    'typed text survived the create',
  )
  expect(await status(), 'Draft', 'status')
  await page.getByRole('tab', { name: /Problems/ }).click()
  const issues = await page.textContent('[data-testid="issues"]')
  if (!/Slug/.test(issues) || !/Author/.test(issues)) throw new Error(`issues: ${issues}`)
  // A problem leads to its field.
  await page.getByRole('button', { name: /Slug/ }).click()
  await page.waitForSelector('.vs-form')
  await page.waitForFunction(() => document.activeElement?.closest('[data-field="slug"]'))
  if ((await field('slug').locator('.vs-field-errors').count()) !== 1)
    throw new Error('no inline issue on slug')
})

await check('Publish with problems goes to the first one, then works once complete', async () => {
  await go(`/doc/${createdId}`)
  await page.waitForSelector('.vs-form')
  await page.getByRole('button', { name: 'Publish', exact: true }).click()
  await page
    .locator('.vs-toast-title', { hasText: '“Made in the Studio” cannot be published yet: 2 problems' })
    .waitFor()
  await page.waitForFunction(() => document.activeElement?.closest('[data-field]'))
  expect(await page.locator('.vs-banner-danger').count(), 0, 'no banner repeating the problems')
  expect(await get(createdId, 'published'), null, 'not published')
  await field('slug').locator('input').fill('made-in-the-studio')
  await field('author').getByRole('button', { name: 'Choose' }).click()
  await page.getByRole('dialog').getByLabel('Search').fill('ada')
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /Ada Lovelace/ })
    .click()
  await saved()
  await page.getByRole('button', { name: 'Publish', exact: true }).click()
  await page.waitForFunction(
    () => document.querySelector('[data-testid="status"]')?.textContent === 'Published',
  )
  expect((await get(createdId, 'published')).slug, 'made-in-the-studio', 'published')
})

await check('rich text starts from an empty field', async () => {
  await editable().click()
  await page.keyboard.type('First words')
  await richSaved()
  const body = (await get(createdId)).body
  expect(
    body.map((b) => b.children.map((c) => c.text).join('')),
    ['First words'],
    'body',
  )
})

await check('a document is unpublished and deleted', async () => {
  await more('Unpublish')
  await confirm('Unpublish')
  await page.waitForFunction(() => document.querySelector('[data-testid="status"]')?.textContent === 'Draft')
  expect(await get(createdId, 'published'), null, 'unpublished')
  await more('Delete')
  await confirm('Delete')
  await page.waitForFunction(() => window.location.hash === '#/type/post')
  expect(await get(createdId), null, 'deleted')
})

await check('a singleton opens straight away, with one input per language', async () => {
  await go('/type/settings')
  await page.waitForSelector('.vs-form')
  // One language at a time, with a switch above the input.
  const german = field('siteName').getByRole('button', { name: 'DE German', exact: true })
  await german.click()
  expect(await german.getAttribute('aria-pressed'), 'true', 'German chosen')
  await field('siteName').getByRole('textbox', { name: 'Site name' }).fill('Beispielseite')
  await field('visitorsPerMonth').getByRole('textbox').fill('1200')
  await field('launch').locator('input').fill('2027-01-15')
  await field('related').getByRole('button', { name: 'Add reference' }).click()
  await field('related').getByRole('button', { name: 'Choose' }).click()
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /Sign up/ })
    .click()
  await saved()
  const doc = await get('settings')
  expect(doc.siteName, { en: 'Example', de: 'Beispielseite' }, 'siteName')
  expect([doc.visitorsPerMonth, doc.launch], [1200, '2027-01-15'], 'number and date')
  expect(
    doc.related.map((r) => r._ref),
    ['signup'],
    'related',
  )
})

await check('a date is typed in words or picked from the calendar by keyboard', async () => {
  await go('/type/settings')
  await page.waitForSelector('.vs-form')
  const input = field('launch').getByRole('textbox', { name: 'Launch' })
  // Words in the locale's way, shown again in its form when the input is left.
  await input.fill('Feb 3, 2027')
  await saved()
  expect((await get('settings')).launch, '2027-02-03', 'typed in words')
  await input.press('Tab')
  expect(await input.inputValue(), 'Feb 3, 2027', 'shown in the locale form')
  // What is not a date is kept as typed, said so, and not saved.
  await input.fill('soon')
  await input.press('Tab')
  await page.getByText('Not a date.').waitFor()
  expect(await input.getAttribute('aria-invalid'), 'true', 'marked invalid')
  expect((await get('settings')).launch, '2027-02-03', 'not saved')
  await input.fill('2027-02-03')
  // The calendar opens on the chosen day; arrows move, Enter picks, focus returns to the button.
  await field('launch').getByRole('button', { name: 'Choose a date for Launch' }).click()
  const grid = page.getByRole('dialog', { name: 'Calendar' })
  const focusOn = (day) =>
    page.waitForFunction((d) => document.activeElement?.getAttribute('aria-label') === d, day)
  // Focus on the chosen day.
  await focusOn('Wednesday, February 3, 2027')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Enter')
  await saved()
  expect((await get('settings')).launch, '2027-02-11', 'picked by keyboard')
  expect(await input.inputValue(), 'Feb 11, 2027', 'the input shows the pick')
  // Page Down moves a month, Escape closes without picking.
  await field('launch').getByRole('button', { name: 'Choose a date for Launch' }).click()
  await focusOn('Thursday, February 11, 2027')
  await page.keyboard.press('PageDown')
  await focusOn('Thursday, March 11, 2027')
  expect(await grid.getByRole('heading').textContent(), 'March 2027', 'a month on')
  await page.keyboard.press('Escape')
  expect((await get('settings')).launch, '2027-02-11', 'Escape picks nothing')
})

await check('a conflicting change by someone else is reported, and their version can be kept', async () => {
  await go('/doc/grace')
  await page.waitForSelector('.vs-form')
  await call('documents.patch', { id: 'grace', patch: [{ set: { path: ['role'], value: 'Admiral' } }] })
  // The Studio hears of the change and reloads when nothing is unsaved.
  await page.waitForFunction(
    () => document.querySelector('.vs-form [data-field="role"] input')?.value === 'Admiral',
  )
  await field('role').locator('input').pressSequentially(' and')
  await call('documents.patch', { id: 'grace', patch: [{ set: { path: ['role'], value: 'Rear admiral' } }] })
  await page.waitForSelector('[data-testid="conflict"]')
  expect((await get('grace')).role, 'Rear admiral', 'their change is kept')
  await page.getByRole('button', { name: 'Keep all of theirs' }).click()
  await page.waitForFunction(
    () => document.querySelector('.vs-form [data-field="role"] input')?.value === 'Rear admiral',
  )
})

await check('a change by someone else to another field merges', async () => {
  await go('/doc/ada')
  await page.waitForSelector('.vs-form')
  await field('name').locator('input').focus()
  await page.keyboard.press('End')
  await page.keyboard.type(', Countess')
  await call('documents.patch', { id: 'ada', patch: [{ set: { path: ['role'], value: 'Editor in chief' } }] })
  await saved()
  const doc = await get('ada')
  expect([doc.name, doc.role], ['Ada Lovelace, Countess', 'Editor in chief'], 'merged')
})

await check('the drafts screen publishes what is chosen, then everything that is ready', async () => {
  await go('/drafts')
  await page.waitForSelector('[data-testid="drafts"] li')
  const ready = await page.locator('[data-testid="drafts"] li [role="checkbox"]').count()
  if (ready > 1) {
    await page.locator('[data-testid="drafts"] li [role="checkbox"]').first().click()
    await page.getByRole('button', { name: /^Publish 1 selected$/ }).waitFor()
    await page.getByTestId('selection-bar').getByText('1 selected').waitFor()
  }
  expect(
    (await page.getByTestId('drafts-held').textContent()).includes('1 draft has problems'),
    true,
    'says why one is left out',
  )
  await page.getByRole('button', { name: /Publish \d+ (ready|selected)/ }).click()
  if (ready > 1) {
    await page.waitForFunction(
      (count) => document.querySelectorAll('[data-testid="drafts"] li').length === count,
      ready,
    )
    await page.getByRole('button', { name: /Publish \d+ ready/ }).click()
  }
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="drafts"] li').length === 1)
  expect(
    await page.locator('[data-testid="drafts"] li .vs-row-title').textContent(),
    'A second post',
    'the incomplete draft stays',
  )
  expect(
    await page.getByRole('button', { name: /^Publish/ }).count(),
    0,
    'no publish button with nothing ready',
  )
  expect(
    (await page.getByTestId('drafts-held').textContent()).startsWith(
      'Nothing is ready to publish: 1 draft has problems',
    ),
    true,
    'says why nothing is ready',
  )
  expect((await get('settings', 'published')).siteName.de, 'Beispielseite', 'published settings')
})

await check('the media library lists assets and opens one', async () => {
  await go('/media')
  await page.waitForSelector('.vs-media li')
  expect(await page.locator('.vs-media li').count(), 3, 'assets')
  await page.getByRole('link', { name: /team\.svg/ }).click()
  await page.waitForSelector('.vs-form')
  await page.getByLabel('Alt').fill('The whole team')
  await saved()
  expect((await get('asset-team')).alt, 'The whole team', 'alt')
})

await check('a file is uploaded, measured in the browser and stays unpublished until used', async () => {
  await go('/media')
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
  await page
    .locator('input[type="file"]')
    .setInputFiles({ name: 'dot.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') })
  await page.waitForFunction(() => document.querySelectorAll('.vs-media li').length === 4)
  const found = await call('documents.query', {
    from: 'vandra.asset',
    where: { filename: 'dot.png' },
    perspective: 'draft',
  })
  const asset = found.items[0]
  expect([asset.mimeType, asset.width, asset.height, asset._status], ['image/png', 1, 1, 'draft'], 'asset')
  if (!String(asset.lqip).startsWith('data:image/')) throw new Error('no preview was computed')
  await page.waitForFunction(() => document.querySelector('.vs-media li img')?.naturalWidth > 0)
  // It went straight to the asset store, hashed in the browser, not through assets.upload.
  const direct = await page.evaluate(() => window.__directUploads)
  expect(direct.length, 1, 'direct uploads')
  expect(direct[0].startsWith(asset.hash.slice('sha256:'.length)), true, 'keyed by the hash')
})

await check('the media library sorts, filters to files not used, and deletes the chosen ones', async () => {
  await go('/media')
  await page.waitForSelector('.vs-media li')
  await page.getByLabel('Sort by').click()
  await page.getByRole('option', { name: 'Name A to Z' }).click()
  await page.waitForFunction(() => document.querySelector('.vs-media-name')?.textContent === 'desk.svg')
  const all = (await call('documents.query', { from: 'vandra.asset', perspective: 'draft', limit: 50 })).items
  const unused = []
  for (const asset of all)
    if ((await call('documents.usedBy', { id: asset._id })).items.length === 0) unused.push(asset.filename)
  await page.getByLabel('Use', { exact: true }).click()
  await page.getByRole('option', { name: 'Not used' }).click()
  await page.waitForFunction(
    (count) =>
      document.querySelectorAll('.vs-media li').length === count &&
      !document.querySelector('.vs-media[aria-busy]'),
    unused.length,
  )
  const names = await page.locator('.vs-media-name').allTextContents()
  expect(names, [...unused].sort(), 'not used')
  await page.getByRole('checkbox', { name: 'Select dot.png' }).click()
  await page.getByTestId('selection-bar').getByText('1 selected').waitFor()
  await page.getByTestId('selection-bar').getByRole('button', { name: 'Delete' }).click()
  await page.getByRole('dialog', { name: 'Delete 1 file?' }).waitFor()
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click()
  await page.waitForFunction(
    (count) => document.querySelectorAll('.vs-media li').length === count - 1,
    unused.length,
  )
  const gone = await call('documents.query', {
    from: 'vandra.asset',
    perspective: 'draft',
    where: { filename: 'dot.png' },
  })
  expect(gone.items.length, 0, 'dot.png deleted')
})

await check(
  '"used by" lists the documents that reference one, nested references and assets included',
  async () => {
    // Earlier checks made Grace the post's author.
    await go('/doc/grace')
    await page.getByRole('tab', { name: /^Used by\s*1$/ }).waitFor()
    await page.getByRole('tab', { name: /Used by/ }).click()
    await page.waitForFunction(() => window.location.hash === '#/doc/grace/used-by')
    await page.waitForSelector('[data-testid="used-by"] li')
    // An asset: earlier checks made asset-desk the post's cover, and Ada's photo is it too.
    const users = (await call('documents.usedBy', { id: 'asset-desk' })).items.map((item) => item._id)
    expect(users.sort(), ['ada', 'hello-world'], 'asset-desk is used by')
    await go('/doc/asset-desk/used-by')
    await page.waitForSelector('[data-testid="used-by"] li')
    const used = await page.locator('[data-testid="used-by"] li a').allTextContents()
    expect(used.length, 2, `used by ${used.join(', ')}`)
    // Person has no `studio.title` hint, which is what documents.usedBy names a title by.
    await page.locator('[data-testid="used-by"] li a', { hasText: 'ada' }).click()
    await page.waitForFunction(() => window.location.hash === '#/doc/ada')
    await page.getByRole('button', { name: 'Back to desk.svg' }).waitFor()
    // A document used by nothing says so.
    await go('/doc/guest-07/used-by')
    await page.getByRole('tab', { name: /^Used by\s*0$/ }).waitFor()
    await page.getByText('Nothing references this yet').waitFor()
  },
)

await check('a file dropped on the asset picker is uploaded and chosen', async () => {
  await go('/doc/hello-world')
  await page.waitForSelector('.vs-form')
  const before = (await get('hello-world')).cover
  await replaceFromLibrary(field('cover'))
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
  const picker = page.getByRole('dialog', { name: 'Choose an asset' })
  await picker.locator('.vs-picker').evaluate((element, base64) => {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
    const data = new DataTransfer()
    data.items.add(new File([bytes], 'dropped.png', { type: 'image/png' }))
    for (const type of ['dragover', 'drop'])
      element.dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true }))
  }, png)
  await picker.waitFor({ state: 'detached' })
  await saved()
  const cover = (await get('hello-world')).cover
  const asset = await get(cover._ref)
  // The same bytes as the file uploaded before, so the store hands back that asset.
  expect([asset.mimeType, cover._ref === before._ref], ['image/png', false], 'the dropped file is the cover')
  if (/cropped/.test(await field('cover').textContent())) throw new Error('the old crop was carried over')
  await call('documents.patch', { id: 'hello-world', patch: [{ set: { path: ['cover'], value: before } }] })
})

await check('the preview pane shows the draft on the site, and follows each save', async () => {
  await go('/doc/hello-world')
  await page.waitForSelector('.vs-form')
  await page.getByRole('button', { name: 'Preview' }).click()
  const frame = page.frameLocator('[data-testid="preview"] iframe')
  const title = (await get('hello-world')).title
  await frame.locator('h1').filter({ hasText: title }).waitFor()
  const src = await page.getAttribute('[data-testid="preview"] iframe', 'src')
  if (!/vandra-preview=vpt_/.test(src)) throw new Error(`no token in ${src}`)
  await field('title').locator('input').fill('Hello, preview')
  await saved()
  await frame.locator('h1').filter({ hasText: 'Hello, preview' }).waitFor()
  await frame.getByText('Draft').waitFor()
  // People have no page on the demo site, so there is no button for them.
  await go('/doc/grace')
  await page.waitForSelector('.vs-form')
  await page.waitForTimeout(300)
  // Exact: the back control may name a post whose title has "preview" in it.
  if (await page.getByRole('button', { name: 'Preview', exact: true }).count())
    throw new Error('a person has a preview button')
  // The pane stays open from one post to the next.
  await go('/doc/hello-world')
  await frame.locator('h1').waitFor()
  await page.getByRole('button', { name: 'Close' }).click()
  await page.waitForSelector('[data-testid="preview"]', { state: 'detached' })
  await field('title').locator('input').fill(title)
  await saved()
})

await check(
  'click to edit: the overlay is ink, and a click on rich text puts the caret in that block',
  async () => {
    await go('/doc/hello-world')
    await page.waitForSelector('.vs-form')
    await page.getByRole('button', { name: 'Preview', exact: true }).click()
    const frame = page.frameLocator('[data-testid="preview"] iframe')
    const heading = frame.locator('h1')
    await heading.waitFor()
    await frame.getByRole('button', { name: /Click to edit: on/ }).waitFor()
    await heading.hover()
    const box = await frame.locator('vandra-preview').evaluate((host) => {
      const box = host.shadowRoot.querySelector('.box')
      const style = getComputedStyle(box)
      return {
        shown: style.display,
        outline: style.outlineColor,
        tag: host.shadowRoot.querySelector('.tag').textContent,
      }
    })
    expect(box.shown, 'block', 'the outline shows on hover')
    expect(box.outline, 'rgb(22, 26, 34)', 'the outline is ink, not a key colour')
    expect(box.tag, 'post › title', 'the tag names the field')
    // A click on a span inside the body: the caret lands at its start, in the editor, not on the toolbar.
    await frame.locator('main span', { hasText: 'full list' }).first().click()
    await page.waitForFunction(() => {
      const at = window.getSelection()?.anchorNode
      return (
        document.activeElement?.matches('[data-pt-editor]') &&
        at &&
        document.activeElement.contains(at) &&
        at.textContent?.includes('full list')
      )
    })
    await page.getByRole('button', { name: 'Close' }).click()
  },
)

await check('the preview pane has an address line with Back and Reload', async () => {
  await go('/doc/hello-world')
  await page.waitForSelector('.vs-form')
  await page.getByRole('button', { name: 'Preview', exact: true }).click()
  const frame = page.frameLocator('[data-testid="preview"] iframe')
  await frame.locator('h1').waitFor()
  const address = page.getByRole('textbox', { name: 'Page address' })
  await page.waitForFunction(
    () => document.querySelector('.vs-preview-address')?.value === '/preview.html?slug=hello-world',
  )
  const back = page.getByRole('button', { name: 'Back', exact: true })
  if (!(await back.isDisabled())) throw new Error('Back is offered before the frame went anywhere')
  await address.fill('?slug=nowhere')
  await address.press('Enter')
  await frame.getByText('There is no post at this address.').waitFor()
  // The token goes with an address on the same site, and is not shown.
  const src = await page.getAttribute('[data-testid="preview"] iframe', 'src')
  if (!/slug=nowhere/.test(src) || !/vandra-preview=vpt_/.test(src)) throw new Error(`frame at ${src}`)
  expect(await address.inputValue(), '/preview.html?slug=nowhere', 'the address line follows the page')
  await back.click()
  await frame.locator('h1').waitFor()
  expect(await address.inputValue(), '/preview.html?slug=hello-world', 'Back returns')
  await page.getByRole('button', { name: 'Reload', exact: true }).click()
  await frame.locator('h1').waitFor()
  await page.getByRole('button', { name: 'Close' }).click()
})

await check('a conflict shows both versions side by side and keeps a choice per field', async () => {
  await go('/doc/grace')
  await page.waitForSelector('.vs-form')
  const before = await get('grace')
  for (const name of ['role', 'name']) {
    await field(name).locator('input').focus()
    await page.keyboard.press('End')
    await page.keyboard.type(' (mine)')
  }
  await call('documents.patch', {
    id: 'grace',
    patch: [
      { set: { path: ['role'], value: 'Commodore' } },
      { set: { path: ['name'], value: 'Grace Brewster Hopper' } },
    ],
  })
  await page.waitForSelector('[data-testid="conflict"]')
  const rows = page.locator('[data-testid="conflict"] tbody tr')
  expect(await rows.count(), 2, 'one row per field')
  const role = page.locator('[data-testid="conflict"] tr[data-path="role"]')
  expect(await role.locator('[data-side="theirs"] .vs-compare-value').textContent(), 'Commodore', 'theirs')
  expect(
    await role.locator('[data-side="mine"] .vs-compare-value').textContent(),
    `${before.role} (mine)`,
    'mine',
  )
  await role.getByRole('button', { name: /^Keep theirs/ }).click()
  expect(
    await role.getByRole('button', { name: /^Keep theirs/ }).getAttribute('aria-pressed'),
    'true',
    'chosen',
  )
  expect(await role.locator('td.vs-selected [data-side="theirs"]').count(), 1, 'the kept side is marked')
  await page.getByRole('button', { name: 'Save these choices' }).click()
  await page.waitForSelector('[data-testid="conflict"]', { state: 'detached' })
  await saved()
  const doc = await get('grace')
  expect([doc.role, doc.name], ['Commodore', `${before.name} (mine)`], 'stored')
  expect(await field('role').locator('input').inputValue(), 'Commodore', 'the form shows theirs')
})

await check('history names who changed what and compares two versions', async () => {
  await go('/doc/ada')
  await page.getByRole('tab', { name: 'History' }).click()
  await page.waitForSelector('[data-testid="history"] .vs-timeline')
  await page.waitForFunction(() =>
    [...document.querySelectorAll('[data-testid="actor"]')].some(
      (node) => node.textContent === 'Margaret Hamilton',
    ),
  )
  const actors = await page.locator('[data-testid="actor"]').allTextContents()
  for (const name of ['Margaret Hamilton', "Sam Rivera's agent", 'Sam Rivera'])
    if (!actors.includes(name)) throw new Error(`no ${name} in ${actors.join(', ')}`)
  const entry = page.locator('.vs-timeline-entry', { hasText: "Sam Rivera's agent" })
  await entry.click()
  const row = page.locator('[data-testid="compare"] tr[data-path="role"]')
  expect(await row.locator('td').allTextContents(), ['Editor', 'Editor at large'], 'the comparison')
})

await check('the timeline moves with the arrow keys and compares with any version', async () => {
  const selected = () => page.locator('.vs-timeline-entry[aria-pressed="true"]').getAttribute('data-rev')
  const first = await selected()
  await page.locator('.vs-timeline-entry[aria-pressed="true"]').focus()
  await page.keyboard.press('Home')
  const top = await selected()
  await page.keyboard.press('ArrowDown')
  const next = await selected()
  if (next === top) throw new Error('ArrowDown did not move')
  expect(await page.evaluate(() => document.activeElement?.getAttribute('data-rev')), next, 'focus follows')
  expect(await page.locator('.vs-timeline-entry[tabindex="0"]').count(), 1, 'one Tab stop')
  await pick(page.locator('.vs-history-tools'), 'Nothing (an empty document)')
  await page.waitForSelector('[data-testid="compare"] tr[data-path="name"]')
  // Back to the version the previous check chose.
  await page.locator(`.vs-timeline-entry[data-rev="${first}"]`).click()
  expect(await selected(), first, 'chosen again')
})

await check('restoring an old version makes it the draft and leaves the live copy', async () => {
  const live = (await get('ada', 'published')).role
  await page.getByRole('button', { name: 'Restore this version' }).click()
  await confirm('Restore')
  await page.locator('.vs-toast', { hasText: 'Restored as a draft' }).waitFor()
  await page.waitForFunction(() => window.location.hash === '#/doc/ada')
  await page.waitForSelector('.vs-form')
  expect((await get('ada')).role, 'Editor at large', 'draft')
  expect((await get('ada', 'published')).role, live, 'published')
  expect(await field('role').locator('input').inputValue(), 'Editor at large', 'the form')
  const history = await call('documents.history', { id: 'ada' })
  expect(history.entries[0].operation, 'documents.restore', 'recorded')
})

await check('on a narrow screen one region shows at a time, with a way back', async () => {
  await page.setViewportSize({ width: 390, height: 800 })
  await go('/')
  await page.getByRole('link', { name: /^Post\b/ }).click()
  await page.waitForSelector(rows)
  expect(await page.locator('.vs-types').count(), 0, 'no types pane beside the list')
  await page.locator(rows).filter({ hasText: 'A second post' }).click()
  await page.waitForSelector('.vs-form')
  expect(await page.locator('.vs-documents').count(), 0, 'no list beside the document')
  await page.locator('.vs-narrow-back a').click()
  await page.waitForSelector(rows)
  await page.setViewportSize({ width: 1200, height: 900 })
})

await check('a side pane hides with its button and shows again from the strip it leaves', async () => {
  await go('/type/post')
  await page.waitForSelector(rows)
  await page.getByRole('button', { name: 'Hide content' }).click()
  await page.locator('.vs-types').waitFor({ state: 'hidden' })
  const strip = page.getByRole('button', { name: 'Show content' })
  expect(await strip.evaluate((el) => el === document.activeElement), true, 'focus on the strip')
  expect(await strip.getAttribute('aria-expanded'), 'false', 'the strip says the pane is hidden')
  await strip.click()
  await page.locator('.vs-types').waitFor()
  expect(
    await page.getByRole('button', { name: 'Hide content' }).evaluate((el) => el === document.activeElement),
    true,
    'focus back on Hide',
  )
})

await check('a localised type asks for the language at the plus button', async () => {
  await go('/type/page')
  await page.waitForSelector(rows)
  await page.getByRole('button', { name: 'New page' }).click()
  await page.getByRole('menuitem', { name: 'German' }).click()
  await page.waitForFunction(() => window.location.hash.startsWith('#/new/page/de/'))
  await page.waitForSelector('.vs-form')
})

await check('the language versions of one document share a row', async () => {
  // An earlier check may have made the German version already.
  const made = (await get('home-de'))
    ? undefined
    : await call('documents.createTranslation', { id: 'home', locale: 'de' })
  await go('/type/person')
  await go('/type/page')
  await page.waitForSelector(rows)
  expect(await page.locator(rows).count(), 2, 'one row per document')
  const home = page.locator(rows).filter({ hasText: 'Home' })
  expect(await home.locator('.vs-row-lang:not([data-missing])').allTextContents(), ['en', 'de'], 'languages')
  expect(await page.textContent('[data-testid="count"]'), '2 documents', 'count')
  if (made) await call('documents.delete', { id: made.document._id })
})

await check('rows show their image, and each type its count', async () => {
  await go('/type/post')
  await page.waitForSelector(`${rows} .vs-row-thumb img`)
  const post = page.locator('.vs-types a', { hasText: 'Post' })
  expect(await post.locator('.vs-count').textContent(), '2', 'post count')
  expect(
    await page.locator('.vs-types a', { hasText: 'Settings' }).locator('.vs-count').count(),
    0,
    'no count for a singleton',
  )
})

await check('a singleton and a file keep the document column where other documents are', async () => {
  await go('/doc/hello-world')
  await page.waitForSelector('.vs-form')
  const where = () => page.locator('.vs-document-region').evaluate((el) => el.getBoundingClientRect().left)
  const post = await where()
  await go('/type/settings')
  await page.waitForSelector('.vs-form')
  expect(await where(), post, 'settings')
  await go('/media')
  await page.locator('.vs-media-grid a, .vs-media a').first().click()
  await page.waitForSelector('.vs-form')
  expect(await where(), post, 'a file')
})

await check('a file opened from Media keeps Media around it, and says where it is used', async () => {
  expect(await page.getByRole('button', { name: 'Publish' }).count(), 0, 'no Publish')
  expect(/^(Used in|Not used)/.test(await status()), true, `status says where it is used: ${await status()}`)
  await page.getByRole('link', { name: 'All files' }).click()
  await page.waitForFunction(() => window.location.hash === '#/media')
})

await check('Duplicate starts a draft copy, without the values that must be unique', async () => {
  await go('/doc/hello-world')
  await page.waitForSelector('.vs-form')
  const source = await get('hello-world')
  await more('Duplicate')
  await page.waitForFunction(() => /^#\/doc\/(?!hello-world$)/.test(window.location.hash))
  await page.locator('.vs-toast', { hasText: 'Duplicated' }).waitFor()
  const id = await page.evaluate(() => decodeURIComponent(window.location.hash.slice('#/doc/'.length)))
  const copy = await get(id)
  expect(copy.title, source.title, 'title copied')
  expect(copy.slug, undefined, 'slug left out')
  expect(await get(id, 'published'), null, 'not published')
  await call('documents.delete', { id })
})

await check('Cmd or Ctrl + Alt + P publishes, and the palette shows the shortcut', async () => {
  await go('/doc/ada')
  await page.waitForSelector('.vs-form')
  await field('role').locator('input').fill('Chief editor')
  await saved()
  await page.keyboard.press('ControlOrMeta+k')
  // Typed only once the search has focus, or the first letter can land before the palette is open.
  await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'combobox')
  await page.keyboard.type('Publish')
  const row = page.getByRole('option', { name: /^Publish/ })
  expect((await row.locator('kbd').textContent())?.endsWith('P'), true, 'shortcut shown')
  await page.keyboard.press('Escape')
  await page.keyboard.press('ControlOrMeta+Alt+KeyP')
  await page.getByRole('dialog', { name: 'Published', exact: true }).waitFor()
  expect((await get('ada', 'published')).role, 'Chief editor', 'published')
})

await open('/doc/grace', '?drafts=off')
await check('on a store without drafts nothing is written until Save', async () => {
  await page.waitForSelector('.vs-form')
  expect(await status(), 'Live', 'status')
  expect(await page.locator('[data-testid="draft-count"]').count(), 0, 'no draft count')
  await field('role').locator('input').fill('Programmer')
  await page.waitForTimeout(900)
  expect((await get('grace', 'published')).role, 'Writer', 'not written yet')
  await page.getByRole('button', { name: 'Save' }).click()
  await saved()
  expect((await get('grace', 'published')).role, 'Programmer', 'written')
})

await check('on a store without drafts a new document must be complete to be created', async () => {
  await go('/type/person')
  await page.getByRole('button', { name: 'New person' }).click()
  await page.waitForSelector('.vs-form')
  await field('role').locator('input').fill('Intern')
  await page.getByRole('button', { name: 'Create' }).click()
  await page.waitForSelector('.vs-banner-danger')
  await field('name').locator('input').fill('Linus')
  await page.getByRole('button', { name: 'Create' }).click()
  await page.waitForFunction(() => window.location.hash.startsWith('#/doc/'))
  const id = await page.evaluate(() => window.location.hash.slice('#/doc/'.length))
  expect((await get(id, 'published')).name, 'Linus', 'created')
})

await browser.close()
await server.close()
for (const [ok, name] of results) console.log(`${ok ? '✓' : '✗'} ${name}`)
const failed = results.filter(([ok]) => !ok).length
console.log(`\n${results.length - failed} of ${results.length} checks passed`)
process.exit(failed ? 1 : 0)
