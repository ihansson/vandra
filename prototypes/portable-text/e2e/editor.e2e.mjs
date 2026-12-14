// Drives the prototype in a real browser. The page keeps a stand-in for the
// Vandra store that only ever changes by applying translated Vandra patch
// steps. Each step below does one ordinary edit, then checks that the edit
// reached the store and that the store still equals the editor's value.
// Run with the dev server up (pnpm dev), then: node e2e/editor.e2e.mjs
import { chromium } from 'playwright'

const url = process.env.URL ?? 'http://localhost:5174/'
const mac = process.platform === 'darwin'
const lineStart = mac ? 'Meta+ArrowLeft' : 'Home'
const lineEnd = mac ? 'Meta+ArrowRight' : 'End'
const undo = mac ? 'Meta+z' : 'Control+z'

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } })
const errors = []
page.on('pageerror', (e) => errors.push(String(e)))
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
await page.goto(url)
const editable = page.getByTestId('editable')
await editable.waitFor()

const results = []
const stored = async () => JSON.parse(await page.getByTestId('stored').innerText())
const texts = (value) => value.map((b) => (b.children ?? []).map((c) => c.text).join(''))
async function step(name, act, expectFn) {
  try {
    await act()
  } catch (e) {
    results.push({ name, ok: false, effect: `could not act: ${String(e).split('\n')[0]}` })
    return stored()
  }
  await page.waitForTimeout(Number(process.env.SETTLE ?? 1500))
  const sync = await page.getByTestId('sync').innerText()
  const value = await stored()
  let effect
  try {
    effect = expectFn(value)
  } catch (e) {
    effect = `threw ${e}`
  }
  results.push({
    name,
    ok: sync.startsWith('Store matches') && / 0 mismatches/.test(sync) && effect === true,
    sync,
    effect,
  })
  return value
}
// A short pause after moving the caret. With none, a key typed in the same
// instant as a caret move can land at the old caret position (seen once with
// a leading space; a person cannot type that fast).
const pause = () => page.waitForTimeout(150)
const press = async (key) => {
  await page.keyboard.press(key)
  await pause()
}
const clickText = async (text) => {
  await editable.getByText(text, { exact: false }).first().click({ timeout: 3000 })
  await pause()
}

await step(
  'type at the end of a paragraph',
  async () => {
    await clickText('Questions? Write to us.')
    await press(lineEnd)
    await page.keyboard.type(' Thanks!')
  },
  (v) => texts(v).includes('Questions? Write to us. Thanks!'),
)
await step(
  'press Enter and type a new paragraph',
  async () => {
    await press('Enter')
    await page.keyboard.type('A brand new paragraph')
  },
  (v) => texts(v).at(-1) === 'A brand new paragraph',
)
await step(
  'bold a word from the toolbar',
  async () => {
    await clickText('A brand new paragraph')
    await press(lineStart)
    await press('Shift+ArrowRight')
    await page.getByRole('button', { name: 'strong', exact: true }).click()
  },
  (v) => v.at(-1).children.some((c) => c.text === 'A' && c.marks.includes('strong')),
)
await step(
  'add a link annotation',
  async () => {
    await clickText('brand new paragraph')
    await press(lineStart)
    await press('ArrowRight')
    await press('ArrowRight')
    for (let i = 0; i < 'brand'.length; i++) await press('Shift+ArrowRight')
    await page.getByRole('button', { name: 'link /docs' }).click()
  },
  (v) => {
    const b = v.at(-1)
    const def = b.markDefs.find((m) => m._type === 'link' && m.href === '/docs')
    return Boolean(def?._key) && b.children.some((c) => c.marks.includes(def._key))
  },
)
await step(
  'change a heading style',
  async () => {
    await clickText('Pricing')
    await page.getByRole('button', { name: 'h3', exact: true }).click()
  },
  (v) => v[0].style === 'h3' && v[0]._key === 'k1',
)
await step(
  'turn a paragraph into a numbered list item',
  async () => {
    await clickText('Questions? Write')
    await page.getByRole('button', { name: 'number', exact: true }).click()
  },
  (v) => v.find((b) => texts([b])[0].startsWith('Questions'))?.listItem === 'number',
)
await step(
  'insert a custom block',
  async () => {
    await clickText('Questions? Write')
    await page.getByRole('button', { name: '+ call to action' }).click()
  },
  (v) => v.filter((b) => b._type === 'callToAction').length === 2 && v.every((b) => b._key),
)
await step(
  'merge two list items with Backspace (the first press ends the list item, the second merges)',
  async () => {
    await clickText('Cancel any time')
    await press(lineStart)
    await press('Backspace')
    await press('Backspace')
  },
  (v) => texts(v).includes('No card neededCancel any time'),
)
await step(
  'undo the merge',
  async () => {
    await press(undo)
  },
  (v) => texts(v).includes('Cancel any time') && texts(v).includes('No card needed'),
)
await step(
  'select across two blocks and delete',
  async () => {
    await clickText('No card needed')
    await press(lineStart)
    await press('Shift+ArrowDown')
    await press('Backspace')
  },
  (v) => !texts(v).includes('No card needed'),
)

// The agent path, on a value the editor produced.
await page.getByRole('button', { name: 'read Markdown from the document' }).click()
const md = await page.getByLabel('Markdown').inputValue()
const before = await stored()
await step(
  'write edited Markdown back (agent path)',
  async () => {
    await page.getByLabel('Markdown').fill(md.replace('See the', 'Have a look at the'))
    await page.getByRole('button', { name: 'write Markdown back (agent path)' }).click()
  },
  (v) => {
    const changed = v.filter((b, i) => JSON.stringify(b) !== JSON.stringify(before[i])).map((b) => b._key)
    const sameKeys = JSON.stringify(v.map((b) => b._key)) === JSON.stringify(before.map((b) => b._key))
    return sameKeys && changed.length === 1 && changed[0] === 'k2'
      ? true
      : `keys kept: ${sameKeys}, changed: ${changed}`
  },
)
const mdLog = (await page.getByTestId('log').innerText()).split('\n')[0]

await step(
  'paste two lines of plain text',
  async () => {
    await clickText('Have a look at the')
    await press(lineEnd)
    await page.evaluate(() => {
      const dt = new DataTransfer()
      dt.setData('text/plain', 'Pasted one\nPasted two')
      document
        .querySelector('[data-testid="editable"]')
        .dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
    })
  },
  (v) => texts(v).some((t) => t.includes('Pasted two')),
)

const finalValueEarly = await stored()
const missing = []
for (const b of await stored()) {
  if (!b._key) missing.push(b)
  for (const c of b.children ?? []) if (!c._key) missing.push(c)
  for (const m of b.markDefs ?? []) if (!m._key) missing.push(m)
}
await page.screenshot({ path: process.env.SHOT ?? 'e2e/prototype.png', fullPage: true })
await browser.close()

const finalValue = finalValueEarly
console.log(
  JSON.stringify(
    {
      results,
      finalTexts: finalValue && texts(finalValue),
      finalLast: finalValue?.at(-1),
      mdLog: mdLog.slice(0, 400),
      missingKeys: missing.length,
      errors,
    },
    null,
    2,
  ),
)
process.exit(results.every((r) => r.ok) && missing.length === 0 && errors.length === 0 ? 0 : 1)
