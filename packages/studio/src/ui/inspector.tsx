/**
 * The document as stored, as JSON: what a developer checks when a field does
 * not show what they expect. It opens from the command palette, so it needs
 * no column or button of its own.
 */
import { Button, Dialog, icons, Tabs, useToast } from '@vandracms/ui'
import { useState } from 'react'
import { useT } from '../strings/index.js'
import { useLoad, useStudio } from './context.js'

type Doc = Record<string, unknown> & { _id: string }

export function JsonInspector({ document, onClose }: { document: Doc; onClose(): void }) {
  const { api, capabilities } = useStudio()
  const t = useT()
  const toast = useToast()
  const [which, setWhich] = useState<'draft' | 'published'>('draft')
  const published = useLoad(
    async () =>
      capabilities.drafts && document._id
        ? ((await api['documents.get']({ id: document._id, perspective: 'published' }))
            .document as Doc | null)
        : null,
    [document._id, document._rev],
  )
  // On a store without drafts the document is the published version, so there is only one to show.
  const both = published.data != null && JSON.stringify(published.data) !== JSON.stringify(document)
  const shown = which === 'published' && published.data ? published.data : document
  const text = JSON.stringify(shown, null, 2)
  const copy = () =>
    void navigator.clipboard.writeText(text).then(
      () => toast({ title: t('inspect.copied'), tone: 'ok' }),
      () => toast({ title: t('inspect.copyFailed'), tone: 'danger' }),
    )
  return (
    <Dialog
      open
      size="lg"
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      title={t('inspect.title')}
      actions={
        <>
          <Button icon={icons.Copy} onClick={copy}>
            {t('inspect.copy')}
          </Button>
          <Button variant="primary" onClick={onClose}>
            {t('common.close')}
          </Button>
        </>
      }
    >
      {both ? (
        <Tabs
          label={t('inspect.version')}
          value={which}
          onChange={(value) => setWhich(value === 'published' ? 'published' : 'draft')}
          items={[
            { value: 'draft', label: t('inspect.draft') },
            { value: 'published', label: t('inspect.published') },
          ]}
          className="vs-json-tabs"
        />
      ) : null}
      {/* A scrolling region is a Tab stop, so it scrolls by keyboard too. */}
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must take focus (WCAG 2.1.1) */}
      {/* biome-ignore lint/a11y/useSemanticElements: the text is preformatted; the role names it as a place to read */}
      <pre className="vs-json" role="region" tabIndex={0} aria-label={t('inspect.region')}>
        {text}
      </pre>
    </Dialog>
  )
}
