/**
 * The API tokens screen on the Studio's rail: the tokens there are, a form
 * that makes one and shows it once, and a button that revokes one. It calls
 * the plugin's own operations, so the server decides who may do any of it.
 */
import type { SchemaManifest } from '@vandracms/core'
import {
  Badge,
  Banner,
  Button,
  Checkbox,
  DataTable,
  Dialog,
  EmptyState,
  Field,
  Inline,
  Select,
  Stack,
  TextInput,
  type Tone,
  useStrings,
} from '@vandracms/ui'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { SCOPES, type TokenScope } from '../schema.js'
import {
  AUTH_TOKEN_ENGLISH,
  createToken,
  type DateWriter,
  describeState,
  expiryOptions,
  listTokens,
  problemOf,
  resolveNames,
  revokeToken,
  type Say,
  type TokenInfo,
  type TokenState,
  type TokensApi,
  tokenState,
} from './tokens.js'

/** What the Studio hands a tool, written out so this package never imports `@vandracms/studio` (spec section 11). */
export interface TokensToolProps {
  manifest: SchemaManifest
  api: TokensApi
}

const CSS = `
.vat { display: flex; flex-direction: column; gap: var(--vs-space-4); padding: var(--vs-space-1) 0; }
.vat h1 { margin: 0; }
.vat-muted { color: var(--vs-text-muted); font-size: var(--vs-text-sm); margin: 0; }
.vat-id { font-family: var(--vs-font-mono); font-size: var(--vs-text-sm); }
.vat-secret { font-family: var(--vs-font-mono); font-size: var(--vs-text-sm); overflow-wrap: anywhere; user-select: all;
  padding: var(--vs-space-2) var(--vs-space-3); border: 1px solid var(--vs-border); border-radius: var(--vs-radius-sm); background: var(--vs-surface-sunken); }
.vat-types { display: flex; flex-wrap: wrap; gap: var(--vs-space-2) var(--vs-space-4); }
`

const TONE: Record<TokenState, Tone> = { active: 'ok', expired: 'warn', revoked: 'neutral' }

/** The Studio's strings in its locale, with this plugin's English under them, and its way of writing a date. */
function useSay(): Say {
  return useStrings(AUTH_TOKEN_ENGLISH).t
}

function useDay(): DateWriter {
  const strings = useStrings(AUTH_TOKEN_ENGLISH)
  return useMemo(() => (iso: string) => strings.date(iso, { dateStyle: 'medium' }), [strings])
}

/** A scope as people read it: "Read", "Draft", "Write". */
const scopeName = (scope: TokenScope, say: Say) => say(`auth-token.scopeName.${scope}`)

/** The table of tokens. Revoked ones stay listed, since history still names them. */
export function TokenTable({
  tokens,
  now,
  names,
  onRevoke,
}: {
  tokens: readonly TokenInfo[]
  now: number
  /** People's names by actor id. An id without one is shown as it is. */
  names?: ReadonlyMap<string, string>
  onRevoke?: (token: TokenInfo) => void
}) {
  const say = useSay()
  const day = useDay()
  return (
    <DataTable
      rows={[...tokens]}
      rowKey={(token) => token.id}
      columns={[
        {
          key: 'name',
          header: say('auth-token.column.token'),
          rowHeader: true,
          cell: (token) => (
            <Stack gap={1}>
              <span>{token.name}</span>
              <span className="vat-id">{token.id}</span>
            </Stack>
          ),
        },
        {
          key: 'scope',
          header: say('auth-token.column.scope'),
          cell: (token) => (
            <Stack gap={1}>
              <span>{scopeName(token.scope, say)}</span>
              <span className="vat-muted">
                {token.types?.length
                  ? say('auth-token.typesOnly', { types: token.types.join(', ') })
                  : say('auth-token.everyType')}
              </span>
            </Stack>
          ),
        },
        {
          key: 'state',
          header: say('auth-token.column.state'),
          cell: (token) => {
            const state = tokenState(token, now)
            return (
              <Badge tone={TONE[state]} data-state={state}>
                {describeState(token, now, say, day)}
              </Badge>
            )
          },
        },
        {
          key: 'created',
          header: say('auth-token.column.created'),
          cell: (token) => (
            <span className="vat-muted">
              {token.createdAt && token.createdBy
                ? say('auth-token.madeBy', {
                    date: day(token.createdAt),
                    person: names?.get(token.createdBy) ?? token.createdBy,
                  })
                : token.createdAt
                  ? day(token.createdAt)
                  : ''}
            </span>
          ),
        },
        {
          key: 'actions',
          header: <span className="vs-visually-hidden">{say('auth-token.column.actions')}</span>,
          cell: (token) =>
            onRevoke && !token.revokedAt ? (
              <Button
                size="sm"
                variant="quiet"
                aria-label={say('auth-token.revokeNamed', { name: token.name })}
                onClick={() => onRevoke(token)}
              >
                {say('auth-token.revoke')}
              </Button>
            ) : null,
        },
      ]}
    />
  )
}

