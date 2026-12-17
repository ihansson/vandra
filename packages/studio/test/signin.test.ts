/**
 * A sign-in that runs out mid-edit, and direct uploads, against core's own
 * contracts: an auth plugin whose session the test can end, and an asset
 * store that signs uploads.
 */
import { type AssetStore, type Core, createHost, definePlugin, type StoredDocument } from '@vandra/core'
import { memoryStore } from '@vandra/store-memory'
import { describe, expect, it, vi } from 'vitest'
import { schema } from '../app/demo.js'
import {
  createApi,
  DocumentSession,
  hashFile,
  SignInWatch,
  type StudioAdapter,
  StudioError,
  toStudioError,
  Uploader,
} from '../src/index.js'
import { setStep } from '../src/model.js'

/** A hosted server with one login. `signedIn` is the session cookie, in effect. */
async function hosted(assets?: AssetStore) {
  const auth = { signedIn: true }
  const host = createHost(
    {
      schema,
      store: memoryStore(),
      ...(assets ? { assets } : {}),
      plugins: [
        definePlugin({
          name: 'auth-test',
          auth: {
            login: { label: 'Sign in with Test', start: '/auth/test/start' },
            routes: { '/auth/test/start': () => new Response(null, { status: 302 }) },
            authenticate: () =>
              auth.signedIn ? { id: 'test:ada', kind: 'person', name: 'Ada', claims: {} } : null,
          },
        }),
      ],
    },
    { mode: 'hosted' },
  )
  const core: Core = host.core
  const calls: string[] = []
  const adapter: StudioAdapter = {
    async call(operation, input) {
      calls.push(operation)
      const actor = (await host.authenticate(new Request('http://localhost/'))) as never
      try {
        return JSON.parse(JSON.stringify(await core.call(operation as never, input as never, { actor })))
      } catch (error) {
        throw toStudioError(error)
      }
    },
  }
  return { auth, adapter, calls, core }
}

