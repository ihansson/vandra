/**
 * One document being edited. Changes are patch steps: they are applied to a
 * local copy at once, so typing is never held up, and sent to the server in
 * order, one request at a time. No React here.
 *
 * On a store with drafts every change is saved as it is made. On a store
 * without drafts a write is live at once, so nothing is sent until `flush`
 * is called (the Save button).
 *
 * A new document exists only locally until its first save, which creates it.
 */
import {
  applyPatchSteps,
  getAtPath,
  type PatchStep,
  type Path,
  type StoredDocument,
  type ValidationIssue,
} from '@vandracms/core'
import { type StudioError, toStudioError } from './adapter.js'
import type { StudioApi } from './api.js'
import { overlaps, stepPath } from './history.js'
import { expectFrom, pathKey, squashSteps, userFields } from './model.js'

export type SessionDocument = StoredDocument

export interface SessionState {
  status: 'loading' | 'ready' | 'missing' | 'error'
  /** The document as the editor shows it: the server's copy plus unsent changes. */
  doc: SessionDocument | null
  /** A new document that has not been created on the server yet. */
  isNew: boolean
  hasDraft: boolean
  hasPublished: boolean
  save: 'saved' | 'unsaved' | 'saving' | 'failed'
  /** What is left before the document can be published. */
  issues: ValidationIssue[]
  /** Warnings from the schema's `.warn()` validators. They never block. */
  warnings: ValidationIssue[]
  /** Why loading or the last save failed. A `conflict` stops saving until `reload`. */
  error?: StudioError
  /** Changes whenever the document is replaced from outside the editor, so inputs that keep their own state start again. */
  epoch: number
  /**
   * Others who changed the document lately, most recent first: who wrote
   * it last, while that was less than `PRESENCE_MS` ago. The cheap half of
   * presence, learned from writes alone, so someone only reading is not here.
   */
  editors: SessionEditor[]
}

/** Someone else who changed the document lately. */
export interface SessionEditor {
  /** Their actor id, as `_updatedBy` holds it. */
  id: string
  /** When they last changed it, in milliseconds since 1970. */
  at: number
}

/** How long after their last change someone still counts as editing: two minutes. */
export const PRESENCE_MS = 120_000

/**
 * A write by the server itself, such as a webhook, a migration or a plugin
 * (`system` or `system:<name>`), is nobody at a keyboard, so it does not
 * count as someone editing.
 */
function isSystemActor(id: string): boolean {
  return id === 'system' || id.startsWith('system:')
}

export interface SessionOptions {
  api: StudioApi
  /** An existing document. Leave out, with `create`, for a new one. */
  id?: string
  create?: { type: string; id?: string; locale?: string }
  /** Whether the store keeps drafts. Decides between saving as you go and saving on demand. */
  drafts: boolean
  /**
   * The type has `.warn()` validators, so a complete document is checked
   * once on load too, to find its warnings.
   */
  warnings?: boolean
  /** How long to wait after a change before saving. Defaults to 500 ms. */
  debounceMs?: number
  /** How long `saveAll` waits for an input to report a change it holds. Defaults to 3 seconds. */
  holdMs?: number
  /** Called after any successful write, so lists and counts can refresh. */
  onWrite?: () => void
  onCreated?: (id: string) => void
  /** Who this editor acts as, so its own writes do not count as someone else editing. */
  self?: string
  /** The clock, for tests. Defaults to `Date.now`. */
  now?: () => number
}

/** A save refused because someone else changed the same part of the document. */
export interface SessionConflict {
  /** The document as the server holds it now. */
  theirs: SessionDocument
  /** The document as this editor shows it: what was saved before, plus the changes that were refused. */
  mine: SessionDocument
  /** Where the two collide, one path per conflicting change, in the order they were made. */
  paths: Path[]
}

/** For each path of a conflict, whose version to keep. */
export type ConflictChoice = 'mine' | 'theirs'

const BLANK = { _rev: '', _createdAt: '', _updatedAt: '', _updatedBy: '' }

