import { createRoot } from 'react-dom/client'
import { Studio, type StudioProps } from './ui/Studio.js'

/** Render the Studio into an element. Returns the function that removes it. */
export function mountStudio(element: Element, props: StudioProps): () => void {
  const root = createRoot(element)
  root.render(<Studio {...props} />)
  return () => root.unmount()
}
