/**
 * `vandra publish` (spec sections 09 and 11): publish named drafts, or with
 * `--all` every draft that passes validation. Both go through the
 * `documents.publish` operation, as the Studio and MCP do.
 */
import type { Actor, Host } from '@vandracms/core'
import { describeError, describePath, Failed, type Io, isVandraErrorLike, plural, UsageError } from '../io.js'

export interface PublishOptions {
  ids: string[]
  all?: boolean
  dryRun?: boolean
  force?: boolean
}

export interface Skipped {
  id: string
  reason: string
}

export interface PublishResult {
  published: string[]
  skipped: Skipped[]
}

interface FailedDocument {
  id: string
  issues: Array<{ message: string; path?: unknown[] }>
}

async function draftIds(host: Host): Promise<string[]> {
  const ids: string[] = []
  for await (const doc of host.config.store.list(null, { perspective: 'draft' })) ids.push(doc._id)
  return ids.sort()
}

/**
 * Publish everything that can be. A publish is all or nothing, so each failed
 * attempt names the documents that blocked it; they are set aside and the
 * rest tried again, as a dry run, until a set passes. That set is then
 * published in one call, so documents that refer to each other go together.
 */
async function publishAll(host: Host, actor: Actor, options: PublishOptions): Promise<PublishResult> {
  const skipped: Skipped[] = []
  let ids = await draftIds(host)
  const call = (dryRun: boolean) =>
    host.core.call(
      'documents.publish',
      { documents: ids.map((id) => ({ id })), force: options.force ?? false, dryRun },
      { actor },
    )
  while (ids.length > 0) {
    try {
      await call(true)
      break
    } catch (error) {
      const blocked = blockedBy(error)
      if (!blocked) throw error
      const out = new Set(blocked.map((entry) => entry.id))
      // A blocker that is not in the set would loop for ever.
      if (![...out].some((id) => ids.includes(id))) throw error
      skipped.push(...blocked.filter((entry) => ids.includes(entry.id)))
      ids = ids.filter((id) => !out.has(id))
    }
  }
  if (ids.length === 0) return { published: [], skipped }
  if (options.dryRun) return { published: ids, skipped }
  const { published } = (await call(false)) as { published: Array<{ id: string }> }
  return { published: published.map((entry) => entry.id), skipped }
}

/** The drafts a failed publish names as the reason, with why. */
function blockedBy(error: unknown): Skipped[] | null {
  if (!isVandraErrorLike(error)) return null
  const details = error.details ?? {}
  if (error.code === 'validation' && Array.isArray(details.documents))
    return (details.documents as FailedDocument[]).map(({ id, issues }) => {
      const first = issues[0]
      const at = Array.isArray(first?.path) && first.path.length ? ` at ${describePath(first.path)}` : ''
      const more = issues.length > 1 ? ` (and ${issues.length - 1} more)` : ''
      return { id, reason: `${first?.message ?? 'does not pass validation'}${at}${more}` }
    })
  if (error.code === 'conflict' && typeof details.id === 'string')
    return [
      {
        id: details.id,
        reason:
          details.reason === 'base_changed'
            ? 'the published copy changed after the draft was started. Review it, then publish it with --force'
            : error.message,
      },
    ]
  return null
}

export async function runPublish(host: Host, actor: Actor, options: PublishOptions): Promise<PublishResult> {
  if (options.all) return publishAll(host, actor, options)
  const result = (await host.core.call(
    'documents.publish',
    {
      documents: options.ids.map((id) => ({ id })),
      force: options.force ?? false,
      dryRun: options.dryRun ?? false,
    },
    { actor },
  )) as { published: Array<{ id: string }> }
  return { published: result.published.map((entry) => entry.id), skipped: [] }
}

export async function publish(host: Host, actor: Actor, io: Io, options: PublishOptions): Promise<void> {
  if (options.all && options.ids.length) throw new UsageError('Pass document ids or --all, not both.')
  if (!options.all && !options.ids.length)
    throw new UsageError('Name the documents to publish, as `vandra publish <id> [<id> ...]`, or pass --all.')
  if (!host.config.store.capabilities.drafts)
    throw new UsageError('This store has no drafts: every save is already published.')

  let result: PublishResult
  try {
    result = await runPublish(host, actor, options)
  } catch (error) {
    io.err(`Nothing was published. ${describeError(error)}`)
    throw new Failed('publish failed')
  }
  const verb = options.dryRun ? 'Would publish' : 'Published'
  if (result.published.length)
    io.out(`${verb} ${plural(result.published.length, 'document')}: ${result.published.join(', ')}.`)
  else if (!result.skipped.length) io.out('Nothing to publish: there are no drafts.')
  else io.out('Nothing was published.')
  if (result.skipped.length) {
    io.out(`Left as ${plural(result.skipped.length, 'draft')}:`)
    for (const entry of result.skipped) io.out(`  ${entry.id}: ${entry.reason}`)
  }
}
