/**
 * Two people in the prebuilt Studio at the same time, each in their own
 * browser and signed in as themselves, over a connection with a delay that a
 * local run never has. Nothing either of them types may be lost, moved or
 * silently written over, also when the connection goes away and they leave
 * the document. The last check does things at random and prints its seed.
 * Run `pnpm build` first.
 */
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname, join } from 'node:path'
import { Readable } from 'node:stream'
import { defaultAccess, definePlugin, defineSchema, defineType, f, sessionCookie } from '@vandracms/core'
import { createHandler } from '@vandracms/server'
import { memoryStore } from '@vandracms/store-memory'
import { chromium } from 'playwright'
import { axe } from './axe.mjs'

/** What every answer takes longer than on this machine, in milliseconds. */
const DELAY = 300

const schema = defineSchema({
  types: [
    defineType({
      name: 'post',
      studio: { title: 'title' },
      fields: {
        title: f.string().required(),
        excerpt: f.string(),
        data: f.json(),
        body: f.richText({ styles: ['normal'], decorators: ['strong'] }),
      },
    }),
  ],
})

const PEOPLE = {
  ada: { id: 'test:ada', kind: 'person', name: 'Ada', claims: {} },
  ben: { id: 'test:ben', kind: 'person', name: 'Ben', claims: {} },
}
const session = sessionCookie({ secret: 'a test secret that is long enough to sign', secure: false })
let origin = ''
const auth = definePlugin({
  name: 'auth-test',
  auth: {
    login: { label: 'Sign in with Test', start: '/auth/test/start' },
    routes: {
      '/auth/test/start': async (request) => {
        const user = new URL(request.url).searchParams.get('user') ?? 'ada'
        return new Response(null, {
          status: 302,
          headers: { Location: '/', 'Set-Cookie': await session.issue({ id: PEOPLE[user].id }) },
        })
      },
    },
    async authenticate(request) {
      const found = await session.read(request)
      return Object.values(PEOPLE).find((person) => person.id === found?.data?.id) ?? null
    },
    resolveActors: (ids) =>
      Object.values(PEOPLE)
        .filter((person) => ids.includes(person.id))
        .map(({ id, name }) => ({ id, name })),
  },
})
const roles = definePlugin({
  name: 'roles-test',
  access: {
    roles: () => ['editor'],
    permits: (actor, permission) => defaultAccess().permits(actor, permission),
  },
})
const handler = createHandler({ schema, store: memoryStore(), plugins: [auth, roles] }, { mode: 'hosted' })
const { core } = handler.host

