/**
 * `@vandracms/schedule`: scheduled publishing (spec section 09). A document's
 * draft is published, or its published copy taken down, at a time someone
 * picked. A static deployment has no clock, so the work is done by
 * `schedule.run`, which any cron can call, a free CI schedule included. A
 * server that keeps running also runs it on a timer of its own.
 *
 * ```ts
 * // vandra.config.ts
 * import { schedule } from '@vandracms/schedule'
 * plugins: [schedule()]
 *
 * // schema.ts
 * import { scheduleSchema } from '@vandracms/schedule/schema'
 * defineSchema({ types: [...], plugins: [scheduleSchema()] })
 * ```
 */
import {
  type Actor,
  type Core,
  defineOperation,
  definePlugin,
  type OperationContext,
  type ServerPlugin,
  s,
  VandraError,
} from '@vandracms/core'
import { type EntryStore, entryStore, type ScheduleEntry, type StoredEntry } from './entries.js'
import {
  ENTRY_TYPE,
  PLUGIN_NAME,
  PREFIX,
  SCHEDULE_ACTIONS,
  SCHEDULE_STATUSES,
  SCHEMA_IMPORT,
  type ScheduleAction,
} from './schema.js'

export type { ScheduleEntry } from './entries.js'
export {
  ENTRY_TYPE,
  SCHEDULE_ACTIONS,
  SCHEDULE_STATUSES,
  type ScheduleAction,
  type ScheduleStatus,
} from './schema.js'

/** The permission `schedule.run` needs: a cron's token, or an admin. */
export const RUN_SCHEDULE = 'schedule.run'
/** Reading and cancelling schedules needs what reading drafts needs. Cancelling also checks the action's own permission. */
export const READ_SCHEDULE = 'documents.readDrafts'

/** Minutes before each retry after an error that may pass, such as a store that did not answer. */
export const DEFAULT_RETRY_DELAYS: readonly number[] = [1, 5, 30]

/** The most documents one schedule holds. */
export const MAX_DOCUMENTS = 50

/** Errors that the same call would meet again: the schedule fails at once rather than retrying. */
const FINAL = new Set([
  'validation',
  'conflict',
  'not_found',
  'forbidden',
  'unauthenticated',
  'unsupported',
  'invalid_schema',
  'invalid_query',
  'already_exists',
])

const ID_ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz'
const MAX_ERROR = 500
/** How long a run holds a schedule while it carries it out. */
const LEASE_MS = 5 * 60_000
/** A timer never waits longer than this, so a clock change or a long sleep is noticed. */
const MAX_WAIT_MS = 60 * 60_000
/** How long the timer waits before it tries again after the store could not be read. */
const TIMER_RETRY_MS = 60_000
/** How far ahead a schedule may be: five years. */
const MAX_AHEAD_MS = 5 * 366 * 86_400_000

export interface ScheduleOptions {
  /**
   * Run what is due on a timer in this process. Default `true`. A timer does
   * not outlive a serverless function: there, call `schedule.run` on a
   * schedule as well, such as every five minutes.
   */
  timer?: boolean
  /** Minutes before each retry after an error that may pass. The number of attempts is one more than its length. */
  retryDelays?: readonly number[]
  /** Days to keep done and failed schedules, so the Studio can show what happened. Default 30. */
  keepDays?: number
  /** The clock in milliseconds, for tests. */
  now?: () => number
  /** Where failures are reported. Default: nowhere, the schedule keeps its last error. */
  onError?: (error: unknown, entry: ScheduleEntry) => void
}

function invalid(message: string): never {
  throw new VandraError('invalid_schema', `Plugin "${PLUGIN_NAME}": ${message}`)
}

function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(20))
  let id = 'sch-'
  for (const byte of bytes) id += ID_ALPHABET[byte % 32]
  return id
}

function message(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, MAX_ERROR)
}

