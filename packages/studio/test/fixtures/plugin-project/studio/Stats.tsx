import type { ToolProps } from '@vandracms/studio'

/** Lists the document types, and opens a sub-page of its own. */
export function Stats({ manifest, route, navigateTool }: ToolProps) {
  return (
    <div data-testid="stats-tool">
      <h1>Stats</h1>
      <p data-testid="type-count">{`${manifest.types.length} types`}</p>
      <p data-testid="tool-route">{route || 'start'}</p>
      <button type="button" onClick={() => navigateTool('detail')}>
        Detail
      </button>
    </div>
  )
}
