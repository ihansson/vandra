/**
 * A plugin tool's screen at `#/tool/<key>`, and the boundary every plugin
 * component is drawn in (the document views, actions and badges are drawn
 * by the editor). Inside the boundary
 * so a plugin that throws shows its error in its own place and the rest of
 * the Studio keeps working.
 */
import { Button, useStrings } from '@vandracms/ui'
import { Component, type ErrorInfo, type ReactNode } from 'react'
import { useStudioTools } from '../plugins.js'
import { useT } from '../strings/index.js'
import { useStudio } from './context.js'

interface BoundaryProps {
  /** The plugin, and which of its parts this is, to name when it fails. */
  plugin: string
  kind: 'tool' | 'view' | 'action' | 'badge' | 'marker'
  title: string
  children: ReactNode
}

/** Catches a plugin component's error, so one plugin cannot take the Studio down. */
export class PluginBoundary extends Component<BoundaryProps, { error: Error | null }> {
  override state = { error: null as Error | null }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    const { plugin, kind, title } = this.props
    console.error(
      `Vandra Studio: the "${plugin}" plugin's ${kind} "${title}" failed.`,
      error,
      info.componentStack,
    )
  }

  override render() {
    if (!this.state.error) return this.props.children
    return (
      <PluginFailure
        plugin={this.props.plugin}
        kind={this.props.kind}
        title={this.props.title}
        error={this.state.error}
        onRetry={() => this.setState({ error: null })}
      />
    )
  }
}

function PluginFailure({
  plugin,
  kind,
  title,
  error,
  onRetry,
}: Omit<BoundaryProps, 'children'> & { error: Error; onRetry(): void }) {
  const t = useT()
  return (
    <div className="vs-issues" role="alert" data-testid="plugin-error">
      <p>{t(`plugin.${kind}.failed`, { plugin, title, message: error.message })}</p>
      <Button size="sm" onClick={onRetry}>
        {t('common.tryAgain')}
      </Button>
    </div>
  )
}

/** A tool's screen. `rest` is the address after `#/tool/<key>/`. */
export function ToolScreen({ toolKey, rest }: { toolKey: string; rest: string }) {
  const { api, manifest, capabilities, navigate } = useStudio()
  const tool = useStudioTools().find((entry) => entry.key === toolKey)
  const strings = useStrings()
  const t = useT()
  if (!tool) return <p className="vs-issues">{t('plugin.noTool', { key: toolKey })}</p>
  const Tool = tool.component
  return (
    <section className="vs-tool" data-tool={tool.key} aria-label={tool.title}>
      <PluginBoundary key={tool.key} plugin={tool.plugin} kind="tool" title={tool.title}>
        <Tool
          route={rest}
          navigateTool={(route) =>
            navigate(`/tool/${tool.key}${route ? `/${route.replace(/^\/+/, '')}` : ''}`)
          }
          manifest={manifest}
          capabilities={capabilities}
          api={api}
          navigate={navigate}
          strings={strings}
        />
      </PluginBoundary>
    </section>
  )
}
