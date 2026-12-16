import type { SchemaManifest, StoreCapabilities } from '@vandra/core'
import type { Strings } from '@vandra/ui'
import { type ComponentType, createContext, useContext, useEffect, useRef, useState } from 'react'
import type { ActorNames } from '../actors.js'
import type { StudioAdapter } from '../adapter.js'
import type { StudioApi } from '../api.js'
import type { SignInWatch } from '../auth.js'
import { englishStrings } from '../strings/index.js'
import type { Uploader } from '../upload.js'
import type { FieldInputProps } from './fields.js'

export interface StudioContextValue {
  adapter: StudioAdapter
  api: StudioApi
  manifest: SchemaManifest
  capabilities: StoreCapabilities
  /** Whether an asset store is configured. */
  assets: boolean
  inputs: Record<string, ComponentType<FieldInputProps & { strings: Strings }>>
  /** Names for actor ids, for history. */
  actors: ActorNames
  /** Who the Studio runs as, from `system.info`. */
  self: { id: string; name?: string }
  /** Who is signed in, and whether that has run out. */
  signIn: SignInWatch
  /** The logins `system.info` offers. */
  logins: Array<{ label: string; start: string; logout?: string }>
  /**
   * The permissions the person holds, from `system.permissions`. The Studio
   * hides what needs another (spec section 14); every operation still checks.
   */
  permissions: ReadonlySet<string>
  /** The person's roles, as `system.permissions` reports them. Empty in local mode. */
  roles: readonly string[]
  uploader: Uploader
  /** What this server turned out not to have, so it is not asked again. */
  missing: { preview: boolean; previewTypes: Set<string> }
  /** Goes up after every write, so lists and counts read again. */
  version: number
  bump(): void
  navigate(route: string): void
}

export const StudioContext = createContext<StudioContextValue | null>(null)

export function useStudio(): StudioContextValue {
  const value = useContext(StudioContext)
  if (!value) throw new Error('This component must be rendered inside <Studio>.')
  return value
}

export interface Loaded<T> {
  data?: T
  error?: Error
  loading: boolean
}

/**
 * Run an async read, and run it again whenever `deps` change. `deps` are plain
 * values, compared by what they hold. A late answer to an old request is dropped.
 */
export function useLoad<T>(load: () => Promise<T>, deps: readonly unknown[]): Loaded<T> {
  const [state, setState] = useState<Loaded<T>>({ loading: true })
  const latest = useRef(load)
  latest.current = load
  const key = JSON.stringify(deps)
  // biome-ignore lint/correctness/useExhaustiveDependencies: the key stands for everything the read depends on
  useEffect(() => {
    let current = true
    setState((previous) => ({ ...previous, loading: true }))
    latest.current().then(
      (data) => current && setState({ data, loading: false }),
      (error: Error) => current && setState({ error, loading: false }),
    )
    return () => {
      current = false
    }
  }, [key])
  return state
}

const readRoute = () => window.location.hash.replace(/^#/, '') || '/'

/** The current location hash as a route, without the leading `#`. */
export function useHashRoute(): [string, (route: string) => void] {
  const [route, setRoute] = useState(readRoute)
  useEffect(() => {
    const onChange = () => setRoute(readRoute())
    window.addEventListener('hashchange', onChange)
    return () => window.removeEventListener('hashchange', onChange)
  }, [])
  return [
    route,
    (next) => {
      window.location.hash = next
    },
  ]
}

/** A stored time as a date and time in the Studio's locale. */
export function formatTime(value: unknown, strings: Strings = englishStrings): string {
  if (typeof value !== 'string' || !value) return ''
  return strings.date(value, { dateStyle: 'medium', timeStyle: 'short' })
}

/** How an input says it has a change it has not reported yet, and later that it has. */
export interface PendingChanges {
  hold(key: unknown): void
  release(key: unknown): void
}

export const PendingContext = createContext<PendingChanges>({ hold() {}, release() {} })
