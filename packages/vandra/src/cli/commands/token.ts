/**
 * `vandra token` (spec sections 10 and 11): create, list and revoke the API
 * tokens `@vandracms/auth-token` keeps in the store. It calls the plugin's own
 * operations as the local actor against the configured store, so a token for
 * a hosted server is made from a machine that can reach its store.
 */
import type { Actor, Host } from '@vandracms/core'
import { describeError, Failed, type Io, isVandraErrorLike, plural, UsageError } from '../io.js'

export const TOKEN_SCOPES = ['read', 'draft', 'write'] as const

export interface TokenInfo {
  id: string
  name: string
  scope: string
  types?: string[]
  createdBy?: string
  createdAt?: string
  expiresAt?: string
  revokedAt?: string
}

export interface TokenOptions {
  /** `create`, `list` or `revoke`, and for `revoke` the token's id. */
  args: readonly string[]
  name?: string
  scope?: string
  /** Document types, separated by commas. */
  types?: string
  /** Days until the token stops working. */
  expires?: string
  json?: boolean
}

const USAGE =
  'Use `vandra token create --name <what it is for>`, `vandra token list` or `vandra token revoke <id>`.'

async function call<T>(host: Host, actor: Actor, name: string, input: unknown): Promise<T> {
  try {
    return (await host.core.call(name, input, { actor })) as T
  } catch (error) {
    if (isVandraErrorLike(error) && error.code === 'not_found' && error.message.includes('operation named'))
      throw new UsageError(
        'This project keeps no API tokens. Add `tokenAuth()` from @vandracms/auth-token to `plugins` in the config and `tokenSchema()` to the schema.',
      )
    throw error
  }
}

function state(token: TokenInfo, now: number): string {
  if (token.revokedAt) return `revoked ${token.revokedAt.slice(0, 10)}`
  if (!token.expiresAt) return 'no expiry'
  const day = token.expiresAt.slice(0, 10)
  return Date.parse(token.expiresAt) <= now ? `expired ${day}` : `expires ${day}`
}

export async function token(host: Host, actor: Actor, io: Io, options: TokenOptions): Promise<void> {
  const [action, id, ...extra] = options.args
  if (action !== 'create' && action !== 'list' && action !== 'revoke') throw new UsageError(USAGE)
  if (extra.length || (action !== 'revoke' && id !== undefined))
    throw new UsageError(`Unexpected argument "${extra.at(-1) ?? id}". ${USAGE}`)
  if (action !== 'create')
    for (const [flag, value] of Object.entries({
      name: options.name,
      scope: options.scope,
      types: options.types,
      expires: options.expires,
    }))
      if (value !== undefined) throw new UsageError(`\`vandra token ${action}\` does not take --${flag}.`)

  try {
    if (action === 'create') {
      const name = options.name?.trim()
      if (!name)
        throw new UsageError('Say what the token is for, as `vandra token create --name "Build server"`.')
      if (options.scope !== undefined && !(TOKEN_SCOPES as readonly string[]).includes(options.scope))
        throw new UsageError(`--scope must be one of ${TOKEN_SCOPES.join(', ')}, not "${options.scope}".`)
      const types = options.types
        ?.split(',')
        .map((type) => type.trim())
        .filter(Boolean)
      let expiresInDays: number | undefined
      if (options.expires !== undefined) {
        expiresInDays = Number(options.expires)
        if (!Number.isInteger(expiresInDays) || expiresInDays < 1 || expiresInDays > 3650)
          throw new UsageError(`--expires is a number of days from 1 to 3650, not "${options.expires}".`)
      }
      const created = await call<{ token: string; info: TokenInfo }>(host, actor, 'authToken.create', {
        name,
        ...(options.scope !== undefined ? { scope: options.scope } : {}),
        ...(types?.length ? { types } : {}),
        ...(expiresInDays !== undefined ? { expiresInDays } : {}),
      })
      if (options.json) {
        io.out(JSON.stringify(created, null, 2))
        return
      }
      const limits = created.info.types?.length ? `, for ${created.info.types.join(', ')}` : ''
      io.err(
        `Created the token "${created.info.name}" (${created.info.id}): scope ${created.info.scope}${limits}, ${state(created.info, Date.now())}.`,
      )
      io.err('This is the only time it is shown. Only its hash is kept.')
      // Alone on stdout, so `vandra token create ... > file` holds the token and nothing else.
      io.out(created.token)
      return
    }

    if (action === 'list') {
      const { tokens } = await call<{ tokens: TokenInfo[] }>(host, actor, 'authToken.list', {})
      if (options.json) {
        io.out(JSON.stringify(tokens, null, 2))
        return
      }
      if (tokens.length === 0) {
        io.out('There are no API tokens. Make one with `vandra token create --name <what it is for>`.')
        return
      }
      io.out(`${plural(tokens.length, 'API token')}:`)
      const now = Date.now()
      for (const one of tokens) {
        const limits = one.types?.length ? `, ${one.types.join(', ')} only` : ''
        io.out(`  ${one.id}  ${one.name}: ${one.scope}${limits}, ${state(one, now)}`)
      }
      return
    }

    if (!id)
      throw new UsageError(
        'Name the token, as `vandra token revoke <id>`. `vandra token list` shows the ids.',
      )
    const { info } = await call<{ info: TokenInfo }>(host, actor, 'authToken.revoke', { id })
    if (options.json) io.out(JSON.stringify(info, null, 2))
    else io.out(`Revoked the token "${info.name}" (${info.id}). It no longer works.`)
  } catch (error) {
    if (error instanceof UsageError) throw error
    io.err(describeError(error))
    throw new Failed('token failed')
  }
}
