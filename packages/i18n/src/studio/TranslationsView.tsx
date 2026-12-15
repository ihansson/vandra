/**
 * The Translations tab under a document's title: every locale's state, and
 * the source beside one target, with the target's text fields editable in
 * place.
 */
import type { TranslationsResult, TypeManifest } from '@vandra/core'
import { Banner, Button, DataTable, EmptyState, Inline, Select, TextArea, TextInput } from '@vandra/ui'
import { useEffect, useMemo, useState } from 'react'
import { comparedFields, type LocaleStatus, localization, statusFromResult, textInput } from '../status.js'
import { fieldLabel, localeName, StateBadge, Styles, summarize, useLoad, words } from './parts.js'
import type { I18nApi, TranslationsViewProps } from './props.js'

type Doc = Record<string, unknown>

export function TranslationsView(props: TranslationsViewProps) {
  const { documentId, schemaType, document, api, navigate } = props
  const [version, setVersion] = useState(0)
  const [busy, setBusy] = useState<string>()
  const [failure, setFailure] = useState<string>()
  const kind = localization(schemaType)
  const loaded = useLoad(
    () =>
      kind === 'none'
        ? Promise.resolve(undefined)
        : (api['documents.translations']({ id: documentId }) as Promise<TranslationsResult>),
    [documentId, document?._rev, version, kind],
  )
  const result = loaded.data
  const statuses = useMemo(() => (result ? statusFromResult(result) : []), [result])
  const ownLocale = typeof document?._locale === 'string' ? document._locale : undefined
  const source = result?.sourceLocale ?? props.manifest.defaultLocale
  const targets = statuses.filter((status) => status.locale !== source)
  const [target, setTarget] = useState<string>()
  // The document's own locale when it is a translation, else the first locale with work to do.
  const chosen =
    target && targets.some((status) => status.locale === target)
      ? target
      : ((ownLocale && ownLocale !== source ? ownLocale : undefined) ??
        targets.find((status) => status.state !== 'done')?.locale ??
        targets[0]?.locale)

  if (kind === 'none')
    return (
      <div className="vi18n">
        <Styles />
        <EmptyState title="Nothing to translate">
          This type is not localised, and has no localised fields.
        </EmptyState>
      </div>
    )
  if (loaded.error && !result)
    return (
      <Banner tone="danger" title="Translations could not be read">
        {loaded.error.message}
      </Banner>
    )
  if (!result)
    return (
      <p className="vi18n-muted" aria-busy="true">
        Reading translations…
      </p>
    )

  const translate = async (locale: string) => {
    setBusy(locale)
    setFailure(undefined)
    try {
      await api['documents.createTranslation']({ id: documentId, locale })
      setTarget(locale)
      setVersion((n) => n + 1)
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(undefined)
    }
  }

  const action = (status: LocaleStatus) => {
    if (kind === 'document') {
      if (status.state === 'missing')
        return (
          <Button size="sm" busy={busy === status.locale} onClick={() => void translate(status.locale)}>
            Translate
          </Button>
        )
      if (status.id === documentId) return <span className="vi18n-muted">This document</span>
      return (
        <Button size="sm" variant="quiet" onClick={() => navigate(`/doc/${status.id}`)}>
          Open
        </Button>
      )
    }
    return null
  }

  return (
    <div className="vi18n" data-testid="translations-view">
      <Styles />
      {failure ? (
        <Banner tone="danger" title="The translation was not created">
          {failure}
        </Banner>
      ) : null}
      <section aria-labelledby="vi18n-status">
        <h2 id="vi18n-status">Languages</h2>
        <DataTable
          rows={statuses}
          rowKey={(status) => status.locale}
          columns={[
            {
              key: 'locale',
              header: 'Language',
              rowHeader: true,
              cell: (status) => (
                <Inline gap={2}>
                  <span>{localeName(status.locale)}</span>
                  <span className="vi18n-locale">{status.locale}</span>
                </Inline>
              ),
            },
            { key: 'state', header: 'State', cell: (status) => <StateBadge status={status} /> },
            {
              key: 'detail',
              header: kind === 'field' ? 'Empty fields' : 'Last changed',
              cell: (status) =>
                kind === 'field'
                  ? status.state === 'source' || !status.missingFields?.length
                    ? ''
                    : status.missingFields.map((name) => fieldLabel(name, schemaType.fields[name])).join(', ')
                  : status.updatedAt
                    ? new Date(status.updatedAt).toLocaleString()
                    : '',
            },
            ...(kind === 'document' ? [{ key: 'action', header: '', cell: action }] : []),
          ]}
        />
      </section>
      {chosen && source ? (
        <Compare
          key={chosen}
          {...props}
          kind={kind}
          statuses={statuses}
          source={source}
          target={chosen}
          targets={targets}
          onTarget={setTarget}
          onSaved={() => setVersion((n) => n + 1)}
          onTranslate={translate}
          busy={busy === chosen}
        />
      ) : null}
    </div>
  )
}

