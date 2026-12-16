/** The Studio shell: loads the schema, draws the navigation and routes between screens. */

import type { SchemaManifest, StoreCapabilities } from '@vandra/core'
import { createStrings, StringsProvider, ThemeProvider, ToastRegion } from '@vandra/ui'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { ActorNames } from '../actors.js'
import type { StudioAdapter } from '../adapter.js'
import { createApi } from '../api.js'
import { LOGIN_WINDOW, SIGNED_IN_MESSAGE, SignInWatch } from '../auth.js'
import { usesRoles } from '../conditions.js'
import {
  collectComponents,
  collectInputs,
  collectStrings,
  resolveLocale,
  resolveTheme,
  type StudioConfig,
} from '../define.js'
import { PluginProvider } from '../plugins.js'
import { Slot, SlotProvider } from '../slots.js'
import { translator } from '../strings/index.js'
import { Uploader } from '../upload.js'
import { StudioContext, type StudioContextValue, useHashRoute, useLoad } from './context.js'
import { LoginScreen } from './login.js'
import { Shell } from './shell.js'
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
  /** The caller's roles, read only when a schema condition tests `$role`. */
  roles: string[]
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
  const strings = useMemo(() => createStrings(resolveLocale(config), collectStrings(config)), [config])
  const t = translator(strings)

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
        roles: [],
      }
    const [manifest, system] = await Promise.all([api['schema.get']({}), api['system.capabilities']({})])
    // Roles only matter to a `$role` condition. Without the answer, the caller has none.
    const roles = usesRoles(manifest)
      ? await api['system.permissions']({}).then(
          (answer) => answer.actor.roles,
          () => [],
        )
      : []
    return {
      manifest,
      capabilities: system.capabilities,
      assets: system.assets,
      actor: info.actor,
      logins: info.logins,
      roles,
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
            roles: boot.data.roles,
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
        <p className="vs-issues">{t('studio.failed', { message: boot.error.message })}</p>
      </main>
    )
  else if (!boot.data || !value)
    body = (
      <main className="vs-main">
        <p className="vs-empty">{t('common.loading')}</p>
      </main>
    )
  else if (boot.data.actor.anonymous && boot.data.logins.length > 0)
    body = <Slot name="Login" Default={LoginScreen} props={{ title, logins: boot.data.logins, signIn }} />
  else if (isLoginWindow())
    body = (
      <main className="vs-main vs-login">
        <h1>{t('login.signedIn')}</h1>
        <p>{t('login.signedIn.close')}</p>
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
    <StringsProvider value={strings}>
      <ThemeProvider theme={theme} css={STYLES} lang={strings.locale}>
        <SlotProvider value={components}>
          <ToastRegion>{body}</ToastRegion>
        </SlotProvider>
      </ThemeProvider>
    </StringsProvider>
  )
}

/** The Studio was opened by another one to sign in again. */
function isLoginWindow(): boolean {
  return typeof window !== 'undefined' && window.name === LOGIN_WINDOW && !!window.opener
}
