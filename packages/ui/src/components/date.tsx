/**
 * The date and date-time control, and the calendar it opens. Drawn on the
 * tokens like every other input, rather than the browser's own control,
 * whose glyph, focus ring and `dd/mm/yyyy` placeholder differ in every
 * browser and follow neither the scheme nor the density.
 */
import {
  type KeyboardEvent,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import {
  addTo,
  type CalendarDate,
  type ClockTime,
  daysInMonth,
  firstDayOfWeek,
  formatDate,
  formatMonth,
  formatTime,
  isoDate,
  isoTime,
  parseDate,
  parseTime,
  readIsoDate,
  readIsoTime,
  sameDate,
  today,
  weekday,
  weekdays,
} from '../dates.js'
import { icons } from '../icons.js'
import { useStrings } from '../strings.js'
import { cx } from './basic.js'
import { useField } from './form.js'
import { Popover } from './overlays.js'

export interface DateInputProps {
  /** `2026-12-16`, or with `time` `2026-12-16T09:00` (local time, no zone). Empty for no date. */
  value: string
  /** Called with a value in the same form, or `''` when the date is cleared. */
  onChange: (value: string) => void
  /** Adds a time beside the date. */
  time?: boolean
  readOnly?: boolean
  name?: string
  className?: string
  'aria-label'?: string
}

/**
 * A date, or a date and a time. The date is typed in the locale's own way
 * ("Dec 16, 2026", "16/12/2026", or `2026-12-16` anywhere) or picked from
 * the calendar; the time is typed ("14:30", "2:30 pm"). What is typed is
 * kept as it stands while it is not yet a date, and shown again in the
 * locale's form when the input is left.
 *
 * Keyboard: the date and the time are text inputs. In the calendar,
 * arrows move by a day or a week, Page Up and Page Down by a month (with
 * Shift, a year), Home and End to the week's start and end; Enter or Space
 * picks the day, Escape closes and returns to the button.
 */
export function DateInput({
  value,
  onChange,
  time = false,
  readOnly = false,
  name,
  className,
  'aria-label': ariaLabel,
}: DateInputProps) {
  const field = useField()
  const strings = useStrings()
  const { t, locale } = strings
  const ownId = useId()
  const inputId = field.id ?? `vs-date-${ownId}`
  const labelId = field.id ? `${field.id}-label` : undefined
  const noteId = `${inputId}-note`
  const timeLabelId = `${inputId}-time`
  const pickLabelId = `${inputId}-pick`

  const date = readIsoDate(value)
  const clock = readIsoTime(value)
  const shownDate = date ? formatDate(date, locale) : ''
  const shownTime = clock ? formatTime(clock, locale) : ''
  const [dateText, setDateText] = useState(shownDate)
  const [timeText, setTimeText] = useState(shownTime)
  const [problem, setProblem] = useState<'date' | 'time' | null>(null)
  const [open, setOpen] = useState(false)
  const editing = useRef<'date' | 'time' | null>(null)
  const day = useRef<HTMLButtonElement>(null)

  // A value from outside replaces the words, except in the input being typed in.
  useEffect(() => {
    if (editing.current !== 'date') setDateText(shownDate)
    if (editing.current !== 'time') setTimeText(shownTime)
  }, [shownDate, shownTime])

  const emit = (nextDate: CalendarDate | null, nextTime: ClockTime | null) => {
    const next = nextDate
      ? time
        ? `${isoDate(nextDate)}T${isoTime(nextTime ?? { hour: 0, minute: 0 })}`
        : isoDate(nextDate)
      : ''
    if (next !== value) onChange(next)
  }

  const typeDate = (text: string) => {
    setDateText(text)
    if (text.trim() === '') return emit(null, clock)
    const parsed = parseDate(text, locale)
    if (parsed) {
      setProblem(null)
      emit(parsed, clock ?? parseTime(timeText, locale))
    }
  }
  const typeTime = (text: string) => {
    setTimeText(text)
    const parsed = text.trim() === '' ? { hour: 0, minute: 0 } : parseTime(text, locale)
    if (parsed) {
      setProblem(null)
      if (date) emit(date, parsed)
    }
  }
  const leave = (which: 'date' | 'time') => {
    editing.current = null
    if (which === 'date') {
      if (dateText.trim() === '' || parseDate(dateText, locale)) setDateText(shownDate)
      else setProblem('date')
    } else if (timeText.trim() === '' || parseTime(timeText, locale)) setTimeText(shownTime)
    else setProblem('time')
  }

  const example = formatDate(today(), locale)
  const describedBy =
    [field['aria-describedby'], problem ? noteId : undefined].filter(Boolean).join(' ') || undefined
  const disabled = field.disabled === true
  const invalid = field['aria-invalid'] === true || problem !== null

  return (
    <div className={cx('vs-date', className)}>
      <div
        className={cx('vs-input', 'vs-date-box', time && 'vs-date-box-time')}
        data-disabled={disabled || undefined}
        data-readonly={(readOnly && !disabled) || undefined}
        data-invalid={invalid || undefined}
      >
        <input
          id={inputId}
          type="text"
          className="vs-date-text"
          value={dateText}
          name={name}
          placeholder={example}
          autoComplete="off"
          spellCheck={false}
          readOnly={readOnly}
          disabled={disabled}
          required={field.required}
          aria-label={ariaLabel}
          aria-describedby={describedBy}
          aria-invalid={problem === 'date' || field['aria-invalid'] || undefined}
          onFocus={() => {
            editing.current = 'date'
          }}
          onChange={(event) => typeDate(event.target.value)}
          onBlur={() => leave('date')}
          onKeyDown={(event) => {
            if (event.key === 'Enter') leave('date')
          }}
        />
        {time ? (
          <>
            <span className="vs-date-gap" aria-hidden="true" />
            <span id={timeLabelId} hidden>
              {t('ui.date.time')}
            </span>
            <input
              type="text"
              className="vs-date-text vs-date-clock"
              value={timeText}
              placeholder={formatTime({ hour: 9, minute: 0 }, locale)}
              autoComplete="off"
              spellCheck={false}
              readOnly={readOnly}
              disabled={disabled}
              aria-labelledby={[labelId, timeLabelId].filter(Boolean).join(' ')}
              aria-describedby={describedBy}
              aria-invalid={problem === 'time' || undefined}
              onFocus={() => {
                editing.current = 'time'
              }}
              onChange={(event) => typeTime(event.target.value)}
              onBlur={() => leave('time')}
              onKeyDown={(event) => {
                if (event.key === 'Enter') leave('time')
              }}
            />
          </>
        ) : null}
        <span id={pickLabelId} hidden>
          {t('ui.date.pick')}
        </span>
        <Popover
          open={open}
          onOpenChange={setOpen}
          align="end"
          label={t('ui.date.calendar')}
          initialFocus={day}
          className="vs-calendar-popover"
          trigger={
            <button
              type="button"
              className="vs-date-button"
              disabled={disabled || readOnly}
              aria-labelledby={[pickLabelId, labelId].filter(Boolean).join(' ')}
            >
              <icons.Calendar />
            </button>
          }
        >
          <Calendar
            value={date}
            focusRef={day}
            onPick={(picked) => {
              setProblem(null)
              setDateText(formatDate(picked, locale))
              emit(picked, clock)
              setOpen(false)
            }}
          />
        </Popover>
      </div>
      {problem ? (
        <p className="vs-date-note" id={noteId} role="status">
          {problem === 'date'
            ? t('ui.date.notDate', { example })
            : t('ui.date.notTime', { example: formatTime({ hour: 14, minute: 30 }, locale) })}
        </p>
      ) : null}
    </div>
  )
}

export interface CalendarProps {
  /** The chosen day, marked and where focus starts. */
  value: CalendarDate | null
  onPick: (date: CalendarDate) => void
  /** Set to the day that has the Tab stop, for an overlay to focus first. */
  focusRef?: RefObject<HTMLButtonElement | null>
}

/**
 * A month of days to pick from: a table of buttons, one Tab stop, moved
 * through with the arrow keys. See `DateInput` for the keys.
 */
export function Calendar({ value, onPick, focusRef }: CalendarProps) {
  const { t, locale } = useStrings()
  const [focus, setFocus] = useState<CalendarDate>(() => value ?? today())
  const [moved, setMoved] = useState(false)
  const grid = useRef<HTMLTableElement>(null)
  const titleId = useId()
  const first = firstDayOfWeek(locale)
  const names = weekdays(locale, first)
  const now = today()

  // Focus follows the arrow keys; on opening, the overlay puts it on the focused day.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the focused day changes
  useLayoutEffect(() => {
    if (moved)
      grid.current?.querySelector<HTMLButtonElement>('button[tabindex="0"]')?.focus({ preventScroll: true })
  }, [focus.year, focus.month, focus.day])

  /** Moves the Tab stop; from the keyboard, focus goes with it. A month button keeps its focus. */
  const go = (next: CalendarDate, byKey = false) => {
    setMoved(byKey)
    setFocus(next)
  }
  const onKey = (event: KeyboardEvent<HTMLTableElement>) => {
    const step: Record<string, () => CalendarDate> = {
      ArrowLeft: () => addTo(focus, { days: -1 }),
      ArrowRight: () => addTo(focus, { days: 1 }),
      ArrowUp: () => addTo(focus, { days: -7 }),
      ArrowDown: () => addTo(focus, { days: 7 }),
      PageUp: () => addTo(focus, event.shiftKey ? { years: -1 } : { months: -1 }),
      PageDown: () => addTo(focus, event.shiftKey ? { years: 1 } : { months: 1 }),
      Home: () => addTo(focus, { days: -((weekday(focus) - first + 7) % 7) }),
      End: () => addTo(focus, { days: 6 - ((weekday(focus) - first + 7) % 7) }),
    }
    const move = step[event.key]
    if (!move) return
    event.preventDefault()
    go(move(), true)
  }

  // The weeks of the focused month, padded to whole weeks with empty cells.
  const lead = (weekday({ ...focus, day: 1 }) - first + 7) % 7
  const count = daysInMonth(focus.year, focus.month)
  const cells: Array<number | null> = [
    ...Array.from({ length: lead }, () => null),
    ...Array.from({ length: count }, (_, i) => i + 1),
  ]
  while (cells.length % 7) cells.push(null)
  const weeks = Array.from({ length: cells.length / 7 }, (_, i) => cells.slice(i * 7, i * 7 + 7))

  return (
    <div className="vs-calendar">
      <div className="vs-calendar-head">
        <button
          type="button"
          className="vs-btn vs-btn-quiet vs-icon-btn vs-btn-sm"
          aria-label={t('ui.date.previousMonth')}
          onClick={() => go(addTo(focus, { months: -1 }))}
        >
          <icons.ChevronLeft />
        </button>
        <h2 className="vs-calendar-title" id={titleId} aria-live="polite">
          {formatMonth(focus.year, focus.month, locale)}
        </h2>
        <button
          type="button"
          className="vs-btn vs-btn-quiet vs-icon-btn vs-btn-sm"
          aria-label={t('ui.date.nextMonth')}
          onClick={() => go(addTo(focus, { months: 1 }))}
        >
          <icons.ChevronRight />
        </button>
      </div>
      <table className="vs-calendar-grid" aria-labelledby={titleId} ref={grid} onKeyDown={onKey}>
        <thead>
          <tr>
            {names.map((name) => (
              <th key={name.long} scope="col" abbr={name.long}>
                <span aria-hidden="true">{name.short}</span>
                <span className="vs-visually-hidden">{name.long}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {weeks.map((week) => (
            <tr key={week.find((day) => day !== null)}>
              {week.map((day, i) => {
                if (day === null)
                  // biome-ignore lint/suspicious/noArrayIndexKey: an empty cell is only its position
                  return <td key={`e${i}`} />
                const at = { year: focus.year, month: focus.month, day }
                return (
                  <td key={day}>
                    <button
                      type="button"
                      className="vs-calendar-day"
                      tabIndex={day === focus.day ? 0 : -1}
                      ref={day === focus.day ? focusRef : undefined}
                      aria-label={formatDate(at, locale, 'full')}
                      aria-pressed={sameDate(at, value)}
                      aria-current={sameDate(at, now) ? 'date' : undefined}
                      onClick={() => onPick(at)}
                    >
                      {day}
                    </button>
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="vs-calendar-foot">
        <button type="button" className="vs-btn vs-btn-quiet vs-btn-sm" onClick={() => onPick(now)}>
          {t('ui.date.today')}
        </button>
      </div>
    </div>
  )
}
