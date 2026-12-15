/**
 * A plugin tool's screen at `#/tool/<key>`, and the boundary every plugin
 * component is drawn in (the document views are drawn by the editor, under
 * the document's title). Inside the boundary
 * so a plugin that throws shows its error in its own place and the rest of
 * the Studio keeps working.
 */
import { Button } from '@vandra/ui'
import { Component, type ErrorInfo, type ReactNode } from 'react'
import { useStudioTools } from '../plugins.js'
import { useStudio } from './context.js'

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
        <Button size="sm" onClick={() => this.setState({ error: null })}>
          Try again
        </Button>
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
