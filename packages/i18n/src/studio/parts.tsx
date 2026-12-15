/** Small pieces the view and the tool share. */
import type { FieldManifest, TypeManifest } from '@vandra/core'
import { Badge, StatusDot, type Tone } from '@vandra/ui'
import { useEffect, useState } from 'react'
import { type LocaleStatus, STATE_LABEL } from '../status.js'

/** `publishedAt` becomes `Published at`. */
export function words(name: string): string {
  const text = name
    .replace(/[-_]/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
  return text.charAt(0).toUpperCase() + text.slice(1)
}

export function typeLabel(type: TypeManifest): string {
  const hint = type.studio?.label
  return typeof hint === 'string' && hint ? hint : words(type.name)
}

export function fieldLabel(name: string, field: FieldManifest | undefined): string {
  const hint = field?.studio?.label
  return typeof hint === 'string' && hint ? hint : words(name)
}

const TONE: Record<LocaleStatus['state'], Tone> = {
  source: 'neutral',
  done: 'ok',
  stale: 'warn',
  partial: 'warn',
  missing: 'danger',
}

/** A locale's state as words in a pill, with the draft mark beside it. */
export function StateBadge({ status }: { status: LocaleStatus }) {
  const missing = status.state === 'partial' && status.missingFields?.length
  return (
    <span className="vi18n-state">
      <Badge tone={TONE[status.state]} data-state={status.state}>
        {STATE_LABEL[status.state]}
        {missing ? ` · ${status.missingFields!.length} empty` : ''}
      </Badge>
      {status.draft ? <StatusDot state="draft" label="Has unpublished changes" /> : null}
    </span>
  )
}

/** One line of text for any stored value, for values the side-by-side view does not edit. */
export function summarize(value: unknown): string {
  if (value === undefined || value === null || value === '') return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) {
    // Rich text: the text of its blocks.
    const text = value
      .map((block) =>
        block && typeof block === 'object' && Array.isArray((block as { children?: unknown }).children)
          ? ((block as { children: Array<{ text?: unknown }> }).children
              .map((child) => (typeof child.text === 'string' ? child.text : ''))
              .join('') as string)
          : '',
      )
      .filter(Boolean)
      .join(' ')
    if (text) return text
    return value.length === 1 ? '1 item' : `${value.length} items`
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    if (typeof record._ref === 'string') return `→ ${record._ref}`
    for (const [key, entry] of Object.entries(record)) {
      if (key.startsWith('_')) continue
      const text = summarize(entry)
      if (text) return text
    }
  }
  return ''
}

export interface Loaded<T> {
  data?: T
  error?: Error
  loading: boolean
}

/** Run `load` when `deps` change, keeping the last data while the next load runs. */
export function useLoad<T>(load: () => Promise<T>, deps: readonly unknown[]): Loaded<T> {
  const [state, setState] = useState<Loaded<T>>({ loading: true })
  const key = JSON.stringify(deps)
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for what the load depends on
  useEffect(() => {
    let live = true
    setState((previous) => ({ ...previous, loading: true }))
    load().then(
      (data) => live && setState({ data, loading: false }),
      (error: unknown) =>
        live &&
        setState({ error: error instanceof Error ? error : new Error(String(error)), loading: false }),
    )
    return () => {
      live = false
    }
  }, [key])
  return state
}

export const CSS = `
.vi18n { display: flex; flex-direction: column; gap: var(--vs-space-4); padding: var(--vs-space-1) 0; }
.vi18n h2 { font-size: var(--vs-text-md); font-weight: 600; margin: 0; }
.vi18n h3 { font-size: var(--vs-text-sm); font-weight: 600; margin: 0; }
.vi18n-muted { color: var(--vs-text-muted); font-size: var(--vs-text-sm); margin: 0; }
.vi18n .vi18n-pick { width: auto; min-width: 14em; flex: 0 0 auto; }
.vi18n h1 { font-size: var(--vs-text-lg); font-weight: 600; margin: 0; }
.vi18n-state { display: inline-flex; align-items: center; gap: var(--vs-space-1); }
.vi18n-locale { font-family: var(--vs-font-mono); font-size: var(--vs-text-xs); text-transform: uppercase; letter-spacing: .04em; }
.vi18n-compare { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: var(--vs-space-2) var(--vs-space-4); align-items: start; }
.vi18n-compare-head { font-size: var(--vs-text-xs); font-weight: 500; text-transform: uppercase; letter-spacing: .04em; color: var(--vs-text-muted); padding-bottom: var(--vs-space-1); border-bottom: 1px solid var(--vs-border); }
.vi18n-field-name { grid-column: 1 / -1; display: flex; align-items: center; justify-content: space-between; gap: var(--vs-space-2); padding-top: var(--vs-space-2); font-size: var(--vs-text-sm); font-weight: 500; }
.vi18n-source { color: var(--vs-text); background: var(--vs-surface-sunken); border-radius: var(--vs-radius-sm); padding: var(--vs-space-1) var(--vs-space-2); min-height: var(--vs-control-h); font-size: var(--vs-text-sm); white-space: pre-wrap; overflow-wrap: anywhere; }
.vi18n-source:empty::before { content: 'Empty'; color: var(--vs-text-faint); }
.vi18n-target { display: flex; flex-direction: column; gap: var(--vs-space-1); }
.vi18n-target .vi18n-source { background: none; border: 1px dashed var(--vs-border); }
.vi18n-saved { font-size: var(--vs-text-xs); color: var(--vs-text-muted); }
.vi18n-summary { display: flex; flex-wrap: wrap; gap: var(--vs-space-2) var(--vs-space-4); font-size: var(--vs-text-sm); }
.vi18n-title-button { all: unset; cursor: pointer; text-decoration: underline; text-underline-offset: 2px; text-decoration-color: var(--vs-border-strong); }
.vi18n-title-button:hover { text-decoration-color: currentColor; }
.vi18n-title-button:focus-visible { outline: var(--vs-focus-width) solid var(--vs-focus); outline-offset: 2px; border-radius: var(--vs-radius-sm); }
@media (max-width: 640px) { .vi18n-compare { grid-template-columns: minmax(0, 1fr); } .vi18n-compare-head:nth-child(2) { display: none; } }
`

/** The package's styles, on the Studio's tokens. Rendered once per screen; the browser dedupes identical sheets cheaply. */
export function Styles() {
  return <style data-vandra-i18n="">{CSS}</style>
}

const names = (() => {
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' })
  } catch {
    return undefined
  }
})()

/** `de` becomes `German`. Unknown codes stay as they are. */
export function localeName(code: string): string {
  try {
    const name = names?.of(code)
    return name && name !== code ? name : code
  } catch {
    return code
  }
}