describe('a sign-in that runs out mid-edit', () => {
  it('keeps the changes, stops sending them, and saves them all after signing in again', async () => {
    const { auth, adapter, calls } = await hosted()
    const watch = new SignInWatch(adapter)
    const api = createApi(watch.wrap())
    const info = await api['system.info']({})
    expect(info.logins).toMatchObject([{ label: 'Sign in with Test', start: '/auth/test/start' }])
    watch.started(info.actor, info.logins.length)

    const created = await api['documents.create']({ type: 'person', id: 'ada', document: { name: 'Ada' } })
    expect(created.document._id).toBe('ada')
    const session = new DocumentSession({ api, id: 'ada', drafts: true, debounceMs: 1 })
    await session.load()
    const doc = () => session.getState().doc as StoredDocument

    auth.signedIn = false
    session.change(setStep(doc(), ['name'], 'Ada Lovelace'))
    await session.flush()
    expect(session.signedOut).toBe(true)
    expect(session.getState().save).toBe('failed')
    expect(watch.getState().expired).toBe(true)

    // Typing goes on. Nothing is sent while nobody is signed in.
    const before = calls.length
    session.change(setStep(doc(), ['role'], 'Mathematician'))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(calls.length).toBe(before)
    expect(doc()).toMatchObject({ name: 'Ada Lovelace', role: 'Mathematician' })

    // Still signed out: the check says so and nothing changes.
    expect(await watch.check()).toBe(false)
    expect(watch.getState()).toMatchObject({ expired: true, epoch: 0 })

    auth.signedIn = true
    expect(await watch.check()).toBe(true)
    expect(watch.getState()).toMatchObject({ expired: false, epoch: 1 })
    await session.resume()
    expect(session.getState().save).toBe('saved')
    const stored = (await api['documents.get']({ id: 'ada', perspective: 'draft' })).document
    expect(stored).toMatchObject({ name: 'Ada Lovelace', role: 'Mathematician' })
  })

  it('does not report a running out when nobody signed in through a login', async () => {
    const adapter: StudioAdapter = {
      call: async () => {
        throw new StudioError({ code: 'unauthenticated', message: 'Sign in.' })
      },
    }
    const watch = new SignInWatch(adapter)
    watch.started({ id: 'local', anonymous: false }, 0)
    await expect(watch.wrap().call('documents.get', {})).rejects.toMatchObject({ code: 'unauthenticated' })
    expect(watch.getState().expired).toBe(false)
  })

  it('says who was signed in before when someone else signs in, and lets the kept changes go', async () => {
    let who: { id: string; name: string; anonymous: boolean } | undefined = {
      id: 'test:ada',
      name: 'Ada',
      anonymous: false,
    }
    const stored = { _id: 'ada', _type: 'person', _rev: 'r1', name: 'Ada' }
    const adapter: StudioAdapter = {
      call: async (operation) => {
        if (operation === 'system.info') return { actor: who ?? { id: 'anonymous', anonymous: true } }
        if (who === undefined) throw new StudioError({ code: 'unauthenticated', message: 'Sign in.' })
        if (operation === 'documents.get') return { document: { ...stored, _status: 'published' } }
        throw new Error(`unexpected ${operation}`)
      },
    }
    const watch = new SignInWatch(adapter)
    watch.started(who, 1)
    const session = new DocumentSession({
      api: createApi(watch.wrap()),
      id: 'ada',
      drafts: true,
      debounceMs: 1,
    })
    await session.load()

    who = undefined
    session.change(setStep(session.getState().doc as StoredDocument, ['name'], 'Ada Lovelace'))
    await session.flush()
    expect(session.signedOut).toBe(true)

    // The same person again: nothing to ask.
    who = { id: 'test:ada', name: 'Ada', anonymous: false }
    expect(await watch.check()).toBe(true)
    expect(watch.getState().previous).toBeUndefined()

    watch.expire()
    who = { id: 'test:grace', name: 'Grace', anonymous: false }
    expect(await watch.check()).toBe(true)
    expect(watch.getState()).toMatchObject({ actor: { id: 'test:grace' }, previous: { id: 'test:ada' } })

    // Grace does not want Ada's unsaved change.
    await session.discardKept()
    expect(session.dirty).toBe(false)
    expect(session.getState().doc).toMatchObject({ name: 'Ada' })
  })

  it('links a login relative to where the server is mounted, with where to come back to', () => {
    const watch = new SignInWatch({
      call: async () => ({}),
      loginUrl: (start) => new URL(start.replace(/^\//, ''), 'https://cms.example.com/api/').href,
    })
    expect(watch.loginHref('/auth/github/start', 'https://cms.example.com/studio/')).toBe(
      'https://cms.example.com/api/auth/github/start?return=https%3A%2F%2Fcms.example.com%2Fstudio%2F',
    )
  })
})

describe('direct uploads', () => {
  function signingAssets() {
    const files = new Map<string, Uint8Array>()
    const signed: Array<{ key: string; hash?: string; size: number }> = []
    const store: AssetStore = {
      name: 'signing',
      capabilities: { signedUpload: true },
      async signedUploadUrl(key, meta) {
        signed.push({ key, size: meta.size, ...(meta.hash ? { hash: meta.hash } : {}) })
        return { url: `memory://${key}`, method: 'PUT', headers: {} }
      },
      async stat(key) {
        const bytes = files.get(key)
        return bytes ? { size: bytes.byteLength } : null
      },
      async put(key, body) {
        files.set(
          key,
          body instanceof Uint8Array ? body : new Uint8Array(await new Response(body).arrayBuffer()),
        )
      },
      async get(key) {
        const bytes = files.get(key)
        return bytes ? new Blob([bytes as BlobPart]).stream() : null
      },
      async delete(key) {
        files.delete(key)
      },
      async url(key) {
        return `/files/${key}`
      },
    }
    return { store, files, signed }
  }

  it('hashes the file in the browser, sends it to the signed address, then completes the upload', async () => {
    const assets = signingAssets()
    const { adapter, calls } = await hosted(assets.store)
    let sent = 0
    adapter.transfer = async (request, file) => {
      sent++
      assets.files.set(request.url.slice('memory://'.length), new Uint8Array(await file.arrayBuffer()))
    }
    const uploader = new Uploader(createApi(adapter), adapter)
    const file = new Blob(['hello, world'], { type: 'text/plain' })
    const first = await uploader.upload({ file, filename: 'hello.txt', mimeType: 'text/plain' })
    expect(first.existing).toBe(false)
    expect(first.asset).toMatchObject({ filename: 'hello.txt', size: 12, hash: await hashFile(file) })
    expect(assets.signed[0]).toMatchObject({ size: 12, hash: await hashFile(file) })
    expect(calls).toEqual(['assets.requestUpload', 'assets.completeUpload'])
    // The same file again needs no upload at all.
    const again = await uploader.upload({ file, filename: 'hello.txt', mimeType: 'text/plain' })
    expect(again).toMatchObject({ existing: true, asset: { _id: first.asset._id } })
    expect(sent).toBe(1)
    await expect(hashFile(new Blob(['abc']))).resolves.toBe(
      'sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    )
  })

  it('measures an image in the browser for a direct upload, since the server never sees its bytes', async () => {
    const assets = signingAssets()
    const { adapter } = await hosted(assets.store)
    adapter.transfer = async (request, file) => {
      assets.files.set(request.url.slice('memory://'.length), new Uint8Array(await file.arrayBuffer()))
    }
    const measured: Blob[] = []
    vi.stubGlobal('createImageBitmap', async (blob: Blob) => {
      measured.push(blob)
      return { width: 30, height: 20, close() {} }
    })
    try {
      const uploader = new Uploader(createApi(adapter), adapter)
      const image = await uploader.upload({
        file: new Blob(['png']),
        filename: 'a.png',
        mimeType: 'image/png',
      })
      expect(image.asset).toMatchObject({ width: 30, height: 20 })
      const given = await uploader.upload({
        file: new Blob(['png2']),
        filename: 'b.png',
        mimeType: 'image/png',
        fields: { width: 3, height: 2 },
      })
      expect(given.asset).toMatchObject({ width: 3, height: 2 })
      const vector = await uploader.upload({
        file: new Blob(['<svg/>']),
        filename: 'c.svg',
        mimeType: 'image/svg+xml',
      })
      expect(vector.asset.width).toBeUndefined()
      expect(measured).toHaveLength(1)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('goes through the server when the asset store takes no direct uploads, and stops asking', async () => {
    const assets = signingAssets()
    const { signedUploadUrl: _none, ...plain } = assets.store
    const { adapter, calls } = await hosted({ ...plain, capabilities: {} })
    adapter.transfer = async () => {
      throw new Error('not expected')
    }
    const uploader = new Uploader(createApi(adapter), adapter)
    await uploader.upload({ file: new Blob(['one']), filename: 'one.txt' })
    await uploader.upload({ file: new Blob(['two']), filename: 'two.txt' })
    expect(calls).toEqual(['assets.requestUpload', 'assets.upload', 'assets.upload'])
  })
})
