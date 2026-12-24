/**
 * `@vandracms/store-fs` (spec section 06): documents as JSON files on disk, one
 * per document, with drafts kept as local working copies in a folder git
 * ignores.
 *
 * The store holds no documents in memory. It keeps only where each id lives,
 * which it learns by listing the folders, and reads a file when a document is
 * asked for. Queries are answered by core's engine over the index it builds
 * from `list`.
 */
import { randomBytes } from 'node:crypto'
import { type FSWatcher, watch as watchFolder } from 'node:fs'
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  type DocumentStore,
  type HistoryEntry,
  isValidId,
  type Mutation,
  type MutationResult,
  type Perspective,
  type ReadOptions,
  STORE_API_VERSION,
  type StoreCapabilities,
  type StoredDocument,
  type Unsubscribe,
  VandraError,
  type WriteOptions,
  type WriteResult,
} from '@vandracms/core'
import { EXTERNAL_OPERATION, HistoryLog, type HistoryOptions, type LogLine } from './history.js'
import {
  clearJournal,
  type JournalPut,
  type JournalRemoval,
  replayJournal,
  tempName,
  writeJournal,
} from './journal.js'
import {
  type FsProblem,
  fileOf,
  hasStampsInFile,
  idOfFileName,
  isTypeFolder,
  type Locations,
  locate,
  parseDocument,
  type Roots,
  readBytes,
  readDocument,
  refuse,
  revOf,
  revOfDocument,
  scan,
  serialize,
} from './layout.js'
import { acquireLock } from './lock.js'
import { type Stamp, Stamps } from './stamps.js'

export { EXTERNAL_OPERATION, type HistoryOptions } from './history.js'
export { FILE_ACTOR, type FsProblem } from './layout.js'

/** Who and what history names for a copy `upgrade()` rewrote. */
const UPGRADE_ACTOR = 'system:upgrade'
const UPGRADE_OPERATION = 'store.upgrade'

/** What `upgrade()` changed, or would change on a dry run. */
export interface FsUpgradeReport {
  /** The files rewritten, as absolute paths: published copies, then drafts. */
  files: string[]
  dryRun: boolean
}

export interface FsStoreOptions {
  /** The folder of published documents, for example `./content`. Relative to the working directory. */
  dir: string
  /**
   * Where draft copies are kept. By default `drafts` inside the state folder,
   * which git ignores, so drafts are local working copies. Give a folder inside
   * the repository to share drafts through git, or `false` for no draft step:
   * every write then goes straight to the content folder.
   */
  drafts?: false | { dir?: string }
  /**
   * The folder for local state: drafts, the revision log and the lock file.
   * Defaults to `.vandra` beside the content folder.
   */
  stateDir?: string
  /**
   * The local revision log in `history` inside the state folder. It is what
   * history, restore and Markdown merges against an older revision read.
   * Give `keep` and `days` to change how much is kept, or `false` to keep none.
   */
  history?: false | HistoryOptions
  /**
   * Watch the folders for changes made outside the store, such as a hand edit
   * or a `git pull`. Default true. Turn it off for one-shot work like a build.
   */
  watch?: boolean
  /** How long a write waits for another process to release the lock. Default 10,000 ms. */
  lockTimeoutMs?: number
}

export interface FsStore extends DocumentStore {
  /** The absolute folder of published documents. */
  readonly contentDir: string
  /** The absolute folder of drafts, or undefined when drafts are off. */
  readonly draftsDir: string | undefined
  /** How many copies of each kind are on disk. The draft count is what is waiting to be published. */
  count(): Promise<{ published: number; drafts: number }>
  /**
   * Everything wrong with the folders, without throwing: ids used twice, files
   * that are not valid JSON, and files that disagree with their own path.
   * Reads every file. An empty list means the folders are sound.
   */
  check(): Promise<FsProblem[]>
  /**
   * Move `_updatedAt` and `_updatedBy` out of files written before they were
   * kept beside them, into the store's own record. Drafts based on a published
   * copy that changes are pointed at its new revision. Files written since are
   * left alone, so running it twice changes nothing the second time.
   */
  upgrade(options?: { dryRun?: boolean }): Promise<FsUpgradeReport>
}

/** How long file events are gathered before they are reported together. */
const WATCH_DEBOUNCE_MS = 25
/** How many files are read at once by `list`. */
const READ_BATCH = 64

