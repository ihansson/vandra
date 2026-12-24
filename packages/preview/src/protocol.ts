/**
 * The messages a preview page and the Studio send each other with
 * `postMessage` (spec section 09, "Live preview"). The page talks to the
 * window that framed it (the Studio's preview pane) or opened it (the pane's
 * "Open in a new tab").
 *
 * Page to Studio:
 * - `ready` once the page listens, and again after each refresh it made.
 * - `edit` when an editor clicks marked text: open this field.
 * - `location` when the page's address changed without a load, as a
 *   client-side router does, so the pane's address line can follow it.
 *
 * Studio to page:
 * - `hello` in answer to `ready`, so the page knows the Studio will tell it
 *   about changes and needs no change feed of its own.
 * - `changed` after a save, with the ids of the documents that changed.
 *
 * Every message carries `vandra: 1`, and each side only listens to the other
 * window, so a message from anywhere else is ignored.
 */
import type { StegaSource } from '@vandracms/core/stega'

export const PROTOCOL = 1

export type PageMessage =
  | { vandra: typeof PROTOCOL; from: 'page'; kind: 'ready'; url: string }
  | { vandra: typeof PROTOCOL; from: 'page'; kind: 'edit'; source: StegaSource }
  | { vandra: typeof PROTOCOL; from: 'page'; kind: 'location'; url: string }

export type StudioMessage =
  | { vandra: typeof PROTOCOL; from: 'studio'; kind: 'hello' }
  | { vandra: typeof PROTOCOL; from: 'studio'; kind: 'changed'; ids: string[] }

function isMessage(value: unknown, from: 'page' | 'studio'): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { vandra?: unknown }).vandra === PROTOCOL &&
    (value as { from?: unknown }).from === from &&
    typeof (value as { kind?: unknown }).kind === 'string'
  )
}

export function isPageMessage(value: unknown): value is PageMessage {
  return isMessage(value, 'page')
}

export function isStudioMessage(value: unknown): value is StudioMessage {
  return isMessage(value, 'studio')
}

/**
 * The Studio route that opens a document at one field: `#/doc/<id>/edit/<path>`,
 * the path as JSON. The Studio reads it back with `fieldOfRoute`.
 */
export function editRoute(source: StegaSource): string {
  const id = encodeURIComponent(source.id)
  return source.path.length === 0
    ? `/doc/${id}`
    : `/doc/${id}/edit/${encodeURIComponent(JSON.stringify(source.path))}`
}