function codeOf(error: unknown): string {
  return typeof (error as { code?: unknown })?.code === 'string'
    ? (error as { code: string }).code
    : 'internal'
}

/** What the person who scheduled it carried, kept so the action runs as them. */
function keptActor(actor: Actor): Actor {
  return {
    id: actor.id,
    kind: actor.kind,
    ...(actor.name !== undefined ? { name: actor.name } : {}),
    claims: JSON.parse(JSON.stringify(actor.claims ?? {})),
  }
}

/** A schedule as callers see it: who scheduled it, but not what their request carried. */
function info(entry: ScheduleEntry) {
  return {
    id: entry.id,
    action: entry.action,
    documents: entry.documents,
    at: entry.at,
    status: entry.status,
    by: { id: entry.actor.id, ...(entry.actor.name ? { name: entry.actor.name } : {}) },
    createdAt: entry.createdAt,
    attempts: entry.attempts,
    ...(entry.status === 'scheduled' && entry.attempts > 0 && entry.leaseUntil
      ? { nextAttemptAt: entry.leaseUntil }
      : {}),
    ...(entry.lastAttemptAt ? { lastAttemptAt: entry.lastAttemptAt } : {}),
    ...(entry.lastError ? { lastError: entry.lastError } : {}),
    ...(entry.errorCode ? { errorCode: entry.errorCode } : {}),
    ...(entry.doneAt ? { doneAt: entry.doneAt } : {}),
  }
}

const entryOutput = s.object({
  id: s.string(),
  action: s.enum(SCHEDULE_ACTIONS),
  documents: s.array(s.string()),
  at: s.string().describe('When it is due, as a UTC datetime.'),
  status: s.enum(SCHEDULE_STATUSES),
  by: s
    .object({ id: s.string(), name: s.string().optional() })
    .describe('Who scheduled it. It runs as them.'),
  createdAt: s.string(),
  attempts: s.number(),
  nextAttemptAt: s.string().optional().describe('Set while it waits to be tried again after an error.'),
  lastAttemptAt: s.string().optional(),
  lastError: s.string().optional(),
  errorCode: s.string().optional(),
  doneAt: s.string().optional(),
})

/** Due: waiting, its time has come, and no run holds it. */
function due(entry: ScheduleEntry, now: string): boolean {
  return entry.status === 'scheduled' && entry.at <= now && (entry.leaseUntil ?? '') <= now
}

/** The time a waiting schedule can next run. */
function nextTime(entry: ScheduleEntry): string {
  return entry.leaseUntil && entry.leaseUntil > entry.at ? entry.leaseUntil : entry.at
}

/**
 * The scheduled publishing plugin. `schedule.publish` and
 * `schedule.unpublish` take a schedule, `schedule.list` and `schedule.cancel`
 * show and remove them, and `schedule.run` carries out what is due.
 */
