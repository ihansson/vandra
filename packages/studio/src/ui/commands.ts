/**
 * The command registry. Every action in the Studio is a command, so the
 * command palette can run it and a keyboard alone reaches all of them. The
 * shell registers navigation and the scheme and density switches; an open
 * document registers its actions for as long as it is open.
 */
import type { Command } from '@vandracms/ui'
import { createContext, useContext, useEffect, useId, useRef } from 'react'

export type { Command }

export class CommandRegistry {
  private owners = new Map<string, Command[]>()
  private listeners = new Set<() => void>()
  private snapshot: Command[] = []

  /** Set the commands of one owner, replacing what it registered before. */
  set(owner: string, commands: Command[]): void {
    if (commands.length) this.owners.set(owner, commands)
    else this.owners.delete(owner)
    this.snapshot = [...this.owners.values()].flat()
    for (const listener of this.listeners) listener()
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getSnapshot = (): Command[] => this.snapshot
}

export const CommandContext = createContext<CommandRegistry>(new CommandRegistry())

/**
 * Register commands while the calling component is mounted. `key` stands
 * for everything the commands depend on; they are registered again when it
 * changes. The latest `run` functions are always the ones called.
 */
export function useCommands(commands: Command[], key: string): void {
  const registry = useContext(CommandContext)
  const owner = useId()
  const latest = useRef(commands)
  latest.current = commands
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for what the commands depend on
  useEffect(() => {
    registry.set(
      owner,
      latest.current.map((command) => ({
        ...command,
        run: () => latest.current.find((current) => current.id === command.id)?.run(),
      })),
    )
  }, [registry, owner, key])
  useEffect(() => () => registry.set(owner, []), [registry, owner])
}

/** The platform's way of writing shortcuts: Mac symbols, else key names. */
export const isMac = (): boolean =>
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)

/**
 * A shortcut of Cmd (Ctrl elsewhere), maybe Alt, and one key, as it is
 * shown: `⌘⌥P` on a Mac, `Ctrl Alt P` elsewhere, with the key names from
 * the Studio's strings.
 */
export function shortcutText(
  key: string,
  options: { alt?: boolean; ctrl: string; altName: string },
  mac = isMac(),
): string {
  if (mac) return `⌘${options.alt ? '⌥' : ''}${key}`
  return [options.ctrl, ...(options.alt ? [options.altName] : []), key].join(' ')
}

/** Cmd (Ctrl elsewhere) and Alt and P: publish the open document. Read by key position, since Alt changes the letter. */
export function isPublishShortcut(event: {
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  code: string
}): boolean {
  return (event.metaKey || event.ctrlKey) && event.altKey && !event.shiftKey && event.code === 'KeyP'
}
