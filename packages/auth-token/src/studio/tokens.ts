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

/** Writes a date for people. The Studio passes its locale's; outside one it is the ISO day. */
export type DateWriter = (iso: string) => string

const isoDay: DateWriter = (iso) => iso.slice(0, 10)

/** The screen's words, in English. A Studio translates them under the same keys. */
export const AUTH_TOKEN_ENGLISH = {
  'auth-token.title': 'API tokens',
  'auth-token.intro':
    'A token lets an agent, a build or another server call this one, sent as Authorization: Bearer. Only people can make or revoke tokens, and a token cannot do more than the person who made it.',
  'auth-token.failed': 'That did not work',
  'auth-token.missing':
    'This server keeps no API tokens. Add tokenAuth() from @vandracms/auth-token to the config and tokenSchema() to the schema.',
  'auth-token.column.token': 'Token',
  'auth-token.column.scope': 'Scope',
  'auth-token.scopeName.read': 'Read',
  'auth-token.scopeName.draft': 'Draft',
  'auth-token.scopeName.write': 'Write',
  'auth-token.column.state': 'State',
  'auth-token.column.created': 'Made',
  'auth-token.column.actions': 'Actions',
  'auth-token.typesOnly': '{types} only',
  'auth-token.everyType': 'every type',
  'auth-token.madeBy': '{date} by {person}',
  'auth-token.revoke': 'Revoke',
  'auth-token.revokeNamed': 'Revoke {name}',
  'auth-token.state.revoked': 'Revoked {date}',
  'auth-token.state.expired': 'Expired {date}',
  'auth-token.state.expires': 'Expires {date}',
  'auth-token.state.noExpiry': 'No expiry',
  'auth-token.scope.read': 'It reads published content.',
  'auth-token.scope.draft': 'It reads and writes drafts.',
  'auth-token.scope.write': 'It publishes, unpublishes and deletes.',
  'auth-token.scopeSummary': '{scope}: {help}',
  'auth-token.expiry.never': 'Never expires',
  'auth-token.expiry.days': { one: '{count} day', other: '{count} days' },
  'auth-token.expiry.year': 'A year',
  'auth-token.created': 'The token “{name}” was created. Copy it now: it is not shown again.',
  'auth-token.copy': 'Copy the token',
  'auth-token.copied': 'Copied',
  'auth-token.stored': 'I have stored it',
  'auth-token.new': 'New token',
  'auth-token.purpose': 'What it is for',
  'auth-token.purposePlaceholder': 'Build server',
  'auth-token.lasts': 'Lasts',
  'auth-token.onlyTypes': 'Only these types',
  'auth-token.onlyTypesHelp': 'Leave every box empty for a token that reaches every type.',
  'auth-token.create': 'Create the token',
  'auth-token.list': 'Tokens',
  'auth-token.loading': 'Reading the tokens…',
  'auth-token.empty': 'No tokens yet',
  'auth-token.emptyHelp': 'Make one above for a build, an agent or another server.',
  'auth-token.confirmNamed': 'Revoke “{name}”?',
  'auth-token.confirm': 'Revoke the token?',
  'auth-token.confirmHelp':
    'It stops working at once, and that cannot be undone. The record stays, so history still shows its name.',
  'auth-token.keep': 'Keep it',
  'auth-token.revokeToken': 'Revoke the token',
} as const

export type AuthTokenStringKey = keyof typeof AUTH_TOKEN_ENGLISH

/** Words a message by its key, as a Studio's `strings.t` does. */
export type Say = (key: AuthTokenStringKey, values?: Record<string, string | number>) => string

/** The English, for use outside a Studio. */
export const english: Say = (key, values = {}) => {
  const message: string | { one: string; other: string } = AUTH_TOKEN_ENGLISH[key]
  const text = typeof message === 'string' ? message : values.count === 1 ? message.one : message.other
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in values ? String(values[name]) : whole))
}

/** A token's state in words, such as "Expires 14 Jan 2027". */
export function describeState(
  token: TokenInfo,
  now: number,
  say: Say = english,
  day: DateWriter = isoDay,
): string {
  const state = tokenState(token, now)
  if (state === 'revoked') return say('auth-token.state.revoked', { date: day(token.revokedAt!) })
  if (state === 'expired') return say('auth-token.state.expired', { date: day(token.expiresAt!) })
  return token.expiresAt
    ? say('auth-token.state.expires', { date: day(token.expiresAt) })
    : say('auth-token.state.noExpiry')
}

/** The message of whatever a call threw, with the usual reason spelt out. */
export function problemOf(error: unknown, say: Say = english): string {
  const code = (error as { code?: unknown } | null)?.code
  const message = error instanceof Error ? error.message : String(error)
  if (code === 'not_found' && message.includes('operation named')) return say('auth-token.missing')
  return message
}

/**
 * Names for the people who made the tokens, from the `actors.resolve`
 * operation. Never rejects: a name is decoration, and an id nobody knows is
 * shown as it is.
 */
export async function resolveNames(api: TokensApi, ids: readonly string[]): Promise<Map<string, string>> {
  const names = new Map<string, string>()
  const wanted = [...new Set(ids)].slice(0, 100)
  if (wanted.length === 0) return names
  try {
    const { actors } = (await api.call('actors.resolve', { ids: wanted })) as {
      actors?: { id: string; name?: string }[]
    }
    for (const actor of actors ?? []) if (actor?.name) names.set(actor.id, actor.name)
  } catch {
    // No such operation, or no right to read names: ids it is.
  }
  return names
}

/** How long a new token lasts, as the form offers it. */
export function expiryOptions(say: Say = english) {
  return [
    { value: 'never', label: say('auth-token.expiry.never') },
    { value: '30', label: say('auth-token.expiry.days', { count: 30 }) },
    { value: '90', label: say('auth-token.expiry.days', { count: 90 }) },
    { value: '365', label: say('auth-token.expiry.year') },
  ]
}
