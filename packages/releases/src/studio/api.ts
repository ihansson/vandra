/**
 * What the Studio hands the plugin's action, badge and tool, written out
 * here so this package never imports `@vandracms/studio` (spec section 11).
 * The Studio's `DocumentActionProps`, `DocumentBadgeProps` and `ToolProps`
 * fit these. Also the calls to the plugin's operations, typed.
 */
import type { BuiltinInput, BuiltinOutput, SchemaManifest, TypeManifest } from '@vandracms/core'
import type { ReleaseState } from '../schema.js'

type Operation = 'documents.get' | 'system.permissions'

/** The operations the plugin's Studio half calls. */
export type ReleasesApi = { [N in Operation]: (input: BuiltinInput<N>) => Promise<BuiltinOutput<N>> } & {
  call(name: string, input?: unknown): Promise<unknown>
}

type Doc = Record<string, unknown> & { _id?: string; _type?: string }

export interface ReleaseActionProps {
  documentId: string
  schemaType: TypeManifest
  document: Doc
  api: ReleasesApi
  navigate(route: string): void
  close(): void
  done(message?: string): void
}

export interface ReleaseBadgeProps {
  documentId: string
  api: ReleasesApi
  /** Changes whenever the Studio wrote something or heard of a change. */
  version: number
}

export interface ReleasesToolProps {
  /** The part of the address after `#/tool/releases/`: a release's id, or empty for the list. */
  route: string
  navigateTool(route: string): void
  manifest: SchemaManifest
  api: ReleasesApi
  navigate(route: string): void
}

/** A release as the plugin's operations return it. */
export interface ReleaseInfo {
  id: string
  title: string
  description?: string
  state: ReleaseState
  documents: string[]
  hidden?: number
  publishAt?: string
  createdAt: string
  createdBy: { id: string; name?: string }
  updatedAt: string
  publishedAt?: string
  publishedBy?: { id: string; name?: string }
  archivedAt?: string
  lastError?: string
  errorCode?: string
  applied?: string[]
}

export interface ReleaseDetail {
  release: ReleaseInfo
  documents: Array<{ id: string; type: string; change: 'new' | 'changed' | 'unchanged' }>
  may: { edit: boolean; publish: boolean; preview: boolean; schedule: boolean; archive: boolean }
  schedule?: { status: string; lastError?: string }
}

export interface ReleaseCheck {
  ready: boolean
  problem?: string
  problems: Array<{ id: string; message: string; path?: unknown[] }>
  publishWith: string[]
}

export interface PreviewLink {
  url: string
  token?: string
  expiresAt?: string
  document: string
}

export async function listReleases(
  api: ReleasesApi,
  filter: { state?: ReleaseState; document?: string } = {},
): Promise<ReleaseInfo[]> {
  const { releases } = (await api.call('releases.list', filter)) as { releases: ReleaseInfo[] }
  return releases
}

/** The open or scheduled release that holds a document, if any. */
export async function releaseOf(api: ReleasesApi, documentId: string): Promise<ReleaseInfo | undefined> {
  return (await listReleases(api, { document: documentId })).find(isOpen)
}

export const isOpen = (release: ReleaseInfo) => release.state === 'open' || release.state === 'scheduled'

export async function getRelease(api: ReleasesApi, id: string): Promise<ReleaseDetail> {
  return (await api.call('releases.get', { id })) as ReleaseDetail
}

export async function change<T = { release: ReleaseInfo }>(
  api: ReleasesApi,
  operation:
    | 'create'
    | 'update'
    | 'add'
    | 'remove'
    | 'publish'
    | 'schedule'
    | 'unschedule'
    | 'archive'
    | 'check'
    | 'preview',
  input: Record<string, unknown>,
): Promise<T> {
  return (await api.call(`releases.${operation}`, input)) as T
}

/** The message of an error from a call, for a banner. */
export function problemOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** `2027-01-15T09:00` in the browser's time zone, from a stored UTC time. */
export function toLocalInput(at: string): string {
  const date = new Date(at)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** A UTC time from `2027-01-15T09:00` in the browser's time zone, or undefined when it is not one. */
export function fromLocalInput(value: string): string | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value)
  if (!match) return undefined
  const [, y, m, d, h, min] = match.map(Number) as [number, number, number, number, number, number]
  const date = new Date(y, m - 1, d, h, min)
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
}

/** Tomorrow at nine in the morning, the default time to offer. */
export function tomorrowMorning(now = new Date()): string {
  const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9, 0)
  return toLocalInput(date.toISOString())
}

/** The words a document goes by: its title field, else its first plain text field, as the Studio's lists mostly do. */
export function titleOf(manifest: SchemaManifest, doc: Record<string, unknown>): string | undefined {
  const type = manifest.types.find((entry) => entry.name === doc._type)
  const configured = (type?.studio as { title?: unknown } | undefined)?.title
  const preferred = [typeof configured === 'string' ? configured : '', 'title', 'name', 'heading', 'label']
  const fields = Object.entries(type?.fields ?? {})
  const field =
    preferred.find((name) => name && type?.fields[name]?.kind === 'string') ??
    fields.find(([, field]) => field.kind === 'string')?.[0]
  const value = field ? doc[field] : undefined
  if (typeof value === 'string' && value.trim()) return value
  if (value && typeof value === 'object') {
    const first = Object.values(value as Record<string, unknown>).find(
      (text) => typeof text === 'string' && text.trim(),
    )
    if (typeof first === 'string') return first
  }
  return undefined
}

/** A type's name as the Studio shows it. */
export function typeLabel(manifest: SchemaManifest, name: string): string {
  const type = manifest.types.find((entry) => entry.name === name)
  const label = (type?.studio as { label?: unknown } | undefined)?.label
  if (typeof label === 'string' && label) return label
  const words = name.replace(/[._-]+/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2')
  return words.charAt(0).toUpperCase() + words.slice(1)
}
