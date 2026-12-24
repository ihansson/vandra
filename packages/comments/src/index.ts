/**
 * `@vandracms/comments`: comments on a document and on a field of it, with
 * replies, resolving and mentions (spec section 09, "Comments"). Threads are
 * kept as `comments.thread` documents in the site's own store, so they need
 * no service, and they are notes about content, not content: they appear in
 * no document's history and `vandra export` leaves them out unless asked.
 *
 * ```ts
 * // vandra.config.ts
 * import { comments } from '@vandracms/comments'
 * plugins: [comments()]
 *
 * // schema.ts
 * import { commentsSchema } from '@vandracms/comments/schema'
 * defineSchema({ types: [...], plugins: [commentsSchema()] })
 * ```
 *
 * Whoever may read a document's draft may read its comments and write
 * their own. Only a message's author edits it, and whoever may write the
 * document resolves a thread or opens it again. A mention sends no email:
 * each change to a thread is a `document.created` or `document.updated`
 * event of type `comments.thread`, which `@vandracms/webhooks` can deliver, and
 * `mentionFilter` picks out the ones that mention someone new.
 */
import {
  type CommittedEvent,
  type Core,
  defineOperation,
  definePlugin,
  type FieldManifest,
  type OperationContext,
  type Path,
  type ServerPlugin,
  type StoredDocument,
  s,
  type TypeManifest,
  typeManifest,
  VandraError,
} from '@vandracms/core'
import { PLUGIN_NAME, PREFIX, SCHEMA_IMPORT, THREAD_TYPE } from './schema.js'
import { cleanText, isPath, MAX_MENTIONS, MAX_TEXT, mentionsOf } from './text.js'
import { fromDocument, type StoredMessage, type Thread, threadStore } from './threads.js'

export { THREAD_TYPE } from './schema.js'
export {
  cleanText,
  isPath,
  MAX_MENTIONS,
  MAX_TEXT,
  mention,
  mentionsOf,
  parseText,
  pathKey,
  type TextPart,
} from './text.js'
export type { StoredMessage, Thread } from './threads.js'

/** Reading comments, and writing your own, needs what reading drafts needs, and the document's own read rules. */
export const READ_COMMENTS = 'documents.readDrafts'
/** Resolving a thread, or opening it again, also needs this, on the document itself. */
export const RESOLVE_WITH = 'documents.patch'

/** The most messages one thread holds. */
export const MAX_MESSAGES = 500
/** The most threads one document holds. */
export const MAX_THREADS = 1000

const ID_ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz'
const ID_INPUT = s.string().min(1).max(128)

export interface CommentsOptions {
  /** The clock in milliseconds, for tests. */
  now?: () => number
}

function invalid(message: string): never {
  throw new VandraError('invalid_schema', `Plugin "${PLUGIN_NAME}": ${message}`)
}

function randomId(prefix: string, length: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length))
  let id = prefix
  for (const byte of bytes) id += ID_ALPHABET[byte % 32]
  return id
}

// --- What callers see -------------------------------------------------------

const personOutput = s.object({ id: s.string(), name: s.string().optional() })

const messageOutput = s.object({
  key: s.string().describe('Names the message to comments.edit.'),
  author: personOutput,
  at: s.string(),
  text: s.string().describe('Plain text. A mention is written <@actor id>.'),
  mentions: s.array(s.string()).describe('The actor ids the text mentions.'),
  editedAt: s.string().optional(),
})

const fieldInput = s
  .custom<Path>({
    jsonSchema: {
      type: 'array',
      minItems: 1,
      items: {
        anyOf: [
          { type: 'string' },
          { type: 'object', properties: { _key: { type: 'string' } }, required: ['_key'] },
        ],
      },
    },
    check: (value) =>
      isPath(value) ? undefined : 'A field is a path of names, with { _key } for an item of a list.',
  })
  .describe(
    'The field, such as ["title"] or ["body", { "_key": "a1" }, "caption"]. Leave out for the whole document.',
  )

