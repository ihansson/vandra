/** Reference and asset inputs, and the dialogs they pick from. */
import type { FieldManifest } from '@vandra/core'
import { type ReactNode, useEffect, useId, useRef, useState } from 'react'
import { ASSET_TYPE, documentTitle, findType, setStep, typeLabel } from '../model.js'
import { useLoad, useStudio } from './context.js'
import { type FieldInputProps, FieldSet, FieldShell } from './fields.js'

type Row = Record<string, unknown> & { _id: string; _type: string }

export function Modal({ title, onClose, children }: { title: string; onClose(): void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current
    if (dialog && !dialog.open) dialog.showModal()
  }, [])
  return (
    <dialog ref={ref} className="vs-dialog" aria-label={title} onClose={onClose}>
      <header className="vs-dialog-head">
        <h2>{title}</h2>
        <button type="button" className="vs-icon" aria-label="Close" onClick={onClose}>
          ✕
        </button>
      </header>
      <div className="vs-dialog-body">{children}</div>
    </dialog>
  )
}

export function formatSize(bytes: unknown): string {
  if (typeof bytes !== 'number') return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} kB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/**
 * A small picture of an asset. Lists show the tiny preview stored on the asset
 * document. With `full`, or when there is no preview, the file's own URL is
 * asked for, which is produced by the asset store and never stored (spec section 03).
 */
export function AssetThumb({
  asset,
  full,
}: {
  asset: Record<string, unknown> | null | undefined
  full?: boolean
}) {
  const { api, assets } = useStudio()
  const id = typeof asset?._id === 'string' ? asset._id : undefined
  const image = typeof asset?.mimeType === 'string' && asset.mimeType.startsWith('image/')
  const preview = typeof asset?.lqip === 'string' ? asset.lqip : undefined
  const wanted = assets && image && id !== undefined && (full === true || !preview)
  const file = useLoad(
    async () => (wanted && id ? (await api['assets.get']({ id, perspective: 'draft' })).url : null),
    [id, wanted],
  )
  const [failed, setFailed] = useState(false)
  const source = (failed ? undefined : file.data) ?? preview
  return (
    <span className="vs-thumb">
      {source && image ? (
        <img src={source} alt="" onError={() => setFailed(true)} />
      ) : (
        <span aria-hidden="true">{image ? '🖼' : '📄'}</span>
      )}
    </span>
  )
}

/** Search the documents of some types and pick one. */
export function DocumentPicker({
  title,
  types,
  onPick,
  onClose,
}: {
  title: string
  types: string[]
  onPick(row: Row): void
  onClose(): void
}) {
  const { api, manifest, version } = useStudio()
  const [search, setSearch] = useState('')
  const id = useId()
  const result = useLoad(
    () =>
      api['documents.query']({
        from: types.length === 1 ? (types[0] as string) : types,
        perspective: 'draft',
        raw: true,
        orderBy: [{ field: '_updatedAt', direction: 'desc' }],
        limit: 50,
        ...(search.trim() ? { search: search.trim() } : {}),
      }),
    [types.join(','), search, version],
  )
  const rows = (result.data?.items ?? []) as Row[]
  return (
    <Modal title={title} onClose={onClose}>
      <label className="vs-label" htmlFor={id}>
        Search
      </label>
      <input
        id={id}
        className="vs-input"
        type="search"
        value={search}
        // biome-ignore lint/a11y/noAutofocus: the dialog exists to search, and focus moves into it on open
        autoFocus
        onChange={(event) => setSearch(event.target.value)}
      />
      {result.error ? <p className="vs-issues">{result.error.message}</p> : null}
      <ul className="vs-pick-list">
        {rows.map((row) => {
          const type = findType(manifest, row._type)
          return (
            <li key={row._id}>
              <button type="button" className="vs-pick" onClick={() => onPick(row)}>
                {row._type === ASSET_TYPE ? <AssetThumb asset={row} /> : null}
                <span className="vs-pick-title">{documentTitle(manifest, row)}</span>
                <span className="vs-muted">
                  {row._type === ASSET_TYPE
                    ? formatSize(row.size)
                    : `${type ? typeLabel(type) : row._type}${row._status === 'draft' ? ' · draft' : ''}`}
                </span>
              </button>
            </li>
          )
        })}
      </ul>
      {!result.loading && rows.length === 0 ? <p className="vs-empty">Nothing found.</p> : null}
    </Modal>
  )
}

function useDocument(id: string | undefined) {
  const { api, version } = useStudio()
  return useLoad(
    async () => (id ? (await api['documents.get']({ id, perspective: 'draft' })).document : null),
    [id, version],
  )
}

