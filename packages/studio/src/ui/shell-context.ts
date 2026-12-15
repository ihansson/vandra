/** What the shell offers the screens inside it. Its own module, so the editor and the shell do not import each other. */
import { createContext, type ReactNode, useContext } from 'react'

const noop = () => {}

/** A document the editor has opened: what the shell needs to list it and to name it. */
export interface OpenedDocument {
  id: string
  type: string
  title: string
}

export interface ShellValue {
  /** The editor reports each document it shows, and its title as it changes. */
  opened(doc: OpenedDocument): void
  /** Set when the open document was reached from inside another one. */
  back?: { label: string; onBack(): void }
  /** Under 640 px: one region at a time. */
  narrow: boolean
  /** Put a second region beside the document (the preview), or take it away. */
  setSplit(node: ReactNode | undefined): void
}

export const ShellContext = createContext<ShellValue>({ opened: noop, narrow: false, setSplit: noop })

export function useShell(): ShellValue {
  return useContext(ShellContext)
}