const app = new URL('../dist/app/', import.meta.url).pathname
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const server = createServer(async (incoming, outgoing) => {
  const url = new URL(incoming.url, origin)
  if (!/^\/(v1|auth)\//.test(url.pathname)) {
    try {
      const file = await readFile(join(app, url.pathname === '/' ? 'index.html' : url.pathname))
      outgoing.writeHead(200, { 'content-type': TYPES[extname(url.pathname)] ?? 'text/html' })
      outgoing.end(file)
    } catch {
      outgoing.writeHead(404).end()
    }
    return
  }
  const gone = new AbortController()
  outgoing.on('close', () => gone.abort())
  const chunks = []
  for await (const chunk of incoming) chunks.push(chunk)
  const events = url.pathname === '/v1/events'
  if (!events) await wait(DELAY / 2)
  const response = await handler(
    new Request(`${origin}${incoming.url}`, {
      method: incoming.method,
      headers: incoming.headers,
      body: chunks.length ? Buffer.concat(chunks) : undefined,
      signal: events ? gone.signal : undefined,
    }),
  )
  if (!events) await wait(DELAY / 2)
  const headers = Object.fromEntries([...response.headers].filter(([name]) => name !== 'set-cookie'))
  const cookies = response.headers.getSetCookie()
  if (cookies.length) headers['set-cookie'] = cookies
  outgoing.writeHead(response.status, headers)
  if (events) {
    Readable.fromWeb(response.body)
      .on('error', () => outgoing.end())
      .pipe(outgoing)
    return
  }
  outgoing.end(Buffer.from(await response.arrayBuffer()))
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
origin = `http://localhost:${server.address().port}`

const results = []
// `node e2e/together.e2e.mjs offline` runs only the checks with that word in their name.
const only = process.argv[2]
const check = async (name, run) => {
  if (only && !name.includes(only)) return
  try {
    await run()
    results.push([true, name])
  } catch (error) {
    results.push([false, `${name}: ${String(error.message).split('\n').slice(0, 6).join(' | ')}`])
  }
}
const expect = (actual, wanted, what) => {
  if (JSON.stringify(actual) !== JSON.stringify(wanted))
    throw new Error(`${what}: wanted ${JSON.stringify(wanted)}, got ${JSON.stringify(actual)}`)
}

const browser = await chromium.launch()
/** One person: their own browser context, signed in, with what the checks do in it. */
async function person(user) {
  const context = await browser.newContext({ viewport: { width: 1300, height: 950 } })
  const page = await context.newPage()
  page.setDefaultTimeout(8000)
  await page.goto(`${origin}/auth/test/start?user=${user}`)
  await page.waitForSelector('.vs-shell')
  const body = page.locator('[data-pt-editor]').first()
  return {
    context,
    page,
    go: (route) =>
      page.evaluate((to) => {
        location.hash = to
      }, route),
    async open(id, title) {
      await this.go(`/doc/${id}`)
      await page.waitForFunction(
        (wanted) => document.querySelector('[data-field="title"] input')?.value === wanted,
        title,
      )
      await body.waitFor()
    },
    field: (name) => page.locator(`[data-field="${name}"]`).locator('input,textarea').first(),
    title: () => page.locator('[data-field="title"] input').inputValue(),
    paragraph: (index) => body.locator('p').nth(index),
    /** The caret at the end of a paragraph. */
    async at(index) {
      await body.locator('p').nth(index).click()
      await page.keyboard.press('End')
      // The editor library takes up a new caret a moment after the click, sooner than anyone types.
      await wait(200)
    },
    /** Which field has the focus. */
    focus: () =>
      page.evaluate(
        () => document.activeElement?.closest('[data-field]')?.getAttribute('data-field') ?? null,
      ),
    saved: () =>
      page.waitForFunction(() =>
        document.querySelector('[data-testid="save-state"]')?.textContent?.startsWith('Saved'),
      ),
    type: (text, delay = 40) => page.keyboard.type(text, { delay }),
  }
}
const ada = await person('ada')
const ben = await person('ben')

const paragraph = (text) => ({
  _type: 'block',
  style: 'normal',
  markDefs: [],
  children: [{ _type: 'span', text, marks: [] }],
})
let count = 0
/** A published post of its own for each check. */
async function post(document = {}) {
  const id = `post-${++count}`
  await core.call(
    'documents.create',
    {
      type: 'post',
      id,
      document: { title: id, excerpt: 'E', body: [paragraph('One.'), paragraph('Two.')], ...document },
    },
    { actor: PEOPLE.ben },
  )
  await core.call('documents.publish', { documents: [{ id }] }, { actor: PEOPLE.ben })
  return id
}
const stored = async (id, perspective = 'draft') =>
  (await core.call('documents.get', { id, perspective }, { actor: PEOPLE.ben })).document
const words = (doc) => doc.body.map((block) => block.children.map((span) => span.text).join(''))
/** Ben writes from outside the browser, at a moment the check chooses. */
const patch = (id, path, value) =>
  core.call('documents.patch', { id, patch: [{ set: { path, value } }] }, { actor: PEOPLE.ben })
const until = async (what, read, wanted) => {
  let got
  for (let tries = 0; tries < 80; tries++) {
    got = await read()
    if (JSON.stringify(got) === JSON.stringify(wanted)) return
    await wait(100)
  }
  expect(got, wanted, what)
}

await check(
  'two people type in two paragraphs: every letter is kept, and each sees the other’s',
  async () => {
    const id = await post()
    await Promise.all([ada.open(id, id), ben.open(id, id)])
    await Promise.all([ada.at(0), ben.at(1)])
    const typed = { ada: '', ben: '' }
    // Uneven pauses, so that saves and reads of one fall in the middle of the other's words.
    const write = async (who, name, pauses) => {
      for (const [index, pause] of pauses.entries()) {
        const next = ` ${name}${index} and on`
        typed[name] += next
        await who.type(next)
        await wait(pause)
      }
    }
    await Promise.all([
      write(ada, 'ada', [900, 100, 1300, 300, 700, 0, 1100, 200]),
      write(ben, 'ben', [200, 1200, 0, 800, 400, 1300, 100, 600]),
    ])
    const wanted = [`One.${typed.ada}`, `Two.${typed.ben}`]
    await until('what is stored', async () => words(await stored(id)), wanted)
    for (const [name, who] of [
      ['Ada', ada],
      ['Ben', ben],
    ]) {
      await until(
        `what ${name} sees`,
        async () => [await who.paragraph(0).textContent(), await who.paragraph(1).textContent()],
        wanted,
      )
      expect(await who.focus(), 'body', `where ${name} is`)
    }
  },
)

await check('two people type in two plain fields: every letter is kept', async () => {
  const id = await post()
  await Promise.all([ada.open(id, id), ben.open(id, id)])
  await Promise.all([ada.field('title').press('End'), ben.field('excerpt').press('End')])
  const text = ' the quick brown fox jumps over it'
  const write = async (who, pause) => {
    for (const part of text.match(/.{1,6}/g)) {
      await who.type(part)
      await wait(pause)
    }
  }
  await Promise.all([write(ada, 750), write(ben, 500)])
  const wanted = { title: `${id}${text}`, excerpt: `E${text}` }
  await until(
    'what is stored',
    async () => {
      const { title, excerpt } = await stored(id)
      return { title, excerpt }
    },
    wanted,
  )
  await until(
    'what Ada sees',
    async () => ({ title: await ada.title(), excerpt: await ada.field('excerpt').inputValue() }),
    wanted,
  )
  expect(await ada.focus(), 'title', 'where Ada is')
})

await check('a paragraph someone else rewrote is shown, and typing in it builds on theirs', async () => {
  const id = await post()
  await ada.open(id, id)
  const second = (await stored(id)).body[1]
  await ada.at(0)
  await ada.type(' Ada')
  await patch(
    id,
    ['body', { _key: second._key }, 'children', { _key: second.children[0]._key }, 'text'],
    'By Ben.',
  )
  await ada.type(' types')
  await until('what Ada sees', () => ada.paragraph(1).textContent(), 'By Ben.')
  await ada.at(1)
  await ada.type(' And Ada.')
  await until('what is stored', async () => words(await stored(id)), ['One. Ada types', 'By Ben. And Ada.'])
})

await check('passing through a JSON field leaves what someone else wrote there', async () => {
  const id = await post({ data: { a: 1 } })
  await ada.open(id, id)
  await ada.field('excerpt').press('End')
  await patch(id, ['data'], { a: 2 })
  await ada.type(' typed while it changed')
  await ada.saved()
  await ada.field('data').click()
  await ada.field('title').click()
  await wait(1200)
  expect((await stored(id)).data, { a: 2 }, 'what is stored')
})

await check('publishing with the shortcut and typing on keeps the caret and every letter', async () => {
  const id = await post()
  await ada.open(id, id)
  await ada.at(0)
  await ada.type(' Before')
  await ada.page.keyboard.press('ControlOrMeta+Alt+p')
  // Typed all through the publish and the read after it.
  await until('what is live', async () => words(await stored(id, 'published'))[0], 'One. Before')
  await ada.type(' and after it, at length')
  expect(await ada.focus(), 'body', 'where Ada is')
  await until('what is stored', async () => words(await stored(id))[0], 'One. Before and after it, at length')
})

await check('text typed offline is kept on leaving the document, and saved once back online', async () => {
  const id = await post()
  const other = await post()
  await ada.open(id, id)
  await ada.field('title').press('End')
  await ada.context.setOffline(true)
  await ada.type(' offline')
  await ada.go(`/doc/${other}`)
  const notice = ada.page.getByTestId('kept')
  await notice.getByText(`Your changes to “${id} offline” are not saved yet.`).waitFor()
  await axe(ada.page, 'the notice about changes not saved yet')
  expect((await stored(id)).title, id, 'what is stored while offline')
  await ada.context.setOffline(false)
  await until('what is stored', async () => (await stored(id)).title, `${id} offline`)
  await notice.waitFor({ state: 'detached' })
})

await check('a document left after a failed save opens again with the text, or lets it go', async () => {
  const id = await post()
  const other = await post()
  await ada.open(id, id)
  await ada.open(other, other)
  await ada.open(id, id)
  await ada.page.route('**/documents.patch*', (route) => route.abort())
  await ada.at(0)
  await ada.type(' Important.')
  // Straight away: the editor has not even reported it yet.
  await ada.go(`/doc/${other}`)
  const notice = ada.page.getByTestId('kept')
  await notice.getByRole('button', { name: 'Open it' }).click()
  await until('what Ada sees', () => ada.paragraph(0).textContent(), 'One. Important.')
  await notice.waitFor({ state: 'detached' })
  await ada.go(`/doc/${other}`)
  await notice.getByRole('button', { name: 'Discard changes' }).click()
  await notice.waitFor({ state: 'detached' })
  await ada.page.unroute('**/documents.patch*')
  await ada.open(id, id)
  await until('what Ada sees after discarding', () => ada.paragraph(0).textContent(), 'One.')
  expect(words(await stored(id))[0], 'One.', 'what is stored')
})

/** Where the text of a paragraph is. */
const textOf = ({ _key, children }) => ['body', { _key }, 'children', { _key: children[0]._key }, 'text']

await check('undo never cuts into what someone else wrote in the same paragraph', async () => {
  const id = await post()
  await ada.open(id, id)
  await ada.at(0)
  await ada.type(' See the notes.')
  await until('what is stored', async () => words(await stored(id))[0], 'One. See the notes.')
  const theirs = 'One, now a good deal longer. See the notes.'
  await patch(id, textOf((await stored(id)).body[0]), theirs)
  await until('what Ada sees', () => ada.paragraph(0).textContent(), theirs)
  expect(await ada.focus(), 'body', 'where Ada is')
  await ada.page.keyboard.press('ControlOrMeta+z')
  await wait(1500)
  expect(words(await stored(id))[0], theirs, 'what is stored after undo')
  // From here on undo works again, and the caret is where it was.
  await ada.type(' Mine')
  await wait(600)
  await ada.page.keyboard.press('ControlOrMeta+z')
  await wait(1500)
  await until('what is stored after typing and undo', async () => words(await stored(id))[0], theirs)
  expect(await ada.paragraph(0).textContent(), theirs, 'what Ada sees')
})

await check('undo still works after someone else changed another paragraph', async () => {
  const id = await post()
  await ada.open(id, id)
  await ada.at(0)
  await ada.type(' Gone')
  await until('what is stored', async () => words(await stored(id))[0], 'One. Gone')
  await patch(id, textOf((await stored(id)).body[1]), 'By Ben.')
  await until('what Ada sees', () => ada.paragraph(1).textContent(), 'By Ben.')
  await ada.page.keyboard.press('ControlOrMeta+z')
  await until('what is stored after undo', async () => words(await stored(id)), ['One.', 'By Ben.'])
})

await check('“Keep mine” puts back a paragraph someone removed while it was typed in', async () => {
  const id = await post()
  await ada.open(id, id)
  await ada.at(1)
  const { _key } = (await stored(id)).body[1]
  await ada.type(' A new')
  await core.call(
    'documents.patch',
    { id, patch: [{ remove: { path: ['body'], key: _key } }] },
    { actor: PEOPLE.ben },
  )
  await ada.type(' sentence')
  await ada.page.getByRole('button', { name: 'Save these choices' }).click()
  await until('what is stored', async () => words(await stored(id)), ['One.', 'Two. A new sentence'])
  await until('what Ada sees', () => ada.paragraph(1).textContent(), 'Two. A new sentence')
})

/** A different run each time; `SEED=<n>` runs one again. */
const seed = Number(process.env.SEED ?? Math.floor(Math.random() * 1e6))
await check(`two people do things at random and nothing is lost (SEED=${seed})`, async () => {
  let state = seed
  // A small linear congruential generator, so that a seed gives the same steps again.
  const random = () => {
    state = (state * 1103515245 + 12345) % 2147483648
    return state / 2147483648
  }
  const pick = (list) => list[Math.floor(random() * list.length)]
  for (let round = 0; round < 3; round++) {
    // Each has paragraphs and a field of their own, so nothing may ever be a conflict.
    const id = await post({ body: ['A0', 'B0', 'A1', 'B1'].map(paragraph) })
    await Promise.all([ada.open(id, id), ben.open(id, id)])
    const typed = []
    const undone = []
    const steps = []
    const plan = (name) =>
      Array.from({ length: 7 }, (_, index) => ({
        what: pick(['type', 'type', 'type', 'enter', 'bold', 'undo', 'field', 'publish']),
        in: `${name}${pick([0, 1])}`,
        word: `${name.toLowerCase()}${round}n${index}.`,
        pause: pick([0, 0, 100, 300, 700, 1200]),
      }))
    const run = async (who, name, field, todo) => {
      const { keyboard } = who.page
      for (const step of todo) {
        steps.push(`${step.what} ${step.word}`)
        if (step.what === 'publish') await keyboard.press('ControlOrMeta+Alt+p')
        else if (step.what === 'field') {
          await who.field(field).press('End')
          await who.type(` ${step.word}`, 25)
          typed.push([field, step.word])
        } else {
          await who.page
            .locator('[data-pt-editor] p')
            .filter({ hasText: new RegExp(`^${step.in}`) })
            .first()
            .click()
          await keyboard.press('End')
          await wait(200)
          if (step.what === 'enter') {
            await keyboard.press('Enter')
            await who.type(`${name}9 ${step.word}`, 25)
          } else if (step.what === 'bold') {
            await keyboard.press('ControlOrMeta+b')
            await who.type(` ${step.word}`, 25)
            await keyboard.press('ControlOrMeta+b')
          } else await who.type(` ${step.word}`, 25)
          if (step.what === 'undo') {
            await wait(400)
            await keyboard.press('ControlOrMeta+z')
            undone.push(step.word)
          } else typed.push(['body', step.word])
        }
        await wait(step.pause)
      }
    }
    const plans = [plan('A'), plan('B')]
    await Promise.all([run(ada, 'A', 'title', plans[0]), run(ben, 'B', 'excerpt', plans[1])])
    await Promise.all([ada.saved(), ben.saved()])
    for (const [name, who] of [
      ['Ada', ada],
      ['Ben', ben],
    ])
      await until(
        `what ${name} sees after ${steps.join(', ')}`,
        async () => JSON.stringify(await who.page.locator('[data-pt-editor] p').allTextContents()),
        JSON.stringify(words(await stored(id))),
      )
    const doc = await stored(id)
    const kept = { title: doc.title, excerpt: doc.excerpt, body: words(doc).join('\n') }
    const lost = typed.filter(([field, word]) => !kept[field].includes(word))
    const left = undone.filter((word) => kept.body.includes(word))
    const odd = words(doc).filter((text) => !/^[AB]\d( |$)/.test(text))
    expect({ lost, left, odd }, { lost: [], left: [], odd: [] }, `after ${steps.join(', ')}`)
  }
})

await browser.close()
server.close()
for (const [ok, name] of results) console.log(`${ok ? '✓' : '✗'} ${name}`)
const failed = results.filter(([ok]) => !ok).length
console.log(`\n${results.length - failed} of ${results.length} checks passed`)
process.exit(failed ? 1 : 0)
