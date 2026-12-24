/**
 * The prebuilt Studio on a hosted server, the way a deployment runs it: a
 * login from an auth plugin with a signed session cookie, a sign-in that runs
 * out mid-edit, the preview pane on the project's own site, direct uploads to
 * an asset store that signs them, "used by", and the inputs of
 * `@vandracms/fields`. Run `pnpm build` first (the whole workspace, since this
 * imports the built packages).
 */
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname, join } from 'node:path'
import { Readable } from 'node:stream'
import {
  builtinOperations,
  defaultAccess,
  definePlugin,
  defineSchema,
  defineType,
  f,
  sessionCookie,
} from '@vandracms/core'
import { slug } from '@vandracms/fields'
import { createHandler } from '@vandracms/server'
import { memoryStore } from '@vandracms/store-memory'
import { chromium } from 'playwright'
import { axe } from './axe.mjs'

const schema = defineSchema({
  types: [
    defineType({
      name: 'note',
      studio: { title: 'title' },
      fields: {
        title: f.string().required(),
        slug: slug({ source: 'title' }),
        image: f.asset(),
        related: f.array(f.reference('note')),
      },
    }),
  ],
})

// The login: one button, a session cookie, and back to where the Studio said.
const session = sessionCookie({ secret: 'a test secret that is long enough to sign', secure: false })
const ADA = { id: 'test:ada', kind: 'person', name: 'Ada Tester', claims: {} }
// Another editor, who writes from outside the browser.
const BEN = { id: 'test:ben', kind: 'person', name: 'Ben Writer', claims: {} }
let origin = ''
const testAuth = definePlugin({
  name: 'auth-test',
  auth: {
    login: { label: 'Sign in with Test', start: '/auth/test/start', logout: '/auth/test/logout' },
    routes: {
      '/auth/test/logout': async (request) =>
        request.method === 'POST'
          ? new Response(null, { status: 204, headers: { 'Set-Cookie': session.clear() } })
          : new Response('Use POST.', { status: 405 }),
      '/auth/test/start': async (request) => {
        const back = new URL(request.url).searchParams.get('return') ?? '/'
        const location = back.startsWith(`${origin}/`) ? back : '/'
        return new Response(null, {
          status: 302,
          headers: { Location: location, 'Set-Cookie': await session.issue({ id: ADA.id }) },
        })
      },
    },
    async authenticate(request) {
      return (await session.read(request)) ? ADA : null
    },
    resolveActors: (ids) =>
      [ADA, BEN].filter((actor) => ids.includes(actor.id)).map(({ id, name }) => ({ id, name })),
  },
})

// Ada is an editor who may not delete: the Studio must not offer it (spec section 14).
const editorRole = definePlugin({
  name: 'roles-test',
  access: {
    roles: (actor) => (actor.id === ADA.id || actor.id === BEN.id ? ['editor'] : []),
    // The default rules, except that Ada may not delete.
    permits: (actor, permission) =>
      defaultAccess().permits(actor, permission) &&
      !(actor.id === ADA.id && permission === 'documents.delete'),
  },
})

// An asset store that signs uploads to a route of this test server.
const files = new Map()
const assets = {
  name: 'signing',
  capabilities: { signedUpload: true },
  async signedUploadUrl(key, meta) {
    return {
      url: `${origin}/upload/${encodeURIComponent(key)}`,
      method: 'PUT',
      headers: { 'Content-Type': meta.mimeType },
    }
  },
  async stat(key) {
    return files.has(key) ? { size: files.get(key).byteLength } : null
  },
  async put(key, body) {
    files.set(key, body instanceof Uint8Array ? body : new Uint8Array(await new Response(body).arrayBuffer()))
  },
  async get(key) {
    return files.has(key) ? new Blob([files.get(key)]).stream() : null
  },
  async delete(key) {
    files.delete(key)
  },
  async url(key) {
    return `/files/${key}`
  },
}

const store = memoryStore()
const handler = createHandler(
  {
    schema,
    store,
    assets,
    plugins: [testAuth, editorRole],
    preview: {
      urls: { note: (doc) => (doc.slug ? `/site/notes/${doc.slug}` : null) },
      secret: 'a preview secret that is long enough to sign',
    },
  },
  { mode: 'hosted' },
)
const { core } = handler.host

