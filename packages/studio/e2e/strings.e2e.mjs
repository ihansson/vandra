/**
 * Every built-in word comes from the catalogue. The demo runs with
 * `?locale=pseudo`, where each built-in message is wrapped in ⟦ ⟧, and on
 * each screen every text and every accessible name, title and placeholder
 * is read. A plain word outside ⟦ ⟧ that is not the content's own (type and
 * field names, document titles, values) is a string the catalogue misses.
 * `pnpm --filter @vandracms/studio e2e:strings`.
 */
import { chromium } from 'playwright'
import { devServer } from './dev-server.mjs'

const server = await devServer()
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
page.setDefaultTimeout(6000)
const problems = []
page.on('pageerror', (error) => problems.push(String(error)))

/** Words the content brings: schema names in words, titles, values, people, files. */
async function contentWords() {
  return page.evaluate(async () => {
    const actor = { actor: { id: 'local', kind: 'person', claims: {} } }
    const core = window.__vandra
    const manifest = await core.call('schema.get', {}, actor)
    const words = new Set()
    const add = (text) => {
      if (typeof text !== 'string') return
      for (const word of text.split(/[^A-Za-z]+/)) if (word) words.add(word.toLowerCase())
    }
    const humanize = (name) => name.replace(/[._-]+/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    const field = (name, f) => {
      add(humanize(name))
      add(f.studio?.title)
      add(f.description)
      for (const value of f.values ?? []) add(humanize(value))
      for (const [n, child] of Object.entries(f.fields ?? {})) field(n, child)
      for (const [n, member] of Object.entries(f.members ?? {})) field(n, member)
      if (f.of) field('', f.of)
      if (f.kind) add(humanize(f.kind))
      for (const [n, a] of Object.entries(f.annotations ?? {})) field(n, a)
      for (const [n, b] of Object.entries(f.blocks ?? {})) field(n, b)
      for (const s of f.styles ?? []) add(s)
    }
    for (const type of manifest.types) {
      add(humanize(type.name))
      add(type.studio?.label)
      add(type.description)
      for (const group of type.studio?.groups ?? []) {
        add(group.title ?? humanize(group.name))
        add(group.description)
      }
      for (const [name, f] of Object.entries(type.fields)) field(name, f)
    }
    const all = await core.call(
      'documents.query',
      { from: manifest.types.map((t) => t.name), perspective: 'draft', raw: true, limit: 1000 },
      actor,
    )
    const text = (value) => {
      if (typeof value === 'string') add(value)
      else if (Array.isArray(value)) value.forEach(text)
      else if (value && typeof value === 'object') Object.values(value).forEach(text)
    }
    for (const doc of all.items) text(doc)
    // A content language is shown by its code and by the name `Intl` gives it in the Studio's language.
    for (const locale of manifest.locales) {
      add(locale)
      add(locale.toUpperCase())
      add(new Intl.DisplayNames(['en'], { type: 'language' }).of(locale))
    }
    for (const group of manifest.studio?.typeGroups ?? []) add(group.title ?? humanize(group.name))
    const info = await core.call('system.info', {}, actor)
    add(info.actor.name)
    // People named by actors.resolve, as in the history, with the initials of their avatars.
    const resolved = await core.call('actors.resolve', { ids: ['local', 'github:1936', 'local:mcp'] }, actor)
    for (const { name } of resolved.actors ?? [])
      if (name) {
        add(name)
        add(
          name
            .split(/\s+/)
            .map((word) => word[0])
            .join(''),
        )
      }
    // Initials of a person's avatar, and the month names and AM/PM of dates in the locale.
    // Core names the local actor "Local user": a person's name, not the Studio's words.
    for (const name of [info.actor.name ?? '', 'Local user']) add(name)
    for (const name of [info.actor.name ?? '', 'Local user'])
      add(
        name
          .split(/\s+/)
          .map((word) => word[0])
          .join(''),
      )
    for (let month = 0; month < 12; month++)
      add(new Date(2026, month, 1).toLocaleString('en', { month: 'short' }))
    add('AM PM')
    for (const word of [
      'vandra',
      'demo',
      'local',
      'jpg',
      'png',
      'svg',
      'webp',
      'image',
      'application',
      'json',
      'kb',
      'mb',
      'px',
      'k',
      'v',
      'u',
      's',
    ])
      words.add(word)
    return [...words]
  })
}

/** Plain words on the screen outside ⟦ ⟧ and outside what the content says. */
async function leftovers(screen, known) {
  const found = await page.evaluate(() => {
    const out = []
    const root = document.querySelector('.vs-root')
    // Validation messages come from the server, in its language (spec section 14).
    const skip = (el) =>
      el.closest(
        '[contenteditable="true"], iframe, [data-testid="actor-name"], time, .vs-field-errors, .vs-field-error',
      )
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const el = node.parentElement
      if (!el || skip(el) || el.closest('style, script')) continue
      out.push(node.textContent)
    }
    for (const el of root.querySelectorAll('[aria-label], [title], [placeholder], [alt]')) {
      if (skip(el)) continue
      for (const name of ['aria-label', 'title', 'placeholder', 'alt']) out.push(el.getAttribute(name) ?? '')
    }
    return out
  })
  const lost = new Set()
  for (const text of found) {
    let outside = text
    for (
      let inner = outside.replace(/⟦[^⟦⟧]*⟧/g, ' ');
      inner !== outside;
      inner = outside.replace(/⟦[^⟦⟧]*⟧/g, ' ')
    )
      outside = inner
    for (const word of outside.split(/[^A-Za-z]+/))
      if (word.length > 1 && !known.has(word.toLowerCase()))
        lost.add(process.env.DEBUG ? `${word} [${text.slice(0, 80)}]` : word)
  }
  if (lost.size) problems.push(`${screen}: ${[...lost].join(', ')}`)
}

