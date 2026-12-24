/**
 * What the Studio hands the plugin's view, badge and marker, written out
 * here so this package never imports `@vandracms/studio` (spec section 11).
 * The Studio's `DocumentViewProps`, `DocumentBadgeProps` and
 * `FieldMarkerProps` fit these. Also the calls to the plugin's operations,
 * typed.
 */
import type { FieldManifest, Path, SchemaManifest, TypeManifest } from '@vandracms/core'
import type { Strings } from '@vandracms/ui'

/** The operations the Studio half calls: its own, and a few of core's, through the Studio's generic `call`. */
export interface CommentsApi {
  call(name: string, input?: unknown): Promise<unknown>
}

type Doc = Record<string, unknown> & { _id?: string; _type?: string }

export interface CommentsViewProps {
  documentId: string
  schemaType: TypeManifest
  document: Doc | null
  manifest: SchemaManifest
  api: CommentsApi
  navigate(route: string): void
  strings: Strings
  /** Changes whenever the Studio wrote something or heard of a change. Older Studios leave it out. */
  version?: number
}

export interface CommentsBadgeProps {
  documentId: string
  api: CommentsApi
  /** Changes whenever the Studio wrote something or heard of a change. */
  version: number
}

export interface CommentsMarkerProps {
  documentId: string
  schemaType: TypeManifest
  path: Path
  field: FieldManifest
  label: string
  api: CommentsApi
  navigate(route: string): void
  /** Changes whenever the Studio wrote something or heard of a change. */
  version: number
}

export interface Person {
  id: string
  name?: string
}

/** A message as `comments.list` returns it. */
export interface CommentMessage {
  key: string
  author: Person
  at: string
  text: string
  mentions: string[]
  editedAt?: string
}

/** A thread as `comments.list` returns it. */
export interface CommentThread {
  id: string
  document: string
  field?: Path
  detached: boolean
  resolved: boolean
  resolvedBy?: Person
  resolvedAt?: string
  createdAt: string
  updatedAt: string
  messages: CommentMessage[]
}

export async function listThreads(api: CommentsApi, document: string): Promise<CommentThread[]> {
  const { threads } = (await api.call('comments.list', { document })) as { threads: CommentThread[] }
  return threads
}

export async function addThread(
  api: CommentsApi,
  input: { document: string; field?: Path; text: string },
): Promise<CommentThread> {
  return ((await api.call('comments.add', input)) as { thread: CommentThread }).thread
}

export async function replyTo(api: CommentsApi, thread: string, text: string): Promise<CommentThread> {
  return ((await api.call('comments.reply', { thread, text })) as { thread: CommentThread }).thread
}

export async function editMessage(
  api: CommentsApi,
  thread: string,
  message: string,
  text: string,
): Promise<CommentThread> {
  return ((await api.call('comments.edit', { thread, message, text })) as { thread: CommentThread }).thread
}

export async function setResolved(
  api: CommentsApi,
  thread: string,
  resolved: boolean,
): Promise<CommentThread> {
  return ((await api.call('comments.resolve', { thread, resolved })) as { thread: CommentThread }).thread
}

/** The message of an error from a call, for a banner. */
export function problemOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
