/**
 * Screenshots of every Studio screen, for the design review
 * (`DESIGN-REVIEW.md`). Start the dev server first (`pnpm --filter
 * @vandra/studio dev`), then run `pnpm --filter @vandra/studio shots`.
 *
 * Each screen is taken in the light and dark scheme at three widths: 1440
 * (desktop), 1024 (laptop) and 390 (phone). The files go to
 * `design-review/shots/` (git-ignored), named `<screen>-<scheme>-<width>.png`.
 * `SHOTS_ONLY=editor,list` limits the run to some screens.
 */
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright'

const BASE = process.env.STUDIO_URL ?? 'http://localhost:5175'
const OUT = new URL('../design-review/shots/', import.meta.url)
const WIDTHS = [1440, 1024, 390]
const SCHEMES = ['light', 'dark']
const only = process.env.SHOTS_ONLY?.split(',')

const actor = { id: 'local', kind: 'person', claims: {} }
const call = (page, name, input) =>
  page.evaluate(([n, i, a]) => window.__vandra.call(n, i, { actor: a }), [name, input, actor])

/** Each screen: a route, and what to do before the picture. */
const SCREENS = [
  ['list', '/type/post'],
  ['list-paged', '/type/person'],
  ['editor', '/doc/hello-world'],
  ['editor-blocks', '/doc/home'],
  ['editor-new', '/new/post'],
  ['singleton', '/type/settings'],
  ['history', '/doc/hello-world/history'],
  ['media', '/media'],
  ['asset', '/doc/asset-desk'],
  ['drafts', '/drafts'],
  [
    'menu',
    '/doc/hello-world',
    async (page) => {
      await page.getByRole('button', { name: 'More actions' }).click()
    },
  ],
  [
    'palette',
    '/doc/hello-world',
    async (page) => {
      await page.keyboard.press('ControlOrMeta+k')
      await page.getByRole('combobox').waitFor()
    },
  ],
  ['used-by', '/doc/ada/used-by'],
  [
    'picker',
    '/doc/hello-world',
    async (page) => {
      await page
        .locator('.vs-form-top > [data-field="author"]')
        .getByRole('button', { name: 'Change' })
        .click()
      await page.getByRole('dialog').waitFor()
    },
  ],
  [
    'preview',
    '/doc/hello-world',
    async (page) => {
      await page.getByRole('button', { name: 'Preview' }).click()
      const heading = page.frameLocator('[data-testid="preview"] iframe').locator('h1')
      await heading.waitFor()
      // The demo page runs `@vandra/preview`: the shot shows the click to edit outline and tag.
      await heading.hover()
    },
  ],
  [
    'invalid',
    '/doc/hello-world',
    async (page) => {
      await page.locator('.vs-form-top > [data-field="title"] input').fill('')
      await page.waitForTimeout(900)
    },
  ],
  [
    'conflict',
    '/doc/grace',
    async (page) => {
      for (const name of ['role', 'name']) {
        await page.locator(`.vs-form-top > [data-field="${name}"] input`).focus()
        await page.keyboard.press('End')
        await page.keyboard.type(' (mine)')
      }
      await call(page, 'documents.patch', {
        id: 'grace',
        patch: [
          { set: { path: ['role'], value: 'Commodore' } },
          { set: { path: ['name'], value: 'Grace Brewster Hopper' } },
        ],
      })
      await page.waitForSelector('[data-testid="conflict"]')
    },
  ],
]

await mkdir(OUT, { recursive: true })
const browser = await chromium.launch()
let count = 0
for (const [name, route, before] of SCREENS) {
  if (only && !only.includes(name)) continue
  for (const scheme of SCHEMES) {
    for (const width of WIDTHS) {
      const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: scheme })
      page.setDefaultTimeout(8000)
      try {
        // A fresh page each time: the demo lives in memory, so every shot starts from the same content.
        await page.goto(`${BASE}/#${route}`)
        await page.waitForSelector('.vs-shell')
        await page.waitForTimeout(250)
        if (before) await before(page)
        await page.waitForTimeout(200)
        await page.screenshot({
          path: new URL(`${name}-${scheme}-${width}.png`, OUT).pathname,
          fullPage: true,
        })
        count++
      } catch (error) {
        console.error(`${name} ${scheme} ${width}: ${String(error.message ?? error).split('\n')[0]}`)
      } finally {
        await page.close()
      }
    }
  }
}
await browser.close()
console.log(`${count} screenshots in ${OUT.pathname}`)
