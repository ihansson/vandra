/**
 * What the token screen knows without React: the operations it calls and how
 * a token's state is worded. Kept apart so it is tested without a browser.
 */
import type { TokenScope } from '../schema.js'

/** A token as `authToken.list` reports it: never the token itself, nor its hash. */
export interface TokenInfo {
  id: string
  name: string
  scope: TokenScope
  types?: string[]
  createdBy?: string
  createdAt?: string
  expiresAt?: string
  revokedAt?: string
}

export interface NewToken {
  name: string
  scope: TokenScope
  types?: string[]
  expiresInDays?: number
}

/** The one method of the Studio's `api` this screen uses: plugin operations go through `call`. */
export interface TokensApi {
  call(name: string, input?: unknown): Promise<unknown>
}

export async function listTokens(api: TokensApi): Promise<TokenInfo[]> {
  const { tokens } = (await api.call('authToken.list', {})) as { tokens: TokenInfo[] }
  // Working tokens first, then the newest.
  return [...tokens].sort(
    (a, b) =>
      Number(Boolean(a.revokedAt)) - Number(Boolean(b.revokedAt)) ||
      (b.createdAt ?? '').localeCompare(a.createdAt ?? '') ||
      a.id.localeCompare(b.id),
  )
}

export async function createToken(
  api: TokensApi,
  input: NewToken,
): Promise<{ token: string; info: TokenInfo }> {
  return (await api.call('authToken.create', {
    name: input.name.trim(),
    scope: input.scope,
    ...(input.types?.length ? { types: input.types } : {}),
    ...(input.expiresInDays !== undefined ? { expiresInDays: input.expiresInDays } : {}),
  })) as { token: string; info: TokenInfo }
}

export async function revokeToken(api: TokensApi, id: string): Promise<TokenInfo> {
  return ((await api.call('authToken.revoke', { id })) as { info: TokenInfo }).info
}

export type TokenState = 'active' | 'expired' | 'revoked'

export function tokenState(token: TokenInfo, now: number): TokenState {
  if (token.revokedAt) return 'revoked'
  return token.expiresAt && Date.parse(token.expiresAt) <= now ? 'expired' : 'active'
}

const day = (iso: string) => iso.slice(0, 10)

/** A token's state in words, such as "Expires 2027-01-14". */
export function describeState(token: TokenInfo, now: number): string {
  const state = tokenState(token, now)
  if (state === 'revoked') return `Revoked ${day(token.revokedAt!)}`
  if (state === 'expired') return `Expired ${day(token.expiresAt!)}`
  return token.expiresAt ? `Expires ${day(token.expiresAt)}` : 'No expiry'
}

/** What each scope adds to the one before it. */
export const SCOPE_HELP: Record<TokenScope, string> = {
  read: 'It reads published content.',
  draft: 'It reads and writes drafts.',
  write: 'It publishes, unpublishes and deletes.',
}

/** The message of whatever a call threw, with the usual reason spelt out. */
export function problemOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code
  const message = error instanceof Error ? error.message : String(error)
  if (code === 'not_found' && message.includes('operation named'))
    return 'This server keeps no API tokens. Add tokenAuth() from @vandra/auth-token to the config and tokenSchema() to the schema.'
  return message
}

/** How long a new token lasts, as the form offers it. */
export const EXPIRY_OPTIONS = [
  { value: 'never', label: 'Never expires' },
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
  { value: '365', label: 'A year' },
] as const