const threadOutput = s.object({
  id: s.string(),
  document: s.string(),
  field: s
    .custom<Path>({ jsonSchema: { type: 'array' } })
    .optional()
    .describe('The field the thread is about. Left out for the whole document.'),
  detached: s
    .boolean()
    .describe('The field is no longer there: removed from the schema, or its item from the list.'),
  resolved: s.boolean(),
  resolvedBy: personOutput.optional(),
  resolvedAt: s.string().optional(),
  createdAt: s.string(),
  updatedAt: s.string(),
  messages: s.array(messageOutput),
})

type Person = { id: string; name?: string }

function person(id: string, name: string | undefined): Person {
  return name ? { id, name } : { id }
}

function messageInfo(message: StoredMessage) {
  return {
    key: message._key,
    author: person(message.author, message.authorName),
    at: message.at,
    text: message.text,
    mentions: message.mentions ?? [],
    ...(message.editedAt ? { editedAt: message.editedAt } : {}),
  }
}

function threadInfo(thread: Thread, detached: boolean) {
  return {
    id: thread.id,
    document: thread.document,
    ...(thread.field ? { field: thread.field } : {}),
    detached,
    resolved: thread.resolved,
    ...(thread.resolved && thread.resolvedBy
      ? { resolvedBy: person(thread.resolvedBy, thread.resolvedByName) }
      : {}),
    ...(thread.resolved && thread.resolvedAt ? { resolvedAt: thread.resolvedAt } : {}),
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt,
    messages: thread.messages.map(messageInfo),
  }
}

// --- Detached threads -------------------------------------------------------

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * Whether the field a path names is gone: from the schema, or, for an item
 * of a list, from the document. Only sure answers count: a path into a kind
 * this cannot follow (rich text, a reference, JSON) is taken to be there.
 */
export function fieldGone(type: TypeManifest | undefined, doc: unknown, path: Path): boolean {
  if (!type) return true
  let field: FieldManifest | undefined
  let value: unknown = doc
  let localeTaken = false
  for (const segment of path) {
    if (typeof segment === 'string') {
      if (!field) {
        field = type.fields[segment]
        if (!field) return true
      } else if (field.localized && !localeTaken) {
        localeTaken = true
      } else if (field.kind === 'object') {
        field = field.fields?.[segment]
        if (!field) return true
        localeTaken = false
      } else if (field.kind === 'union') {
        const tag = isRecord(value) && typeof value._type === 'string' ? value._type : undefined
        const member = tag ? field.members?.[tag] : undefined
        if (!member) return false
        field = member.fields?.[segment]
        if (!field) return true
        localeTaken = false
      } else return false
      value = isRecord(value) ? value[segment] : undefined
      continue
    }
    if (field?.kind !== 'array') return false
    if (!Array.isArray(value)) return true
    const item = value.find((entry) => isRecord(entry) && entry._key === segment._key)
    if (!item) return true
    value = item
    field = field.of
    localeTaken = false
    if (!field) return false
  }
  return false
}

// --- Mentions, for webhooks ---------------------------------------------------

/** One person mentioned in a message, as `newMentions` lists them. */
export interface NewMention {
  /** The actor id mentioned. */
  actor: string
  /** Who wrote the message. */
  by: string
  thread: string
  document: string
  field?: Path
  /** The message's key. */
  message: string
  text: string
}

/**
 * The people a change to a thread mentions who were not mentioned in that
 * message before: in a new thread, a reply, or an edit that adds a name.
 * Hand it a `committed` event, or a webhook body's `data`.
 */
export function newMentions(event: Pick<CommittedEvent, 'documentType' | 'before' | 'after'>): NewMention[] {
  if (event.documentType !== THREAD_TYPE) return []
  const after = fromDocument(event.after.published as StoredDocument | null)?.thread
  if (!after) return []
  const before = fromDocument(event.before.published as StoredDocument | null)?.thread
  const earlier = new Map((before?.messages ?? []).map((message) => [message._key, message.mentions ?? []]))
  const found: NewMention[] = []
  for (const message of after.messages)
    for (const actor of message.mentions ?? [])
      if (!earlier.get(message._key)?.includes(actor) && actor !== message.author)
        found.push({
          actor,
          by: message.author,
          thread: after.id,
          document: after.document,
          ...(after.field ? { field: after.field } : {}),
          message: message._key,
          text: message.text,
        })
  return found
}