interface Copy {
  type: string
  bytes: Buffer
  rev: string
}

type Held = Partial<Record<Perspective, Copy>>

function sameCopy(a: Copy | undefined, b: Copy | undefined): boolean {
  return a === b || (a !== undefined && b !== undefined && a.type === b.type && a.rev === b.rev)
}

export function fsStore(options: FsStoreOptions): FsStore {
  // The `turbopackIgnore` comments tell Next.js's Turbopack that these paths are
  // only known at run time. Without them it traces the whole project into the
  // server bundle and warns. Keep them through edits; tsc keeps comments.
  const contentDir = path.resolve(/*turbopackIgnore: true*/ options.dir)
  const stateDir = path.resolve(
    /*turbopackIgnore: true*/ options.stateDir ?? path.join(path.dirname(contentDir), '.vandra'),
  )
  const draftsDir =
    options.drafts === false
      ? undefined
      : path.resolve(/*turbopackIgnore: true*/ options.drafts?.dir ?? path.join(stateDir, 'drafts'))
  const roots: Roots = { published: contentDir, ...(draftsDir ? { draft: draftsDir } : {}) }
  const lockFile = path.join(stateDir, 'store.lock')
  const journalFile = path.join(stateDir, 'store.journal')
  const log =
    options.history === false ? undefined : new HistoryLog(path.join(stateDir, 'history'), options.history)
  const watching = options.watch !== false
  const stamps = new Stamps(stateDir)

  const capabilities: StoreCapabilities = Object.freeze({
    query: false,
    transactions: true,
    drafts: draftsDir !== undefined,
    history: log !== undefined,
    search: false,
    watch: watching,
    version: watching,
    concurrentWriters: false,
  })

  const rootOf = (perspective: Perspective | undefined): { root: string; perspective: Perspective } => {
    const wanted = perspective ?? 'published'
    const root = roots[wanted]
    if (!root) throw new VandraError('unsupported', 'This store is set up without drafts (`drafts: false`).')
    return { root, perspective: wanted }
  }

  // -------------------------------------------------------------------------
  // Where documents are
  // -------------------------------------------------------------------------

  let queue: Promise<unknown> = Promise.resolve()

  /** Writes and listings of the folders take turns, so a listing never sees half of a write. */
  function serial<T>(work: () => Promise<T>): Promise<T> {
    const run = queue.then(work)
    queue = run.catch(() => undefined)
    return run
  }

  let locations: Locations | undefined
  let problems: FsProblem[] = []
  /** Set when the folders may have changed since `locations` was read. */
  let dirty = true
  let scanning: Promise<void> | undefined
  let closed = false
  /** True when the folders are not watched, so nothing learnt from them can be trusted for long. */
  let alwaysDirty = !watching

  async function rescan(): Promise<void> {
    dirty = false
    const result = await scan(roots)
    locations = result.locations
    problems = result.problems
  }

  /** The locations, read again when something may have changed. Refuses folders with colliding ids. */
  async function located(force = false): Promise<Locations> {
    if (watching) startWatching()
    if (force || dirty || !locations) {
      // A write another process was cut short in is finished before the folders are believed.
      if (!scanning && (await stat(journalFile).catch(() => undefined)))
        await exclusive(async () => undefined)
      scanning ??= serial(rescan).finally(() => {
        scanning = undefined
      })
      await scanning
    }
    if (problems.length > 0) refuse(problems)
    return locations!
  }

  // -------------------------------------------------------------------------
  // Change notifications
  // -------------------------------------------------------------------------

  const listeners = new Set<(ids: string[]) => void>()
  /** The last state of each file the listeners were told about: its revision, or null once removed. */
  const seen = new Map<string, string | null>()
  const boot = randomBytes(4).toString('hex')
  let version = 0
  let watchers: FSWatcher[] | undefined
  let pendingFiles = new Map<string, { perspective: Perspective; type: string; id: string }>()
  let pendingFolders = false
  let flushTimer: ReturnType<typeof setTimeout> | undefined
  let flushing: Promise<void> = Promise.resolve()

  function notify(ids: Iterable<string>): void {
    const changed = [...new Set(ids)]
    if (changed.length === 0) return
    version++
    for (const listener of [...listeners]) listener(changed)
  }

  function onEvent(perspective: Perspective, filename: string | null): void {
    if (closed) return
    const parts = filename ? filename.split(path.sep) : []
    // A hidden folder inside the content folder is not content. Drafts may live in one.
    if (parts[0]?.startsWith('.')) return
    if (parts.length === 2 && isTypeFolder(parts[0]!)) {
      const id = idOfFileName(parts[1]!)
      // Temporary files, and files that are not documents.
      if (id === null) return
      if (id !== false) {
        const file = fileOf(roots[perspective]!, parts[0]!, id)
        pendingFiles.set(file, { perspective, type: parts[0]!, id })
      } else pendingFolders = true
    } else pendingFolders = true
    flushTimer ??= setTimeout(() => {
      flushTimer = undefined
      flushing = flushing.then(flush).catch(() => undefined)
    }, WATCH_DEBOUNCE_MS)
  }

  /** Work out what the gathered file events really changed, and report it. */
  async function flush(): Promise<void> {
    if (closed) return
    const files = pendingFiles
    const folders = pendingFolders
    pendingFiles = new Map()
    pendingFolders = false
    const changed = new Set<string>()
    await Promise.all(
      [...files].map(async ([file, { id }]) => {
        const bytes = await readBytes(file).catch(() => null)
        const rev = bytes ? revOf(bytes) : null
        // The store's own writes, and repeated events for one change, are already known.
        if (seen.has(file) ? seen.get(file) === rev : false) return
        seen.set(file, rev)
        changed.add(id)
      }),
    )
    if (changed.size > 0) dirty = true
    if (folders) {
      // A folder appeared, moved or went away, as a branch switch does. Compare what is there now.
      const before = locations
      await serial(rescan).catch(() => {
        dirty = true
      })
      const after = locations
      if (before && after && before !== after) {
        for (const [id, held] of after) {
          const old = before.get(id)
          if (old?.published !== held.published || old?.draft !== held.draft) changed.add(id)
        }
        for (const id of before.keys()) if (!after.has(id)) changed.add(id)
      }
    }
    notify(changed)
  }

  function startWatching(): void {
    if (watchers || closed) return
    watchers = []
    for (const perspective of ['published', 'draft'] as const) {
      const root = roots[perspective]
      if (!root) continue
      // Watching starts before the first listing, so nothing can slip between the two.
      void mkdir(root, { recursive: true })
        .then(() => {
          if (closed) return
          const watcher = watchFolder(root, { recursive: true, persistent: false }, (_event, filename) =>
            onEvent(perspective, typeof filename === 'string' ? filename : null),
          )
          // Not relied on alone: asked for again here, so a build or a script that is done can exit
          // on every platform, whichever way Node watches a folder tree there.
          watcher.unref()
          watcher.on('error', () => {
            // Without events the listing can no longer be trusted, so it is read every time.
            dirty = true
            alwaysDirty = true
          })
          watchers?.push(watcher)
        })
        .catch(() => {
          alwaysDirty = true
        })
    }
  }
  // -------------------------------------------------------------------------
  // Reads
  // -------------------------------------------------------------------------

  async function get(ids: string[], opts?: ReadOptions): Promise<Array<StoredDocument | null>> {
    const { root, perspective } = rootOf(opts?.perspective)
    const where = await located()
    await stamps.refresh()
    const stamped = stamps.lookup(perspective)
    return Promise.all(
      ids.map(async (id) => {
        const type = where.get(id)?.[perspective]
        const doc = type === undefined ? null : await readDocument(root, type, id, stamped)
        if (doc || !alwaysDirty) return doc
        // Without a watcher the listing may be out of date, so look on disk before saying no.
        const found = (await locate(roots, id))[perspective] ?? []
        if (found.length > 1) await located(true)
        return found[0] === undefined ? null : readDocument(root, found[0], id, stamped)
      }),
    )
  }

  async function* list(type: string | null, opts?: ReadOptions): AsyncIterable<StoredDocument> {
    const { root, perspective } = rootOf(opts?.perspective)
    const where = await located(alwaysDirty)
    // Take the list up front so that writes during iteration do not disturb it.
    const wanted: Array<[id: string, type: string]> = []
    for (const [id, held] of where) {
      const at = held[perspective]
      if (at !== undefined && (type === null || at === type)) wanted.push([id, at])
    }
    wanted.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    await stamps.refresh()
    const stamped = stamps.lookup(perspective)
    for (let start = 0; start < wanted.length; start += READ_BATCH) {
      const docs = await Promise.all(
        wanted.slice(start, start + READ_BATCH).map(([id, at]) => readDocument(root, at, id, stamped)),
      )
      for (const doc of docs) if (doc) yield doc
    }
  }

  // -------------------------------------------------------------------------
  // Writes
  // -------------------------------------------------------------------------

  /** One write at a time in this process, and one process at a time through the lock file. */
  function exclusive<T>(work: () => Promise<T>): Promise<T> {
    return serial(async () => {
      const release = await acquireLock(lockFile, options.lockTimeoutMs ?? 10_000)
      try {
        if (await replayJournal(journalFile, roots)) dirty = true
        return await work()
      } finally {
        await release()
      }
    })
  }

  /** Whether the logs of documents long gone have been cleared out by this process. */
  let swept = false
  /** The same for the stamps. */
  let stampsSwept = false

  /** What is on disk for one id right now. Read under the lock, never from memory. */
  async function current(id: string): Promise<Held> {
    const found = await locate(roots, id)
    const collisions: FsProblem[] = []
    const held: Held = {}
    for (const perspective of ['published', 'draft'] as const) {
      const types = found[perspective] ?? []
      const root = roots[perspective]
      if (!root || types.length === 0) continue
      if (types.length > 1) {
        const files = types.map((type) => fileOf(root, type, id))
        collisions.push({
          kind: 'id_collision',
          id,
          message: `Two files share the id "${id}": ${files.join(' and ')}. Rename one of them.`,
          files,
        })
        continue
      }
      const bytes = await readBytes(fileOf(root, types[0]!, id))
      if (bytes) held[perspective] = { type: types[0]!, bytes, rev: revOf(bytes) }
    }
    if (collisions.length > 0) refuse(collisions)
    return held
  }

  function checkMutation(mutation: Mutation): void {
    rootOf(mutation.perspective)
    if (mutation.op === 'delete') return
    const { _id: id, _type: type } = mutation.doc
    if (!isValidId(id))
      throw new VandraError(
        'validation',
        `${JSON.stringify(id)} is not a valid id, so it cannot name a file.`,
      )
    if (typeof type !== 'string' || !isTypeFolder(type))
      throw new VandraError(
        'validation',
        `${JSON.stringify(type)} is not a valid type name, so it cannot name a folder.`,
      )
  }

  async function write(mutations: Mutation[], opts: WriteOptions = {}): Promise<WriteResult> {
    // Refuse what can never be written before anything is touched.
    for (const mutation of mutations) checkMutation(mutation)
    if (mutations.length === 0) return { ok: true, results: [] }
    if (watching) startWatching()

    return exclusive(async () => {
      const ids = [...new Set(mutations.map((m) => (m.op === 'delete' ? m.id : m.doc._id)))]
      const before = new Map<string, Held>()
      for (const [index, held] of (await Promise.all(ids.map(current))).entries())
        before.set(ids[index]!, held)
      const after = new Map<string, Held>([...before].map(([id, held]) => [id, { ...held }]))

      await stamps.refresh()
      // Work the whole write out in memory first. Nothing is on disk until every mutation has passed.
      const results: MutationResult[] = []
      const stamping = new Map<string, { perspective: Perspective; id: string; stamp: Stamp | null }>()
      const lines: LogLine[] = []
      const time = new Date().toISOString()
      for (const mutation of mutations) {
        const perspective = mutation.perspective
        const id = mutation.op === 'delete' ? mutation.id : mutation.doc._id
        const held = after.get(id)!
        const copy = held[perspective]
        const fail = (code: 'already_exists' | 'not_found' | 'conflict', message: string): WriteResult => {
          results.push({
            ok: false,
            id,
            perspective,
            code,
            message,
            ...(copy && code === 'conflict' ? { currentRev: copy.rev } : {}),
          })
          return { ok: false, results }
        }
        if (mutation.op === 'create') {
          if (copy) return fail('already_exists', `A ${perspective} copy of "${id}" already exists.`)
        } else {
          if (!copy) return fail('not_found', `There is no ${perspective} copy of "${id}".`)
          if (mutation.ifRev !== undefined && mutation.ifRev !== copy.rev)
            return fail(
              'conflict',
              `"${id}" has changed: expected revision ${mutation.ifRev}, found ${copy.rev}.`,
            )
        }
        const line = {
          id,
          perspective,
          actor: opts.actor ?? (mutation.op === 'delete' ? 'system' : mutation.doc._updatedBy),
          time,
          operation: opts.operation ?? `store.${mutation.op}`,
          ...(opts.patches?.[id] ? { patch: opts.patches[id] } : {}),
        }
        if (mutation.op === 'delete') {
          delete held[perspective]
          results.push({ ok: true, id, perspective })
          // A delete is recorded under the revision it removed, with no content.
          lines.push({ ...line, rev: copy!.rev })
          stamping.set(`${perspective}:${id}`, { perspective, id, stamp: null })
          continue
        }
        const other = held[perspective === 'draft' ? 'published' : 'draft']
        if (other && other.type !== mutation.doc._type) {
          const taken = `"${id}" is already the id of a document of type "${other.type}".`
          return mutation.op === 'create'
            ? fail('already_exists', `${taken} Ids are unique across all types.`)
            : fail('conflict', `${taken} Both copies of a document must be of one type.`)
        }
        const bytes = serialize(mutation.doc)
        const next: Copy = { type: mutation.doc._type, bytes, rev: revOfDocument(mutation.doc) }
        held[perspective] = next
        const { _updatedAt: at, _updatedBy: by } = mutation.doc
        stamping.set(`${perspective}:${id}`, {
          perspective,
          id,
          stamp: typeof at === 'string' && typeof by === 'string' ? { rev: next.rev, at, by } : null,
        })
        results.push({ ok: true, id, perspective, rev: next.rev })
        lines.push({ ...line, rev: next.rev, doc: { ...mutation.doc, _rev: next.rev } })
      }

      // A copy about to be replaced or removed that the log has no record of was written outside
      // the store: by hand, by git, or before the log existed. It is recorded first, so the log
      // always holds what a write replaced.
      const found: LogLine[] = []
      const logging = log !== undefined && opts.history !== false
      if (logging) {
        for (const [id, held] of before) {
          for (const perspective of ['published', 'draft'] as const) {
            const root = roots[perspective]
            const was = held[perspective]
            if (!root || !was || sameCopy(was, after.get(id)![perspective])) continue
            try {
              if (await log.has(id, was.rev)) continue
              const doc = await parseDocument(
                was.bytes,
                fileOf(root, was.type, id),
                was.type,
                id,
                stamps.lookup(perspective),
              )
              found.push({
                id,
                perspective,
                rev: was.rev,
                actor: doc._updatedBy,
                time: Number.isNaN(Date.parse(doc._updatedAt)) ? time : doc._updatedAt,
                operation: EXTERNAL_OPERATION,
                doc,
              })
            } catch {
              // A file that cannot be read as a document has no content to keep.
            }
          }
        }
      }

      // Then put it on disk: every new file under a temporary name, then the renames, then the removals.
      const puts: Array<{ file: string; temp: string; bytes: Buffer; entry: JournalPut }> = []
      const removals: string[] = []
      const removed: JournalRemoval[] = []
      const changed = new Set<string>()
      // A write that leaves the file as it was can still change who last saved it.
      const stampChanges = [...stamping.values()].filter(({ perspective, id, stamp }) => {
        const was = before.get(id)![perspective]
        const old = was ? stamps.lookup(perspective)(id, was.rev) : undefined
        const same = stamp
          ? old !== undefined && old.rev === stamp.rev && old.at === stamp.at && old.by === stamp.by
          : old === undefined
        if (!same) changed.add(id)
        return !same
      })
      for (const [id, held] of after) {
        for (const perspective of ['published', 'draft'] as const) {
          const root = roots[perspective]
          const was = before.get(id)![perspective]
          const now = held[perspective]
          if (!root || sameCopy(was, now)) continue
          changed.add(id)
          if (now) {
            const file = fileOf(root, now.type, id)
            const name = tempName(id, randomBytes(4).toString('hex'))
            const temp = path.join(path.dirname(file), name)
            puts.push({
              file,
              temp,
              bytes: now.bytes,
              entry: { perspective, type: now.type, id, temp: name },
            })
          }
          if (was && was.type !== now?.type) {
            removals.push(fileOf(root, was.type, id))
            removed.push({ perspective, type: was.type, id })
          }
        }
      }
      const renamed: string[] = []
      // One rename or one removal happens whole. Anything more is noted first, so that a process
      // killed part way leaves a write the next one can finish.
      const journaled = puts.length + removals.length > 1
      try {
        await Promise.all(
          puts.map(async (put) => {
            await mkdir(path.dirname(put.file), { recursive: true })
            await writeFile(put.temp, put.bytes)
          }),
        )
        if (journaled)
          await writeJournal(journalFile, { puts: puts.map((put) => put.entry), removals: removed })
        for (const put of puts) {
          await rename(put.temp, put.file)
          renamed.push(put.file)
        }
        for (const file of removals) await rm(file, { force: true })
        if (journaled) await clearJournal(journalFile)
      } catch (error) {
        // Put back what was there, so a failed write leaves the folders as it found them.
        await Promise.all(puts.map((put) => rm(put.temp, { force: true }).catch(() => undefined)))
        for (const [id, held] of before) {
          for (const perspective of ['published', 'draft'] as const) {
            const root = roots[perspective]
            if (!root) continue
            const was = held[perspective]
            const now = after.get(id)![perspective]
            if (sameCopy(was, now)) continue
            if (now && renamed.includes(fileOf(root, now.type, id)) && now.type !== was?.type)
              await rm(fileOf(root, now.type, id), { force: true }).catch(() => undefined)
            if (was) await writeFile(fileOf(root, was.type, id), was.bytes).catch(() => undefined)
          }
        }
        if (journaled) await clearJournal(journalFile).catch(() => undefined)
        dirty = true
        throw new VandraError('internal', `The write could not be saved: ${(error as Error).message}`, {
          details: { cause: String(error) },
        })
      }

      // Remember the new state, so the file events this write causes are not reported a second time.
      for (const put of puts) seen.set(put.file, revOf(put.bytes))
      for (const file of removals) seen.set(file, null)
      if (locations) {
        for (const [id, held] of after) {
          const entry: Partial<Record<Perspective, string>> = {}
          if (held.published) entry.published = held.published.type
          if (held.draft) entry.draft = held.draft.type
          if (entry.published === undefined && entry.draft === undefined) locations.delete(id)
          else locations.set(id, entry)
        }
      }
      // The stamps and the log are written once the files are in place. Neither must fail a write
      // that has landed: a lost stamp is derived from the file again.
      await stamps.update(stampChanges).catch(() => undefined)
      if (!stampsSwept && locations) {
        stampsSwept = true
        const where = locations
        await stamps
          .sweep((perspective, id) => where.get(id)?.[perspective] !== undefined)
          .catch(() => undefined)
      }
      if (log) {
        if (logging) await log.append([...found, ...lines]).catch(() => undefined)
        if (!swept && locations) {
          swept = true
          const where = locations
          await log.sweep((id) => where.has(id)).catch(() => undefined)
        }
      }
      notify(changed)
      return { ok: true, results }
    })
  }

  // -------------------------------------------------------------------------
  // The store
  // -------------------------------------------------------------------------

  return {
    name: 'fs',
    apiVersion: STORE_API_VERSION,
    capabilities,
    contentDir,
    draftsDir,
    get,
    list,
    write,

    ...(log
      ? {
          async *history(id: string): AsyncIterable<HistoryEntry> {
            yield* await log.read(id)
          },
        }
      : {}),

    ...(capabilities.watch
      ? {
          watch(onChange: (ids: string[]) => void): Unsubscribe {
            listeners.add(onChange)
            startWatching()
            return () => {
              listeners.delete(onChange)
            }
          },
        }
      : {}),

    ...(capabilities.version
      ? {
          async version() {
            startWatching()
            await flushing
            return `${boot}.${version}`
          },
        }
      : {}),

    async close() {
      closed = true
      listeners.clear()
      if (flushTimer) clearTimeout(flushTimer)
      for (const watcher of watchers ?? []) watcher.close()
      watchers = []
      await queue
    },

    upgrade(upgradeOptions: { dryRun?: boolean } = {}): Promise<FsUpgradeReport> {
      const dryRun = upgradeOptions.dryRun ?? false
      // A dry run only reads, so it takes no lock and works in a folder that cannot be written to.
      return (dryRun ? serial : exclusive)(async () => {
        const { locations: where, problems: found } = await scan(roots)
        if (found.length > 0) refuse(found)
        await stamps.refresh()
        type Change = {
          perspective: Perspective
          id: string
          file: string
          bytes: Buffer
          stamp: Stamp
          doc: StoredDocument
        }
        const changes: Change[] = []
        /** The new revision of each published copy that is rewritten, by its old one. */
        const moved = new Map<string, { from: string; to: string }>()
        for (const perspective of ['published', 'draft'] as const) {
          const root = roots[perspective]
          if (!root) continue
          for (const [id, held] of [...where].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
            const type = held[perspective]
            if (type === undefined) continue
            const file = fileOf(root, type, id)
            const bytes = await readBytes(file)
            if (!bytes) continue
            let value: Record<string, unknown>
            try {
              value = JSON.parse(bytes.toString('utf8')) as Record<string, unknown>
            } catch {
              continue
            }
            if (typeof value !== 'object' || value === null || Array.isArray(value)) continue
            const base = perspective === 'draft' ? moved.get(id) : undefined
            const rebase = base !== undefined && value._baseRev === base.from
            if (!hasStampsInFile(value) && !rebase) continue
            const doc = await parseDocument(bytes, file, type, id, stamps.lookup(perspective))
            if (rebase) doc._baseRev = base.to
            const rev = revOfDocument(doc)
            if (perspective === 'published') moved.set(id, { from: doc._rev, to: rev })
            changes.push({
              perspective,
              id,
              file,
              bytes: serialize(doc),
              stamp: { rev, at: doc._updatedAt, by: doc._updatedBy },
              doc: { ...doc, _rev: rev },
            })
          }
        }
        if (!dryRun && changes.length > 0) {
          // Drafts first: one cut short after them leaves drafts pointing at revisions the next run makes.
          for (const change of [...changes].reverse()) {
            const temp = path.join(
              path.dirname(change.file),
              tempName(change.id, randomBytes(4).toString('hex')),
            )
            await writeFile(temp, change.bytes)
            await rename(temp, change.file)
            seen.set(change.file, revOf(change.bytes))
          }
          await stamps.update(changes.map(({ perspective, id, stamp }) => ({ perspective, id, stamp })))
          // The new revisions go in the log, so the next write does not take them for edits made outside the store.
          if (log) {
            const time = new Date().toISOString()
            await log
              .append(
                changes.map(({ perspective, id, stamp, doc }) => ({
                  id,
                  perspective,
                  rev: stamp.rev,
                  actor: UPGRADE_ACTOR,
                  time,
                  operation: UPGRADE_OPERATION,
                  doc,
                })),
              )
              .catch(() => undefined)
          }
          dirty = true
          notify(changes.map((change) => change.id))
        }
        return { files: changes.map((change) => change.file), dryRun }
      })
    },

    async count() {
      const where = await located(alwaysDirty)
      let published = 0
      let drafts = 0
      for (const held of where.values()) {
        if (held.published !== undefined) published++
        if (held.draft !== undefined) drafts++
      }
      return { published, drafts }
    },

    async check() {
      const result = await scan(roots)
      const found = [...result.problems]
      const files: Array<[file: string, type: string, id: string]> = []
      for (const [id, held] of result.locations)
        for (const perspective of ['published', 'draft'] as const)
          if (held[perspective] !== undefined)
            files.push([fileOf(roots[perspective]!, held[perspective], id), held[perspective], id])
      files.sort((a, b) => (a[0] < b[0] ? -1 : 1))
      for (let start = 0; start < files.length; start += READ_BATCH)
        await Promise.all(
          files.slice(start, start + READ_BATCH).map(async ([file, type, id]) => {
            const bytes = await readBytes(file)
            if (!bytes) return
            try {
              await parseDocument(bytes, file, type, id)
            } catch (error) {
              const details = (error as VandraError).details
              found.push({
                kind: details?.problem === 'invalid_json' ? 'invalid_json' : 'invalid_document',
                message: (error as Error).message,
                files: [file],
                id,
              })
            }
          }),
        )
      return found.sort((a, b) => (a.files[0]! < b.files[0]! ? -1 : a.files[0]! > b.files[0]! ? 1 : 0))
    },
  }
}
