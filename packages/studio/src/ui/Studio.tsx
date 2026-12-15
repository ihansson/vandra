/** The Studio shell: loads the schema, draws the navigation and routes between screens. */
import type { SchemaManifest, StoreCapabilities, TypeManifest } from '@vandra/core'
import { SchemeSwitch, ThemeProvider } from '@vandra/ui'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { ActorNames } from '../actors.js'
import type { StudioAdapter } from '../adapter.js'
import { createApi } from '../api.js'
import { LOGIN_WINDOW, SIGNED_IN_MESSAGE, SignInWatch } from '../auth.js'
import { collectComponents, collectInputs, resolveTheme, type StudioConfig } from '../define.js'
import { ASSET_TYPE, findType, typeLabel } from '../model.js'
import { PluginProvider, useStudioTools } from '../plugins.js'
import { Slot, SlotProvider } from '../slots.js'
import { Uploader } from '../upload.js'
import { StudioContext, type StudioContextValue, useHashRoute, useLoad, useStudio } from './context.js'
import { DocumentEditor } from './DocumentEditor.js'
import { HistoryScreen } from './history.js'
import { LoginScreen, SignInAgain } from './login.js'
import { DocumentViewScreen, ToolScreen } from './plugin-screens.js'
import { DocumentList, DraftsScreen, MediaScreen, useDraftCount } from './screens.js'
import { STYLES } from './styles.js'

export interface StudioProps {
  adapter: StudioAdapter
  /** From `defineStudio`. */
  config?: StudioConfig
  /** Shown in the header. Defaults to "Vandra". */
  title?: string
}

interface Boot {
  manifest: SchemaManifest
  capabilities: StoreCapabilities
  assets: boolean
  actor: { id: string; name?: string; anonymous: boolean }
  logins: Array<{ label: string; start: string }>
}

export function Studio({ adapter: given, config, title = 'Vandra' }: StudioProps) {
  const signIn = useMemo(() => new SignInWatch(given), [given])
  const adapter = useMemo(() => signIn.wrap(), [signIn])
  const api = useMemo(() => createApi(adapter), [adapter])
  const uploader = useMemo(() => new Uploader(api, adapter), [api, adapter])
  // What this server lacks. Asked again for another server, which comes with another adapter.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new adapter starts with nothing known
  const missing = useMemo(() => ({ preview: false, previewTypes: new Set<string>() }), [signIn])
  const [route, navigate] = useHashRoute()
  const [version, setVersion] = useState(0)
  const bump = useCallback(() => setVersion((n) => n + 1), [])
  const inputs = useMemo(() => collectInputs(config), [config])
  const components = useMemo(() => collectComponents(config), [config])
  const theme = useMemo(() => resolveTheme(config), [config])
  const actors = useMemo(() => new ActorNames(adapter), [adapter])

  const boot = useLoad<Boot>(async () => {
    // `system.info` needs no permission, so it also answers before anyone has signed in.
    const info = await api['system.info']({})
    signIn.started(info.actor, info.logins.length)
    if (info.actor.anonymous && info.logins.length > 0)
      return {
        manifest: { manifestVersion: 1, locales: [], types: [], plugins: [] },
        capabilities: {} as StoreCapabilities,
        assets: false,
        actor: info.actor,
        logins: info.logins,
      }
    const [manifest, system] = await Promise.all([api['schema.get']({}), api['system.capabilities']({})])
    return {
      manifest,
      capabilities: system.capabilities,
      assets: system.assets,
      actor: info.actor,
      logins: info.logins,
    }
  }, [])

  // Signed in, in the window another Studio opened for it: tell that one, and close.
  const signedIn = boot.data !== undefined && !boot.data.actor.anonymous
  useEffect(() => {
    if (!signedIn || !isLoginWindow()) return
    try {
      window.opener.postMessage({ type: SIGNED_IN_MESSAGE }, window.location.origin)
    } catch {
      // The opener is gone or on another origin. It looks again when it gets focus.
    }
    window.close()
  }, [signedIn])

  useEffect(() => {
    if (adapter.watch) return adapter.watch(bump)
    // A connector without change notifications is polled (spec section 06): here, whenever the window is returned to.
    window.addEventListener('focus', bump)
    return () => window.removeEventListener('focus', bump)
  }, [adapter, bump])

  const value = useMemo<StudioContextValue | null>(
    () =>
      boot.data
        ? {
            adapter,
            api,
            manifest: boot.data.manifest,
            capabilities: boot.data.capabilities,
            assets: boot.data.assets,
            inputs,
            actors,
            self: boot.data.actor,
            signIn,
            logins: boot.data.logins,
            uploader,
            missing,
            version,
            bump,
            navigate,
          }
        : null,
    [adapter, api, boot.data, inputs, actors, signIn, uploader, missing, version, bump, navigate],
  )

  let body = null
  if (boot.error)
    body = (
      <main className="vs-main">
        <p className="vs-issues">The Studio could not start. {boot.error.message}</p>
      </main>
    )
  else if (!boot.data || !value)
    body = (
      <main className="vs-main">
        <p className="vs-empty">Loading…</p>
      </main>
    )
  else if (boot.data.actor.anonymous && boot.data.logins.length > 0)
    body = <Slot name="Login" Default={LoginScreen} props={{ title, logins: boot.data.logins, signIn }} />
  else if (isLoginWindow())
    body = (
      <main className="vs-main vs-login">
        <h1>You are signed in</h1>
        <p>You can close this window and go back to your work.</p>
      </main>
    )
  else
    body = (
      <StudioContext.Provider value={value}>
        <PluginProvider config={config}>
          <Slot name="Shell" Default={Shell} props={{ title, route }} />
        </PluginProvider>
      </StudioContext.Provider>
    )

  return (
    <ThemeProvider theme={theme} css={STYLES}>
      <SlotProvider value={components}>{body}</SlotProvider>
    </ThemeProvider>
  )
}