/** The project's own site: one page per note, reading the draft with the preview token. */
const sitePage = (slugValue) => `<!doctype html><meta charset="utf-8"><main id="page">Loading…</main>
<script type="module">
  const token = new URLSearchParams(location.search).get('vandra-preview')
  const response = await fetch('/v1/op/documents.query', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: JSON.stringify({ from: 'note', where: { slug: ${JSON.stringify(slugValue)} }, perspective: token ? 'draft' : 'published', limit: 1 }),
  })
  const { items } = await response.json()
  document.getElementById('page').innerHTML = items?.[0] ? '<h1></h1>' : '<p>Not found</p>'
  if (items?.[0]) document.querySelector('h1').textContent = items[0].title
</script>`

const app = join(import.meta.dirname, '../dist/app')
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }
const registered = new Set(builtinOperations.map((operation) => operation.name))
const requests = []
const uploads = []
const operationOf = (method, path) => {
  if (path.startsWith('/v1/op/') && method === 'POST') return decodeURIComponent(path.slice('/v1/op/'.length))
  if (path === '/v1/query') return 'documents.query'
  if (path.startsWith('/v1/documents/') && method === 'GET') return 'documents.get'
  if (path === '/v1/assets' && method === 'PUT') return 'assets.upload'
  return undefined
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, origin)
  if (url.pathname.startsWith('/upload/') && req.method === 'PUT') {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    uploads.push({
      key: decodeURIComponent(url.pathname.slice('/upload/'.length)),
      cookie: req.headers.cookie,
    })
    files.set(
      decodeURIComponent(url.pathname.slice('/upload/'.length)),
      new Uint8Array(Buffer.concat(chunks)),
    )
    res.writeHead(200)
    return res.end()
  }
  if (url.pathname.startsWith('/site/notes/')) {
    res.writeHead(200, { 'content-type': 'text/html' })
    return res.end(sitePage(decodeURIComponent(url.pathname.slice('/site/notes/'.length))))
  }
  const toServer =
    url.pathname.startsWith('/v1/') || url.pathname.startsWith('/auth/') || url.pathname.startsWith('/files/')
  if (!toServer) {
    const file = url.pathname === '/' ? '/index.html' : url.pathname
    try {
      res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' })
      return res.end(await readFile(join(app, file)))
    } catch {
      res.writeHead(404)
      return res.end()
    }
  }
  const fromSite = (req.headers.referer ?? '').includes('/site/')
  if (url.pathname.startsWith('/v1/') && !fromSite)
    requests.push({
      method: req.method,
      path: url.pathname,
      operation: operationOf(req.method, url.pathname),
    })
  const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : Readable.toWeb(req)
  // The change feed stays open until the page goes: tell the handler when it does.
  const gone = new AbortController()
  res.on('close', () => gone.abort())
  const response = await handler(
    new Request(`${origin}${req.url}`, {
      method: req.method,
      headers: req.headers,
      body,
      duplex: 'half',
      signal: gone.signal,
    }),
  )
  const headers = {}
  response.headers.forEach((value, name) => {
    if (name !== 'set-cookie') headers[name] = value
  })
  const cookies = response.headers.getSetCookie()
  if (cookies.length) headers['set-cookie'] = cookies
  res.writeHead(response.status, headers)
  if (response.body && headers['content-type']?.startsWith('text/event-stream'))
    return void Readable.fromWeb(response.body)
      .on('error', () => res.end())
      .pipe(res)
  res.end(Buffer.from(await response.arrayBuffer()))
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
origin = `http://localhost:${server.address().port}`

const draft = async (id) =>
  (await core.call('documents.get', { id, perspective: 'draft' }, { actor: ADA })).document
const browser = await chromium.launch()
const context = await browser.newContext()
const page = await context.newPage()
page.setDefaultTimeout(8000)
const problems = []
page.on('pageerror', (error) => problems.push(String(error)))
page.on('dialog', (dialog) => dialog.accept())
const saveState = () => page.textContent('[data-testid="save-state"]')
const waitSaved = () =>
  page.waitForFunction(() => document.querySelector('[data-testid="save-state"]')?.textContent === 'Saved')
