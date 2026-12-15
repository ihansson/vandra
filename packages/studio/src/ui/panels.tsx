/**
 * Two panels beside a document: the preview of its draft on the project's own
 * site (spec section 09), and the documents that use it (spec section 08).
 */
import type { BuiltinOutput } from '@vandra/core'
import { Button, ButtonLink, EmptyState, icons, ListRow } from '@vandra/ui'
import { useEffect, useState } from 'react'
import { toStudioError } from '../adapter.js'
import { findType, typeLabel } from '../model.js'
import { type Loaded, useLoad, useStudio } from './context.js'
import { docRoute } from './navigation.js'

/** `rev` is the revision the link was asked for, so the frame loads again after each save. */
export type PreviewLink = { url: string; rev: string; expiresAt?: string } | { problem: string }

/**
 * The preview link for a document, asked again after every save so the page
 * shows what was just saved and the token never runs out while it is open.
 * `undefined` while unknown or when there is no preview for this document's
 * type at all, in which case the Studio shows no button.
 */
export function usePreviewLink(
  id: string | undefined,
  type: string,
  rev: string | undefined,
  wanted: boolean,
) {
  const { api, missing } = useStudio()
  const [link, setLink] = useState<PreviewLink>()
  const [asked, setAsked] = useState(false)
  const available = !missing.preview && !missing.previewTypes.has(type)
  // Asked once when the document opens, to know whether to offer it, then on every save while open.
  const key = wanted ? rev : asked ? undefined : rev
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for the revision while the pane is open
  useEffect(() => {
    if (id === undefined || !available || key === undefined) return
    let current = true
    api['documents.preview']({ id }).then(
      (result) => {
        if (!current) return
        setAsked(true)
        setLink({ url: result.url, rev: key, ...(result.expiresAt ? { expiresAt: result.expiresAt } : {}) })
      },
      (error) => {
        if (!current) return
        setAsked(true)
        const failed = toStudioError(error)
        if (failed.code === 'unsupported') {
          // No preview settings, or none for this type: there is nothing to offer.
          if (failed.details?.type !== undefined) missing.previewTypes.add(type)
          else missing.preview = true
          setLink(undefined)
        } else setLink({ problem: failed.message })
      },
    )
    return () => {
      current = false
    }
  }, [api, id, key, available])
  return available ? link : undefined
}

export function PreviewPane({ link, onClose }: { link: PreviewLink; onClose(): void }) {
  return (
    <aside className="vs-preview" aria-label="Preview" data-testid="preview">
      <header className="vs-preview-head">
        <strong>Preview</strong>
        <span className="vs-preview-actions">
          {'url' in link ? (
            <ButtonLink
              size="sm"
              variant="quiet"
              icon={icons.External}
              href={link.url}
              target="_blank"
              rel="noreferrer"
            >
              Open in a new tab
            </ButtonLink>
          ) : null}
          <Button size="sm" variant="quiet" icon={icons.Close} onClick={onClose}>
            Close
          </Button>
        </span>
      </header>
      {'url' in link ? (
        // A token may come out the same within one second, so the revision decides when to load again.
        <iframe
          key={`${link.rev}:${link.url}`}
          src={link.url}
          title="Preview of this draft"
          className="vs-preview-frame"
        />
      ) : (
        <p className="vs-help">{link.problem}</p>
      )}
    </aside>
  )
}

type UsedBy = BuiltinOutput<'documents.usedBy'>

/** The documents that reference this one, read again after every write. */
export function useUsedBy(id: string | undefined): Loaded<UsedBy> {
  const { api, version } = useStudio()
  return useLoad<UsedBy>(
    async () => (id === undefined ? { items: [], more: false } : api['documents.usedBy']({ id, limit: 50 })),
    [id, version],
  )
}

/** The Used by view: the documents that reference this one, anywhere inside them. */
export function UsedByView({ found }: { found: Loaded<UsedBy> }) {
  const { manifest } = useStudio()
  const items = found.data?.items ?? []
  return (
    <section className="vs-used-by" data-testid="used-by" aria-busy={found.loading || undefined}>
      {found.error ? <p className="vs-issues">{found.error.message}</p> : null}
      {found.data && items.length === 0 ? (
        <EmptyState title="Nothing references this yet" icon={icons.Link}>
          Documents that link to this one are listed here.
        </EmptyState>
      ) : null}
      {items.length > 0 ? (
        <ul className="vs-rows" aria-label="Documents that use this one">
          {items.map((item) => {
            const type = findType(manifest, item._type)
            return (
              <li key={item._id}>
                <ListRow
                  href={`#${docRoute(item._id)}`}
                  title={item.title || item._id}
                  meta={[
                    type ? typeLabel(type) : item._type,
                    item._locale ?? '',
                    item._status === 'draft' ? 'draft' : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                />
              </li>
            )
          })}
        </ul>
      ) : null}
      {found.data?.more ? <p className="vs-muted">Only the first 50 are listed.</p> : null}
    </section>
  )
}
