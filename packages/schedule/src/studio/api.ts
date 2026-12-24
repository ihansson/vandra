/**
 * What the Studio hands the plugin's action, badge and tool, written out
 * here so this package never imports `@vandracms/studio` (spec section 11).
 * The Studio's `DocumentActionProps`, `DocumentBadgeProps` and `ToolProps`
 * fit these. Also the calls to the plugin's operations, typed.
 */
import type { BuiltinInput, BuiltinOutput, SchemaManifest, TypeManifest } from '@vandracms/core'
import type { ScheduleAction, ScheduleStatus } from '../schema.js'

type Operation = 'documents.get' | 'system.permissions'

/** The operations the plugin's Studio half calls. */
export type ScheduleApi = { [N in Operation]: (input: BuiltinInput<N>) => Promise<BuiltinOutput<N>> } & {
  call(name: string, input?: unknown): Promise<unknown>
}

type Doc = Record<string, unknown> & { _id?: string; _type?: string }

export interface ScheduleActionProps {
  documentId: string
  schemaType: TypeManifest
  document: Doc
  api: ScheduleApi
  close(): void
  done(message?: string): void
}

export interface ScheduleBadgeProps {
  documentId: string
  api: ScheduleApi
  /** Changes whenever the Studio wrote something. */
  version: number
}

export interface ScheduledToolProps {
  manifest: SchemaManifest
  api: ScheduleApi
  navigate(route: string): void
}

/** A schedule as `schedule.list` returns it. */
export interface ScheduleInfo {
  id: string
  action: ScheduleAction
  documents: string[]
  at: string
  status: ScheduleStatus
  by: { id: string; name?: string }
  createdAt: string
  attempts: number
  nextAttemptAt?: string
  lastAttemptAt?: string
  lastError?: string
  errorCode?: string
  doneAt?: string
}

export interface ScheduleResult {
  schedule: ScheduleInfo
  ready: boolean
  problem?: string
  publishWith?: string[]
}

export async function listSchedules(
  api: ScheduleApi,
  filter: { documentId?: string; status?: ScheduleStatus } = {},
): Promise<ScheduleInfo[]> {
  const { schedules } = (await api.call('schedule.list', filter)) as { schedules: ScheduleInfo[] }
  return schedules
}

export async function setSchedule(
  api: ScheduleApi,
  action: ScheduleAction,
  input: { documents: string[]; at: string; id?: string },
): Promise<ScheduleResult> {
  return (await api.call(`schedule.${action}`, input)) as ScheduleResult
}

export async function cancelSchedule(api: ScheduleApi, id: string): Promise<boolean> {
  const { cancelled } = (await api.call('schedule.cancel', { id })) as { cancelled: boolean }
  return cancelled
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
