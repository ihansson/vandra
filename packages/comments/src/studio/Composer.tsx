/**
 * Where a comment is written: a text area that offers people to mention
 * after an @, and a button. The text shows a mention as "@Name"; it is kept
 * as `<@actor id>`, so a name that two people share still means one.
 *
 * Keyboard: type @ and a few letters to see people, Up and Down to move
 * through them, Enter or Tab to mention one, Escape to close the list.
 * Ctrl+Enter or ⌘+Enter sends.
 */
import { Button, cx, TextArea, VisuallyHidden } from '@vandracms/ui'
import { type KeyboardEvent, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { MENTION } from '../text.js'
import type { Person } from './api.js'
import { useCommentsStrings } from './strings.js'

export interface ComposerProps {
  /** Names the text area. */
  label: string
  /** Shown under the text area, and read with it. */
  help?: string
  people: readonly Person[]
  /** Stored text to start from, when editing. */
  initial?: string
  submitLabel: string
  onSubmit(text: string): Promise<void>
  onCancel?(): void
  autoFocus?: boolean
  testId?: string
}

const nameOf = (person: Person) => person.name ?? person.id

/** The text with each `<@id>` written as "@Name", and the names it used. */
export function toDisplay(
  text: string,
  people: readonly Person[],
): { text: string; chosen: Map<string, string> } {
  const chosen = new Map<string, string>()
  const shown = text.replace(MENTION, (_whole, id: string) => {
    const person = people.find((one) => one.id === id)
    const token = `@${person ? nameOf(person) : id}`
    chosen.set(token, id)
    return token
  })
  return { text: shown, chosen }
}

/** The text with each mention chosen in it written back as `<@id>`. Longer names first, so "@Ann Lee" is not read as "@Ann". */
export function toStored(text: string, chosen: ReadonlyMap<string, string>): string {
  let stored = text
  for (const [token, id] of [...chosen].sort((a, b) => b[0].length - a[0].length))
    stored = stored.split(token).join(`<@${id}>`)
  return stored
}

/** The @ the caret is in the middle of, and what follows it, if any. */
function queryAt(text: string, caret: number): { start: number; query: string } | undefined {
  const before = text.slice(0, caret)
  const at = before.lastIndexOf('@')
  if (at < 0) return undefined
  if (at > 0 && !/\s/.test(before[at - 1]!)) return undefined
  const query = before.slice(at + 1)
  if (query.length > 40 || /[\n<>]/.test(query) || /\s\s/.test(query)) return undefined
  return { start: at, query }
}

export function Composer({
  label,
  help,
  people,
  initial,
  submitLabel,
  onSubmit,
  onCancel,
  autoFocus,
  testId,
}: ComposerProps) {
  const { say } = useCommentsStrings()
  const id = useId()
  const area = useRef<HTMLTextAreaElement>(null)
  const start = useMemo(() => toDisplay(initial ?? '', people), [initial, people])
  const [value, setValue] = useState(start.text)
  const chosen = useRef(start.chosen)
  const [caret, setCaret] = useState<number>()
  const [active, setActive] = useState(0)
  const [closed, setClosed] = useState(false)
  const [busy, setBusy] = useState(false)

  const asking = caret === undefined || closed ? undefined : queryAt(value, caret)
  const matches = useMemo(() => {
    if (!asking) return []
    const query = asking.query.toLowerCase()
    return people
      .filter((person) => {
        const name = nameOf(person).toLowerCase()
        return !query || name.startsWith(query) || name.split(/\s+/).some((word) => word.startsWith(query))
      })
      .slice(0, 8)
  }, [asking, people])
  const open = asking !== undefined && (matches.length > 0 || asking.query.length > 0)
  const current = Math.min(active, Math.max(matches.length - 1, 0))

  const pick = (person: Person) => {
    if (!asking) return
    const token = `@${nameOf(person)}`
    chosen.current.set(token, person.id)
    const end = asking.start + 1 + asking.query.length
    const next = `${value.slice(0, asking.start)}${token} ${value.slice(end)}`
    placeCaret.current = asking.start + token.length + 1
    setValue(next)
    setCaret(undefined)
  }

  // After a mention goes in, the caret goes after it, before the next key is typed.
  const placeCaret = useRef<number>(undefined)
  useLayoutEffect(() => {
    const at = placeCaret.current
    if (at === undefined || !area.current) return
    placeCaret.current = undefined
    area.current.focus()
    area.current.setSelectionRange(at, at)
  })

  const send = async () => {
    const text = toStored(value, chosen.current).trim()
    if (!text || busy) return
    setBusy(true)
    try {
      await onSubmit(text)
      setValue('')
      chosen.current = new Map()
    } finally {
      setBusy(false)
    }
  }

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      void send()
      return
    }
    if (!open) {
      if (event.key === 'Escape' && onCancel) {
        event.preventDefault()
        onCancel()
      }
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      setActive((current + step + matches.length) % Math.max(matches.length, 1))
    } else if ((event.key === 'Enter' || event.key === 'Tab') && matches[current]) {
      event.preventDefault()
      pick(matches[current])
    } else if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      setClosed(true)
    }
  }

  const listId = `${id}-people`
  const helpId = `${id}-help`
  const optionId = (index: number) => `${id}-person-${index}`
  return (
    <form
      className="vsc-composer"
      data-testid={testId}
      onSubmit={(event) => {
        event.preventDefault()
        void send()
      }}
    >
      <label className="vsc-label" htmlFor={`${id}-text`}>
        {label}
      </label>
      <div className="vsc-composer-field">
        <TextArea
          ref={area}
          id={`${id}-text`}
          rows={2}
          value={value}
          autoFocus={autoFocus}
          aria-describedby={help ? helpId : undefined}
          aria-controls={open ? listId : undefined}
          aria-activedescendant={open && matches[current] ? optionId(current) : undefined}
          onChange={(event) => {
            setValue(event.target.value)
            setCaret(event.target.selectionStart)
            setClosed(false)
            setActive(0)
          }}
          onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
          onBlur={() => setCaret(undefined)}
          onKeyDown={onKeyDown}
        />
        {open ? (
          <div className="vsc-people" id={listId} role="listbox" aria-label={say('comments.mention.list')}>
            {matches.length === 0 ? (
              <div className="vsc-people-none">{say('comments.mention.none')}</div>
            ) : (
              matches.map((person, index) => (
                // biome-ignore lint/a11y/useFocusableInteractive: focus stays in the text area, which points here with aria-activedescendant
                <div
                  key={person.id}
                  id={optionId(index)}
                  role="option"
                  aria-selected={index === current}
                  className={cx('vsc-person', index === current && 'vsc-person-active')}
                  // Keep the text area's focus, so the caret stays where the name goes.
                  onMouseDown={(event) => {
                    event.preventDefault()
                    pick(person)
                  }}
                >
                  <span>{nameOf(person)}</span>
                  {person.name ? <span className="vsc-muted">{person.id}</span> : null}
                </div>
              ))
            )}
          </div>
        ) : null}
      </div>
      {help ? (
        <p className="vsc-muted vsc-help" id={helpId}>
          {help}
        </p>
      ) : null}
      <VisuallyHidden aria-live="polite">
        {open && matches.length ? say('comments.mention.count', { count: matches.length }) : ''}
      </VisuallyHidden>
      <div className="vsc-composer-actions">
        {onCancel ? (
          <Button size="sm" variant="quiet" onClick={onCancel}>
            {say('comments.cancel')}
          </Button>
        ) : null}
        <Button size="sm" variant="primary" type="submit" busy={busy} disabled={!value.trim()}>
          {submitLabel}
        </Button>
      </div>
    </form>
  )
}
