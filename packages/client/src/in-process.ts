/**
 * Who an in-process client runs as, and in which host mode. Worked out when
 * the client is made, so a mistake fails at once and not at the first read.
 */
import { type Actor, type HostMode, LOCAL_ACTOR } from '@vandracms/core'

export interface InProcessOptions {
  actor?: Actor | 'local'
  localActor?: Actor
  mode?: HostMode
}

export interface InProcessSetup {
  actor?: Actor
  localActor?: Actor
  mode: HostMode
}

function production(): boolean {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env
  return env?.NODE_ENV === 'production'
}

export function inProcessSetup(options: InProcessOptions): InProcessSetup {
  const localActor = options.localActor ? { localActor: options.localActor } : {}
  if (options.actor === 'local') {
    if (options.mode !== undefined && options.mode !== 'local')
      throw new TypeError(
        `actor: 'local' needs a local host, so it cannot be used with mode "${options.mode}".`,
      )
    // Every reader would see drafts and every write would carry the local
    // user's name, which is right on a developer's machine only.
    if (production())
      throw new TypeError(
        "actor: 'local' is for development, and NODE_ENV is production. Pass a real actor, or none to read published content only.",
      )
    return { mode: 'local', actor: options.localActor ?? LOCAL_ACTOR, ...localActor }
  }
  // Nothing in-process authenticates a request, so a hosted host would only
  // demand an auth plugin it never uses, and a local one would claim the
  // caller is the local user when nobody said so.
  return {
    mode: options.mode ?? 'in-process',
    ...(options.actor ? { actor: options.actor } : {}),
    ...localActor,
  }
}
