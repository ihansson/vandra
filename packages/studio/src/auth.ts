/**
 * Signing in, and a sign-in that runs out mid-edit (spec section 08). The
 * Studio holds no session of its own: the auth plugin's cookie is the
 * session, and `system.info` says who it belongs to. When the cookie expires
 * the next request is anonymous and its operation fails with
 * `unauthenticated`. Nothing typed is lost: the editor keeps its unsaved
 * steps, the Studio asks the person to sign in again in a separate window,
 * and the steps are sent once `system.info` names a person again.
 */
import { type StudioAdapter, toStudioError } from './adapter.js'

export interface SignedInActor {
  id: string
  name?: string
  anonymous: boolean
}

export interface SignInState {
  /** Who the Studio runs as. */
  actor: SignedInActor
  /** The sign-in ran out, and no one has signed in again yet. */
  expired: boolean
  /** Goes up every time someone signs in again after it ran out. */
  epoch: number
  /**
   * Who was signed in before, when the person who signed in again is someone
   * else. Changes kept from before are theirs, so an editor asks before it
   * saves them under the new name.
   */
  previous?: SignedInActor
}

/** The name of the window a login opens in, so the Studio in it knows to report back and close. */
export const LOGIN_WINDOW = 'vandra-login'
/** What the Studio in that window posts to the one that opened it. */
export const SIGNED_IN_MESSAGE = 'vandra:signed-in'

export class SignInWatch {
  private state: SignInState = { actor: { id: 'anonymous', anonymous: true }, expired: false, epoch: 0 }
  private readonly listeners = new Set<() => void>()
  private checking: Promise<boolean> | undefined
  /** Whether a running out is possible at all: someone signed in through a login. */
  private watching = false

  constructor(private readonly adapter: StudioAdapter) {}

  getState = (): SignInState => this.state

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private update(patch: Partial<SignInState>): void {
    this.state = { ...this.state, ...patch }
    for (const listener of this.listeners) listener()
  }

  /** What `system.info` said at start. Only a person signed in through a login can run out. */
  started(actor: SignedInActor, logins: number): void {
    this.watching = !actor.anonymous && logins > 0
    this.update({ actor })
  }

  /** The adapter the Studio uses: the same calls, watched for a sign-in that ran out. */
  wrap(): StudioAdapter {
    const watched: StudioAdapter = {
      call: async (operation, input) => {
        try {
          return await this.adapter.call(operation, input)
        } catch (error) {
          const failed = toStudioError(error)
          if (failed.code === 'unauthenticated') this.expire()
          throw failed
        }
      },
    }
    if (this.adapter.watch) watched.watch = this.adapter.watch.bind(this.adapter)
    if (this.adapter.transfer) watched.transfer = this.adapter.transfer.bind(this.adapter)
    if (this.adapter.loginUrl) watched.loginUrl = this.adapter.loginUrl.bind(this.adapter)
    if (this.adapter.logout) watched.logout = this.adapter.logout.bind(this.adapter)
    return watched
  }

  /** A call was refused for want of a sign-in. */
  expire(): void {
    if (this.watching && !this.state.expired) this.update({ expired: true })
  }

  /**
   * Ask `system.info` who the Studio runs as now. True when it is a person
   * again, in which case the editors send what they kept.
   */
  check(): Promise<boolean> {
    this.checking ??= (async () => {
      try {
        const info = (await this.adapter.call('system.info', {})) as { actor: SignedInActor }
        const { id, name, anonymous } = info.actor
        if (anonymous) return false
        const actor: SignedInActor = { id, anonymous, ...(name !== undefined ? { name } : {}) }
        if (this.state.expired) {
          const was = this.state.actor
          const { previous: _before, ...rest } = this.state
          this.state = {
            ...rest,
            actor,
            expired: false,
            epoch: this.state.epoch + 1,
            ...(!was.anonymous && was.id !== id ? { previous: was } : {}),
          }
          for (const listener of this.listeners) listener()
        } else this.update({ actor })
        return true
      } catch {
        return false
      } finally {
        this.checking = undefined
      }
    })()
    return this.checking
  }

  /** Where a login's button leads, coming back to `back` afterwards. */
  loginHref(start: string, back: string): string {
    const resolved = this.adapter.loginUrl ? this.adapter.loginUrl(start) : start
    const url = new URL(resolved, globalThis.location?.href ?? 'http://localhost/')
    // A hint for the plugin. A plugin that has no use for it ignores it.
    if (!url.searchParams.has('return')) url.searchParams.set('return', back)
    return url.href
  }

  /**
   * End the session: a POST to each logout route `system.info` lists, since
   * the Studio cannot tell which login the session came from. Resolves true
   * when one of them answered. The caller then starts the Studio again,
   * which shows the login screen.
   */
  async signOut(logouts: readonly string[]): Promise<boolean> {
    const { adapter } = this
    if (!adapter.logout) return false
    let ended = false
    // One at a time; a route that is not reachable leaves the others to end the session.
    for (const path of logouts) if (await adapter.logout(path)) ended = true
    return ended
  }
}