export class DocumentSession {
  private state: SessionState
  private readonly listeners = new Set<() => void>()
  private readonly api: StudioApi
  private readonly options: SessionOptions
  private id: string | undefined
  private rev: string | undefined
  /** Steps not yet sent, in order. */
  private pending: PatchStep[] = []
  /** Steps in the request now under way. */
  private sending: PatchStep[] = []
  private running: Promise<void> | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  /** Inputs holding a change they have not reported yet. */
  private readonly holds = new Set<unknown>()
  /** Who is waiting for the last hold to end. */
  private waiting: Array<() => void> = []
  /** What a new document is before any change. */
  private readonly blank: SessionDocument
  /** The published copy, when there is one, to tell a draft that matches it from a change. */
  private published: SessionDocument | undefined
  /** Who else changed the document, and when, while that counts as editing. */
  private readonly others = new Map<string, number>()
  private expiry: ReturnType<typeof setTimeout> | undefined
  /** Goes up with everything typed, so a read that took a while can tell whether it is out of date. */
  private edits = 0
  /** The latest read of the document. An older one that answers later is dropped. */
  private reads = 0
  /** Someone else's change came while something here was unsaved, and has not been taken yet. */
  private missed = false
  private created: ((id: string) => void) | undefined

  constructor(options: SessionOptions) {
    this.options = options
    this.api = options.api
    this.id = options.id
    this.created = options.onCreated
    const fresh = options.id === undefined
    this.blank = {
      ...BLANK,
      _id: options.create?.id ?? '',
      _type: options.create?.type ?? '',
      ...(options.create?.locale ? { _locale: options.create.locale } : {}),
    }
    this.state = {
      status: fresh ? 'ready' : 'loading',
      doc: fresh ? this.blank : null,
      isNew: fresh,
      hasDraft: false,
      hasPublished: false,
      save: 'saved',
      issues: [],
      warnings: [],
      epoch: 0,
      editors: [],
    }
  }

  getState = (): SessionState => this.state

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  get documentId(): string | undefined {
    return this.id
  }

  /** The revision of the copy last read or written. */
  get revision(): string | undefined {
    return this.rev
  }

  private update(patch: Partial<SessionState>): void {
    this.state = { ...this.state, ...patch }
    for (const listener of this.listeners) listener()
  }

  /** What to do with the id once a new document is created. Nothing, when its editor is no longer shown. */
  onCreated(created: ((id: string) => void) | undefined): void {
    this.created = created
  }

  /** The document as the server holds it, or `null` when there is none. */
  private async read(id: string) {
    const working = (await this.api['documents.get']({ id, perspective: 'draft' })).document
    if (!working) return null
    const { _status, _incomplete, ...doc } = working
    this.noteEditor(working)
    const hasDraft = this.options.drafts && _status === 'draft'
    // A draft may sit on top of a published copy. Only a second read can tell.
    const published = hasDraft
      ? (await this.api['documents.get']({ id, perspective: 'published' })).document
      : working
    let issues: ValidationIssue[] = []
    let warnings: ValidationIssue[] = []
    if (_incomplete || this.options.warnings) {
      // An empty dry-run patch returns what is left before publishing without writing.
      const checked = await this.api['documents.patch']({ id, patch: [], dryRun: true })
      issues = checked.issues
      warnings = checked.warnings ?? []
    }
    return {
      doc: doc as SessionDocument,
      hasDraft,
      published: published ? (stripStatus(published) as SessionDocument) : undefined,
      issues,
      warnings,
    }
  }

  /** Read the document from the server, dropping any unsent changes. Inputs start again from it. */
  async load(): Promise<void> {
    if (this.id === undefined) return
    clearTimeout(this.timer)
    this.pending = []
    const turn = ++this.reads
    try {
      const found = await this.read(this.id)
      if (turn === this.reads) this.take(found, true)
    } catch (error) {
      if (turn === this.reads) this.update({ status: 'error', error: toStudioError(error) })
    }
  }