/**
 * A webhook endpoint's `filter` that sends only changes that mention
 * someone new. Give the endpoint `types: ['comments.thread']` as well:
 *
 * ```ts
 * webhooks({ endpoints: [{ name: 'mentions', url, secret, types: ['comments.thread'], filter: mentionFilter }] })
 * ```
 */
export function mentionFilter(event: CommittedEvent): boolean {
  return newMentions(event).length > 0
}

// --- The plugin --------------------------------------------------------------

/** The comments plugin: `comments.list`, `.add`, `.reply`, `.edit` and `.resolve`. */
export function comments(options: CommentsOptions = {}): ServerPlugin {
  if (typeof options !== 'object' || options === null) invalid('the options must be an object.')
  const clock = options.now ?? Date.now
  const iso = () => new Date(clock()).toISOString()

  let core: Core | undefined
  const bound = (): Core => {
    if (core) return core
    throw new VandraError('internal', 'The comments plugin has not been set up. List it in vandra.config.')
  }
  const threads = threadStore(
    () => bound().engine,
    async (id) => (await bound().store.get([id], { perspective: 'published' }))[0] ?? null,
  )

  /** The document as the caller may read it, the draft where there is one. Hidden and missing say the same. */
  async function readable(ctx: OperationContext, id: string): Promise<StoredDocument> {
    const perspective = ctx.capabilities.drafts ? 'draft' : 'published'
    const { document } = (await ctx.call('documents.get', { id, perspective })) as {
      document: StoredDocument | null
    }
    if (!document)
      throw new VandraError('not_found', `There is no document "${id}" you can read.`, { details: { id } })
    return document
  }

  async function mayWrite(ctx: OperationContext, id: string): Promise<boolean> {
    const answer = (await ctx.call('system.permissions', { id })) as {
      document?: { operations: Record<string, boolean> }
    }
    return answer.document?.operations[RESOLVE_WITH] === true
  }

  /** A thread, and the document it is about, which the caller must be able to read. */
  async function threadFor(ctx: OperationContext, id: string) {
    const stored = await threads.one(id)
    if (!stored)
      throw new VandraError('not_found', `There is no comment thread "${id}".`, { details: { id } })
    // A thread on a document you cannot read is the same as no thread.
    try {
      return { stored, doc: await readable(ctx, stored.thread.document) }
    } catch (error) {
      if (error instanceof VandraError && error.code === 'not_found')
        throw new VandraError('not_found', `There is no comment thread "${id}".`, { details: { id } })
      throw error
    }
  }

  function message(ctx: OperationContext, raw: string): StoredMessage {
    const text = cleanText(raw)
    if (!text) throw new VandraError('validation', 'Write something first.', { path: ['text'] })
    if (text.length > MAX_TEXT)
      throw new VandraError('validation', `A comment holds at most ${MAX_TEXT} characters.`, {
        path: ['text'],
      })
    const mentions = mentionsOf(text)
    if (mentions.length > MAX_MENTIONS)
      throw new VandraError('validation', `A comment mentions at most ${MAX_MENTIONS} people.`, {
        path: ['text'],
      })
    return {
      _key: randomId('', 12),
      author: ctx.actor.id,
      ...(ctx.actor.name ? { authorName: ctx.actor.name } : {}),
      at: iso(),
      text,
      ...(mentions.length ? { mentions } : {}),
    }
  }

  function detached(thread: Thread, doc: StoredDocument): boolean {
    if (!thread.field) return false
    const type = bound().schema.types[doc._type]
    return fieldGone(type ? typeManifest(type) : undefined, doc, thread.field)
  }

  /** Save a changed thread over the revision it was read at, and tell whoever watches its document. */
  async function save(ctx: OperationContext, thread: Thread, rev?: string) {
    const write = (mutations: Parameters<OperationContext['write']>[0]) =>
      ctx.write(mutations, { history: false })
    if (!(await threads.put(write, thread, rev)))
      throw new VandraError(
        'conflict',
        'Someone else changed the thread just now. Look again and try once more.',
      )
    ctx.changed([thread.document])
  }

  const list = defineOperation({
    name: 'comments.list',
    description:
      'The comment threads on a document, oldest first: each with the field it is about (or none, for the whole document), its messages and whether it is resolved. Needs what reading the document’s draft needs.',
    input: s.object({
      document: ID_INPUT.describe('The document id.'),
      resolved: s
        .boolean()
        .optional()
        .describe('true for only resolved threads, false for only open ones. Both when left out.'),
    }),
    output: s.object({ threads: s.array(threadOutput) }),
    permission: READ_COMMENTS,
    mutates: false,
    idempotent: true,
    async run(ctx, input) {
      const doc = await readable(ctx, input.document)
      const found = (await threads.about(input.document))
        .map(({ thread }) => thread)
        .filter((thread) => input.resolved === undefined || thread.resolved === input.resolved)
      return { threads: found.map((thread) => threadInfo(thread, detached(thread, doc))) }
    },
  })

  const add = defineOperation({
    name: 'comments.add',
    description:
      'Start a comment thread on a document, or on one field of it. Mention someone by writing <@their actor id> in the text; each change to a thread is a webhook event, so a mention can notify them.',
    input: s.object({
      document: ID_INPUT.describe('The document id.'),
      field: fieldInput.optional(),
      text: s
        .string()
        .min(1)
        .max(MAX_TEXT * 2),
    }),
    output: s.object({ thread: threadOutput }),
    permission: READ_COMMENTS,
    mutates: true,
    async run(ctx, input) {
      const doc = await readable(ctx, input.document)
      if ((await threads.about(input.document)).length >= MAX_THREADS)
        throw new VandraError('validation', `A document holds at most ${MAX_THREADS} comment threads.`)
      const first = message(ctx, input.text)
      const thread: Thread = {
        id: randomId('comment-', 20),
        document: doc._id,
        documentType: doc._type,
        ...(input.field ? { field: input.field } : {}),
        messages: [first],
        resolved: false,
        createdAt: first.at,
        updatedAt: first.at,
      }
      if (input.field && detached(thread, doc))
        throw new VandraError('validation', 'That field is not in the document.', { path: ['field'] })
      await save(ctx, thread)
      return { thread: threadInfo(thread, false) }
    },
  })

  const reply = defineOperation({
    name: 'comments.reply',
    description: 'Reply in a comment thread. A reply to a resolved thread opens it again.',
    input: s.object({
      thread: ID_INPUT,
      text: s
        .string()
        .min(1)
        .max(MAX_TEXT * 2),
    }),
    output: s.object({ thread: threadOutput }),
    permission: READ_COMMENTS,
    mutates: true,
    async run(ctx, input) {
      const { stored, doc } = await threadFor(ctx, input.thread)
      const { thread, rev } = stored
      if (thread.messages.length >= MAX_MESSAGES)
        throw new VandraError(
          'validation',
          `A thread holds at most ${MAX_MESSAGES} messages. Start a new one.`,
        )
      const added = message(ctx, input.text)
      const next = reopened({ ...thread, messages: [...thread.messages, added], updatedAt: added.at })
      await save(ctx, next, rev)
      return { thread: threadInfo(next, detached(next, doc)) }
    },
  })

  const edit = defineOperation({
    name: 'comments.edit',
    description: 'Change the text of a message of yours. Nobody else’s can be changed.',
    input: s.object({
      thread: ID_INPUT,
      message: s.string().min(1).max(100).describe('The message’s key, from comments.list.'),
      text: s
        .string()
        .min(1)
        .max(MAX_TEXT * 2),
    }),
    output: s.object({ thread: threadOutput }),
    permission: READ_COMMENTS,
    mutates: true,
    async run(ctx, input) {
      const { stored, doc } = await threadFor(ctx, input.thread)
      const { thread, rev } = stored
      const at = thread.messages.findIndex((one) => one._key === input.message)
      const old = thread.messages[at]
      if (!old)
        throw new VandraError('not_found', `The thread has no message "${input.message}".`, {
          details: { thread: thread.id, message: input.message },
        })
      if (old.author !== ctx.actor.id)
        throw new VandraError('forbidden', 'Only the person who wrote a comment can change it.')
      const changed = message(ctx, input.text)
      const now = changed.at
      const next: StoredMessage = { ...old, text: changed.text, editedAt: now }
      if (changed.mentions) next.mentions = changed.mentions
      else delete next.mentions
      const messages = [...thread.messages]
      messages[at] = next
      const after = { ...thread, messages, updatedAt: now }
      await save(ctx, after, rev)
      return { thread: threadInfo(after, detached(after, doc)) }
    },
  })

  const resolve = defineOperation({
    name: 'comments.resolve',
    description:
      'Resolve a comment thread, or open it again with resolved: false. Needs what changing the document needs.',
    input: s.object({ thread: ID_INPUT, resolved: s.boolean().optional().describe('Default true.') }),
    output: s.object({ thread: threadOutput }),
    permission: READ_COMMENTS,
    mutates: true,
    idempotent: true,
    async run(ctx, input) {
      const { stored, doc } = await threadFor(ctx, input.thread)
      if (!(await mayWrite(ctx, doc._id)))
        throw new VandraError(
          'forbidden',
          'Only someone who may change the document can resolve its comments.',
          {
            details: { operation: RESOLVE_WITH, id: doc._id },
          },
        )
      const { thread, rev } = stored
      const resolved = input.resolved ?? true
      if (thread.resolved === resolved) return { thread: threadInfo(thread, detached(thread, doc)) }
      const now = iso()
      const next: Thread = resolved
        ? {
            ...thread,
            resolved: true,
            resolvedBy: ctx.actor.id,
            ...(ctx.actor.name ? { resolvedByName: ctx.actor.name } : {}),
            resolvedAt: now,
            updatedAt: now,
          }
        : reopened({ ...thread, updatedAt: now })
      await save(ctx, next, rev)
      return { thread: threadInfo(next, detached(next, doc)) }
    },
  })

  const self = `system:${PLUGIN_NAME}`
  return definePlugin({
    name: PLUGIN_NAME,
    prefix: PREFIX,
    schema: { import: SCHEMA_IMPORT },
    operations: [list, add, reply, edit, resolve],
    hooks: {
      name: PLUGIN_NAME,
      // A document that is gone takes its comments with it. One that only lost its draft keeps them.
      operations: ['documents.delete', 'documents.discardDraft'],
      async after(call) {
        const id = (call.input as { id?: unknown } | null)?.id
        if (typeof id !== 'string') return
        const store = call.core.store
        const left = [
          ...(await store.get([id], { perspective: 'published' })),
          ...(call.core.capabilities.drafts ? await store.get([id], { perspective: 'draft' }) : []),
        ]
        if (left.some(Boolean)) return
        const ids = (await threads.about(id)).map(({ thread }) => thread.id)
        if (!ids.length) return
        await threads.remove(
          (mutations) => store.write(mutations, { actor: self, operation: call.operation, history: false }),
          ids,
        )
        call.core.engine.invalidate(ids)
      },
    },
    setup(context) {
      core = context.core
    },
    access: {
      // Threads are read and written through the plugin's operations, which apply the document's own rules.
      read: (actor, type) => type !== THREAD_TYPE || actor.id === self,
      write: (actor, _operation, doc) => doc.type !== THREAD_TYPE || actor.id === self,
    },
  })
}

/** The thread open again: it no longer says who resolved it. */
function reopened(thread: Thread): Thread {
  const next = { ...thread, resolved: false }
  delete next.resolvedBy
  delete next.resolvedByName
  delete next.resolvedAt
  return next
}