await page.goto(`${server.base}/?locale=pseudo#/`)
await page.waitForSelector('.vs-shell')
const known = new Set(await contentWords())
const settle = () => page.waitForTimeout(400)
const go = async (route) => {
  await page.evaluate((r) => {
    window.location.hash = r
  }, route)
  await settle()
}

const types = await page.evaluate(() =>
  [...document.querySelectorAll('.vs-types a')].map((a) => a.getAttribute('href')),
)
for (const href of types) {
  await go(href.slice(1))
  await leftovers(`list ${href}`, known)
  const first = await page.$('.vs-documents .vs-rows a')
  if (first) {
    await first.click()
    await settle()
    await leftovers(`document from ${href}`, known)
  }
}
const doc = await page.evaluate(() =>
  document.querySelector('.vs-documents .vs-rows a')?.getAttribute('href'),
)
for (const view of ['history', 'used-by']) {
  if (!doc) break
  await go(`${doc.slice(1)}/${view}`)
  await leftovers(view, known)
}
for (const route of ['/media', '/drafts']) {
  await go(route)
  await leftovers(route, known)
}
// The More menu and a question in a dialog, on the last document opened.
if (doc) {
  await go(doc.slice(1))
  await page.locator('.vs-doc-head .vs-actions button[aria-haspopup]').last().click()
  await settle()
  await leftovers('more menu', known)
  await page.getByRole('menuitem').last().click()
  await settle()
  await leftovers('confirm dialog', known)
  await page.keyboard.press('Escape')
}
// A new document, with its problems.
if (types[0]) {
  await go(`/new/${types[0].split('/').pop()}/-/strings`)
  await page.waitForSelector('.vs-form')
  await leftovers('new document', known)
}
// The palette, the filter popover and a new document.
await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k')
await settle()
await leftovers('palette', known)
await page.keyboard.press('Escape')
if (types[0]) {
  await go(types[0].slice(1))
  await page.locator('.vs-list-tools button').first().click()
  await settle()
  await leftovers('filter', known)
  await page.keyboard.press('Escape')
}

await browser.close()
await server.close()
if (problems.length) {
  console.error(`✗ words not from the catalogue:\n  ${problems.join('\n  ')}`)
  process.exit(1)
}
console.log('✓ every built-in word on the screens checked comes from the catalogue')