  /** Show what was read. `restart` makes inputs that keep their own state start again. */
  private take(found: Awaited<ReturnType<DocumentSession['read']>>, restart: boolean): void {
    if (!found) {
      this.update({ status: 'missing', doc: null })
      return
    }
    const { doc, hasDraft, published, issues, warnings } = found
    this.rev = doc._rev
    this.published = published
    const { error: _dropped, ...rest } = this.state
    this.state = rest
    this.update({
      status: 'ready',
      doc,
      isNew: false,
      hasDraft,
      hasPublished: published !== undefined,
      save: this.idle,
      issues,
      warnings,
      epoch: this.state.epoch + (restart ? 1 : 0),
    })
  }

  /**
   * Read the document again while someone may be typing in it. Inputs are not
   * started again, and what is typed before the answer arrives is never
   * replaced: then only what the answer says about the published copy is
   * taken. The next save, which still names the revision the typing was based
   * on, merges the rest or reports a conflict.
   */
  private async reread(): Promise<void> {
    for (;;) {
      if (this.id === undefined) return
      const turn = ++this.reads
      const { edits } = this
      const found = await this.read(this.id)
      if (turn !== this.reads) return
      if (edits === this.edits && !this.dirty && !this.running) return this.take(found, false)
      if (this.dirty || this.running) {
        this.missed = true
        if (!found) return
        this.published = found.published
        this.update({ hasDraft: found.hasDraft, hasPublished: found.published !== undefined })
        return
      }
      // Typed and saved in the meantime, so this answer is older than what is shown: ask again.
    }
  }

  /**
   * An input has a change it will report in a moment, as the rich text editor
   * does between a keystroke and its batch. Until `release`, the document
   * counts as unsaved.
   */
  hold(key: unknown): void {
    if (this.holds.has(key)) return
    this.holds.add(key)
    this.edits++
    if (this.state.save === 'saved') this.update({ save: 'unsaved' })
  }

  /** The held change was reported through `change`, or there was none after all. */
  release(key: unknown): void {
    if (!this.holds.delete(key)) return
    if (this.holds.size === 0) for (const done of this.waiting.splice(0)) done()
    if (this.state.save === 'unsaved' && !this.dirty) this.update({ save: 'saved' })
    // Someone else's change waited for this.
    if (this.missed && !this.dirty) void this.refresh()
  }

  /** What the save state is once nothing is queued or under way. */
  private get idle(): 'saved' | 'unsaved' {
    return this.holds.size > 0 ? 'unsaved' : 'saved'
  }

  /** Apply steps to the local copy and queue them for the server. */
  change(steps: readonly PatchStep[]): void {
    const { doc } = this.state
    if (!doc || steps.length === 0) return
    let next: SessionDocument
    try {
      next = applyPatchSteps(doc, steps)
    } catch (error) {
      // A step that cannot apply, such as one naming an item that is gone. Nothing is queued.
      this.update({ error: toStudioError(error) })
      return
    }
    this.edits++
    this.pending = squashSteps([...this.pending, ...steps])
    // After a conflict, or while nobody is signed in, saving waits. The changes are kept.
    const blocked = this.state.error?.code === 'conflict' || this.signedOut
    this.update({ doc: next, save: blocked ? 'failed' : this.running ? 'saving' : 'unsaved' })
    if (this.options.drafts && !blocked) this.schedule()
  }

