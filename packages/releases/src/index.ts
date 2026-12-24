/**
 * `@vandracms/releases`: a named group of drafts that is previewed together and
 * published together, now or at a set time (spec section 09, "Releases").
 *
 * A release is a list of documents whose current drafts it will publish. Each
 * document keeps its one draft, and a document is in at most one open
 * release, so nothing about the stores or the document format changes.
 *
 * ```ts
 * // vandra.config.ts
 * import { releases } from '@vandracms/releases'
 * plugins: [releases()]          // with schedule() too, for a timed publish
 *
 * // schema.ts
 * import { releasesSchema } from '@vandracms/releases/schema'
 * defineSchema({ types: [...], plugins: [releasesSchema()] })
 * ```
 */
import {
  type Core,
  defineOperation,
  definePlugin,
  type HookCall,
  MAX_PREVIEW_WITH,
  type OperationContext,
  type ServerPlugin,
  s,
  VandraError,
} from '@vandracms/core'
import { type Release, releaseStore, type StoredRelease, type Write } from './records.js'
import {
  PLUGIN_NAME,
  PREFIX,
  RELEASE_STATES,
  RELEASE_TYPE,
  type ReleaseState,
  SCHEMA_IMPORT,
} from './schema.js'

export type { Release } from './records.js'
export { RELEASE_STATES, RELEASE_TYPE, type ReleaseState } from './schema.js'

/** Reading releases needs what reading drafts needs. Each document still checks its own read rules. */
export const READ_RELEASES = 'documents.readDrafts'
/** Making and changing a release needs this, and changing each document put in it or taken out. */
export const EDIT_RELEASES = 'documents.patch'
/** Publishing or scheduling one needs this on every document in it. */
export const PUBLISH_RELEASES = 'documents.publish'

/** The most documents one release holds: what one schedule and one preview link take. */
export const MAX_DOCUMENTS = MAX_PREVIEW_WITH
const MAX_TITLE = 200
const MAX_DESCRIPTION = 2000
const MAX_ERROR = 500
const ID_ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz'

/** `@vandracms/schedule`'s operations, written out so that this plugin does not depend on it. */
const SCHEDULE_PUBLISH = 'schedule.publish'
const SCHEDULE_CANCEL = 'schedule.cancel'
const SCHEDULE_LIST = 'schedule.list'

export interface ReleasesOptions {
  /** The clock in milliseconds, for tests. */
  now?: () => number
}

function invalid(message: string): never {
  throw new VandraError('invalid_schema', `Plugin "${PLUGIN_NAME}": ${message}`)
}

function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(20))
  let id = 'release-'
  for (const byte of bytes) id += ID_ALPHABET[byte % 32]
  return id
}

function messageOf(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, MAX_ERROR)
}

function codeOf(error: unknown): string {
  return typeof (error as { code?: unknown })?.code === 'string'
    ? (error as { code: string }).code
    : 'internal'
}

function detailsOf(error: unknown): Record<string, unknown> {
  const details = (error as { details?: unknown })?.details
  return typeof details === 'object' && details !== null ? (details as Record<string, unknown>) : {}
}

function cleanTitle(raw: string): string {
  const title = raw.replace(/\s+/g, ' ').trim()
  if (!title) throw new VandraError('validation', 'Give the release a title.', { path: ['title'] })
  if (title.length > MAX_TITLE)
    throw new VandraError('validation', `A title holds at most ${MAX_TITLE} characters.`, { path: ['title'] })
  return title
}

function cleanDescription(raw: string | undefined): string | undefined {
  const text = raw?.trim()
  if (!text) return undefined
  if (text.length > MAX_DESCRIPTION)
    throw new VandraError('validation', `A description holds at most ${MAX_DESCRIPTION} characters.`, {
      path: ['description'],
    })
  return text
}

/** The state callers see: an open release with a time is scheduled. */
function stateOf(release: Release): ReleaseState {
  return release.state === 'open' && release.publishAt ? 'scheduled' : release.state
}

/** "a", "a and b", "a, b and c". */
function listed(ids: readonly string[]): string {
  const quoted = ids.map((id) => `"${id}"`)
  return quoted.length < 2 ? (quoted[0] ?? '') : `${quoted.slice(0, -1).join(', ')} and ${quoted.at(-1)}`
}

// --- What callers see -------------------------------------------------------

const personOutput = s.object({ id: s.string(), name: s.string().optional() })

const releaseOutput = s.object({
  id: s.string(),
  title: s.string(),
  description: s.string().optional(),
  state: s
    .enum(RELEASE_STATES)
    .describe('open; scheduled (open, with a time); published; archived (given up, or put away).'),
  documents: s
    .array(s.string())
    .describe('The documents in it that you can read, in the order they were added.'),
  hidden: s
    .number()
    .optional()
    .describe('How many documents in it you cannot read. A release with any is not yours to publish.'),
  publishAt: s.string().optional().describe('When it is scheduled to publish, as a UTC datetime.'),
  createdAt: s.string(),
  createdBy: personOutput,
  updatedAt: s.string(),
  publishedAt: s.string().optional(),
  publishedBy: personOutput.optional(),
  archivedAt: s.string().optional(),
  lastError: s.string().optional().describe('Why the last try to publish it failed.'),
  errorCode: s.string().optional(),
  applied: s
    .array(s.string())
    .optional()
    .describe('On a store without transactions, the documents that failed try had already published.'),
})