/** The token, shown once. Only its hash is kept, so there is no way to show it again. */
export function CreatedToken({
  token,
  name,
  onCopy,
  onDone,
  copied,
}: {
  token: string
  name: string
  onCopy?: () => void
  onDone?: () => void
  copied?: boolean
}) {
  const say = useSay()
  return (
    <Banner
      tone="ok"
      title={say('auth-token.created', { name })}
      data-testid="created-token"
      actions={
        <Inline gap={2}>
          {onCopy ? (
            <Button size="sm" variant="primary" onClick={onCopy}>
              {copied ? say('auth-token.copied') : say('auth-token.copy')}
            </Button>
          ) : null}
          {onDone ? (
            <Button size="sm" onClick={onDone}>
              {say('auth-token.stored')}
            </Button>
          ) : null}
        </Inline>
      }
    >
      <div className="vat-secret">{token}</div>
    </Banner>
  )
}

export function TokensTool({ api, manifest }: TokensToolProps) {
  const say = useSay()
  const [tokens, setTokens] = useState<TokenInfo[] | undefined>()
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map())
  const [problem, setProblem] = useState<string | undefined>()
  const [created, setCreated] = useState<{ token: string; name: string } | undefined>()
  const [copied, setCopied] = useState(false)
  const [revoking, setRevoking] = useState<TokenInfo | undefined>()
  const [busy, setBusy] = useState(false)
  const [name, setName] = useState('')
  const [scope, setScope] = useState<TokenScope>('draft')
  const [expiry, setExpiry] = useState<string>('never')
  const [types, setTypes] = useState<string[]>([])
  const [now, setNow] = useState(() => Date.now())

  const load = useCallback(async () => {
    try {
      const listed = await listTokens(api)
      setTokens(listed)
      setNow(Date.now())
      setProblem(undefined)
      const makers = listed.flatMap((token) => (token.createdBy ? [token.createdBy] : []))
      void resolveNames(api, makers).then(setNames)
    } catch (error) {
      setProblem(problemOf(error, say))
    }
  }, [api, say])
  useEffect(() => {
    void load()
  }, [load])

  // The site's own types: a token cannot be limited to a plugin's or core's.
  const typeNames = manifest.types.map((type) => type.name).filter((type) => !type.includes('.'))

  const create = async () => {
    setBusy(true)
    try {
      const made = await createToken(api, {
        name,
        scope,
        types,
        ...(expiry === 'never' ? {} : { expiresInDays: Number(expiry) }),
      })
      setCreated({ token: made.token, name: made.info.name })
      setCopied(false)
      setName('')
      setTypes([])
      setProblem(undefined)
      await load()
    } catch (error) {
      setProblem(problemOf(error, say))
    } finally {
      setBusy(false)
    }
  }

  const revoke = async (token: TokenInfo) => {
    setBusy(true)
    try {
      await revokeToken(api, token.id)
      setRevoking(undefined)
      setProblem(undefined)
      await load()
    } catch (error) {
      setRevoking(undefined)
      setProblem(problemOf(error, say))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="vat" data-testid="tokens-tool">
      <style data-vandra-auth-token="">{CSS}</style>
      <h1>{say('auth-token.title')}</h1>
      <p className="vat-muted">{say('auth-token.intro')}</p>
      {problem ? (
        <Banner tone="danger" title={say('auth-token.failed')}>
          {problem}
        </Banner>
      ) : null}
      {created ? (
        <CreatedToken
          token={created.token}
          name={created.name}
          copied={copied}
          onCopy={() => {
            void navigator.clipboard?.writeText(created.token).then(
              () => setCopied(true),
              () => setCopied(false),
            )
          }}
          onDone={() => setCreated(undefined)}
        />
      ) : null}

      <form
        onSubmit={(event) => {
          event.preventDefault()
          if (name.trim() && !busy) void create()
        }}
      >
        <Stack gap={3}>
          <h2>{say('auth-token.new')}</h2>
          <Inline gap={3} wrap align="end">
            <Field label={say('auth-token.purpose')} required>
              <TextInput
                value={name}
                maxLength={200}
                placeholder={say('auth-token.purposePlaceholder')}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
            <Field label={say('auth-token.column.scope')}>
              <Select
                aria-label={say('auth-token.column.scope')}
                value={scope}
                onChange={(value) => value && setScope(value as TokenScope)}
                options={SCOPES.map((one) => ({ value: one, label: scopeName(one, say) }))}
              />
            </Field>
            <Field label={say('auth-token.lasts')}>
              <Select
                aria-label={say('auth-token.lasts')}
                value={expiry}
                onChange={(value) => value && setExpiry(value)}
                options={expiryOptions(say)}
              />
            </Field>
          </Inline>
          <p className="vat-muted">
            {say('auth-token.scopeSummary', {
              scope: scopeName(scope, say),
              help: SCOPES.slice(0, SCOPES.indexOf(scope) + 1)
                .map((one) => say(`auth-token.scope.${one}`))
                .join(' '),
            })}
          </p>
          {typeNames.length ? (
            <Field label={say('auth-token.onlyTypes')} help={say('auth-token.onlyTypesHelp')}>
              <div className="vat-types">
                {typeNames.map((type) => (
                  <Checkbox
                    key={type}
                    label={type}
                    checked={types.includes(type)}
                    onChange={(checked) =>
                      setTypes((current) =>
                        checked ? [...current, type] : current.filter((one) => one !== type),
                      )
                    }
                  />
                ))}
              </div>
            </Field>
          ) : null}
          <div>
            <Button type="submit" variant="primary" busy={busy} disabled={!name.trim()}>
              {say('auth-token.create')}
            </Button>
          </div>
        </Stack>
      </form>

      <h2>{say('auth-token.list')}</h2>
      {tokens === undefined ? (
        problem ? null : (
          <p className="vat-muted" aria-busy="true">
            {say('auth-token.loading')}
          </p>
        )
      ) : tokens.length === 0 ? (
        <EmptyState title={say('auth-token.empty')}>{say('auth-token.emptyHelp')}</EmptyState>
      ) : (
        <TokenTable tokens={tokens} now={now} names={names} onRevoke={setRevoking} />
      )}

      <Dialog
        open={revoking !== undefined}
        onOpenChange={(open) => {
          if (!open) setRevoking(undefined)
        }}
        title={revoking ? say('auth-token.confirmNamed', { name: revoking.name }) : say('auth-token.confirm')}
        description={say('auth-token.confirmHelp')}
        size="sm"
        actions={
          <>
            <Button onClick={() => setRevoking(undefined)}>{say('auth-token.keep')}</Button>
            <Button variant="danger" busy={busy} onClick={() => revoking && void revoke(revoking)}>
              {say('auth-token.revokeToken')}
            </Button>
          </>
        }
      />
    </div>
  )
}
