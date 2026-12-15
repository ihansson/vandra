/**
 * The API tokens screen on the Studio's rail: the tokens there are, a form
 * that makes one and shows it once, and a button that revokes one. It calls
 * the plugin's own operations, so the server decides who may do any of it.
 */
import type { SchemaManifest } from '@vandra/core'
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
} from '@vandra/ui'
import { useCallback, useEffect, useState } from 'react'
import { SCOPES, type TokenScope } from '../schema.js'
import {
  createToken,
  describeState,
  EXPIRY_OPTIONS,
  listTokens,
  problemOf,
  revokeToken,
  SCOPE_HELP,
  type TokenInfo,
  type TokenState,
  type TokensApi,
  tokenState,
} from './tokens.js'

/** What the Studio hands a tool, written out so this package never imports `@vandra/studio` (spec section 11). */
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

/** The table of tokens. Revoked ones stay listed, since history still names them. */
export function TokenTable({
  tokens,
  now,
  onRevoke,
}: {
  tokens: readonly TokenInfo[]
  now: number
  onRevoke?: (token: TokenInfo) => void
}) {
  return (
    <DataTable
      rows={[...tokens]}
      rowKey={(token) => token.id}
      columns={[
        {
          key: 'name',
          header: 'Token',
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
          header: 'May',
          cell: (token) => (
            <Stack gap={1}>
              <span>{token.scope}</span>
              <span className="vat-muted">
                {token.types?.length ? `${token.types.join(', ')} only` : 'every type'}
              </span>
            </Stack>
          ),
        },
        {
          key: 'state',
          header: 'State',
          cell: (token) => {
            const state = tokenState(token, now)
            return (
              <Badge tone={TONE[state]} data-state={state}>
                {describeState(token, now)}
              </Badge>
            )
          },
        },
        {
          key: 'created',
          header: 'Made',
          cell: (token) => (
            <span className="vat-muted">
              {token.createdAt ? token.createdAt.slice(0, 10) : ''}
              {token.createdBy ? ` by ${token.createdBy}` : ''}
            </span>
          ),
        },
        {
          key: 'actions',
          header: <span className="vs-visually-hidden">Actions</span>,
          cell: (token) =>
            onRevoke && !token.revokedAt ? (
              <Button size="sm" variant="danger" onClick={() => onRevoke(token)}>
                Revoke<span className="vs-visually-hidden"> {token.name}</span>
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
  return (
    <Banner
      tone="ok"
      title={`The token "${name}" was created. Copy it now: it is not shown again.`}
      data-testid="created-token"
      actions={
        <Inline gap={2}>
          {onCopy ? (
            <Button size="sm" variant="primary" onClick={onCopy}>
              {copied ? 'Copied' : 'Copy the token'}
            </Button>
          ) : null}
          {onDone ? (
            <Button size="sm" onClick={onDone}>
              I have stored it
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
  const [tokens, setTokens] = useState<TokenInfo[] | undefined>()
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
      setTokens(await listTokens(api))
      setNow(Date.now())
      setProblem(undefined)
    } catch (error) {
      setProblem(problemOf(error))
    }
  }, [api])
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
      setProblem(problemOf(error))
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
      setProblem(problemOf(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="vat" data-testid="tokens-tool">
      <style data-vandra-auth-token="">{CSS}</style>
      <h1>API tokens</h1>
      <p className="vat-muted">
        A token lets an agent, a build or another server call this one, sent as Authorization: Bearer. Only
        people can make or revoke tokens, and a token cannot do more than the person who made it.
      </p>
      {problem ? (
        <Banner tone="danger" title="That did not work">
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
          <h2>New token</h2>
          <Inline gap={3} wrap align="end">
            <Field label="What it is for" required>
              <TextInput
                value={name}
                maxLength={200}
                placeholder="Build server"
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
            <Field label="May">
              <Select
                aria-label="May"
                value={scope}
                onChange={(value) => value && setScope(value as TokenScope)}
                options={SCOPES.map((one) => ({ value: one, label: one }))}
              />
            </Field>
            <Field label="Lasts">
              <Select
                aria-label="Lasts"
                value={expiry}
                onChange={(value) => value && setExpiry(value)}
                options={EXPIRY_OPTIONS.map((one) => ({ ...one }))}
              />
            </Field>
          </Inline>
          <p className="vat-muted">
            A {scope} token:{' '}
            {SCOPES.slice(0, SCOPES.indexOf(scope) + 1)
              .map((one) => SCOPE_HELP[one])
              .join(' ')}
          </p>
          {typeNames.length ? (
            <Field label="Only these types" help="Leave every box empty for a token that reaches every type.">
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
              Create the token
            </Button>
          </div>
        </Stack>
      </form>

      <h2>Tokens</h2>
      {tokens === undefined ? (
        problem ? null : (
          <p className="vat-muted" aria-busy="true">
            Reading the tokens…
          </p>
        )
      ) : tokens.length === 0 ? (
        <EmptyState title="No tokens yet">Make one above for a build, an agent or another server.</EmptyState>
      ) : (
        <TokenTable tokens={tokens} now={now} onRevoke={setRevoking} />
      )}

      <Dialog
        open={revoking !== undefined}
        onOpenChange={(open) => {
          if (!open) setRevoking(undefined)
        }}
        title={revoking ? `Revoke "${revoking.name}"?` : 'Revoke the token?'}
        description="It stops working at once, and that cannot be undone. The record stays, so history still shows its name."
        size="sm"
        actions={
          <>
            <Button onClick={() => setRevoking(undefined)}>Keep it</Button>
            <Button variant="danger" busy={busy} onClick={() => revoking && void revoke(revoking)}>
              Revoke the token
            </Button>
          </>
        }
      />
    </div>
  )
}