const ID_INPUT = s.string().min(1).max(128)
const DOCUMENTS_INPUT = s.array(ID_INPUT).min(1).max(MAX_DOCUMENTS)

/**
 * The releases plugin. `releases.create`, `.update`, `.add` and `.remove`
 * build a release; `releases.list`, `.get` and `.check` show it;
 * `releases.preview` makes one link that shows all of it; `releases.publish`
 * publishes it, all or nothing; `releases.schedule` and `.unschedule` set it
 * to publish later, with `@vandracms/schedule`; `releases.archive` puts it away.
 */
export function releases(options: ReleasesOptions = {}): ServerPlugin {
  if (typeof options !== 'object' || options === null) invalid('the options must be an object.')
  const clock = options.now ?? Date.now
  const iso = () => new Date(clock()).toISOString()

  let core: Core | undefined
  const bound = (): Core => {
    if (core) return core
    throw new VandraError('internal', 'The releases plugin has not been set up. List it in vandra.config.')
  }
  const store = releaseStore(
    () => bound().store,
    () => scheduling(),
  )
  const self = `system:${PLUGIN_NAME}`
  /** Writes from a hook, which has no operation context: straight to the store, as the plugin. */
  const hookWrite =
    (operation: string): Write =>
    (mutations) =>
      bound().store.write(mutations, { actor: self, operation, history: false })

  const scheduling = () => bound().operations.has(SCHEDULE_PUBLISH)

  // --- Reading ---------------------------------------------------------------

  /** The ids, out of these, that the caller can read: as a draft where there is one. */
  async function readableOf(ctx: OperationContext, ids: readonly string[]): Promise<Set<string>> {
    const perspective = ctx.capabilities.drafts ? 'draft' : 'published'
    const readable = new Set<string>()
    await Promise.all(
      [...new Set(ids)].map(async (id) => {
        const { document } = (await ctx.call('documents.get', { id, perspective })) as { document: unknown }
        if (document) readable.add(id)
      }),
    )
    return readable
  }

  /** A release as the caller sees it: only the documents they can read, and a count of the rest. */
  function info(release: Release, readable: ReadonlySet<string>) {
    const documents = release.documents.filter((id) => readable.has(id))
    const hidden = release.documents.length - documents.length
    return {
      id: release.id,
      title: release.title,
      ...(release.description ? { description: release.description } : {}),
      state: stateOf(release),
      documents,
      ...(hidden ? { hidden } : {}),
      ...(release.publishAt && release.state === 'open' ? { publishAt: release.publishAt } : {}),
      createdAt: release.createdAt,
      createdBy: { id: release.createdBy, ...(release.createdByName ? { name: release.createdByName } : {}) },
      updatedAt: release.updatedAt,
      ...(release.publishedAt ? { publishedAt: release.publishedAt } : {}),
      ...(release.publishedBy
        ? {
            publishedBy: {
              id: release.publishedBy,
              ...(release.publishedByName ? { name: release.publishedByName } : {}),
            },
          }
        : {}),
      ...(release.archivedAt ? { archivedAt: release.archivedAt } : {}),
      ...(release.lastError ? { lastError: release.lastError } : {}),
      ...(release.errorCode ? { errorCode: release.errorCode } : {}),
      ...(release.applied?.length ? { applied: release.applied } : {}),
    }
  }

  async function infoFor(ctx: OperationContext, release: Release) {
    return info(release, await readableOf(ctx, release.documents))
  }

  /** A release by id. One whose every document the caller cannot read is still theirs to see: it says how many. */
  async function load(id: string): Promise<StoredRelease> {
    const found = await store.one(id)
    if (!found) throw new VandraError('not_found', `There is no release "${id}".`, { details: { id } })
    return found
  }

  function assertOpen(release: Release, doing: string) {
    if (release.state === 'published')
      throw new VandraError(
        'conflict',
        `The release "${release.title}" is published, so you cannot ${doing}.`,
        {
          details: { release: release.id, state: release.state },
        },
      )
    if (release.state === 'archived')
      throw new VandraError(
        'conflict',
        `The release "${release.title}" is archived, so you cannot ${doing}.`,
        {
          details: { release: release.id, state: release.state },
        },
      )
  }

  // --- Permission checks -------------------------------------------------------

  /** What `system.permissions` says the caller may run on each document. Documents that are gone answer nothing. */
  async function documentOperations(ctx: OperationContext, ids: readonly string[]) {
    const answers = new Map<string, Record<string, boolean> | undefined>()
    for (const id of new Set(ids)) {
      const answer = (await ctx.call('system.permissions', { id })) as {
        document?: { operations: Record<string, boolean> }
      }
      answers.set(id, answer.document?.operations)
    }
    return answers
  }

  /** Refuses unless the caller may run `operation` on every one of the documents, by the rules the Studio asks. */
  async function assertMay(ctx: OperationContext, operation: string, ids: readonly string[], doing: string) {
    const readable = await readableOf(ctx, ids)
    const answers = await documentOperations(
      ctx,
      ids.filter((id) => readable.has(id)),
    )
    for (const id of ids) {
      if (!readable.has(id))
        throw new VandraError(
          'forbidden',
          `The release holds a document you cannot read, so you cannot ${doing}.`,
          { details: { operation } },
        )
      if (answers.get(id)?.[operation] !== true)
        throw new VandraError(
          'forbidden',
          `You may not ${operation.replace('documents.', '')} "${id}", so you cannot ${doing}.`,
          {
            details: { operation, id },
          },
        )
    }
  }

  /** The documents must exist, be readable by the caller and be ones they may change. */
  async function checkDocuments(ctx: OperationContext, ids: readonly string[]) {
    const readable = await readableOf(ctx, ids)
    const missing = ids.find((id) => !readable.has(id))
    if (missing !== undefined)
      throw new VandraError('not_found', `There is no document "${missing}" you can read.`, {
        details: { id: missing },
        path: ['documents'],
      })
    const answers = await documentOperations(ctx, ids)
    for (const id of ids)
      if (answers.get(id)?.[EDIT_RELEASES] !== true)
        throw new VandraError(
          'forbidden',
          `You may not change "${id}", so you cannot put it in a release or take it out.`,
          {
            details: { operation: EDIT_RELEASES, id },
          },
        )
  }

  // --- Saving ---------------------------------------------------------------

  async function save(
    ctx: OperationContext,
    release: Release,
    rev: string | undefined,
    touched: readonly string[],
  ) {
    const write: Write = (mutations) => ctx.write(mutations, { history: false })
    if (!(await store.put(write, release, rev)))
      throw new VandraError(
        'conflict',
        'Someone else changed the release just now. Look again and try once more.',
        {
          details: { release: release.id },
        },
      )
    // The documents' headers say which release they are in: tell whoever watches them.
    if (touched.length) ctx.changed([...new Set(touched)])
  }

  /**
   * Puts the release's schedule in step with its documents, after a change
   * to them was saved. The new list is saved first, so the hook that guards
   * a release's documents sees it.
   */
  async function moveSchedule(ctx: OperationContext, release: Release) {
    if (!release.schedule || !release.publishAt) return
    if (release.documents.length === 0) {
      await cancelSchedule(ctx, release)
      return
    }
    await ctx.call(SCHEDULE_PUBLISH, {
      documents: release.documents,
      at: release.publishAt,
      id: release.schedule,
    })
  }

  /** Cancels the release's schedule, if it has one. A schedule already gone or carried out is no failure. */
  async function cancelSchedule(ctx: Pick<OperationContext, 'call'>, release: Release) {
    if (!release.schedule || !scheduling()) return
    try {
      await ctx.call(SCHEDULE_CANCEL, { id: release.schedule })
    } catch (error) {
      if (codeOf(error) !== 'not_found' && codeOf(error) !== 'conflict') throw error
    }
  }

  /** A release's waiting publish schedule that is not its own, for any of these documents. */
  async function ownSchedules(ctx: OperationContext, ids: readonly string[], release: Release) {
    if (!scheduling()) return
    for (const id of ids) {
      const { schedules } = (await ctx.call(SCHEDULE_LIST, { documentId: id, status: 'scheduled' })) as {
        schedules: Array<{ id: string; action: string; at: string }>
      }
      const other = schedules.find((entry) => entry.action === 'publish' && entry.id !== release.schedule)
      if (other)
        throw new VandraError(
          'conflict',
          `"${id}" already has a publish schedule of its own, for ${other.at}. Cancel it first: a document in a release is published with the release.`,
          { details: { id, schedule: other.id, at: other.at } },
        )
    }
  }

  /** Whether publishing the release now would work: a dry run as the caller. */
  async function readiness(ctx: OperationContext, release: Release) {
    if (release.documents.length === 0)
      return {
        ready: false as const,
        problem: 'The release has no documents.',
        problems: [],
        publishWith: [],
      }
    try {
      await ctx.call('documents.publish', {
        documents: release.documents.map((id) => ({ id })),
        dryRun: true,
      })
      return { ready: true as const, problems: [], publishWith: [] }
    } catch (error) {
      const details = detailsOf(error)
      const problems = Array.isArray(details.issues)
        ? (details.issues as Array<{ id?: unknown; message?: unknown; path?: unknown }>)
            .filter((issue) => typeof issue.id === 'string' && typeof issue.message === 'string')
            .map((issue) => ({
              id: issue.id as string,
              message: issue.message as string,
              ...(Array.isArray(issue.path)
                ? { path: issue.path as Array<string | number | { _key: string }> }
                : {}),
            }))
        : []
      const publishWith = Array.isArray(details.publishWith)
        ? (details.publishWith as unknown[]).filter((id): id is string => typeof id === 'string')
        : []
      const id = typeof details.id === 'string' ? details.id : undefined
      return {
        ready: false as const,
        problem: messageOf(error),
        problems: problems.length || id === undefined ? problems : [{ id, message: messageOf(error) }],
        publishWith,
      }
    }
  }

  // --- The operations ---------------------------------------------------------

  const list = defineOperation({
    name: 'releases.list',
    description:
      'The releases: open and scheduled ones first, soonest to publish first, then published and archived ones, newest first. Each lists the documents in it that you can read.',
    input: s.object({
      state: s.enum(RELEASE_STATES).optional(),
      document: ID_INPUT.optional().describe('Only the release that holds this document.'),
      limit: s.number().int().min(1).max(500).optional().describe('Default 100.'),
    }),
    output: s.object({ releases: s.array(releaseOutput) }),
    permission: READ_RELEASES,
    mutates: false,
    idempotent: true,
    async run(ctx, input) {
      const rank = (release: Release) => (release.state === 'open' ? 0 : 1)
      const found = (await store.all())
        .map(({ release }) => release)
        .filter(
          (release) =>
            (input.state === undefined || stateOf(release) === input.state) &&
            (input.document === undefined || release.documents.includes(input.document)),
        )
        .sort(
          (a, b) =>
            rank(a) - rank(b) ||
            (rank(a) === 0
              ? (a.publishAt ?? '￿').localeCompare(b.publishAt ?? '￿') ||
                b.updatedAt.localeCompare(a.updatedAt)
              : (b.publishedAt ?? b.archivedAt ?? b.updatedAt).localeCompare(
                  a.publishedAt ?? a.archivedAt ?? a.updatedAt,
                )),
        )
        .slice(0, input.limit ?? 100)
      const readable = await readableOf(
        ctx,
        found.flatMap((release) => release.documents),
      )
      // Asking by document says nothing about a document the caller cannot read.
      if (input.document !== undefined && !readable.has(input.document)) return { releases: [] }
      return { releases: found.map((release) => info(release, readable)) }
    },
  })

  const get = defineOperation({
    name: 'releases.get',
    description:
      'One release, with each of its documents and what publishing would do to it (new, changed or unchanged), and what you may do with the release.',
    input: s.object({ id: ID_INPUT }),
    output: s.object({
      release: releaseOutput,
      documents: s.array(
        s.object({
          id: s.string(),
          type: s.string(),
          change: s
            .enum(['new', 'changed', 'unchanged'] as const)
            .describe('new: never published; changed: a draft over the published copy; unchanged: no draft.'),
        }),
      ),
      may: s
        .object({
          edit: s.boolean(),
          publish: s.boolean().describe('You may publish every document in it.'),
          preview: s.boolean(),
          schedule: s.boolean().describe('You may publish it, and @vandracms/schedule is installed.'),
          archive: s.boolean(),
        })
        .describe('What to offer. Every operation still checks.'),
      schedule: s
        .object({ status: s.string(), lastError: s.string().optional() })
        .optional()
        .describe('The state of its schedule, as @vandracms/schedule has it, while it is scheduled.'),
    }),
    permission: READ_RELEASES,
    mutates: false,
    idempotent: true,
    async run(ctx, input) {
      const { release } = await load(input.id)
      const readable = await readableOf(ctx, release.documents)
      const shown = release.documents.filter((id) => readable.has(id))
      const documents = []
      for (const id of shown) {
        type Got = { document: { _type: string; _status?: string } | null }
        const [{ document: current }, { document: published }] = (await Promise.all([
          ctx.call('documents.get', { id, perspective: ctx.capabilities.drafts ? 'draft' : 'published' }),
          ctx.call('documents.get', { id, perspective: 'published' }),
        ])) as [Got, Got]
        if (!current) continue
        documents.push({
          id,
          type: current._type,
          change: !published
            ? ('new' as const)
            : current._status === 'draft'
              ? ('changed' as const)
              : ('unchanged' as const),
        })
      }
      const open = release.state === 'open'
      const answers = await documentOperations(ctx, shown)
      const all = (operation: string) =>
        shown.length === release.documents.length &&
        shown.every((id) => answers.get(id)?.[operation] === true)
      const mayPublish =
        open && ctx.access.permits(PUBLISH_RELEASES) && release.documents.length > 0 && all(PUBLISH_RELEASES)
      let schedule: { status: string; lastError?: string } | undefined
      if (open && release.schedule && scheduling() && release.documents[0] !== undefined)
        try {
          const { schedules } = (await ctx.call(SCHEDULE_LIST, { documentId: release.documents[0] })) as {
            schedules: Array<{ id: string; status: string; lastError?: string }>
          }
          const entry = schedules.find((one) => one.id === release.schedule)
          if (entry)
            schedule = { status: entry.status, ...(entry.lastError ? { lastError: entry.lastError } : {}) }
        } catch {}
      return {
        release: info(release, readable),
        documents,
        may: {
          edit: open && ctx.access.permits(EDIT_RELEASES),
          publish: mayPublish,
          preview:
            ctx.operations.has('documents.preview') &&
            ctx.access.permits('documents.preview') &&
            shown.length > 0,
          schedule: mayPublish && scheduling(),
          archive:
            release.state !== 'archived' &&
            ctx.access.permits(EDIT_RELEASES) &&
            (!open || !release.schedule || ctx.access.permits(PUBLISH_RELEASES)),
        },
        ...(schedule ? { schedule } : {}),
      }
    },
  })

  const check = defineOperation({
    name: 'releases.check',
    description:
      'Whether the release can be published now, by trying it without writing: the problems that stop it, each with its document, and documents it references that would have to go with it.',
    input: s.object({ id: ID_INPUT }),
    output: s.object({
      ready: s.boolean(),
      problem: s.string().optional().describe('Why not, in a sentence.'),
      problems: s.array(
        s.object({
          id: s.string().describe('The document.'),
          message: s.string(),
          path: s
            .custom<Array<string | number | { _key: string }>>({ jsonSchema: { type: 'array' } })
            .optional()
            .describe('The field, with { _key } for an item of a list.'),
        }),
      ),
      publishWith: s
        .array(s.string())
        .describe('Unpublished documents outside the release that its documents reference: add them to it.'),
    }),
    permission: PUBLISH_RELEASES,
    mutates: false,
    idempotent: true,
    readsDrafts: true,
    async run(ctx, input) {
      const { release } = await load(input.id)
      assertOpen(release, 'publish it')
      await assertMay(ctx, PUBLISH_RELEASES, release.documents, 'publish this release')
      return readiness(ctx, release)
    },
  })

  const create = defineOperation({
    name: 'releases.create',
    description:
      'Start a release: a named group of drafts that is previewed and published together. Give the documents now or add them later. A document is in at most one open release.',
    input: s.object({
      title: s
        .string()
        .min(1)
        .max(MAX_TITLE * 2),
      description: s
        .string()
        .max(MAX_DESCRIPTION * 2)
        .optional(),
      documents: s.array(ID_INPUT).max(MAX_DOCUMENTS).optional(),
    }),
    output: s.object({ release: releaseOutput }),
    permission: EDIT_RELEASES,
    mutates: true,
    requires: ['drafts'],
    readsDrafts: true,
    async run(ctx, input) {
      const ids = [...new Set(input.documents ?? [])]
      await checkDocuments(ctx, ids)
      await assertFree(ids)
      const now = iso()
      const description = cleanDescription(input.description)
      const release: Release = {
        id: newId(),
        title: cleanTitle(input.title),
        ...(description ? { description } : {}),
        documents: ids,
        state: 'open',
        createdBy: ctx.actor.id,
        ...(ctx.actor.name ? { createdByName: ctx.actor.name } : {}),
        createdAt: now,
        updatedAt: now,
      }
      await ownSchedules(ctx, ids, release)
      await save(ctx, release, undefined, ids)
      return { release: await infoFor(ctx, release) }
    },
  })

  /** Refuses documents that are already in an open release other than `except`. */
  async function assertFree(ids: readonly string[], except?: string) {
    if (!ids.length) return
    for (const { release } of await store.all()) {
      if (release.state !== 'open' || release.id === except) continue
      const taken = ids.find((id) => release.documents.includes(id))
      if (taken !== undefined)
        throw new VandraError(
          'conflict',
          `"${taken}" is already in the release "${release.title}". A document is in one release at a time: take it out of that one first.`,
          { details: { id: taken, release: release.id, title: release.title } },
        )
    }
  }

  const update = defineOperation({
    name: 'releases.update',
    description: 'Change the title or description of an open release.',
    input: s.object({
      id: ID_INPUT,
      title: s
        .string()
        .min(1)
        .max(MAX_TITLE * 2)
        .optional(),
      description: s
        .string()
        .max(MAX_DESCRIPTION * 2)
        .optional()
        .describe('An empty string removes it.'),
    }),
    output: s.object({ release: releaseOutput }),
    permission: EDIT_RELEASES,
    mutates: true,
    async run(ctx, input) {
      const { release, rev } = await load(input.id)
      assertOpen(release, 'change it')
      const next: Release = { ...release, updatedAt: iso() }
      if (input.title !== undefined) next.title = cleanTitle(input.title)
      if (input.description !== undefined) {
        const description = cleanDescription(input.description)
        if (description) next.description = description
        else delete next.description
      }
      await save(ctx, next, rev, release.documents)
      return { release: await infoFor(ctx, next) }
    },
  })

  const add = defineOperation({
    name: 'releases.add',
    description: `Put documents in an open release, at most ${MAX_DOCUMENTS} in all. A document already in another open release is refused. A scheduled release's schedule takes them too.`,
    input: s.object({ id: ID_INPUT, documents: DOCUMENTS_INPUT }),
    output: s.object({ release: releaseOutput }),
    permission: EDIT_RELEASES,
    mutates: true,
    requires: ['drafts'],
    readsDrafts: true,
    async run(ctx, input) {
      const { release, rev } = await load(input.id)
      assertOpen(release, 'add to it')
      const fresh = [...new Set(input.documents)].filter((id) => !release.documents.includes(id))
      if (release.documents.length + fresh.length > MAX_DOCUMENTS)
        throw new VandraError('validation', `A release holds at most ${MAX_DOCUMENTS} documents.`, {
          path: ['documents'],
        })
      await checkDocuments(ctx, fresh)
      await assertFree(fresh, release.id)
      await ownSchedules(ctx, fresh, release)
      if (!fresh.length) return { release: await infoFor(ctx, release) }
      const next: Release = { ...release, documents: [...release.documents, ...fresh], updatedAt: iso() }
      // A scheduled release's schedule moves with it, which is publishing them all later.
      if (release.schedule)
        await assertMay(ctx, PUBLISH_RELEASES, next.documents, 'change a scheduled release')
      await save(ctx, next, rev, fresh)
      await moveSchedule(ctx, next)
      return { release: await infoFor(ctx, next) }
    },
  })

  const remove = defineOperation({
    name: 'releases.remove',
    description:
      'Take documents out of an open release. Their drafts stay as they are, and each can then be published on its own.',
    input: s.object({ id: ID_INPUT, documents: DOCUMENTS_INPUT }),
    output: s.object({ release: releaseOutput }),
    permission: EDIT_RELEASES,
    mutates: true,
    async run(ctx, input) {
      const { release, rev } = await load(input.id)
      assertOpen(release, 'take documents out of it')
      const leaving = [...new Set(input.documents)].filter((id) => release.documents.includes(id))
      if (!leaving.length) return { release: await infoFor(ctx, release) }
      // A document that is gone is taken out by whoever asks; one that is there, by whoever may change it.
      const present = new Set(
        (await ctx.store.get(leaving, { perspective: 'draft' }))
          .concat(await ctx.store.get(leaving, { perspective: 'published' }))
          .flatMap((doc) => (doc ? [doc._id] : [])),
      )
      await checkDocuments(
        ctx,
        leaving.filter((id) => present.has(id)),
      )
      const next: Release = {
        ...release,
        documents: release.documents.filter((id) => !leaving.includes(id)),
        updatedAt: iso(),
      }
      if (!next.documents.length) {
        delete next.publishAt
        delete next.schedule
      } else if (release.schedule)
        await assertMay(ctx, PUBLISH_RELEASES, next.documents, 'change a scheduled release')
      await save(ctx, next, rev, leaving)
      if (next.documents.length) await moveSchedule(ctx, next)
      else await cancelSchedule(ctx, release)
      return { release: await infoFor(ctx, next) }
    },
  })

  const preview = defineOperation({
    name: 'releases.preview',
    description:
      "One link that shows the site as publishing the release would leave it: every document's draft, and everything else as published. It opens the page of the document you name, or else of the first one that has a page.",
    input: s.object({
      id: ID_INPUT,
      document: ID_INPUT.optional().describe('The document whose page the link opens. One in the release.'),
    }),
    output: s.object({
      url: s.string().describe('The page to open. A path is relative to the Studio.'),
      token: s
        .string()
        .optional()
        .describe('The preview token, also in the URL. It shows every draft in the release.'),
      expiresAt: s.string().optional(),
      document: s.string().describe('The document whose page it opens.'),
    }),
    permission: 'documents.preview',
    mutates: false,
    readsDrafts: true,
    async run(ctx, input) {
      const { release } = await load(input.id)
      if (!ctx.operations.has('documents.preview'))
        throw new VandraError('unsupported', 'No preview is configured.', {
          details: { missing: ['preview'] },
        })
      const readable = await readableOf(ctx, release.documents)
      if (readable.size < release.documents.length)
        throw new VandraError(
          'forbidden',
          'The release holds a document you cannot read, so you cannot preview it.',
        )
      if (input.document !== undefined && !release.documents.includes(input.document))
        throw new VandraError('validation', `"${input.document}" is not in the release.`, {
          path: ['document'],
        })
      const order = input.document !== undefined ? [input.document] : release.documents
      let last: unknown = new VandraError('validation', 'The release has no documents to preview.')
      for (const id of order) {
        try {
          const link = (await ctx.call('documents.preview', {
            id,
            with: release.documents.filter((other) => other !== id),
          })) as { url: string; token?: string; expiresAt?: string }
          return { ...link, document: id }
        } catch (error) {
          // A document with no page (yet) leaves the link to the next one.
          if (input.document !== undefined || !['unsupported', 'validation'].includes(codeOf(error)))
            throw error
          last = error
        }
      }
      throw last
    },
  })

  const publish = defineOperation({
    name: 'releases.publish',
    description:
      'Publish every document in an open release together, all or nothing. On a store without transactions a failure partway says which documents went. Needs the right to publish every document in it.',
    input: s.object({ id: ID_INPUT }),
    output: s.object({
      release: releaseOutput,
      published: s.array(s.object({ id: s.string(), rev: s.string() })),
    }),
    permission: PUBLISH_RELEASES,
    mutates: true,
    requires: ['drafts'],
    readsDrafts: true,
    async run(ctx, input) {
      const { release } = await load(input.id)
      assertOpen(release, 'publish it')
      if (!release.documents.length)
        throw new VandraError('validation', `The release "${release.title}" has no documents to publish.`)
      await assertMay(ctx, PUBLISH_RELEASES, release.documents, 'publish this release')
      try {
        const result = (await ctx.call('documents.publish', {
          documents: release.documents.map((id) => ({ id })),
        })) as { published: Array<{ id: string; rev: string }> }
        // The hook after documents.publish has marked it published.
        const after = (await store.one(release.id))?.release ?? release
        return { release: await infoFor(ctx, after), published: result.published }
      } catch (error) {
        const details = detailsOf(error)
        const applied = Array.isArray(details.applied)
          ? [
              ...new Set(
                (details.applied as unknown[]).filter(
                  (id): id is string => typeof id === 'string' && release.documents.includes(id),
                ),
              ),
            ]
          : []
        const current = await store.one(release.id)
        if (current?.release.state === 'open') {
          const failed: Release = {
            ...current.release,
            lastError: messageOf(error),
            errorCode: codeOf(error),
            updatedAt: iso(),
          }
          if (applied.length) failed.applied = applied
          else delete failed.applied
          await store
            .put((mutations) => ctx.write(mutations, { history: false }), failed, current.rev)
            .catch(() => false)
        }
        if (applied.length)
          throw new VandraError(
            codeOf(error) as VandraError['code'],
            `${messageOf(error)} The store has no transactions, so ${listed(applied)} ${applied.length === 1 ? 'was' : 'were'} published before it stopped and the rest were not.`,
            { details: { ...details, release: release.id, applied } },
          )
        throw error
      }
    },
  })

  const scheduleRelease = defineOperation({
    name: 'releases.schedule',
    description:
      'Publish an open release at a later time, with @vandracms/schedule. The drafts are published as they are then. Refused while publishing it now would fail, so fix what releases.check names first. Give a new time to move it.',
    input: s.object({
      id: ID_INPUT,
      at: s.string().describe('When, as an ISO 8601 time with a zone, such as 2027-01-15T09:00:00Z.'),
    }),
    output: s.object({ release: releaseOutput }),
    permission: PUBLISH_RELEASES,
    mutates: true,
    requires: ['drafts'],
    readsDrafts: true,
    async run(ctx, input) {
      if (!scheduling())
        throw new VandraError(
          'unsupported',
          'Scheduling a release needs @vandracms/schedule. Add schedule() to the plugins, or publish the release now.',
          { details: { missing: ['schedule'] } },
        )
      const { release, rev } = await load(input.id)
      assertOpen(release, 'schedule it')
      if (!release.documents.length)
        throw new VandraError('validation', `The release "${release.title}" has no documents to publish.`)
      await assertMay(ctx, PUBLISH_RELEASES, release.documents, 'schedule this release')
      const ready = await readiness(ctx, release)
      if (!ready.ready)
        throw new VandraError(
          'validation',
          `The release "${release.title}" cannot be scheduled while it could not be published: ${ready.problem}`,
          { details: { problems: ready.problems, publishWith: ready.publishWith }, path: ['id'] },
        )
      const { schedule: entry } = (await ctx.call(SCHEDULE_PUBLISH, {
        documents: release.documents,
        at: input.at,
        ...(release.schedule ? { id: release.schedule } : {}),
      })) as { schedule: { id: string; at: string } }
      const next: Release = { ...release, schedule: entry.id, publishAt: entry.at, updatedAt: iso() }
      delete next.lastError
      delete next.errorCode
      delete next.applied
      await save(ctx, next, rev, release.documents)
      return { release: await infoFor(ctx, next) }
    },
  })

  const unschedule = defineOperation({
    name: 'releases.unschedule',
    description:
      'Take the time off a scheduled release. It stays open, to be published by hand or scheduled again.',
    input: s.object({ id: ID_INPUT }),
    output: s.object({ release: releaseOutput }),
    permission: PUBLISH_RELEASES,
    mutates: true,
    async run(ctx, input) {
      const { release, rev } = await load(input.id)
      assertOpen(release, 'change its schedule')
      if (!release.schedule && !release.publishAt) return { release: await infoFor(ctx, release) }
      await cancelSchedule(ctx, release)
      const next: Release = { ...release, updatedAt: iso() }
      delete next.schedule
      delete next.publishAt
      await save(ctx, next, rev, release.documents)
      return { release: await infoFor(ctx, next) }
    },
  })

  const archive = defineOperation({
    name: 'releases.archive',
    description:
      'Put a release away. An open one is given up: its schedule is cancelled, and its documents keep their drafts and are free to be published on their own or put in another release. A published one leaves the list of current releases.',
    input: s.object({ id: ID_INPUT }),
    output: s.object({ release: releaseOutput }),
    permission: EDIT_RELEASES,
    mutates: true,
    async run(ctx, input) {
      const { release, rev } = await load(input.id)
      if (release.state === 'archived') return { release: await infoFor(ctx, release) }
      if (release.state === 'open' && release.schedule) {
        ctx.access.require(PUBLISH_RELEASES)
        await cancelSchedule(ctx, release)
      }
      const next: Release = { ...release, state: 'archived', archivedAt: iso(), updatedAt: iso() }
      delete next.schedule
      delete next.publishAt
      await save(ctx, next, rev, release.state === 'open' ? release.documents : [])
      return { release: await infoFor(ctx, next) }
    },
  })

  // --- Hooks ------------------------------------------------------------------

  /** The ids a publish, or a publish schedule, is for. */
  function idsOf(call: HookCall): string[] {
    const documents = (call.input as { documents?: unknown } | null)?.documents
    if (!Array.isArray(documents)) return []
    return documents.flatMap((entry) =>
      typeof entry === 'string'
        ? [entry]
        : typeof (entry as { id?: unknown })?.id === 'string'
          ? [(entry as { id: string }).id]
          : [],
    )
  }

  /**
   * A document in an open release is published with the whole release, or
   * not at all until it is taken out. The refusal names the release's other
   * documents as `publishWith`, which the Studio offers to publish with it.
   */
  async function guard(call: HookCall) {
    const ids = new Set(idsOf(call))
    if (!ids.size) return
    for (const { release } of await store.all()) {
      if (release.state !== 'open') continue
      const inside = release.documents.find((id) => ids.has(id))
      if (inside === undefined) continue
      const others = release.documents.filter((id) => !ids.has(id))
      if (!others.length) continue
      const doing = call.operation === SCHEDULE_PUBLISH ? 'scheduled' : 'published'
      throw new VandraError(
        'conflict',
        `"${inside}" is in the release "${release.title}", which publishes it with ${others.length === 1 ? 'one other document' : `${others.length} other documents`}. Publish the release, or take "${inside}" out of it to have it ${doing} on its own.`,
        {
          details: {
            reason: 'in_release',
            id: inside,
            release: release.id,
            title: release.title,
            publishWith: others,
          },
        },
      )
    }
  }

  /** After a publish that took a whole release, by any route, the release is published. */
  async function published(call: HookCall) {
    if ((call.input as { dryRun?: unknown } | null)?.dryRun === true) return
    const ids = new Set(idsOf(call))
    if (!ids.size) return
    for (const { release, rev } of await store.all()) {
      if (release.state !== 'open' || !release.documents.length) continue
      if (!release.documents.every((id) => ids.has(id))) continue
      const now = iso()
      const next: Release = {
        ...release,
        state: 'published',
        publishedAt: now,
        publishedBy: call.actor.id,
        ...(call.actor.name ? { publishedByName: call.actor.name } : {}),
        updatedAt: now,
      }
      delete next.lastError
      delete next.errorCode
      delete next.applied
      // Published by hand before its time: its schedule must not publish the drafts made after.
      // At or past the time, this publish is the schedule's own run, which finishes the entry itself.
      if (release.schedule && release.publishAt !== undefined && release.publishAt > now) {
        try {
          await cancelSchedule(
            {
              call: (name, input) => call.core.call(name as never, input as never, { actor: call.actor }),
            } as Pick<OperationContext, 'call'>,
            release,
          )
        } catch {}
      }
      delete next.schedule
      await store.put(hookWrite(call.operation), next, rev)
      bound().engine.invalidate([release.id])
    }
  }

  /** A document that is gone leaves its release. */
  async function gone(call: HookCall) {
    const id = (call.input as { id?: unknown } | null)?.id
    if (typeof id !== 'string') return
    const left = [
      ...(await call.core.store.get([id], { perspective: 'published' })),
      ...(call.core.capabilities.drafts ? await call.core.store.get([id], { perspective: 'draft' }) : []),
    ]
    if (left.some(Boolean)) return
    const holding = await store.holding(id)
    if (!holding) return
    const next: Release = {
      ...holding.release,
      documents: holding.release.documents.filter((one) => one !== id),
      updatedAt: iso(),
    }
    const wasScheduled = holding.release.schedule
    if (!next.documents.length) {
      delete next.schedule
      delete next.publishAt
    }
    await store.put(hookWrite(call.operation), next, holding.rev)
    bound().engine.invalidate([next.id])
    if (!wasScheduled) return
    // The schedule follows, as whoever deleted it. If they may not, the schedule fails when due and says why.
    const asCaller = {
      call: (name: string, input: unknown) =>
        call.core.call(name as never, input as never, { actor: call.actor }),
    } as Pick<OperationContext, 'call'>
    try {
      if (next.documents.length)
        await asCaller.call(SCHEDULE_PUBLISH, {
          documents: next.documents,
          at: next.publishAt,
          id: wasScheduled,
        })
      else await cancelSchedule(asCaller, holding.release)
    } catch {}
  }

  return definePlugin({
    name: PLUGIN_NAME,
    prefix: PREFIX,
    schema: { import: SCHEMA_IMPORT },
    operations: [
      list,
      get,
      check,
      create,
      update,
      add,
      remove,
      preview,
      publish,
      scheduleRelease,
      unschedule,
      archive,
    ],
    hooks: {
      name: PLUGIN_NAME,
      operations: ['documents.publish', SCHEDULE_PUBLISH, 'documents.delete', 'documents.discardDraft'],
      async before(call) {
        if (call.operation === 'documents.publish' || call.operation === SCHEDULE_PUBLISH) await guard(call)
      },
      async after(call) {
        if (call.operation === 'documents.publish') await published(call)
        else if (call.operation === 'documents.delete' || call.operation === 'documents.discardDraft')
          await gone(call)
      },
    },
    setup(context) {
      core = context.core
    },
    access: {
      // Releases are read and written through the plugin's operations, which apply each document's own rules.
      read: (actor, type) => type !== RELEASE_TYPE || actor.id === self,
      write: (actor, _operation, doc) => doc.type !== RELEASE_TYPE || actor.id === self,
    },
  })
}