interface CompareProps extends TranslationsViewProps {
  kind: 'document' | 'field'
  statuses: LocaleStatus[]
  source: string
  target: string
  targets: LocaleStatus[]
  onTarget(locale: string): void
  onSaved(): void
  onTranslate(locale: string): Promise<void>
  busy: boolean
}

/** The source beside one target, field by field. */
function Compare(props: CompareProps) {
  const { kind, statuses, source, target, targets, schemaType, documentId, api, navigate } = props
  const sourceStatus = statuses.find((status) => status.locale === source)
  const targetStatus = statuses.find((status) => status.locale === target)
  const sourceId = kind === 'field' ? documentId : sourceStatus?.id
  const targetId = kind === 'field' ? documentId : targetStatus?.id
  const docs = useLoad(async () => {
    const read = async (id: string | undefined) =>
      id ? ((await api['documents.get']({ id, perspective: 'draft' })).document as Doc | null) : null
    const [from, to] = await Promise.all([read(sourceId), sourceId === targetId ? null : read(targetId)])
    return { from, to: sourceId === targetId ? from : to }
  }, [sourceId, targetId])

  const picker = (
    <Select
      className="vi18n-pick"
      aria-label="Language to compare"
      value={target}
      onChange={(value) => value && props.onTarget(value)}
      options={targets.map((status) => ({
        value: status.locale,
        label: `${localeName(status.locale)} (${status.locale})`,
      }))}
    />
  )
  const heading = (
    <Inline gap={3} justify="space-between" wrap>
      <h2 id="vi18n-compare">Side by side</h2>
      {targets.length > 1 ? picker : null}
    </Inline>
  )

  if (kind === 'document' && !sourceId)
    return (
      <section aria-labelledby="vi18n-compare">
        {heading}
        <p className="vi18n-muted">
          There is no {localeName(source)} version to translate from. Create one from the list of{' '}
          {words(schemaType.name).toLowerCase()} documents.
        </p>
      </section>
    )
  if (kind === 'document' && !targetId)
    return (
      <section aria-labelledby="vi18n-compare">
        {heading}
        <EmptyState
          title={`No ${localeName(target)} version yet`}
          action={
            <Button variant="primary" busy={props.busy} onClick={() => void props.onTranslate(target)}>
              Translate into {localeName(target)}
            </Button>
          }
        >
          It starts as a copy of the {localeName(source)} version.
        </EmptyState>
      </section>
    )
  if (docs.error && !docs.data)
    return (
      <Banner tone="danger" title="The versions could not be read">
        {docs.error.message}
      </Banner>
    )
  if (!docs.data)
    return (
      <p className="vi18n-muted" aria-busy="true">
        Reading…
      </p>
    )

  const { from, to } = docs.data
  const fields = comparedFields(schemaType)
  return (
    <section aria-labelledby="vi18n-compare" data-testid="translations-compare" data-target={target}>
      {heading}
      {targetStatus?.state === 'stale' ? (
        <Banner tone="warn" title="Out of date">
          The {localeName(source)} version changed after this translation did.
        </Banner>
      ) : null}
      <div className="vi18n-compare">
        <div className="vi18n-compare-head">
          {localeName(source)} · {source}
        </div>
        <div className="vi18n-compare-head">
          {localeName(target)} · {target}
        </div>
        {fields.map((name) => (
          <FieldRow
            key={name}
            name={name}
            type={schemaType}
            kind={kind}
            source={source}
            target={target}
            from={from}
            to={to}
            targetId={targetId!}
            api={api}
            onSaved={props.onSaved}
            onOpen={() => navigate(`/doc/${targetId}`)}
          />
        ))}
      </div>
    </section>
  )
}

