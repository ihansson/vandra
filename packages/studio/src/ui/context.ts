import type { SchemaManifest, StoreCapabilities } from '@vandra/core'
import { type ComponentType, createContext, useContext, useEffect, useState } from 'react'
import type { StudioAdapter } from '../adapter.js'
import type { StudioApi } from '../api.js'
import type { FieldInputProps } from './fields.js'

export interface StudioContextValue {
  adapter: StudioAdapter
  api: StudioApi
  manifest: SchemaManifest
  capabilities: StoreCapabilities
  /** Whether an asset store is configured. */
  assets: boolean
  inputs: Record<string, ComponentType<FieldInputProps>>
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

/** Run an async read and run it again whenever `deps` change. A late answer to an old request is dropped. */
export function useLoad<T>(load: () => Promise<T>, deps: readonly unknown[]): Loaded<T> {
  const [state, setState] = useState<Loaded<T>>({ loading: true })
  // biome-ignore lint/correctness/useExhaustiveDependencies: the caller lists what the read depends on
  useEffect(() => {
    let current = true
    setState((previous) => ({ ...previous, loading: true }))
    load().then(
      (data) => current && setState({ data, loading: false }),
      (error: Error) => current && setState({ error, loading: false }),
    )
    return () => {
      current = false
    }
  }, deps)
  return state
}

/** The current location hash as a route, without the leading `#`. */
export function useHashRoute(): [string, (route: string) => void] {
  const read = () => window.location.hash.replace(/^#/, '') || '/'
  const [route, setRoute] = useState(read)
  useEffect(() => {
    const onChange = () => setRoute(read())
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

export function formatTime(value: unknown): string {
  if (typeof value !== 'string' || !value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}