const results = []
async function check(name, run) {
  try {
    await run()
    if (problems.length) throw new Error(problems.splice(0).join(' | '))
    results.push([true, name])
  } catch (error) {
    results.push([
      false,
      `${name}: ${String(error.message ?? error)
        .split('\n')
        .slice(0, 3)
        .join(' ')}`,
    ])
  }
}
const expect = (actual, wanted, what) => {
  if (JSON.stringify(actual) !== JSON.stringify(wanted))
    throw new Error(`${what}: expected ${JSON.stringify(wanted)}, got ${JSON.stringify(actual)}`)
}

let id
await check(
  'the login screen offers the login from system.info, and signing in comes back to the Studio',
  async () => {
    await page.goto(`${origin}/#/type/note`)
    await page.getByRole('heading', { name: 'Sign in to Vandra' }).waitFor()
    await axe(page, 'the login screen, light')
    await page.emulateMedia({ colorScheme: 'dark' })
    await axe(page, 'the login screen, dark')
    await page.emulateMedia({ colorScheme: 'light' })
    const link = page.getByRole('link', { name: 'Sign in with Test' })
    const href = await link.getAttribute('href')
    expect(
      href,
      `${origin}/auth/test/start?return=${encodeURIComponent(`${origin}/#/type/note`)}`,
      'login link',
    )
    await link.click()
    await page.getByRole('button', { name: 'New note' }).waitFor()
    await page.getByRole('button', { name: 'Account: Ada Tester' }).waitFor()
  },
)

await check('the inputs of @vandracms/fields are in the prebuilt Studio', async () => {
  await page.getByRole('button', { name: 'New note' }).click()
  await page.locator('[data-field="title"] input').pressSequentially('Hello hosted', { delay: 10 })
  await page.waitForFunction(() => window.location.hash.startsWith('#/doc/'))
  await page.getByRole('button', { name: 'Generate from title' }).click()
  await waitSaved()
  id = await page.evaluate(() => window.location.hash.slice('#/doc/'.length))
  expect((await draft(id)).slug, 'hello-hosted', 'slug')
})

await check('a sign-in that runs out mid-edit loses nothing, and saves after signing in again', async () => {
  await context.clearCookies()
  await page.locator('[data-field="title"] input').focus()
  await page.keyboard.press('End')
  await page.keyboard.type(' again', { delay: 10 })
  await page.getByTestId('signed-out').waitFor()
  await axe(page, 'the sign-in-again banner')
  await page.waitForFunction(
    () => document.querySelector('[data-testid="save-state"]')?.textContent === 'Not saved',
  )
  await page.keyboard.type(' and again', { delay: 10 })
  expect((await draft(id)).title, 'Hello hosted', 'nothing written while signed out')
  const [popup] = await Promise.all([
    page.waitForEvent('popup'),
    page.getByTestId('signed-out').getByRole('button', { name: 'Sign in with Test' }).click(),
  ])
  await popup.waitForEvent('close')
  await page.getByTestId('signed-out').waitFor({ state: 'detached' })
  await waitSaved()
  expect((await draft(id)).title, 'Hello hosted again and again', 'saved after signing in')
  expect(await saveState(), 'Saved', 'save state')
})

await check('the preview pane shows the draft on the site with a preview token', async () => {
  await page.getByRole('button', { name: 'Preview' }).click()
  const frame = page.frameLocator('[data-testid="preview"] iframe')
  await frame.getByRole('heading', { name: 'Hello hosted again and again' }).waitFor()
  const src = await page.getAttribute('[data-testid="preview"] iframe', 'src')
  if (!src.startsWith('/site/notes/hello-hosted?vandra-preview=vpt_')) throw new Error(`preview at ${src}`)
  await page.locator('[data-field="title"] input').fill('Previewed')
  await waitSaved()
  await frame.getByRole('heading', { name: 'Previewed' }).waitFor()
  await page.getByRole('button', { name: 'Close' }).click()
})