/** The Studio was opened by another one to sign in again. */
function isLoginWindow(): boolean {
  return typeof window !== 'undefined' && window.name === LOGIN_WINDOW && !!window.opener
}

function Shell({ title, route }: { title: string; route: string }) {
  const { manifest, capabilities, signIn } = useStudio()
  const { actor, expired } = useSyncExternalStore(signIn.subscribe, signIn.getState)
  const drafts = useDraftCount()
  const tools = useStudioTools()
  const types = manifest.types.filter((type) => type.name !== ASSET_TYPE)
  const hasAssets = manifest.types.some((type) => type.name === ASSET_TYPE)
  const [, section, first] = route.split('/')
  const draftCount = drafts.data ?? 0
  const current = (name: string) => (section === 'type' || section === 'new') && first === name

  return (
    <>
      <header className="vs-header">
        <a href="#/" className="vs-brand">
          {title}
        </a>
        <span className="vs-header-right">
          {capabilities.drafts ? (
            <a href="#/drafts" className="vs-drafts-link" data-testid="draft-count">
              {draftCount === 0
                ? 'Everything is published'
                : `${draftCount} unpublished ${draftCount === 1 ? 'draft' : 'drafts'}`}
            </a>
          ) : null}
          <span className="vs-muted">{actor.name ?? actor.id}</span>
          <SchemeSwitch />
        </span>
      </header>
      {expired ? <SignInAgain /> : null}
      <div className="vs-body">
        <nav className="vs-nav" aria-label="Content">
          <ul>
            {types.map((type) => (
              <li key={type.name}>
                <a href={`#/type/${type.name}`} aria-current={current(type.name) ? 'page' : undefined}>
                  {typeLabel(type)}
                </a>
              </li>
            ))}
          </ul>
          {hasAssets ? (
            <ul>
              <li>
                <a href="#/media" aria-current={section === 'media' ? 'page' : undefined}>
                  Media
                </a>
              </li>
            </ul>
          ) : null}
          {tools.length > 0 ? (
            <ul aria-label="Tools">
              {tools.map((tool) => (
                <li key={tool.key}>
                  <a
                    href={`#/tool/${tool.key}`}
                    aria-current={section === 'tool' && first === tool.key ? 'page' : undefined}
                  >
                    {tool.title}
                  </a>
                </li>
              ))}
            </ul>
          ) : null}
        </nav>
        <main className="vs-main">
          <Screen route={route} types={types} />
        </main>
      </div>
    </>
  )
}

function Screen({ route, types }: { route: string; types: TypeManifest[] }) {
  const { manifest, navigate } = useStudio()
  const [, section, first, second, third] = route.split('/')
  // A document created in this editor keeps its editor when the address changes to its id.
  const created = useRef(new Map<string, string>())

  if (section === 'type' && first) {
    const type = findType(manifest, first)
    if (!type) return <p className="vs-issues">The schema has no type named “{first}”.</p>
    if (type.singleton && !type.localized) return <Singleton type={type} />
    return <DocumentList key={type.name} type={type} />
  }
  if (section === 'new' && first) {
    const key = `new:${first}:${third ?? ''}`
    return (
      <DocumentEditor
        key={key}
        create={{ type: first, ...(second && second !== '-' ? { locale: second } : {}) }}
        onCreated={(id) => {
          created.current.set(id, key)
          window.history.replaceState(null, '', `#/doc/${id}`)
          window.dispatchEvent(new HashChangeEvent('hashchange'))
        }}
      />
    )
  }
  if (section === 'doc' && first && second === 'history') return <HistoryScreen key={first} id={first} />
  if (section === 'doc' && first && second === 'view' && third)
    return <DocumentViewScreen key={`${first}:${third}`} id={first} viewKey={third} />
  if (section === 'tool' && first)
    return <ToolScreen key={first} toolKey={first} rest={route.split('/').slice(3).join('/')} />
  if (section === 'doc' && first)
    return <DocumentEditor key={created.current.get(first) ?? `doc:${first}`} id={first} />
  if (section === 'media') return <MediaScreen />
  if (section === 'drafts') return <DraftsScreen />

  const home = types[0]
  if (home && (section === undefined || section === '')) {
    queueMicrotask(() => navigate(`/type/${home.name}`))
    return null
  }
  return (
    <p className="vs-empty">
      {types.length === 0 ? 'The schema has no document types yet.' : 'There is nothing at this address.'}
    </p>
  )
}

/** A type with exactly one document, whose id is the type name: open it, or start it. */
function Singleton({ type }: { type: TypeManifest }) {
  const { api } = useStudio()
  // Looked up once. Saving creates the document, and the editor must not be swapped under the person typing.
  const found = useLoad(
    async () => (await api['documents.get']({ id: type.name, perspective: 'draft' })).document !== null,
    [type.name],
  )
  if (found.loading) return <p className="vs-empty">Loading…</p>
  if (found.error) return <p className="vs-issues">{found.error.message}</p>
  return found.data ? (
    <DocumentEditor key={`doc:${type.name}`} id={type.name} />
  ) : (
    <DocumentEditor key={`single:${type.name}`} create={{ type: type.name }} />
  )
}
