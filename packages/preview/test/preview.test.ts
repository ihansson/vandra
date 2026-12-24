import { stegaEncode } from '@vandracms/core/stega'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createOverlay, editRoute, enablePreview, morphDocument } from '../src/index.js'

const page = (body: string, title = 'Page') =>
  `<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`

beforeEach(() => {
  document.title = 'Page'
  document.body.innerHTML = ''
  sessionStorage.clear()
})

describe('morphing the page', () => {
  it('changes only what changed and keeps the nodes that match', () => {
    document.body.innerHTML = '<main><h1>Old</h1><p id="a">A</p><p id="b">B</p><input value="x"></main>'
    const heading = document.querySelector('h1')!
    const a = document.getElementById('a')!
    const b = document.getElementById('b')!
    morphDocument(
      page('<main><h1>New</h1><p id="b">B2</p><p id="a">A</p><p>C</p><input value="y"></main>', 'Next'),
    )
    expect(document.querySelector('h1')).toBe(heading)
    expect(heading.textContent).toBe('New')
    // Elements with ids are found again wherever they moved to.
    expect([...document.querySelectorAll('p')].map((p) => p.textContent)).toEqual(['B2', 'A', 'C'])
    expect(document.getElementById('a')).toBe(a)
    expect(document.getElementById('b')).toBe(b)
    expect(document.querySelector('input')!.value).toBe('y')
    expect(document.title).toBe('Next')
  })

  it('leaves kept elements and scripts alone, and removes what is gone', () => {
    document.body.innerHTML =
      '<p>One</p><div data-vandra-keep>mine</div><script>window.ran = 1</script><p>Two</p>'
    const script = document.querySelector('script')!
    morphDocument(page('<p>One</p><script>window.ran = 2</script>'))
    expect(document.querySelector('[data-vandra-keep]')?.textContent).toBe('mine')
    expect(document.querySelector('script')).toBe(script)
    expect(script.textContent).toBe('window.ran = 1')
    expect(document.querySelectorAll('p')).toHaveLength(1)
  })
})

describe('click to edit', () => {
  const title = { id: 'home', type: 'page', path: ['title'] }
  const span = {
    id: 'home',
    type: 'page',
    path: ['body', { _key: 'b1' }, 'children', { _key: 's1' }, 'text'],
  }

  it('opens the field behind the text that was clicked, unless it is switched off', () => {
    document.body.innerHTML = `<h1>${stegaEncode('Welcome', title)}</h1><p><a href="/x">${stegaEncode('Read', span)}</a> on</p><p>plain</p>`
    const onEdit = vi.fn()
    const overlay = createOverlay({ onEdit })
    expect(overlay.sourceAt(document.querySelector('h1'))).toEqual(title)
    expect(overlay.sourceAt(document.querySelectorAll('p')[1]!)).toBeUndefined()

    const link = document.querySelector('a')!
    const click = new MouseEvent('click', { bubbles: true, cancelable: true })
    link.dispatchEvent(click)
    expect(onEdit).toHaveBeenCalledWith(span)
    // The link was not followed.
    expect(click.defaultPrevented).toBe(true)

    const toggle = document.querySelector('vandra-preview')!.shadowRoot!.querySelector('button')!
    expect(toggle.getAttribute('aria-pressed')).toBe('true')
    toggle.click()
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    expect(onEdit).toHaveBeenCalledTimes(1)
    // Alt flips it for one click.
    link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, altKey: true }))
    expect(onEdit).toHaveBeenCalledTimes(2)
    overlay.destroy()
    expect(document.querySelector('vandra-preview')).toBeNull()
  })

  it('writes the Studio route of a field', () => {
    expect(editRoute({ id: 'a b', type: 't', path: [] })).toBe('/doc/a%20b')
    expect(editRoute(title)).toBe(`/doc/home/edit/${encodeURIComponent('["title"]')}`)
  })
})

describe('enablePreview', () => {
  class FakeEventSource extends EventTarget {
    static last: FakeEventSource | undefined
    closed = false
    constructor(
      readonly url: URL,
      readonly init: EventSourceInit,
    ) {
      super()
      FakeEventSource.last = this
    }
    close() {
      this.closed = true
    }
    emit(ids: string[]) {
      this.dispatchEvent(new MessageEvent('change', { data: JSON.stringify({ ids }) }))
    }
  }

  beforeEach(() => vi.stubGlobal('EventSource', FakeEventSource))
  afterEach(() => vi.unstubAllGlobals())

  it('listens to the change feed outside the Studio and refreshes one change at a time', async () => {
    let release: () => void = () => {}
    const refresh = vi.fn(() => new Promise<void>((resolve) => (release = resolve)))
    const stop = enablePreview({
      server: 'http://localhost:4321',
      token: 'vpt_x',
      refresh,
      overlay: false,
      settleMs: 0,
    })
    const feed = FakeEventSource.last!
    expect(String(feed.url)).toBe('http://localhost:4321/v1/events?vandra-preview=vpt_x')
    expect(feed.init.withCredentials).toBe(true)

    feed.emit(['a'])
    feed.emit(['b'])
    feed.emit(['c', 'b'])
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1))
    expect(refresh).toHaveBeenLastCalledWith({ ids: ['a'] })
    release()
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(2))
    // The changes that came in meanwhile make one call.
    expect(refresh).toHaveBeenLastCalledWith({ ids: ['b', 'c'] })
    release()
    stop()
    expect(feed.closed).toBe(true)
  })

  it('listens to nothing without a server or a Studio around it', () => {
    FakeEventSource.last = undefined
    const stop = enablePreview({ overlay: false })
    expect(FakeEventSource.last).toBeUndefined()
    stop()
  })
})
