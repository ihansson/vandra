/**
 * The screens plugins add: a tool at `#/tool/<key>`, and a document view at
 * `#/doc/<id>/view/<key>`. Each plugin component is drawn inside a boundary,
 * so a plugin that throws shows its error in its own place and the rest of
 * the Studio keeps working.
 */
import type { TypeManifest } from '@vandra/core'
import { Component, type ErrorInfo, type ReactNode } from 'react'
import { documentTitle, findType, typeLabel } from '../model.js'
import { useDocumentViews, useStudioTools } from '../plugins.js'
import { useLoad, useStudio } from './context.js'

interface BoundaryProps {
  /** Who to name when it fails, such as `the "seo" plugin's view "Score"`. */
  what: string
  children: ReactNode
}

/** Catches a plugin component's error, so one plugin cannot take the Studio down. */
export class PluginBoundary extends Component<BoundaryProps, { error: Error | null }> {
  override state = { error: null as Error | null }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`Vandra Studio: ${this.props.what} failed.`, error, info.componentStack)
  }

  override render() {
    if (!this.state.error) return this.props.children
    return (
      <div className="vs-issues" role="alert" data-testid="plugin-error">
        <p>
          {this.props.what.charAt(0).toUpperCase() + this.props.what.slice(1)} stopped with an error:{' '}
          {this.state.error.message}
        </p>
        <button type="button" className="vs-button" onClick={() => this.setState({ error: null })}>
          Try again
        </button>
      </div>
    )
  }
}

/** A tool's screen. `rest` is the address after `#/tool/<key>/`. */
export function ToolScreen({ toolKey, rest }: { toolKey: string; rest: string }) {
  const { api, manifest, capabilities, navigate } = useStudio()
  const tool = useStudioTools().find((entry) => entry.key === toolKey)
  if (!tool) return <p className="vs-issues">No Studio plugin adds a tool named “{toolKey}”.</p>
  const Tool = tool.component
  return (
    <section className="vs-tool" data-tool={tool.key} aria-label={tool.title}>
      <PluginBoundary key={tool.key} what={`the "${tool.plugin}" plugin's tool "${tool.title}"`}>
        <Tool
          route={rest}
          navigateTool={(route) =>
            navigate(`/tool/${tool.key}${route ? `/${route.replace(/^\/+/, '')}` : ''}`)
          }
          manifest={manifest}
          capabilities={capabilities}
          api={api}
          navigate={navigate}
        />
      </PluginBoundary>
    </section>
  )
}

/**
 * The row of a document's views: Edit, History on a plugin view (the
 * editor has its own button), then every plugin view for the type. A stopgap until stream D draws the
 * `DocumentViews` slot, which reads the same `useDocumentViews`.
 */
export function DocumentViewLinks({
  id,
  type,
  current,
  withHistory = false,
}: {
  id: string
  type: string
  current?: string
  /** The editor has its own History button; a plugin view does not. */
  withHistory?: boolean
}) {
  const { capabilities } = useStudio()
  const views = useDocumentViews(type)
  if (views.length === 0) return null
  const link = (key: string | undefined, label: string, href: string) => (
    <a
      key={key ?? 'edit'}
      href={href}
      className="vs-view-link"
      aria-current={current === key ? 'page' : undefined}
      data-view={key ?? 'edit'}
    >
      {label}
    </a>
  )
  return (
    <nav className="vs-view-links" aria-label="Document views">
      {link(undefined, 'Edit', `#/doc/${id}`)}
      {withHistory && capabilities.history ? link('history', 'History', `#/doc/${id}/history`) : null}
      {views.map((view) => link(view.key, view.title, `#/doc/${id}/view/${view.key}`))}
    </nav>
  )
}

/** A plugin's view of one document, under the document's title. */
export function DocumentViewScreen({ id, viewKey }: { id: string; viewKey: string }) {
  const { api, manifest, capabilities, navigate, version } = useStudio()
  const loaded = useLoad(async () => {
    const [draft, published] = await Promise.all([
      api['documents.get']({ id, perspective: 'draft' }),
      api['documents.get']({ id, perspective: 'published' }),
    ])
    return {
      document: draft.document as Record<string, unknown> | null,
      published: published.document as Record<string, unknown> | null,
    }
  }, [id, version])

  if (loaded.error) return <p className="vs-issues">{loaded.error.message}</p>
  if (!loaded.data) return <p className="vs-empty">Loading…</p>
  const doc = loaded.data.document ?? loaded.data.published
  const type = doc ? findType(manifest, String(doc._type)) : undefined
  if (!doc || !type) return <p className="vs-issues">There is no document “{id}”.</p>
  return (
    <ViewBody
      id={id}
      viewKey={viewKey}
      type={type}
      document={loaded.data.document}
      published={loaded.data.published}
      title={documentTitle(manifest, doc)}
      api={api}
      manifest={manifest}
      capabilities={capabilities}
      navigate={navigate}
    />
  )
}

function ViewBody({
  id,
  viewKey,
  type,
  title,
  document,
  published,
  ...shared
}: {
  id: string
  viewKey: string
  type: TypeManifest
  title: string
  document: Record<string, unknown> | null
  published: Record<string, unknown> | null
} & Pick<ReturnType<typeof useStudio>, 'api' | 'manifest' | 'capabilities' | 'navigate'>) {
  const view = useDocumentViews(type.name).find((entry) => entry.key === viewKey)
  const View = view?.component
  return (
    <article className="vs-editor" data-document={id} data-view={viewKey}>
      <header className="vs-editor-head">
        <div>
          <p className="vs-muted">{typeLabel(type)}</p>
          <h1>{title}</h1>
        </div>
      </header>
      <DocumentViewLinks id={id} type={type.name} current={viewKey} withHistory />
      {view && View ? (
        <PluginBoundary key={view.key} what={`the "${view.plugin}" plugin's view "${view.title}"`}>
          <View
            documentId={id}
            schemaType={type}
            document={document ?? published}
            published={published}
            api={shared.api}
            manifest={shared.manifest}
            capabilities={shared.capabilities}
            navigate={shared.navigate}
          />
        </PluginBoundary>
      ) : (
        <p className="vs-issues">
          Documents of type “{type.name}” have no view named “{viewKey}”.
        </p>
      )}
    </article>
  )
}
