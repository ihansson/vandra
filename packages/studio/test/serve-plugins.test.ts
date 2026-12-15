import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createStudioServer, type StudioMount } from '../src/serve.js'

const fixture = path.join(import.meta.dirname, 'fixtures', 'plugin-project')
let projectDir: string
let mount: StudioMount
const lines: string[] = []
const get = (route: string) => mount.handle(new Request(`http://localhost:4321${route}`)) as Promise<Response>

/** Reads server-sent events from the Studio's reload stream until one named `name` arrives. */
async function nextEvent(reader: ReadableStreamDefaultReader<Uint8Array>, name: string): Promise<string> {
  const decoder = new TextDecoder()
  let text = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) throw new Error(`The stream ended before a "${name}" event.`)
    text += decoder.decode(value)
    const match = new RegExp(`event: ${name}\\ndata: (.*)\\n`).exec(text)
    if (match) return match[1] as string
  }
}

beforeAll(async () => {
  projectDir = await mkdtemp(path.join(tmpdir(), 'vandra-studio-watch-'))
  await cp(fixture, projectDir, { recursive: true })
  mount = await createStudioServer({
    basePath: '/studio',
    apiBasePath: '/',
    projectDir,
    studioConfig: path.join(projectDir, 'vandra.studio.tsx'),
    watch: true,
    log: (line) => lines.push(line),
  })
}, 60_000)
afterAll(async () => {
  await mount?.close?.()
  await rm(projectDir, { recursive: true, force: true })
})

describe('the Studio built from vandra.studio.ts', () => {
  it('serves the project build, with the reload script and the theme', async () => {
    expect(lines).toContain('Building the Studio from vandra.studio.tsx…')
    expect(lines.some((line) => /^Studio built from vandra\.studio\.tsx in \d+ ms$/.test(line))).toBe(true)
    const response = await get('/studio/')
    expect(response.status).toBe(200)
    const html = await response.text()
    expect(html).toContain('<title>Acme Studio</title>')
    expect(html).toContain('<meta name="vandra-api" content="/" />')
    expect(html).toContain("new EventSource('./__vandra/events')")
    const script = /src="\.\/(assets\/[^"]+\.js)"/.exec(html)?.[1]
    expect(script).toBeDefined()
    expect(await (await get(`/studio/${script}`)).text()).toContain('word-count')
  })

  it('tells open pages to reload after a change, and shows a failed build without dropping the last good one', async () => {
    const stream = await get('/studio/__vandra/events')
    expect(stream.headers.get('content-type')).toBe('text/event-stream')
    const reader = (stream.body as ReadableStream<Uint8Array>).getReader()

    const file = path.join(projectDir, 'studio', 'WordCount.tsx')
    const source = await readFile(file, 'utf8')
    await writeFile(file, source.replace('words`', 'words counted`'))
    await nextEvent(reader, 'reload')
    const html = await (await get('/studio/')).text()
    const script = /src="\.\/(assets\/[^"]+\.js)"/.exec(html)?.[1]
    expect(await (await get(`/studio/${script}`)).text()).toContain('words counted')

    await writeFile(file, `${source}\nexport const broken = <div`)
    const failed = JSON.parse(await nextEvent(reader, 'failed')) as { message: string }
    expect(failed.message).toContain('The Studio build from vandra.studio.tsx failed')
    const page = await get('/studio/')
    expect(page.status).toBe(200)
    expect(await page.text()).toContain('The Studio build from vandra.studio.tsx failed')

    await writeFile(file, source)
    await nextEvent(reader, 'reload')
    expect(await (await get('/studio/')).text()).toContain('var m="";')
    await reader.cancel()
  }, 60_000)
})
