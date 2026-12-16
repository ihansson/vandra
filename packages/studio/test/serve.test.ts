import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createStudioServer, type StudioMount } from '../src/serve.js'

let dir: string
let mount: StudioMount
const get = (route: string, init?: RequestInit) =>
  mount.handle(new Request(`http://localhost:4321${route}`, init))

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'vandra-studio-'))
  await mkdir(path.join(dir, 'app', 'assets'), { recursive: true })
  await writeFile(
    path.join(dir, 'app', 'index.html'),
    '<html><head><title>Studio</title></head><body></body></html>',
  )
  await writeFile(path.join(dir, 'app', 'assets', 'index-abc.js'), 'console.log(1)')
  await writeFile(path.join(dir, 'secret.txt'), 'not for serving')
  mount = await createStudioServer({
    basePath: '/studio',
    apiBasePath: '/',
    projectDir: dir,
    appDir: path.join(dir, 'app'),
  })
})
afterAll(() => rm(dir, { recursive: true, force: true }))

describe('the Studio static server', () => {
  it('passes on everything outside its path, so the API answers it', async () => {
    expect(await get('/v1/op/system.info', { method: 'POST' })).toBeNull()
    expect(await get('/')).toBeNull()
    expect(await get('/studiox')).toBeNull()
  })

  it('serves the page with the place of the API written into it', async () => {
    const response = (await get('/studio/')) as Response
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/html')
    // Another site cannot show the Studio inside its own page.
    expect(response.headers.get('content-security-policy')).toBe("frame-ancestors 'self'")
    expect(response.headers.get('x-frame-options')).toBe('SAMEORIGIN')
    expect(await response.text()).toContain('<meta name="vandra-api" content="/" />')
  })

  it('redirects the bare path so relative links work', async () => {
    const response = (await get('/studio')) as Response
    expect([response.status, response.headers.get('location')]).toEqual([308, '/studio/'])
  })

  it('serves built files with a long cache life and their type', async () => {
    const response = (await get('/studio/assets/index-abc.js')) as Response
    expect(response.headers.get('content-type')).toContain('text/javascript')
    expect(response.headers.get('cache-control')).toContain('immutable')
    expect(await response.text()).toBe('console.log(1)')
  })

  it('reads nothing outside its own folder', async () => {
    for (const route of [
      '/studio/../secret.txt',
      '/studio/%2e%2e/secret.txt',
      '/studio/..%2Fsecret.txt',
      '/studio/nothing.js',
    ])
      expect(((await get(route)) as Response | null)?.status ?? 404).toBe(404)
  })

  it('refuses writes', async () => {
    expect(((await get('/studio/', { method: 'POST' })) as Response).status).toBe(405)
  })

  it('says so when the Studio has not been built', async () => {
    const empty = await createStudioServer({
      basePath: '/studio',
      apiBasePath: '/',
      projectDir: dir,
      appDir: path.join(dir, 'missing'),
    })
    const response = (await empty.handle(new Request('http://localhost/studio/'))) as Response
    expect(response.status).toBe(503)
  })
})
