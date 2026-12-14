/**
 * Actor names for history. Auth plugins turn stored ids such as
 * `github:1234` back into names (spec section 03). The Studio reaches them
 * through the `actors.resolve` operation, asked once per id and remembered.
 * Without that operation every id is shown as it is, except the Studio's own
 * actor, whose name `system.info` gives.
 */
import type { StudioAdapter } from './adapter.js'
import { toStudioError } from './adapter.js'
import type { ActorProfileLike } from './history.js'

export interface ActorProfile extends ActorProfileLike {
  avatarUrl?: string
}

export class ActorNames {
  private readonly known = new Map<string, ActorProfile>()
  private readonly asked = new Set<string>()
  private available = true

  constructor(private readonly adapter: StudioAdapter) {}

  /** What is known so far. */
  get profiles(): ReadonlyMap<string, ActorProfile> {
    return this.known
  }

  /** Ask for the ids not asked about before. Never rejects: names are decoration. */
  async resolve(ids: readonly string[]): Promise<ReadonlyMap<string, ActorProfile>> {
    const missing = [...new Set(ids)].filter((id) => !this.asked.has(id))
    if (!this.available || missing.length === 0) return this.known
    for (const id of missing) this.asked.add(id)
    try {
      for (let start = 0; start < missing.length; start += 100) {
        const answer = (await this.adapter.call('actors.resolve', {
          ids: missing.slice(start, start + 100),
        })) as {
          actors?: ActorProfile[]
        }
        for (const profile of answer.actors ?? [])
          if (profile && typeof profile.id === 'string') this.known.set(profile.id, profile)
      }
    } catch (error) {
      const failed = toStudioError(error)
      // The server has no such operation: stop asking. Anything else may pass, so ask again next time.
      if (failed.code === 'not_found' && failed.details?.operation === 'actors.resolve')
        this.available = false
      else for (const id of missing) this.asked.delete(id)
    }
    return this.known
  }
}
