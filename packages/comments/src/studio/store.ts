/**
 * The comments of the open document, read once and shared by the view, the
 * header badge and every field's marker, so a form of forty fields asks
 * once. It is read again when the Studio's `version` changes, which it does
 * when the Studio writes and when the change feed says the document's
 * comments changed (spec section 09, "Live preview").
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { type CommentsApi, type CommentThread, listThreads, type Person, problemOf } from './api.js'

export interface ThreadsState {
  /** Undefined until the first read answers. */
  threads?: readonly CommentThread[]
  error?: string
}

class DocumentComments {
  private state: ThreadsState = {}
  private readonly listeners = new Set<() => void>()
  private readFor: number | undefined
  private reading = 0

  constructor(
    private readonly api: CommentsApi,
    private readonly id: string,
  ) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  snapshot = () => this.state

  private set(state: ThreadsState) {
    this.state = state
    for (const listener of [...this.listeners]) listener()
  }

  /** Read again, once for each `version` however many components ask. */
  ensure(version: number) {
    if (this.readFor === version) return
    this.readFor = version
    void this.read()
  }

  async read() {
    const reading = ++this.reading
    try {
      const threads = await listThreads(this.api, this.id)
      if (reading === this.reading) this.set({ threads })
    } catch (error) {
      if (reading === this.reading) this.set({ ...this.state, error: problemOf(error) })
    }
  }

  /** Put a thread an operation returned in place at once, before the next read. */
  put(thread: CommentThread) {
    const threads = [...(this.state.threads ?? [])]
    const at = threads.findIndex((one) => one.id === thread.id)
    if (at >= 0) threads[at] = thread
    else threads.push(thread)
    this.set({ threads })
    // Anything else that changed meanwhile comes with a read.
    void this.read()
  }
}

const cache = new WeakMap<CommentsApi, Map<string, DocumentComments>>()

function documentComments(api: CommentsApi, id: string): DocumentComments {
  let byId = cache.get(api)
  if (!byId) {
    byId = new Map()
    cache.set(api, byId)
  }
  let found = byId.get(id)
  if (!found) {
    found = new DocumentComments(api, id)
    byId.set(id, found)
  }
  return found
}

/** The document's threads, read again whenever `version` changes. */
export function useThreads(api: CommentsApi, documentId: string, version: number) {
  const entry = useMemo(() => documentComments(api, documentId), [api, documentId])
  useEffect(() => entry.ensure(version), [entry, version])
  const state = useSyncExternalStore(entry.subscribe, entry.snapshot, entry.snapshot)
  return { ...state, put: (thread: CommentThread) => entry.put(thread) }
}

// --- Opening a thread from a field's marker ------------------------------------

const wanted = new Map<string, string>()

/** Ask the Comments view, when it next opens on this document, to start at this field's threads. */
export function requestField(documentId: string, key: string): void {
  wanted.set(documentId, key)
}

/** The field the view was asked to start at, once. */
export function takeField(documentId: string): string | undefined {
  const key = wanted.get(documentId)
  wanted.delete(documentId)
  return key
}

// --- Who is signed in, and who can be mentioned --------------------------------

const selves = new WeakMap<CommentsApi, Promise<string | undefined>>()

/** The signed-in actor's id, asked once. */
export function useSelf(api: CommentsApi): string | undefined {
  const [self, setSelf] = useState<string>()
  useEffect(() => {
    let live = true
    let asked = selves.get(api)
    if (!asked) {
      asked = api.call('system.info', {}).then(
        (info) => (info as { actor?: { id?: string } }).actor?.id,
        () => undefined,
      )
      selves.set(api, asked)
    }
    void asked.then((id) => live && setSelf(id))
    return () => {
      live = false
    }
  }, [api])
  return self
}

/** Not people: the Studio's own and the plugins' system actors, and preview links. */
const NOT_PEOPLE = /^(system:|preview:|anonymous$)/

/**
 * The people who can be mentioned on this document: whoever wrote a version
 * of it, commented on it or was mentioned in it, with their names from
 * `actors.resolve`. Vandra has no list of a site's people of its own: an
 * auth plugin turns ids into names, so these are the ones there are ids for.
 */
export function usePeople(
  api: CommentsApi,
  documentId: string,
  threads: readonly CommentThread[] | undefined,
  self: string | undefined,
): Person[] {
  const [history, setHistory] = useState<string[]>([])
  const [names, setNames] = useState<ReadonlyMap<string, Person>>(new Map())
  useEffect(() => {
    let live = true
    api.call('documents.history', { id: documentId, limit: 200 }).then(
      (answer) =>
        live &&
        setHistory(
          (answer as { entries?: Array<{ actor?: string }> }).entries?.flatMap((e) => e.actor ?? []) ?? [],
        ),
      () => live && setHistory([]),
    )
    return () => {
      live = false
    }
  }, [api, documentId])

  const ids = useMemo(() => {
    const found = new Set<string>(history)
    if (self) found.add(self)
    for (const thread of threads ?? [])
      for (const message of thread.messages) {
        found.add(message.author.id)
        for (const id of message.mentions) found.add(id)
      }
    return [...found].filter((id) => !NOT_PEOPLE.test(id)).sort()
  }, [history, self, threads])

  // Names the messages carry are a start; `actors.resolve` has the current ones.
  const key = ids.join('\n')
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for `ids`
  useEffect(() => {
    let live = true
    if (!ids.length) return
    api.call('actors.resolve', { ids: ids.slice(0, 100) }).then(
      (answer) => {
        if (!live) return
        const next = new Map<string, Person>()
        for (const actor of (answer as { actors?: Person[] }).actors ?? [])
          if (actor && typeof actor.id === 'string') next.set(actor.id, actor)
        setNames(next)
      },
      () => {},
    )
    return () => {
      live = false
    }
  }, [api, key])

  return useMemo(() => {
    const written = new Map<string, string>()
    for (const thread of threads ?? [])
      for (const message of thread.messages)
        if (message.author.name) written.set(message.author.id, message.author.name)
    return ids.map((id) => {
      const name = names.get(id)?.name ?? written.get(id)
      return name ? { id, name } : { id }
    })
  }, [ids, names, threads])
}