  private schedule(): void {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.flush(), this.options.debounceMs ?? 500)
  }

  /** The last save was refused because the sign-in ran out. */
  get signedOut(): boolean {
    return this.state.error?.code === 'unauthenticated'
  }

  /** The last save did not get through, such as while offline, so the same changes may go when sent again. */
  get canRetry(): boolean {
    return this.options.drafts && this.state.save === 'failed' && this.state.error?.code === 'internal'
  }

  /**
   * Someone signed in again after the sign-in ran out, or the connection is
   * back: send what was kept. On a store without drafts the changes wait for
   * Save as before.
   */
  async resume(): Promise<void> {
    if (this.canRetry) return this.flush()
    if (!this.signedOut) return
    // It ran out before the document could even be read.
    if (this.state.status === 'error') return this.load()
    const { error: _cleared, ...rest } = this.state
    this.state = rest
    this.update({ save: this.dirty ? 'unsaved' : this.idle })
    if (this.options.drafts) await this.flush()
  }

  /**
   * Drop what was kept while nobody was signed in and read the document again.
   * For when a different person signed in and does not want those changes.
   */
  async discardKept(): Promise<void> {
    while (this.running) await this.running
    this.pending = []
    await this.load()
  }

  /** Whether there is anything the server has not seen. */
  get dirty(): boolean {
    return this.pending.length > 0 || this.sending.length > 0 || this.holds.size > 0
  }

  /** Send everything now. Resolves when the server has it, or when a save has failed. */
  async flush(): Promise<void> {
    clearTimeout(this.timer)
    while (this.running) await this.running
    // A new document is created by its first save, even an empty one.
    if (this.pending.length === 0 && !this.state.isNew) return
    if (this.state.error?.code === 'conflict') return
    this.running = this.send().finally(() => {
      this.running = undefined
    })
    await this.running
    // Changes made while the request was under way.
    if (this.pending.length > 0 && this.state.save !== 'failed') await this.flush()
  }

  /**
   * Save everything the person has typed, also what an input still holds, as
   * the rich text editor does for a moment after a keystroke. For anything
   * that acts on the saved document, such as Publish. Answers whether the
   * server has it all; if not, the action must not go ahead.
   */
  async saveAll(): Promise<boolean> {
    await this.released()
    await this.flush()
    return this.state.save !== 'failed' && this.holds.size === 0
  }

  /** Resolves when no input holds a change, or after `holdMs`. */
  private released(): Promise<void> {
    // After a conflict nothing is sent, so there is nothing to wait for.
    if (this.holds.size === 0 || this.state.error?.code === 'conflict') return Promise.resolve()
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, this.options.holdMs ?? 3000)
      this.waiting.push(() => {
        clearTimeout(timer)
        resolve()
      })
    })
  }

  private async send(): Promise<void> {
    const steps = this.pending
    this.pending = []
    this.sending = steps
    this.update({ save: 'saving' })
    try {
      let saved: StoredDocument
      let issues: ValidationIssue[]
      let warnings: ValidationIssue[]
      let created = false
      let merged = false
      if (this.id === undefined) {
        // The first save of a new document creates it with everything typed so far.
        const local = applyPatchSteps(this.blank, steps)
        const { create } = this.options
        const result = await this.api['documents.create']({
          type: local._type,
          ...(create?.id ? { id: create.id } : {}),
          ...(create?.locale ? { locale: create.locale } : {}),
          document: userFields(local),
        })
        saved = result.document
        issues = result.issues
        warnings = result.warnings ?? []
        this.id = saved._id
        created = true
      } else {
        const result = await this.api['documents.patch']({
          id: this.id,
          ...(this.rev !== undefined ? { ifRev: this.rev } : {}),
          patch: steps,
        })
        saved = result.document
        issues = result.issues
        warnings = result.warnings ?? []
        merged = result.merged
      }
      this.sending = []
      // Someone else's change came along while more was typed here. What was typed is based on the copy
      // before it, so the next save still names that revision, and the server checks it against theirs.
      const behind = merged && (this.pending.length > 0 || this.holds.size > 0)
      if (!behind) this.rev = saved._rev
      this.missed = behind
      const { error: _cleared, ...rest } = this.state
      this.state = rest
      // A draft that has come back to what is published is not a change (typing a letter and
      // deleting it): the draft goes, so nothing says "unpublished changes" and nothing waits to publish.
      let hasDraft = this.options.drafts
      let base: SessionDocument = saved
      const published = this.published
      if (
        hasDraft &&
        published &&
        this.pending.length === 0 &&
        this.holds.size === 0 &&
        sameContent(saved, published)
      ) {
        try {
          // Only while that published copy is still there: without it this would remove the whole document.
          await this.api['documents.discardDraft']({
            id: saved._id,
            ifRev: saved._rev,
            ifPublishedRev: published._rev,
          })
          hasDraft = false
          base = published
          this.rev = published._rev
          issues = []
        } catch {
          // Someone else wrote, published or unpublished in between. The draft stays, and is a change after all.
          await this.readPublished(saved._id).catch(() => {})
        }
      }
      // Later changes are already in the local copy. They go on top of what the server returned.
      const doc = this.pending.length > 0 ? applyPatchSteps(base, this.pending) : base
      this.update({
        doc,
        isNew: false,
        hasDraft,
        hasPublished: this.options.drafts ? this.state.hasPublished : true,
        save: this.pending.length > 0 ? 'unsaved' : this.idle,
        issues,
        warnings,
      })
      if (created) this.created?.(saved._id)
      this.options.onWrite?.()
    } catch (error) {
      // Nothing was written. Keep the steps so the next save sends them again.
      this.pending = squashSteps([...steps, ...this.pending])
      this.sending = []
      this.update({ save: 'failed', error: toStudioError(error) })
    }
  }

  /**
   * The conflict that stopped saving, when the server sent the document as it
   * is now. Without it the only way on is `reload`.
   */
  get conflict(): SessionConflict | undefined {
    const { error, doc } = this.state
    if (error?.code !== 'conflict' || !doc) return undefined
    const current = error.details?.current
    if (!current || typeof current !== 'object') return undefined
    const { _status, _incomplete, ...theirs } = current as SessionDocument
    const raw = Array.isArray(error.details?.paths) ? (error.details.paths as Path[]) : []
    const paths: Path[] = []
    for (const path of raw) if (!paths.some((seen) => overlaps(seen, path))) paths.push(path)
    return { theirs: theirs as SessionDocument, mine: doc, paths }
  }

  /**
   * Settle a conflict. Where `choose` says "theirs" the refused changes on
   * that path are dropped. Everything else this editor changed is put on top
   * of their version, now expecting what they wrote, and saved. An item kept
   * or added here goes in beside the neighbour it had, or over their copy when
   * they have one. A change that no longer fits their version is dropped.
   */
  async resolveConflict(choose: (path: Path) => ConflictChoice): Promise<void> {
    while (this.running) await this.running
    const conflict = this.conflict
    if (!conflict) return
    clearTimeout(this.timer)
    const dropped = conflict.paths.filter((path) => choose(path) === 'theirs')
    let doc: SessionDocument = conflict.theirs
    const kept: PatchStep[] = []
    // Keeping "mine" inside an item they removed puts the item back, as this editor shows it.
    const restored: Path[] = []
    for (const path of conflict.paths) {
      if (dropped.some((other) => overlaps(other, path))) continue
      const back = restoreItem(doc, conflict.mine, path)
      if (!back) continue
      doc = applyPatchSteps(doc, [back.step])
      kept.push(back.step)
      restored.push(back.path)
    }
    const wanted = this.pending.filter(
      (step) =>
        !dropped.some((path) => overlaps(writtenPath(step), path)) &&
        // A restored item has these changes already.
        !restored.some((path) => within(writtenPath(step), path)),
    )
    for (const step of wanted) {
      const [rebased] = expectFrom(doc, [refitInsert(step, doc, conflict.mine)]) as [PatchStep]
      try {
        doc = applyPatchSteps(doc, [rebased])
        kept.push(rebased)
      } catch {
        // Their version has nothing for this change to apply to.
      }
    }
    this.pending = squashSteps(kept)
    this.rev = conflict.theirs._rev
    const { error: _settled, ...rest } = this.state
    this.state = rest
    this.update({
      doc,
      save: this.pending.length > 0 ? 'unsaved' : this.idle,
      epoch: this.state.epoch + 1,
    })
    if (this.options.drafts && this.pending.length > 0) await this.flush()
  }

  /** Look at the published copy again, which someone else may have replaced or taken down. */
  private async readPublished(id: string): Promise<void> {
    const found = (await this.api['documents.get']({ id, perspective: 'published' })).document
    this.published = found ? (stripStatus(found) as SessionDocument) : undefined
    if (this.state.hasPublished !== (found !== null)) this.update({ hasPublished: found !== null })
  }

  /**
   * After a publish, unpublish or discard made outside the queue: read the
   * document again. What was typed while that ran is saved first, on a store
   * with drafts.
   */
  async reload(): Promise<void> {
    if (this.state.error?.code === 'conflict' || this.state.status !== 'ready') {
      while (this.running) await this.running
      return this.load()
    }
    if (this.options.drafts && this.dirty) await this.saveAll()
    while (this.running) await this.running
    try {
      await this.reread()
    } catch {
      // What is shown stays. The next save or change reads again.
      this.missed = true
    }
  }

  /**
   * Content changed somewhere. Read the document again if it is a change this
   * editor has not seen and nothing here is unsaved. The editor's own saves
   * arrive here too, and are told apart by the revision. Someone else's
   * change is noted in `editors` even while this editor has unsaved changes.
   */
  async refresh(): Promise<void> {
    while (this.running) await this.running
    if (this.id === undefined || this.state.status !== 'ready') return
    this.missed = false
    try {
      const current = (await this.api['documents.get']({ id: this.id, perspective: 'draft' })).document
      if (current && current._rev === this.rev) {
        // An unpublish leaves a draft as it was, so only the published copy tells.
        if (this.state.hasDraft) await this.readPublished(this.id)
        return
      }
      // Who wrote it is worth knowing even when the change cannot be taken yet.
      if (current) this.noteEditor(current)
      if (this.dirty || this.running || this.state.save !== 'saved') {
        this.missed = true
        return
      }
      await this.reread()
    } catch {
      // The next save will report whatever is wrong.
    }
  }

  private get now(): number {
    return (this.options.now ?? Date.now)()
  }

  /**
   * Someone wrote this copy. When it was someone else, lately, they count as
   * editing until `PRESENCE_MS` after it. The server's clock says when; one
   * ahead of this one counts as now.
   */
  private noteEditor(document: StoredDocument): void {
    const by = document._updatedBy
    if (!by || by === this.options.self || isSystemActor(by)) return
    const now = this.now
    const parsed = Date.parse(document._updatedAt)
    if (Number.isNaN(parsed)) return
    const at = Math.min(parsed, now)
    if (now - at >= PRESENCE_MS || (this.others.get(by) ?? 0) >= at) return
    this.others.set(by, at)
    this.updateEditors()
  }

  /** Drop whoever has been quiet too long, and wake up again when the next one is. */
  private updateEditors(): void {
    clearTimeout(this.expiry)
    this.expiry = undefined
    const now = this.now
    for (const [id, at] of this.others) if (now - at >= PRESENCE_MS) this.others.delete(id)
    const editors = [...this.others].map(([id, at]) => ({ id, at })).sort((a, b) => b.at - a.at)
    const before = this.state.editors
    if (
      editors.length !== before.length ||
      editors.some((e, i) => e.id !== before[i]?.id || e.at !== before[i]?.at)
    )
      this.update({ editors })
    const oldest = editors.at(-1)
    if (oldest) this.expiry = setTimeout(() => this.updateEditors(), oldest.at + PRESENCE_MS - now + 50)
  }

  /**
   * The editor is no longer shown: save what is left, also what an input still
   * reports as it goes. On a store without drafts nothing is sent, since a
   * write there is live and waits for Save. Answers whether anything is left.
   */
  async settle(): Promise<boolean> {
    await this.released()
    // An input that goes away reports its last change just after it lets go.
    await new Promise((resolve) => setTimeout(resolve, 0))
    while (this.running) await this.running
    if (this.options.drafts && this.pending.length > 0) await this.flush()
    return !this.dirty
  }

  /** Forget every unsent change, for a document that was deleted or changes nobody wants. */
  abandon(): void {
    clearTimeout(this.timer)
    this.pending = []
    this.holds.clear()
  }

  /** The editor is going away and everything is saved. */
  dispose(): void {
    clearTimeout(this.expiry)
    clearTimeout(this.timer)
    if (this.options.drafts && this.pending.length > 0) void this.flush()
  }
}