export function schedule(options: ScheduleOptions = {}): ServerPlugin {
  if (typeof options !== 'object' || options === null) invalid('the options must be an object.')
  const retryDelays = [...(options.retryDelays ?? DEFAULT_RETRY_DELAYS)]
  for (const delay of retryDelays)
    if (!Number.isFinite(delay) || delay < 0) invalid('"retryDelays" must be minutes, none negative.')
  const keepDays = options.keepDays ?? 30
  if (!Number.isFinite(keepDays) || keepDays < 0) invalid('"keepDays" must be a number of days.')
  const useTimer = options.timer ?? true
  const clock = options.now ?? Date.now
  const iso = (ms: number) => new Date(ms).toISOString()

  let core: Core | undefined
  const bound = (): Core => {
    if (core) return core
    throw new VandraError('internal', 'The schedule plugin has not been set up. List it in vandra.config.')
  }
  const entries: EntryStore = entryStore(() => bound().store)

  // --- The timer ---------------------------------------------------------

  let timer: ReturnType<typeof setTimeout> | undefined
  let timerAt = Number.POSITIVE_INFINITY

  function arm(at: number) {
    if (!useTimer || at >= timerAt) return
    if (timer) clearTimeout(timer)
    timerAt = at
    timer = setTimeout(
      () => {
        timer = undefined
        timerAt = Number.POSITIVE_INFINITY
        // After a run that failed as a whole the same entries are still due, so wait before trying again.
        runDue(50).then(rearm, () => arm(clock() + TIMER_RETRY_MS))
      },
      Math.min(MAX_WAIT_MS, Math.max(0, at - clock())),
    )
    ;(timer as { unref?: () => void }).unref?.()
  }

  /** Set the timer for the next waiting schedule. Never rejects: when the store cannot be read it looks again soon. */
  async function rearm(): Promise<void> {
    if (!useTimer || !core) return
    try {
      const waiting = (await entries.all())
        .map(({ entry }) => entry)
        .filter((entry) => entry.status === 'scheduled')
        .map((entry) => Date.parse(nextTime(entry)))
        .sort((a, b) => a - b)
      if (waiting[0] !== undefined) arm(waiting[0])
    } catch {
      arm(clock() + TIMER_RETRY_MS)
    }
  }

  // --- Carrying a schedule out --------------------------------------------

  async function perform(entry: ScheduleEntry): Promise<void> {
    const as = { actor: entry.actor }
    if (entry.action === 'publish') {
      await bound().call('documents.publish', { documents: entry.documents.map((id) => ({ id })) }, as)
      return
    }
    // Unpublishing is one document at a time. A document already gone or already down is no failure.
    for (const id of entry.documents)
      try {
        await bound().call('documents.unpublish', { id }, as)
      } catch (error) {
        if (codeOf(error) !== 'not_found') throw error
      }
  }

  /** One attempt. Saves the outcome over the claim and returns the schedule as it now is. */
  async function attempt({ entry, rev }: StoredEntry): Promise<ScheduleEntry> {
    const started = clock()
    const next: ScheduleEntry = { ...entry, attempts: entry.attempts + 1, lastAttemptAt: iso(started) }
    delete next.lastError
    delete next.errorCode
    try {
      await perform(entry)
      next.status = 'done'
      next.doneAt = iso(clock())
      delete next.leaseUntil
    } catch (error) {
      next.lastError = message(error)
      next.errorCode = codeOf(error)
      const delay = FINAL.has(next.errorCode) ? undefined : retryDelays[next.attempts - 1]
      if (delay === undefined) {
        next.status = 'failed'
        delete next.leaseUntil
      } else next.leaseUntil = iso(clock() + delay * 60_000)
      options.onError?.(error, next)
    }
    // Over the claim's revision: a schedule cancelled or moved meanwhile is left as its owner left it.
    await entries.put(next, next.lastAttemptAt!, rev)
    return next
  }

  async function runDue(limit: number) {
    const now = iso(clock())
    const candidates = (await entries.all())
      .filter(({ entry }) => due(entry, now))
      .sort((a, b) => a.entry.at.localeCompare(b.entry.at) || a.entry.id.localeCompare(b.entry.id))
    const claimed: StoredEntry[] = []
    const leaseUntil = iso(clock() + LEASE_MS)
    for (const { entry, rev } of candidates) {
      if (claimed.length >= limit) break
      const held = { ...entry, leaseUntil }
      // A conflict means another run took it first, or its owner changed it.
      if (!(await entries.put(held, now, rev))) continue
      const stored = await entries.get(entry.id)
      if (stored) claimed.push(stored)
    }
    // One at a time, in time order, so two schedules for one document happen in the order they were set for.
    const done: ScheduleEntry[] = []
    for (const one of claimed) done.push(await attempt(one))

    const before = iso(clock() - keepDays * 86_400_000)
    let pruned = 0
    const all = await entries.all()
    for (const { entry, rev } of all)
      if (entry.status !== 'scheduled' && (entry.doneAt ?? entry.lastAttemptAt ?? entry.at) < before)
        if (await entries.remove(entry.id, rev)) pruned++
    const waiting = all
      .map(({ entry }) => entry)
      .filter((entry) => entry.status === 'scheduled')
      .map(nextTime)
      .sort()

    return {
      attempted: done.length,
      done: done.filter((one) => one.status === 'done').length,
      failed: done.filter((one) => one.status === 'failed').length,
      retrying: done.filter((one) => one.status === 'scheduled').length,
      pruned,
      ...(waiting[0] ? { next: waiting[0] } : {}),
    }
  }

  // --- Checks for the operations ------------------------------------------

  /** Refuses unless the caller may run the action on every document now, by the same rules the Studio asks. */
  async function assertMay(ctx: OperationContext, action: ScheduleAction, ids: readonly string[]) {
    const operation = `documents.${action}`
    for (const id of ids) {
      const answer = (await ctx.call('system.permissions', { id })) as {
        document?: { operations: Record<string, boolean> }
      }
      if (answer.document?.operations[operation] !== true)
        throw new VandraError('forbidden', `You may not ${action} "${id}", so you cannot schedule it.`, {
          details: { operation, id },
        })
    }
  }

  function checkTime(at: string): string {
    const ms = Date.parse(at)
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(at) || Number.isNaN(ms))
      throw new VandraError('validation', `"${at}" is not a time. Give one such as 2027-01-15T09:00:00Z.`, {
        path: ['at'],
      })
    if (ms <= clock())
      throw new VandraError('validation', 'That time has passed. Pick a time in the future.', {
        path: ['at'],
      })
    if (ms - clock() > MAX_AHEAD_MS)
      throw new VandraError('validation', 'A schedule can be at most five years ahead.', { path: ['at'] })
    return iso(ms)
  }

  /** Whether publishing now would work, as a hint: the draft can still change before the time. */
  async function readiness(ctx: OperationContext, action: ScheduleAction, ids: readonly string[]) {
    if (action !== 'publish') return { ready: true as const }
    try {
      await ctx.call('documents.publish', { documents: ids.map((id) => ({ id })), dryRun: true })
      return { ready: true as const }
    } catch (error) {
      return {
        ready: false as const,
        problem: message(error),
        ...(Array.isArray((error as VandraError).details?.publishWith)
          ? { publishWith: (error as VandraError).details!.publishWith as string[] }
          : {}),
      }
    }
  }

  function setOperation(action: ScheduleAction) {
    const verb = action === 'publish' ? 'Publish' : 'Unpublish'
    return defineOperation({
      name: `schedule.${action}`,
      description:
        action === 'publish'
          ? 'Publish the drafts of one or more documents at a later time, together. The draft is published as it is then, so it can still be edited before. It runs as you, and is refused then if you may no longer publish them. Give an id to move an existing schedule.'
          : 'Unpublish one or more documents at a later time, such as an offer that ends. It runs as you, and is refused then if you may no longer unpublish them. Give an id to move an existing schedule.',
      input: s.object({
        documents: s
          .array(s.string().min(1).max(128))
          .min(1)
          .max(MAX_DOCUMENTS)
          .describe(`The document ids, at most ${MAX_DOCUMENTS}.`),
        at: s.string().describe('When, as an ISO 8601 time with a zone, such as 2027-01-15T09:00:00Z.'),
        id: s
          .string()
          .min(1)
          .max(100)
          .optional()
          .describe('A schedule of yours to move, from schedule.list.'),
      }),
      output: s.object({
        schedule: entryOutput,
        ready: s.boolean().describe(`Whether "${verb}" would work now. The content can still change before.`),
        problem: s.string().optional().describe('Why it would not work now.'),
        publishWith: s
          .array(s.string())
          .optional()
          .describe('Unpublished documents these reference, which would have to be published with them.'),
      }),
      permission: `documents.${action}`,
      mutates: true,
      requires: ['drafts'],
      readsDrafts: true,
      async run(ctx, input) {
        const ids = [...new Set(input.documents)]
        const at = checkTime(input.at)
        let previous: StoredEntry | undefined
        if (input.id !== undefined) {
          previous = await entries.get(input.id)
          if (previous?.entry.status !== 'scheduled' || previous.entry.action !== action)
            throw new VandraError('not_found', `There is no waiting ${action} schedule "${input.id}".`)
          // Moving it is taking it off the documents it was for, too.
          await assertMay(ctx, action, previous.entry.documents)
        }
        await assertMay(ctx, action, ids)

        const taken = (await entries.all()).find(
          ({ entry }) =>
            entry.id !== input.id &&
            entry.status === 'scheduled' &&
            entry.action === action &&
            entry.documents.some((id) => ids.includes(id)),
        )
        if (taken)
          throw new VandraError(
            'conflict',
            `"${taken.entry.documents.find((id) => ids.includes(id))}" already has a ${action} schedule, for ${taken.entry.at}. Move that one instead.`,
            { details: { schedule: taken.entry.id, at: taken.entry.at } },
          )

        const now = iso(clock())
        const entry: ScheduleEntry = {
          id: previous?.entry.id ?? newId(),
          action,
          documents: ids,
          at,
          status: 'scheduled',
          actor: keptActor(ctx.actor),
          createdAt: previous?.entry.createdAt ?? now,
          attempts: 0,
        }
        if (previous) {
          if (!(await entries.put(entry, now, previous.rev)))
            throw new VandraError('conflict', 'The schedule changed while you were moving it. Try again.')
        } else await entries.create(entry)
        arm(Date.parse(at))
        return { schedule: info(entry), ...(await readiness(ctx, action, ids)) }
      },
    })
  }

  const list = defineOperation({
    name: 'schedule.list',
    description:
      'Scheduled publishes and unpublishes: waiting ones soonest first, then done and failed ones newest first, with who set them and the last error. Only schedules for documents you can read are listed.',
    input: s.object({
      documentId: s
        .string()
        .min(1)
        .max(128)
        .optional()
        .describe('Only schedules that include this document.'),
      status: s.enum(SCHEDULE_STATUSES).optional(),
      limit: s.number().int().min(1).max(500).optional().describe('Default 100.'),
    }),
    output: s.object({ schedules: s.array(entryOutput) }),
    permission: READ_SCHEDULE,
    mutates: false,
    idempotent: true,
    async run(ctx, input) {
      const found = (await entries.all())
        .map(({ entry }) => entry)
        .filter(
          (entry) =>
            (input.status === undefined || entry.status === input.status) &&
            (input.documentId === undefined || entry.documents.includes(input.documentId)),
        )
        .sort((a, b) =>
          a.status === 'scheduled' || b.status === 'scheduled'
            ? a.status === b.status
              ? a.at.localeCompare(b.at)
              : a.status === 'scheduled'
                ? -1
                : 1
            : b.at.localeCompare(a.at),
        )
      const readable = await readableDocuments(
        ctx,
        found.flatMap((entry) => entry.documents),
      )
      return {
        schedules: found
          .filter((entry) => entry.documents.every((id) => readable.has(id)))
          .slice(0, input.limit ?? 100)
          .map(info),
      }
    },
  })

  const cancel = defineOperation({
    name: 'schedule.cancel',
    description:
      'Cancel a waiting schedule, or remove a done or failed one from the list. Cancelling needs the permission the schedule would use, such as documents.publish.',
    input: s.object({ id: s.string().min(1).max(100) }),
    output: s.object({ id: s.string(), cancelled: s.boolean() }),
    permission: READ_SCHEDULE,
    mutates: true,
    idempotent: true,
    async run(ctx, input) {
      const found = await entries.get(input.id)
      if (!found) return { id: input.id, cancelled: false }
      const { entry, rev } = found
      ctx.access.require(`documents.${entry.action}`)
      // A document deleted since is no reason to keep its schedule.
      const present = await presentDocuments(ctx, entry.documents)
      await assertMay(
        ctx,
        entry.action,
        entry.documents.filter((id) => present.has(id)),
      )
      if (!(await entries.remove(entry.id, rev)))
        throw new VandraError('conflict', 'The schedule is being carried out or changed. Look again.')
      return { id: entry.id, cancelled: true }
    },
  })

  const run = defineOperation({
    name: 'schedule.run',
    description:
      'Carry out the scheduled publishes and unpublishes that are due. Call it on a schedule, such as every five minutes, where the server does not keep running. Also clears done and failed schedules older than the plugin keeps.',
    input: s.object({ limit: s.number().int().min(1).max(500).optional().describe('Default 50.') }),
    output: s.object({
      attempted: s.number(),
      done: s.number(),
      failed: s.number().describe('Given up on in this run.'),
      retrying: s.number().describe('Met an error that may pass, and wait to be tried again.'),
      pruned: s.number(),
      next: s.string().optional().describe('When the next waiting schedule is due.'),
    }),
    permission: RUN_SCHEDULE,
    mutates: true,
    idempotent: true,
    async run(_ctx, input) {
      return runDue(input.limit ?? 50)
    },
  })

  const self = `system:${PLUGIN_NAME}`
  // `@vandracms/auth-token`'s names, written out so that this plugin does not depend on it.
  const TOKEN_REVOKE = 'authToken.revoke'
  const TOKEN_ACTOR_PREFIX = 'token:'
  return definePlugin({
    name: PLUGIN_NAME,
    prefix: PREFIX,
    schema: { import: SCHEMA_IMPORT },
    operations: [setOperation('publish'), setOperation('unpublish'), list, cancel, run],
    hooks: {
      name: PLUGIN_NAME,
      // A schedule runs as whoever set it. When that was an API token and the
      // token is revoked, what it left waiting is cancelled with it. A person
      // who loses a role is not seen from here, which the README says.
      operations: [TOKEN_REVOKE],
      async after(call) {
        const id = (call.input as { id?: unknown } | null)?.id
        if (typeof id !== 'string') return
        for (const { entry, rev } of await entries.all())
          if (entry.status === 'scheduled' && entry.actor.id === `${TOKEN_ACTOR_PREFIX}${id}`)
            await entries.remove(entry.id, rev)
      },
    },
    setup(context) {
      core = context.core
      void rearm()
    },
    access: {
      // Schedules hold who set them, as their request carried them: the plugin's alone.
      read: (actor, type) => type !== ENTRY_TYPE || actor.id === self,
      write: (actor, _operation, doc) => doc.type !== ENTRY_TYPE || actor.id === self,
    },
  })
}

/** The ids that exist in the store at all, read or not. */
async function presentDocuments(ctx: OperationContext, ids: readonly string[]): Promise<Set<string>> {
  const unique = [...new Set(ids)]
  const present = new Set<string>()
  for (const perspective of ctx.capabilities.drafts
    ? (['draft', 'published'] as const)
    : (['published'] as const))
    for (const doc of await ctx.store.get(unique, { perspective })) if (doc) present.add(doc._id)
  return present
}

/**
 * The ids the caller can read, plus those that no longer exist, so a
 * schedule of a deleted document still shows with its error. A document
 * that exists and cannot be read hides the schedule, and says nothing of it.
 */
async function readableDocuments(ctx: OperationContext, ids: readonly string[]): Promise<Set<string>> {
  const unique = [...new Set(ids)]
  const present = await presentDocuments(ctx, unique)
  const readable = new Set(unique.filter((id) => !present.has(id)))
  for (const id of unique.filter((one) => present.has(one))) {
    const answer = (await ctx.call('documents.get', { id, perspective: 'draft' })) as { document: unknown }
    if (answer.document) readable.add(id)
  }
  return readable
}