const refOf = (value: unknown): string | undefined =>
  value && typeof value === 'object' && typeof (value as { _ref?: unknown })._ref === 'string'
    ? (value as { _ref: string })._ref
    : undefined

/** `bare` leaves out the label and Clear, for use as an item of a list. */
export function ReferenceInput(props: FieldInputProps & { bare?: boolean }) {
  const { field, path, value, doc, onChange, readOnly, bare } = props
  const { manifest, navigate } = useStudio()
  const [picking, setPicking] = useState(false)
  const id = refOf(value)
  const target = useDocument(id)
  const to = field.to ?? []
  return (
    <FieldShell props={props} group bare={bare === true}>
      <div className="vs-ref">
        {id ? (
          <button type="button" className="vs-link" onClick={() => navigate(`/doc/${id}`)}>
            {target.loading && !target.data ? id : documentTitle(manifest, target.data)}
          </button>
        ) : (
          <span className="vs-muted">Nothing chosen</span>
        )}
        {readOnly ? null : (
          <span className="vs-item-actions">
            <button type="button" className="vs-button" onClick={() => setPicking(true)}>
              {id ? 'Change' : 'Choose'}
            </button>
            {id && !bare ? (
              <button
                type="button"
                className="vs-button vs-button-quiet"
                onClick={() => onChange(setStep(doc, path, undefined))}
              >
                Clear
              </button>
            ) : null}
          </span>
        )}
      </div>
      {picking ? (
        <DocumentPicker
          title={`Choose ${to.map((name) => typeLabel(findType(manifest, name) ?? { name, fields: {}, localized: false, singleton: false }).toLowerCase()).join(' or ')}`}
          types={to}
          onClose={() => setPicking(false)}
          onPick={(row) => {
            setPicking(false)
            onChange(setStep(doc, path, { _ref: row._id }))
          }}
        />
      ) : null}
    </FieldShell>
  )
}

/** An asset field: which asset, and the details of this one use of it (spec section 03). */
export function AssetInput(props: FieldInputProps & { bare?: boolean }) {
  const { field, path, value, doc, onChange, issues, readOnly, epoch, bare } = props
  const [picking, setPicking] = useState(false)
  const altId = useId()
  const id = refOf(value)
  const asset = useDocument(id)
  const use = (value ?? {}) as Record<string, unknown>
  const extra: Record<string, FieldManifest> = { ...field.fields }
  for (const reserved of ['alt', 'crop', 'hotspot']) delete extra[reserved]
  return (
    <FieldShell props={props} group bare={bare === true}>
      <div className="vs-ref">
        {id ? (
          <>
            <AssetThumb asset={asset.data} full />
            <span>
              {typeof asset.data?.filename === 'string' ? asset.data.filename : id}
              <span className="vs-muted"> {formatSize(asset.data?.size)}</span>
            </span>
          </>
        ) : (
          <span className="vs-muted">Nothing chosen</span>
        )}
        {readOnly ? null : (
          <span className="vs-item-actions">
            <button type="button" className="vs-button" onClick={() => setPicking(true)}>
              {id ? 'Change' : 'Choose'}
            </button>
            {id && !bare ? (
              <button
                type="button"
                className="vs-button vs-button-quiet"
                onClick={() => onChange(setStep(doc, path, undefined))}
              >
                Clear
              </button>
            ) : null}
          </span>
        )}
      </div>
      {id ? (
        <div className="vs-nested">
          <div className="vs-field">
            <label className="vs-label" htmlFor={altId}>
              Alternative text
            </label>
            <p className="vs-help">
              Describes the image here, for people who cannot see it. Leave empty to use the asset’s own text
              {typeof asset.data?.alt === 'string' && asset.data.alt ? `: “${asset.data.alt}”.` : '.'}
            </p>
            <input
              id={altId}
              className="vs-input"
              type="text"
              value={typeof use.alt === 'string' ? use.alt : ''}
              readOnly={readOnly}
              onChange={(event) => onChange(setStep(doc, [...path, 'alt'], event.target.value))}
            />
          </div>
          <FieldSet
            fields={extra}
            path={path}
            value={value}
            doc={doc}
            onChange={onChange}
            issues={issues}
            readOnly={readOnly}
            epoch={epoch}
          />
        </div>
      ) : null}
      {picking ? (
        <DocumentPicker
          title="Choose an asset"
          types={[ASSET_TYPE]}
          onClose={() => setPicking(false)}
          onPick={(row) => {
            setPicking(false)
            // Alternative text and framing belong to the old asset, so they are not carried over.
            onChange(setStep(doc, path, { _ref: row._id }))
          }}
        />
      ) : null}
    </FieldShell>
  )
}