await check('"used by" lists the notes that reference this one', async () => {
  await core.call(
    'documents.create',
    { type: 'note', id: 'other', document: { title: 'Other note', related: [{ _ref: id }] } },
    { actor: ADA },
  )
  await page.reload()
  await page.getByRole('tab', { name: /Used by/ }).click()
  await page.waitForSelector('[data-testid="used-by"] li')
  expect(
    await page.locator('[data-testid="used-by"] li .vs-row-title').allTextContents(),
    ['Other note'],
    'used by',
  )
})

await check(
  'an upload goes straight to the asset store, hashed in the browser, without the session cookie',
  async () => {
    await page.goto(`${origin}/#/media`)
    await page
      .locator('input[type="file"]')
      .setInputFiles({ name: 'hello.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') })
    await page.waitForSelector('.vs-media li')
    expect(uploads.length, 1, 'direct uploads')
    expect(
      uploads[0].key.startsWith('2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824'),
      true,
      'key from the hash',
    )
    expect(uploads[0].cookie, undefined, 'cookie sent to the asset store')
    const found = await core.call(
      'documents.query',
      { from: 'vandra.asset', perspective: 'draft' },
      { actor: ADA },
    )
    expect(
      found.items.map((item) => item.filename),
      ['hello.txt'],
      'assets',
    )
  },
)

await check('every request the Studio sent is a registered operation, or the change feed', async () => {
  const feed = (request) => request.method === 'GET' && request.path === '/v1/events'
  expect(requests.some(feed), true, 'the change feed was opened')
  const unknown = requests.filter(
    (request) => !feed(request) && (!request.operation || !registered.has(request.operation)),
  )
  expect(unknown, [], 'requests outside the registered operations')
  const used = new Set(requests.map((request) => request.operation))
  for (const name of [
    'documents.preview',
    'documents.usedBy',
    'assets.requestUpload',
    'assets.completeUpload',
  ])
    if (!used.has(name)) throw new Error(`${name} was not used`)
})

await check('what the person may not do is not offered: no Delete in More or the palette', async () => {
  await page.goto(`${origin}/#/doc/${id}`)
  await page.waitForSelector('.vs-form')
  await page.getByRole('button', { name: 'More actions' }).click()
  await page.getByRole('menuitem').first().waitFor()
  const items = await page.getByRole('menuitem').allTextContents()
  expect(items.includes('Delete'), false, 'Delete in More')
  await page.keyboard.press('Escape')
  await page.keyboard.press('ControlOrMeta+k')
  await page.keyboard.type('Delete')
  await page.waitForTimeout(300)
  expect(await page.getByRole('option', { name: /^Delete/ }).count(), 0, 'Delete in the palette')
  await page.keyboard.press('Escape')
})

await check('a change by someone else arrives by the change feed, with who is also editing', async () => {
  await page.goto(`${origin}/#/doc/${id}`)
  await page.waitForSelector('.vs-form')
  expect(await page.getByTestId('presence').textContent(), '', 'presence before anyone else writes')
  await core.call(
    'documents.patch',
    { id, patch: [{ set: { path: ['title'], value: 'Changed by Ben' } }] },
    { actor: BEN },
  )
  // No focus, no reload: the open document and the list beside it take the change as it arrives.
  await page.getByTestId('presence').getByText('Ben Writer is also editing').waitFor()
  await page.waitForFunction(
    () => document.querySelector('[data-field="title"] input')?.value === 'Changed by Ben',
  )
  await page.locator('.vs-row-title', { hasText: 'Changed by Ben' }).first().waitFor()
  await axe(page, 'the header with someone also editing')
})

await check('the account menu names the person and their role, and signs out', async () => {
  await page.getByTestId('account').click()
  await page.getByText('Role: Editor').waitFor()
  await axe(page, 'the account menu')
  await page.getByRole('menuitem', { name: 'Sign out' }).click()
  await page.getByRole('heading', { name: 'Sign in to Vandra' }).waitFor()
  const cookies = await context.cookies()
  expect(cookies.length, 0, 'cookies after signing out')
})

await browser.close()
server.close()
for (const [ok, name] of results) console.log(`${ok ? '✓' : '✗'} ${name}`)
const failed = results.filter(([ok]) => !ok).length
console.log(`\n${results.length - failed} of ${results.length} checks passed`)
process.exit(failed ? 1 : 0)
