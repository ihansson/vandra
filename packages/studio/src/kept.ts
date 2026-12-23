/**
 * Documents someone left while their last changes were not saved: offline,
 * refused by the server, in conflict, or, on a store without drafts, waiting
 * for Save. Their sessions stay here, in this tab, until the changes are
 * saved or discarded, so leaving a document never drops what was typed. No
 * React here.
 */
import type { DocumentSession } from './session.js'

export interface KeptDocument {
  key: string
  session: DocumentSession
  /** Where the document is opened again. */
  route: string
  title: string
  /** Who typed the changes. They are never sent under another name. */
  actor: string
}

/**
 * What a session is kept under: who typed, and the document, or for one never
 * saved the address it was started at. Someone else who signs in and opens the
 * document gets it as the server holds it.
 */
export const keptKey = (actor: string, id: string | undefined, route: string): string =>
  JSON.stringify([actor, id !== undefined ? 'doc' : 'new', id ?? route])

export class KeptDocuments {
  private readonly entries = new Map<string, KeptDocument>()
  private readonly listeners = new Set<() => void>()
  /** The entries whose save has failed or has to be asked for. One still being saved is not listed. */
  private listed: readonly KeptDocument[] = []

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getSnapshot = (): readonly KeptDocument[] => this.listed

  private list(next: readonly KeptDocument[]): void {
    this.listed = next
    for (const listener of this.listeners) listener()
  }

  /** The session kept for a document, for the editor that opens it again. */
  find(key: string): DocumentSession | undefined {
    return this.entries.get(key)?.session
  }

  /** An editor shows this session again, so it is no longer kept here. */
  claim(session: DocumentSession): boolean {
    const entry = [...this.entries.values()].find((kept) => kept.session === session)
    if (!entry) return false
    this.remove(entry)
    return true
  }

  /** The editor of a document goes away: save what is left, and keep the session while that has not worked. */
  leave(entry: KeptDocument): void {
    const { session, key } = entry
    if (!session.dirty) {
      session.dispose()
      return
    }
    this.entries.set(key, entry)
    void this.settle(entry)
  }

  private async settle(entry: KeptDocument): Promise<void> {
    const saved = await entry.session.settle()
    // Opened again meanwhile: its editor shows how the save went.
    if (this.entries.get(entry.key) !== entry) return
    if (saved) {
      this.remove(entry)
      entry.session.dispose()
    } else if (!this.listed.includes(entry)) this.list([...this.listed, entry])
  }

  /**
   * Try again to save what `actor` left. `signedIn` says they have just signed
   * in again, which is when changes refused for want of a sign-in can go.
   */
  retry(actor: string, signedIn = false): void {
    for (const entry of this.listed) {
      if (entry.actor !== actor) continue
      if (entry.session.signedOut ? signedIn : entry.session.canRetry)
        void entry.session.resume().then(() => this.settle(entry))
    }
  }

  /** The person does not want these changes after all. */
  discard(entry: KeptDocument): void {
    entry.session.abandon()
    entry.session.dispose()
    this.remove(entry)
  }

  private remove(entry: KeptDocument): void {
    this.entries.delete(entry.key)
    if (this.listed.includes(entry)) this.list(this.listed.filter((kept) => kept !== entry))
  }
}