function valueIn(doc: Doc | null, name: string, kind: 'document' | 'field', locale: string): unknown {
  const value = doc?.[name]
  if (kind === 'document') return value
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)[locale]
    : undefined
}

function FieldRow({
  name,
  type,
  kind,
  source,
  target,
  from,
  to,
  targetId,
  api,
  onSaved,
  onOpen,
}: {
  name: string
  type: TypeManifest
  kind: 'document' | 'field'
  source: string
  target: string
  from: Doc | null
  to: Doc | null
  targetId: string
  api: I18nApi
  onSaved(): void
  onOpen(): void
}) {
  const field = type.fields[name]
  const sourceValue = valueIn(from, name, kind, source)
  const stored = valueIn(to, name, kind, target)
  const input = field ? textInput(field) : null
  const [text, setText] = useState(typeof stored === 'string' ? stored : '')
  const [saved, setSaved] = useState(typeof stored === 'string' ? stored : '')
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle')
  const [message, setMessage] = useState<string>()
  useEffect(() => {
    if (state === 'idle' && typeof stored === 'string') {
      setText(stored)
      setSaved(stored)
    }
  }, [stored, state])

  const label = fieldLabel(name, field)
  const id = `vi18n-${name}`
  const save = async (value: string) => {
    if (value === saved) return
    setState('saving')
    const path = kind === 'document' ? [name] : [name, target]
    try {
      const result = await api['documents.patch']({
        id: targetId,
        patch: [value ? { set: { path, value } } : { unset: { path } }],
      })
      const issue = result.issues?.find(
        (entry) => entry.path?.[0] === name && (kind === 'document' || entry.path?.[1] === target),
      )
      setSaved(value)
      setMessage(issue?.message)
      setState('saved')
      onSaved()
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error))
      setState('failed')
    }
  }

  const sourceText = summarize(sourceValue)
  return (
    <>
      <div className="vi18n-field-name">
        <span>{label}</span>
        {input && sourceText && typeof sourceValue === 'string' ? (
          <Button
            size="sm"
            variant="quiet"
            aria-label={`Copy the ${localeName(source)} ${label.toLowerCase()}`}
            onClick={() => {
              setText(sourceValue)
              void save(sourceValue)
            }}
          >
            Copy source
          </Button>
        ) : null}
      </div>
      <div className="vi18n-source">{sourceText}</div>
      <div className="vi18n-target">
        {input ? (
          <>
            {input === 'multiline' ? (
              <TextArea
                id={id}
                aria-label={`${label} in ${localeName(target)}`}
                value={text}
                onChange={(event) => setText(event.target.value)}
                onBlur={() => void save(text)}
              />
            ) : (
              <TextInput
                id={id}
                aria-label={`${label} in ${localeName(target)}`}
                value={text}
                onChange={(event) => setText(event.target.value)}
                onBlur={() => void save(text)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void save(text)
                }}
              />
            )}
            <span className="vi18n-saved" role="status">
              {state === 'saving'
                ? 'Saving…'
                : state === 'failed'
                  ? `Not saved: ${message}`
                  : state === 'saved'
                    ? message
                      ? `Saved. ${message}`
                      : 'Saved'
                    : ''}
            </span>
          </>
        ) : (
          <>
            <div className="vi18n-source">{summarize(stored)}</div>
            <span>
              <Button size="sm" variant="quiet" onClick={onOpen}>
                Edit in the editor
              </Button>
            </span>
          </>
        )}
      </div>
    </>
  )
}