const keyOf = (item: unknown): string | undefined => (item as { _key?: string } | null)?._key

/** Whether `path` is `item` or lies inside it. */
function within(path: Path, item: Path): boolean {
  return path.length >= item.length && pathKey(path.slice(0, item.length)) === pathKey(item)
}

/** What a step writes to: for an insert the new item, not the whole list it goes into. */
function writtenPath(step: PatchStep): Path {
  const key = 'insert' in step ? keyOf(step.insert.value) : undefined
  return 'insert' in step && key !== undefined ? [...step.insert.path, { _key: key }] : stepPath(step)
}

/** Where `item` of `mine` goes in the same list of `doc`: beside the nearest neighbour both have. */
function placeOf(
  doc: SessionDocument,
  mine: SessionDocument,
  list: Path,
  item: unknown,
): { after?: string; before?: string } | undefined {
  const siblings = getAtPath(mine, list)
  if (!Array.isArray(siblings)) return undefined
  const at = siblings.findIndex((sibling) => keyOf(sibling) === keyOf(item))
  if (at < 0) return undefined
  const there = (sibling: unknown) => {
    const key = keyOf(sibling)
    return key !== undefined && getAtPath(doc, [...list, { _key: key }]) !== undefined
  }
  const after = keyOf(siblings.slice(0, at).findLast(there))
  if (after !== undefined) return { after }
  const before = keyOf(siblings.slice(at + 1).find(there))
  return before !== undefined ? { before } : {}
}

