/**
 * Releases (spec section 09) end to end, in the hosted modes C and D: the
 * example project with `@vandracms/releases` on and preview links signed with
 * `VANDRA_PREVIEW_SECRET`. Three documents that reference each other (the
 * site's settings and two new pages its navigation lists) go into one
 * release, which one preview link shows whole, which refuses to have one of
 * them published alone, and which then publishes all three together.
 */
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { copyProject, type Running } from './harness.ts'
import { MODES, TOKEN } from './modes.ts'

const PREVIEW_SECRET = 'e2e-preview-secret-of-at-least-32-characters'

for (const mode of MODES.filter((one) => one.kind === 'hosted')) {
  describe(`releases in mode ${mode.name}`, () => {
    let project: Awaited<ReturnType<typeof copyProject>>
    let running: Running
    let cleanup: (() => Promise<void>) | undefined
    let api: string

    /** Calls an operation over HTTP: as the admin token, as a bearer token given, or anonymously with `null`. */
    async function call(name: string, input: unknown, token: string | null = TOKEN) {
      const response = await fetch(`${api}/v1/op/${name}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(input),
      })
      return { status: response.status, body: (await response.json()) as any }
    }
    async function ok(name: string, input: unknown, token: string | null = TOKEN) {
      const { status, body } = await call(name, input, token)
      expect(status, JSON.stringify(body)).toBe(200)
      return body
    }
    const navigation = async (token: string | null, perspective: 'draft' | 'published') =>
      (
        await ok(
          'documents.query',
          {
            from: 'settings',
            perspective,
            select: { navigation: { _id: true, title: true } },
          },
          token,
        )
      ).items[0]?.navigation?.map((page: { title: string }) => page.title)

    let release: string

    beforeAll(async () => {
      project = await copyProject()
      const started = await mode.start(project.dir, { env: { VANDRA_PREVIEW_SECRET: PREVIEW_SECRET } })
      running = started.running
      cleanup = started.cleanup
      api = `${running.origin}${mode.basePath}`
    })

    afterAll(async () => {
      await running?.stop()
      await cleanup?.()
      await project?.remove()
    })

    test('a release of three documents that reference each other', async () => {
      for (const [id, title] of [
        ['launch-a', 'Launch A'],
        ['launch-b', 'Launch B'],
      ])
        await ok('documents.create', { type: 'page', id, document: { title, slug: id } })
      await ok('documents.patch', {
        id: 'settings',
        patch: [
          {
            set: {
              path: ['navigation'],
              value: [
                { _key: 'a', _ref: 'launch-a' },
                { _key: 'b', _ref: 'launch-b' },
              ],
            },
          },
        ],
      })
      const created = await ok('releases.create', {
        title: 'Launch',
        documents: ['settings', 'launch-a', 'launch-b'],
      })
      release = created.release.id
      expect(created.release).toMatchObject({
        state: 'open',
        documents: ['settings', 'launch-a', 'launch-b'],
      })
      expect((await ok('releases.check', { id: release })).ready).toBe(true)
    })

    test('one of them is not published alone', async () => {
      const { status, body } = await call('documents.publish', { documents: [{ id: 'launch-a' }] })
      expect(status).toBe(409)
      expect(body.error.details).toMatchObject({
        reason: 'in_release',
        release,
        publishWith: ['settings', 'launch-b'],
      })
    })

    test('one link previews the whole release', async () => {
      const link = await ok('releases.preview', { id: release, document: 'launch-a' })
      expect(link.document).toBe('launch-a')
      expect(link.url).toMatch(/^\/launch-a\?vandra-preview=vpt_/)
      expect(await navigation(link.token, 'draft')).toEqual(['Launch A', 'Launch B'])
      // Without it, the site is what it was.
      expect(await navigation(null, 'published')).toEqual(['Home', 'About'])
      expect((await call('documents.get', { id: 'launch-b' }, null)).body.document).toBeNull()
      // The link only reads.
      expect((await call('releases.publish', { id: release }, link.token)).status).toBe(403)
    })

    test('publishing it puts all three live together', async () => {
      const out = await ok('releases.publish', { id: release })
      expect(out.release.state).toBe('published')
      expect(out.published.map((one: { id: string }) => one.id).sort()).toEqual([
        'launch-a',
        'launch-b',
        'settings',
      ])
      expect(await navigation(null, 'published')).toEqual(['Launch A', 'Launch B'])
      if (mode.site) {
        const page = await fetch(`${running.origin}/launch-b`)
        expect(page.status).toBe(200)
        expect(await page.text()).toContain('Launch B')
      }
      // The documents are free again: each can be published on its own.
      await ok('documents.patch', {
        id: 'launch-a',
        patch: [{ set: { path: ['title'], value: 'Launch A, again' } }],
      })
      await ok('documents.publish', { documents: [{ id: 'launch-a' }] })
    })
  })
}
