/**
 * The Translations tab under a document's title: every locale's state, and
 * the source beside one target, with the target's text fields editable in
 * place.
 */
import type { TranslationsResult, TypeManifest } from '@vandracms/core'
import { Banner, Button, DataTable, EmptyState, Inline, Select, TextArea, TextInput } from '@vandracms/ui'
import { useEffect, useMemo, useState } from 'react'
import { comparedFields, type LocaleStatus, localization, statusFromResult, textInput } from '../status.js'
import { fieldLabel, localeName, StateBadge, Styles, summarize, useLoad, words } from './parts.js'
import type { I18nApi, TranslationsViewProps } from './props.js'
import { useI18nStrings } from './strings.js'

type Doc = Record<string, unknown>

export function TranslationsView(props: TranslationsViewProps) {
  const { documentId, schemaType, document, api, navigate } = props
  const { say, strings } = useI18nStrings()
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
        <EmptyState title={say('i18n.nothing')}>{say('i18n.nothing.type')}</EmptyState>
      </div>
    )
  if (loaded.error && !result)
    return (
      <Banner tone="danger" title={say('i18n.readFailed')}>
        {loaded.error.message}
      </Banner>
    )
  if (!result)
    return (
      <p className="vi18n-muted" aria-busy="true">
        {say('i18n.readingTranslations')}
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
            {say('i18n.translate')}
          </Button>
        )
      if (status.id === documentId) return <span className="vi18n-muted">{say('i18n.thisDocument')}</span>
      return (
        <Button size="sm" variant="quiet" onClick={() => navigate(`/doc/${status.id}`)}>
          {say('i18n.open')}
        </Button>
      )
    }
    return null
  }

  return (
    <div className="vi18n" data-testid="translations-view">
      <Styles />
      {failure ? (
        <Banner tone="danger" title={say('i18n.createFailed')}>
          {failure}
        </Banner>
      ) : null}
      <section aria-labelledby="vi18n-status">
        <h2 id="vi18n-status">{say('i18n.languages')}</h2>
        <DataTable
          rows={statuses}
          rowKey={(status) => status.locale}
          columns={[
            {
              key: 'locale',
              header: say('i18n.language'),
              rowHeader: true,
              cell: (status) => (
                <Inline gap={2}>
                  <span>{localeName(status.locale, strings.locale)}</span>
                  <span className="vi18n-locale">{status.locale}</span>
                </Inline>
              ),
            },
            {
              key: 'state',
              header: say('i18n.column.state'),
              cell: (status) => <StateBadge status={status} />,
            },
            {
              key: 'detail',
              header: kind === 'field' ? say('i18n.column.emptyFields') : say('i18n.column.changed'),
              cell: (status) =>
                kind === 'field'
                  ? status.state === 'source' || !status.missingFields?.length
                    ? ''
                    : strings.list(
                        status.missingFields.map((name) => fieldLabel(name, schemaType.fields[name])),
                        'unit',
                      )
                  : status.updatedAt
                    ? strings.date(status.updatedAt)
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
  const { say, strings } = useI18nStrings()
  const language = (code: string) => localeName(code, strings.locale)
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
      aria-label={say('i18n.compareLanguage')}
      value={target}
      onChange={(value) => value && props.onTarget(value)}
      options={targets.map((status) => ({
        value: status.locale,
        label: say('i18n.localeOption', { language: language(status.locale), code: status.locale }),
      }))}
    />
  )
  const heading = (
    <Inline gap={3} justify="space-between" wrap>
      <h2 id="vi18n-compare">{say('i18n.sideBySide')}</h2>
      {targets.length > 1 ? picker : null}
    </Inline>
  )

  if (kind === 'document' && !sourceId)
    return (
      <section aria-labelledby="vi18n-compare">
        {heading}
        <p className="vi18n-muted">
          {say('i18n.noSource', {
            language: language(source),
            type: words(schemaType.name),
            typeLower: words(schemaType.name).toLowerCase(),
          })}
        </p>
      </section>
    )
  if (kind === 'document' && !targetId)
    return (
      <section aria-labelledby="vi18n-compare">
        {heading}
        <EmptyState
          title={say('i18n.noTarget', { language: language(target) })}
          action={
            <Button variant="primary" busy={props.busy} onClick={() => void props.onTranslate(target)}>
              {say('i18n.translateInto', { language: language(target) })}
            </Button>
          }
        >
          {say('i18n.startsAsCopy', { language: language(source) })}
        </EmptyState>
      </section>
    )
  if (docs.error && !docs.data)
    return (
      <Banner tone="danger" title={say('i18n.versionsFailed')}>
        {docs.error.message}
      </Banner>
    )
  if (!docs.data)
    return (
      <p className="vi18n-muted" aria-busy="true">
        {say('i18n.reading')}
      </p>
    )

  const { from, to } = docs.data
  const fields = comparedFields(schemaType)
  return (
    <section aria-labelledby="vi18n-compare" data-testid="translations-compare" data-target={target}>
      {heading}
      {targetStatus?.state === 'stale' ? (
        <Banner tone="warn" title={say('i18n.stale')}>
          {say('i18n.staleHelp', { language: language(source) })}
        </Banner>
      ) : null}
      <div className="vi18n-compare">
        <div className="vi18n-compare-head">
          {say('i18n.compareHead', { language: language(source), code: source })}
        </div>
        <div className="vi18n-compare-head">
          {say('i18n.compareHead', { language: language(target), code: target })}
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
  const { say, strings } = useI18nStrings()
  const language = (code: string) => localeName(code, strings.locale)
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

  const sourceText = summarize(sourceValue, say)
  return (
    <>
      <div className="vi18n-field-name">
        <span>{label}</span>
        {input && sourceText && typeof sourceValue === 'string' ? (
          <Button
            size="sm"
            variant="quiet"
            aria-label={say('i18n.copySourceNamed', {
              language: language(source),
              field: label,
              fieldLower: label.toLowerCase(),
            })}
            onClick={() => {
              setText(sourceValue)
              void save(sourceValue)
            }}
          >
            {say('i18n.copySource')}
          </Button>
        ) : null}
      </div>
      <div className="vi18n-source" data-empty={say('i18n.empty')}>
        {sourceText}
      </div>
      <div className="vi18n-target">
        {input ? (
          <>
            {input === 'multiline' ? (
              <TextArea
                id={id}
                aria-label={say('i18n.fieldIn', { field: label, language: language(target) })}
                value={text}
                onChange={(event) => setText(event.target.value)}
                onBlur={() => void save(text)}
              />
            ) : (
              <TextInput
                id={id}
                aria-label={say('i18n.fieldIn', { field: label, language: language(target) })}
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
                ? say('i18n.saving')
                : state === 'failed'
                  ? say('i18n.notSaved', { message: message ?? '' })
                  : state === 'saved'
                    ? message
                      ? say('i18n.savedWith', { message })
                      : say('i18n.saved')
                    : ''}
            </span>
          </>
        ) : (
          <>
            <div className="vi18n-source" data-empty={say('i18n.empty')}>
              {summarize(stored, say)}
            </div>
            <span>
              <Button size="sm" variant="quiet" onClick={onOpen}>
                {say('i18n.editInEditor')}
              </Button>
            </span>
          </>
        )}
      </div>
    </>
  )
}