/**
 * An insert as it fits `doc`. An item `doc` already has, such as one they
 * removed and put back, is written over. One whose neighbour is gone goes
 * beside the nearest one left. Any other step stays as it is.
 */
function refitInsert(step: PatchStep, doc: SessionDocument, mine: SessionDocument): PatchStep {
  if (!('insert' in step)) return step
  const { path, value, before, after } = step.insert
  if (keyOf(value) === undefined) return step
  const item = writtenPath(step)
  if (getAtPath(doc, item) !== undefined) return { set: { path: item, value } }
  const beside = before ?? after
  if (beside === undefined || getAtPath(doc, [...path, { _key: beside }]) !== undefined) return step
  const place = placeOf(doc, mine, path, value)
  return place ? { insert: { path, value, ...place } } : step
}

/**
 * The step that puts back the array item on `path` that `doc` no longer has,
 * as `mine` holds it and beside the same neighbour. `undefined` when nothing
 * on the path is missing, or `mine` does not have it either.
 */
function restoreItem(
  doc: SessionDocument,
  mine: SessionDocument,
  path: Path,
): { path: Path; step: PatchStep } | undefined {
  for (let length = 1; length <= path.length; length++) {
    const item = path.slice(0, length)
    if (typeof item[length - 1] !== 'object' || getAtPath(doc, item) !== undefined) continue
    const value = getAtPath(mine, item)
    if (value === undefined) return undefined
    const list = item.slice(0, -1)
    const place = placeOf(doc, mine, list, value) ?? {}
    return { path: item, step: { insert: { path: list, value: structuredClone(value), ...place } } }
  }
  return undefined
}

function stripStatus(document: StoredDocument): StoredDocument {
  const { _status, _incomplete, ...rest } = document as StoredDocument & {
    _status?: unknown
    _incomplete?: unknown
  }
  return rest as StoredDocument
}

/**
 * Whether two copies hold the same content, whatever their revisions and key
 * order. A field left empty (an empty string or null) is the same as one
 * never filled, since typing into a field and deleting it leaves it empty.
 */
export function sameContent(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  return canonical(userFields(a)) === canonical(userFields(b))
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value !== null && typeof value === 'object')
    return `{${Object.keys(value)
      .filter((key) => {
        const field = (value as Record<string, unknown>)[key]
        return field !== undefined && field !== null && field !== ''
      })
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`)
      .join(',')}}`
  return JSON.stringify(value)
}
