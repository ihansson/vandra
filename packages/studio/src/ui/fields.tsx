/**
 * The form editor, generated from the schema manifest. One input per core
 * field kind, drawn with the `@vandracms/ui` controls. Every input reports its
 * change as patch steps, never as a new whole value, so concurrent edits to
 * other fields merge (spec section 09).
 *
 * Each built-in input sits in the `FieldWrapper` slot with its label from
 * the `FieldLabel` slot, and each item of a block list is the `BlockItem`
 * slot, so a project can restyle these without rewriting the inputs.
 */
import type { FieldManifest, PatchStep, Path, ValidationIssue } from '@vandracms/core'
import {
  Badge,
  Button,
  Checkbox,
  cx,
  DateInput,
  Field,
  IconButton,
  icons,
  Menu,
  NumberInput as NumberControl,
  Select,
  TextArea,
  TextInput,
  Tooltip,
  useStrings,
  VisuallyHidden,
} from '@vandracms/ui'
import {
  createContext,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react'
import { fieldState } from '../conditions.js'
import {
  fieldLabel,
  humanize,
  type IssueIndex,
  insertStep,
  issuesAt,
  issuesUnder,
  moveStep,
  moveToStep,
  rekey,
  setStep,
  summarize,
} from '../model.js'
import { MarkerTargetContext, useFieldMarkers } from '../plugins.js'
import { RichTextInput } from '../richtext/RichTextInput.js'
import { type BlockItemActions, Slot, type StudioSlotProps } from '../slots.js'
import { useT } from '../strings/index.js'
import { AddMenu, type AddOption, DragHandle, dropMark, useListDrag } from './blocks.js'
import { PendingContext, StudioContext, useStudio } from './context.js'
import { AssetInput, ReferenceInput } from './pickers.js'
import { PluginBoundary } from './plugin-screens.js'

export interface FieldInputProps {
  /** The field's name in its parent, used for the label. */
  name: string
  field: FieldManifest
  /** Where the value sits in the document. */
  path: Path
  value: unknown
  /** The whole document as the editor shows it. Steps read their `expect` from it. */
  doc: Record<string, unknown>
  onChange(steps: PatchStep[]): void
  issues: IssueIndex
  readOnly: boolean
  /** Changes when the document is replaced from outside. Inputs with their own state start again. */
  epoch: number
  /** Overrides the label taken from the name. */
  label?: string
}

type Record_ = Record<string, unknown>
const isRecord = (value: unknown): value is Record_ =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** A new object for these fields, with the static defaults the manifest lists. */
export function blankValue(fields: Record<string, FieldManifest> | undefined): Record_ {
  const out: Record_ = {}
  for (const [name, field] of Object.entries(fields ?? {})) {
    if (field.default && 'value' in field.default && !field.localized) out[name] = field.default.value
  }
  return out
}

/** Kinds that are short enough to sit two to a row where the form is wide enough. */
const SHORT_KINDS = new Set(['number', 'boolean', 'date', 'datetime', 'enum'])

/** `half` or `full`: the `studio.width` hint, else half for short kinds. */
export function fieldWidth(field: FieldManifest): 'half' | 'full' {
  const hint = field.studio?.width
  if (hint === 'half' || hint === 'full') return hint
  return SHORT_KINDS.has(field.kind) && !field.localized ? 'half' : 'full'
}

/** Problems with no label of their own: under an item of a list, or under an input drawn bare. */
export function IssueList({ issues, id }: { issues: ValidationIssue[]; id?: string }) {
  if (issues.length === 0) return null
  return (
    <ul className="vs-field-errors" id={id}>
      {issues.map((issue) => (
        <li key={`${issue.rule}:${issue.message}`}>
          <icons.Error />
          <span>{issue.message}</span>
        </li>
      ))}
    </ul>
  )
}

/**
 * Warnings from the schema's `.warn()` validators, by path. They never
 * block, so they sit apart from the issues every input is given.
 */
export const WarningsContext = createContext<IssueIndex>(new Map())

/** Warnings under a field, in amber. */
export function WarningList({ warnings }: { warnings: ValidationIssue[] }) {
  if (warnings.length === 0) return null
  return (
    <ul className="vs-field-warnings">
      {warnings.map((warning) => (
        <li key={warning.message}>
          <icons.Warning />
          <span>{warning.message}</span>
        </li>
      ))}
    </ul>
  )
}

/** The default `FieldLabel`: the words, from the name or a `studio.title` hint. */
export function FieldLabel({ label }: StudioSlotProps['FieldLabel']) {
  return <>{label}</>
}

/**
 * The default `FieldWrapper`. A single control is a `Field` from
 * `@vandracms/ui`, which wires its id, help and errors to the control. A group
 * of controls is a `fieldset` named by its label as the legend.
 */
export function FieldWrapper({
  field,
  label,
  issues,
  group,
  disabled,
  markers,
  children,
}: StudioSlotProps['FieldWrapper']) {
  const id = useId()
  const t = useT()
  const messages = issues.map((issue) => issue.message)
  if (!group)
    return (
      <Field
        label={label}
        help={field.description}
        error={messages}
        required={field.required === true}
        disabled={disabled}
        // A checkbox sits before its label, as checkboxes do everywhere else.
        layout={field.kind === 'boolean' ? 'inline' : 'stack'}
        {...(markers ? { actions: markers } : {})}
      >
        {children}
      </Field>
    )
  const helpId = field.description ? `${id}-help` : undefined
  const errorId = messages.length ? `${id}-error` : undefined
  return (
    <fieldset
      aria-describedby={[helpId, errorId].filter(Boolean).join(' ') || undefined}
      className={cx(
        'vs-field',
        'vs-field-set',
        messages.length > 0 && 'vs-field-invalid',
        markers ? 'vs-field-marked' : false,
      )}
    >
      <legend className="vs-field-label">
        {label}
        {field.required ? (
          <>
            <span className="vs-field-required" aria-hidden="true">
              *
            </span>
            <VisuallyHidden> {t('field.required')}</VisuallyHidden>
          </>
        ) : null}
      </legend>
      {/* After the legend, which must come first, and outside it, so a marker is not part of the group's name. */}
      {markers ? <span className="vs-field-actions vs-field-markers">{markers}</span> : null}
      {field.description ? (
        <p className="vs-field-help" id={helpId}>
          {field.description}
        </p>
      ) : null}
      {children}
      <IssueList issues={issues} {...(errorId ? { id: errorId } : {})} />
    </fieldset>
  )
}

export function FieldShell({
  props,
  group,
  bare,
  lock,
  children,
}: {
  props: FieldInputProps
  /** Leaves out the label and help text, for an input that is an item of a list. */
  bare?: boolean
  /** A field made of several controls is a group with a caption, not a labelled control. */
  group?: boolean
  /** The control has no read-only state of its own, so it is disabled while the form is read-only. */
  lock?: boolean
  children: ReactNode
}) {
  const { field, name, path, issues, readOnly } = props
  const markers = useMarkers(path, field, props.label ?? fieldLabel(name, field), bare === true)
  const own = issuesAt(issues, path)
  const warnings = issuesAt(useContext(WarningsContext), path)
  if (bare)
    return (
      <>
        {children}
        <IssueList issues={own} />
        <WarningList warnings={warnings} />
      </>
    )
  const text = props.label ?? fieldLabel(name, field)
  return (
    <>
      <Slot
        name="FieldWrapper"
        Default={FieldWrapper}
        props={{
          name,
          path,
          field,
          label: <Slot name="FieldLabel" Default={FieldLabel} props={{ name, path, field, label: text }} />,
          issues: own,
          group: group === true,
          disabled: lock === true && readOnly,
          ...(markers ? { markers } : {}),
          children,
        }}
      />
      <WarningList warnings={warnings} />
    </>
  )
}

/** Plugins' markers for one field, drawn, or nothing when no plugin adds any or the document is not saved. */
function useMarkers(path: Path, field: FieldManifest, label: string, bare: boolean): ReactNode {
  const target = useContext(MarkerTargetContext)
  const entries = useFieldMarkers(target?.schemaType.name ?? '')
  const studio = useContext(StudioContext)
  const strings = useStrings()
  if (!target || !studio || bare || entries.length === 0) return null
  const { api, navigate, version } = studio
  return entries.map((entry) => {
    const Marker = entry.component
    return (
      <PluginBoundary key={entry.key} plugin={entry.plugin} kind="marker" title={entry.key}>
        <Marker
          documentId={target.documentId}
          schemaType={target.schemaType}
          path={path}
          field={field}
          label={label}
          api={api}
          navigate={navigate}
          strings={strings}
          version={version}
        />
      </PluginBoundary>
    )
  })
}

// ---------------------------------------------------------------------------
// Scalars
// ---------------------------------------------------------------------------

function StringInput(props: FieldInputProps) {
  const { value, doc, path, onChange, readOnly, field } = props
  const text = typeof value === 'string' ? value : ''
  const change = (next: string) => onChange(setStep(doc, path, next))
  return (
    <FieldShell props={props}>
      {field.studio?.multiline === true ? (
        <TextArea
          rows={4}
          value={text}
          readOnly={readOnly}
          onChange={(event) => change(event.target.value)}
        />
      ) : (
        <TextInput
          type="text"
          value={text}
          readOnly={readOnly}
          onChange={(event) => change(event.target.value)}
        />
      )}
    </FieldShell>
  )
}

function NumberInput(props: FieldInputProps) {
  const { value, doc, path, onChange, field } = props
  return (
    <FieldShell props={props} lock>
      <NumberControl
        value={typeof value === 'number' ? value : null}
        {...(field.min !== undefined ? { min: field.min } : {})}
        {...(field.max !== undefined ? { max: field.max } : {})}
        onChange={(next) => onChange(setStep(doc, path, next ?? undefined))}
      />
    </FieldShell>
  )
}

function BooleanInput(props: FieldInputProps) {
  const { value, doc, path, onChange } = props
  return (
    <FieldShell props={props} lock>
      <Checkbox checked={value === true} onChange={(checked) => onChange(setStep(doc, path, checked))} />
    </FieldShell>
  )
}

const pad = (n: number) => String(n).padStart(2, '0')

/** A stored UTC datetime as the local `2026-12-16T09:00` the date control takes. */
export function toLocalInput(value: unknown): string {
  if (typeof value !== 'string') return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function DateTimeInput(props: FieldInputProps) {
  const { value, doc, path, onChange, readOnly, field } = props
  const dateOnly = field.kind === 'date'
  return (
    <FieldShell props={props}>
      <DateInput
        time={!dateOnly}
        value={dateOnly ? (typeof value === 'string' ? value : '') : toLocalInput(value)}
        readOnly={readOnly}
        onChange={(raw) => {
          if (raw === '') return onChange(setStep(doc, path, undefined))
          if (dateOnly) return onChange(setStep(doc, path, raw))
          // The control's time is local; the stored value is UTC.
          const date = new Date(raw)
          if (!Number.isNaN(date.getTime())) onChange(setStep(doc, path, date.toISOString()))
        }}
      />
    </FieldShell>
  )
}

/** The option that clears a choice. Not a value a schema can list, since enum values are words. */
const UNSET = ' unset'

function EnumInput(props: FieldInputProps) {
  const { value, doc, path, onChange, field } = props
  const t = useT()
  return (
    <FieldShell props={props} lock>
      <Select
        value={typeof value === 'string' && value ? value : null}
        placeholder={t('common.notSet')}
        options={[
          { value: UNSET, label: t('common.notSet') },
          ...(field.values ?? []).map((option) => ({ value: option, label: humanize(option) })),
        ]}
        onChange={(next) => onChange(setStep(doc, path, next && next !== UNSET ? next : undefined))}
      />
    </FieldShell>
  )
}

function JsonInput(props: FieldInputProps) {
  const { value, doc, path, onChange, readOnly, epoch } = props
  const format = (v: unknown) => (v === undefined ? '' : JSON.stringify(v, null, 2))
  const stored = format(value)
  const [text, setText] = useState(stored)
  const [problem, setProblem] = useState<string>()
  const t = useT()
  // What the text started from. Until the field is left, the text is a change the document has not heard of.
  const base = useRef({ text: stored, value })
  const pending = useContext(PendingContext)
  const holdKey = useRef({}).current
  const lastEpoch = useRef(epoch)
  // biome-ignore lint/correctness/useExhaustiveDependencies: `stored` stands for the value
  useEffect(() => {
    // Someone else's change shows at once, unless something is typed here: then it is settled on leaving the field.
    if (epoch === lastEpoch.current && text !== base.current.text) return
    lastEpoch.current = epoch
    base.current = { text: stored, value }
    setText(stored)
    setProblem(undefined)
  }, [epoch, stored])
  /** Write a value typed here, expecting what the text started from. */
  const write = (next: unknown) => {
    const expect = base.current.value ?? null
    base.current = { text, value: next }
    onChange(
      setStep(doc, path, next).map((step) =>
        'set' in step
          ? { set: { ...step.set, expect } }
          : 'unset' in step
            ? { unset: { ...step.unset, expect } }
            : step,
      ),
    )
  }
  /** The field is left: write what was typed. */
  const commit = () => {
    setProblem(undefined)
    // Only passing through writes nothing.
    if (text === base.current.text) return
    try {
      const parsed: unknown = text.trim() === '' ? undefined : JSON.parse(text)
      write(parsed ?? undefined)
    } catch {
      setProblem(t('field.json.invalid'))
    } finally {
      pending.release(holdKey)
    }
  }
  const commitRef = useRef(commit)
  commitRef.current = commit
  // An input that is taken away, as on opening another document, is not blurred first.
  useEffect(() => () => commitRef.current(), [])
  return (
    <FieldShell props={props}>
      <TextArea
        mono
        rows={5}
        value={text}
        readOnly={readOnly}
        spellCheck={false}
        onChange={(event) => {
          setText(event.target.value)
          if (event.target.value === base.current.text) pending.release(holdKey)
          else pending.hold(holdKey)
        }}
        onBlur={commit}
      />
      {problem ? (
        <p className="vs-field-note vs-text-danger" role="alert">
          {problem}
        </p>
      ) : null}
    </FieldShell>
  )
}

// ---------------------------------------------------------------------------
// Structure
// ---------------------------------------------------------------------------

/**
 * The inputs for a record of fields, at a path, in a grid where short
 * fields sit two to a row. Used for documents, objects and blocks. Each
 * input is in a cell named by `data-field`, which is how a problem finds its
 * field. `top` marks the document's own fields.
 */
export function FieldSet({
  fields,
  path,
  value,
  doc,
  onChange,
  issues,
  readOnly,
  epoch,
  top,
}: {
  fields: Record<string, FieldManifest>
  path: Path
  value: unknown
  doc: Record_
  onChange(steps: PatchStep[]): void
  issues: IssueIndex
  readOnly: boolean
  epoch: number
  top?: boolean
}) {
  const record = isRecord(value) ? value : {}
  const { roles } = useStudio()
  const t = useT()
  // Hints from the schema, read against the values beside the field (spec section 04).
  // A hidden field with a problem stays in the form, marked, so no problem is out of reach.
  const shown = Object.entries(fields).flatMap(([name, field]) => {
    const state = fieldState(field, { values: record, document: doc, roles })
    return state.hidden && issuesUnder(issues, [...path, name]) === 0 ? [] : [{ name, field, state }]
  })
  const half = shown.map(({ field, state }) => fieldWidth(field) === 'half' && !state.hidden)
  const widths = pairHalves(half)
  return (
    <div className={cx('vs-form-fields', top && 'vs-form-top')}>
      {shown.map(({ name, field, state }, index) => (
        <div
          key={name}
          className={cx(
            'vs-form-cell',
            widths[index] === 'half' && 'vs-form-cell-half',
            state.hidden && 'vs-form-cell-hidden',
          )}
          data-field={name}
          data-path={JSON.stringify([...path, name])}
        >
          {state.hidden ? <p className="vs-field-hidden-note">{t('field.hiddenWithProblem')}</p> : null}
          <FieldInput
            name={name}
            field={state.required && !field.required ? { ...field, required: true } : field}
            path={[...path, name]}
            value={record[name]}
            doc={doc}
            onChange={onChange}
            issues={issues}
            readOnly={readOnly || state.readOnly}
            epoch={epoch}
          />
        </div>
      ))}
    </div>
  )
}

/**
 * Which half-width fields keep their half. Short fields next to each other
 * pair up two to a row; one left over, with no short neighbour to share its
 * row, takes the whole row rather than sit beside a gap.
 */
export function pairHalves(half: readonly boolean[]): Array<'half' | 'full'> {
  const out: Array<'half' | 'full'> = []
  let run = 0
  half.forEach((isHalf, index) => {
    if (!isHalf) {
      run = 0
      out.push('full')
      return
    }
    run += 1
    const next = half[index + 1] === true
    // The first of a pair needs a neighbour after it; the second has one before it.
    out.push(run % 2 === 0 || next ? 'half' : 'full')
  })
  return out
}

function ObjectInput(props: FieldInputProps) {
  const { field, path, value, doc, onChange, issues, readOnly, epoch } = props
  return (
    <FieldShell props={props} group>
      <div className="vs-nested">
        <FieldSet
          fields={field.fields ?? {}}
          path={path}
          value={value}
          doc={doc}
          onChange={onChange}
          issues={issues}
          readOnly={readOnly}
          epoch={epoch}
        />
      </div>
    </FieldShell>
  )
}

/** A single tagged choice: pick the member, then fill in its fields. */
function UnionInput(props: FieldInputProps) {
  const { field, path, value, doc, onChange, issues, readOnly, epoch } = props
  const members = field.members ?? {}
  const tag = isRecord(value) && typeof value._type === 'string' ? value._type : ''
  const member = members[tag]
  const t = useT()
  return (
    <FieldShell props={props} group>
      <div className="vs-form-fields">
        <div className="vs-form-cell vs-form-cell-half">
          <Field label={t('field.union.kind')} disabled={readOnly}>
            <Select
              value={tag || null}
              placeholder={t('common.notSet')}
              options={[
                { value: UNSET, label: t('common.notSet') },
                ...Object.keys(members).map((name) => ({ value: name, label: humanize(name) })),
              ]}
              onChange={(next) => {
                const chosen = next && next !== UNSET ? next : undefined
                if ((chosen ?? '') === tag) return
                // Another member has other fields, so the whole value is replaced.
                onChange(
                  setStep(
                    doc,
                    path,
                    chosen ? { _type: chosen, ...blankValue(members[chosen]?.fields) } : undefined,
                  ),
                )
              }}
            />
          </Field>
        </div>
      </div>
      {member ? (
        <div className="vs-nested">
          <FieldSet
            fields={member.fields ?? {}}
            path={path}
            value={value}
            doc={doc}
            onChange={onChange}
            issues={issues}
            readOnly={readOnly}
            epoch={epoch}
          />
        </div>
      ) : null}
    </FieldShell>
  )
}

const SCALARS = new Set(['string', 'number', 'boolean', 'datetime', 'date', 'enum'])

/** The smallest document that holds `value` at `path`, so an item's own steps read the right `expect`. */
function standIn(path: Path, value: unknown): Record_ {
  return path.reduceRight<unknown>(
    (child, segment) =>
      typeof segment === 'string' ? { [segment]: child } : [{ ...(child as Record_), _key: segment._key }],
    value,
  ) as Record_
}

/** A list of plain values. They have no keys, so a change replaces the whole list. */
function ScalarArrayInput(props: FieldInputProps) {
  const { field, path, value, doc, onChange, issues, readOnly, epoch } = props
  const items = Array.isArray(value) ? value : []
  const t = useT()
  const of = field.of as FieldManifest
  const write = (next: unknown[]) => onChange(setStep(doc, path, next.length ? next : undefined))
  return (
    <FieldShell props={props} group>
      {items.length ? (
        <div className="vs-scalar-list">
          {items.map((item, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: plain values have no identity but their position
            <div className="vs-scalar-item" key={index}>
              <FieldInput
                name={`${props.name} ${index + 1}`}
                label={t('field.list.item', { number: index + 1 })}
                field={of}
                path={[...path, String(index)]}
                value={item}
                // The item is edited on its own and written back as part of the list.
                doc={standIn([...path, String(index)], item)}
                onChange={(steps) => {
                  const step = steps[0]
                  const next = [...items]
                  if (step && 'set' in step) next[index] = step.set.value
                  else next.splice(index, 1)
                  write(next)
                }}
                issues={issues}
                readOnly={readOnly}
                epoch={epoch}
              />
              {readOnly ? null : (
                <IconButton
                  icon={icons.Trash}
                  label={t('field.list.removeItem', { number: index + 1 })}
                  onClick={() => write(items.filter((_, i) => i !== index))}
                />
              )}
            </div>
          ))}
        </div>
      ) : null}
      {readOnly ? null : (
        <div className="vs-add">
          <Button
            size="sm"
            icon={icons.Plus}
            onClick={() => write([...items, of.kind === 'boolean' ? false : of.kind === 'number' ? 0 : ''])}
          >
            {t('field.list.addItem')}
          </Button>
        </div>
      )}
    </FieldShell>
  )
}

/**
 * A list of strings as tokens: type and press Enter to add one, and each
 * token has its own remove button. Pasting several lines adds a token per
 * line, and what is still typed when the field is left is added too, so
 * nothing typed is lost. A token with a problem is marked and its problem
 * listed under the field, by its text.
 *
 * Keyboard: Enter adds, Backspace in the empty field removes the last
 * token, and each token's remove button is a Tab stop. Removing is said
 * aloud.
 */
function TokenListInput(props: FieldInputProps) {
  const { path, value, doc, onChange, issues, readOnly, name, field } = props
  const items = (Array.isArray(value) ? value : []).map((item) =>
    typeof item === 'string' ? item : String(item),
  )
  const t = useT()
  const [draft, setDraft] = useState('')
  const [said, setSaid] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const write = (next: string[]) => onChange(setStep(doc, path, next.length ? next : undefined))
  const add = (text: string) => {
    const words = text
      .split(/\r?\n/)
      .map((word) => word.trim())
      .filter(Boolean)
    setDraft('')
    if (words.length) write([...items, ...words])
  }
  const remove = (index: number) => {
    const gone = items[index]
    write(items.filter((_, i) => i !== index))
    setSaid(t('field.tokens.removed', { value: gone ?? '' }))
    input.current?.focus()
  }
  const problems = items.flatMap((item, index) =>
    issuesAt(issues, [...path, String(index)]).map((issue) => ({
      ...issue,
      message: t('field.tokens.problem', { value: item, message: issue.message }),
    })),
  )
  const label = props.label ?? fieldLabel(name, field)
  return (
    <FieldShell props={props}>
      {/* biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/noStaticElementInteractions: a click on the box's empty space focuses its input, which has its own keyboard */}
      <div
        className={cx('vs-tokens', readOnly && 'vs-tokens-readonly')}
        onClick={(event) => {
          if (event.target === event.currentTarget) input.current?.focus()
        }}
      >
        {items.length ? (
          <ul className="vs-token-list" aria-label={t('field.tokens.list', { label })}>
            {items.map((item, index) => (
              <li
                // biome-ignore lint/suspicious/noArrayIndexKey: plain values have no identity but their position
                key={index}
                className={cx(
                  'vs-token',
                  issuesAt(issues, [...path, String(index)]).length > 0 && 'vs-token-invalid',
                )}
              >
                <span className="vs-token-text">{item}</span>
                {readOnly ? null : (
                  <button
                    type="button"
                    className="vs-token-remove"
                    aria-label={t('field.tokens.remove', { value: item })}
                    onClick={() => remove(index)}
                  >
                    <icons.Close />
                  </button>
                )}
              </li>
            ))}
          </ul>
        ) : null}
        {readOnly ? null : (
          <TextInput
            ref={input}
            type="text"
            className="vs-token-input"
            value={draft}
            placeholder={items.length ? undefined : t('field.tokens.placeholder')}
            enterKeyHint="enter"
            onChange={(event) => setDraft(event.target.value)}
            onBlur={() => add(draft)}
            onPaste={(event) => {
              const text = event.clipboardData.getData('text')
              if (!/\n/.test(text)) return
              event.preventDefault()
              add(draft + text)
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                add(draft)
              } else if (event.key === 'Backspace' && draft === '' && items.length) {
                event.preventDefault()
                remove(items.length - 1)
              }
            }}
          />
        )}
      </div>
      <VisuallyHidden aria-live="polite">{said}</VisuallyHidden>
      <IssueList issues={problems} />
    </FieldShell>
  )
}

/** Whether shortcuts are written with the Mac's symbols. */
export const isMac = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)

/**
 * The default `BlockItem`: a head with the grip to drag it by, a toggle
 * that opens and closes the item (its kind, a summary and a count of
 * problems) and a menu of the item's actions, then its fields while open.
 * The insert point sits in the gap above it.
 *
 * Keyboard: the head's toggle is a button (Enter or Space). With focus
 * anywhere in the head, Alt + Up and Alt + Down move the item; focus stays
 * on it. The menu has Move up, Move down, Add above, Add below, Duplicate
 * and Remove, so every drag and every insert point has a route without one.
 */
export function BlockItem({
  item,
  index,
  kind,
  summary,
  problems,
  open,
  onToggle,
  actions,
  drag,
  insert,
  children,
}: StudioSlotProps['BlockItem']) {
  const t = useT()
  const alt = isMac() ? '⌥' : `${t('keys.alt')}+`
  const onKeyDown = (event: KeyboardEvent) => {
    if (!actions || !event.altKey) return
    const run =
      event.key === 'ArrowUp' ? actions.moveUp : event.key === 'ArrowDown' ? actions.moveDown : undefined
    if (!run) return
    event.preventDefault()
    run()
  }
  const problemBadge =
    problems > 0 ? (
      <Badge tone="danger" aria-label={t('form.problems', { count: problems })}>
        {problems}
      </Badge>
    ) : null
  return (
    <li
      className={cx('vs-item', open && 'vs-item-open', drag?.dragging && 'vs-item-dragging')}
      data-key={item._key}
      {...(drag?.drop ? { 'data-drop': drag.drop } : {})}
    >
      {insert}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the head only passes on Alt+arrow keys from the buttons in it */}
      <div className="vs-item-head" onKeyDown={onKeyDown}>
        {drag ? drag.handle : null}
        {onToggle ? (
          <button type="button" className="vs-item-toggle" aria-expanded={open} onClick={onToggle}>
            {open ? <icons.ChevronDown /> : <icons.ChevronRight />}
            <span className="vs-item-kind">{kind}</span>
            <span className="vs-item-summary">{summary}</span>
            {problemBadge}
          </button>
        ) : (
          <span className="vs-item-title">
            <span className="vs-item-kind">
              {kind} {index + 1}
            </span>
            {problemBadge}
          </span>
        )}
        {actions ? <BlockActions actions={actions} alt={alt} kind={kind} number={index + 1} /> : null}
      </div>
      {open && children ? <div className="vs-item-body">{children}</div> : null}
    </li>
  )
}

function BlockActions({
  actions,
  alt,
  kind,
  number,
}: {
  actions: BlockItemActions
  alt: string
  kind: string
  number: number
}) {
  const t = useT()
  return (
    <span className="vs-item-actions">
      <Menu
        trigger={
          <IconButton size="sm" icon={icons.More} label={t('field.block.actions', { kind, number })} />
        }
        items={[
          {
            label: t('field.block.moveUp'),
            icon: icons.ArrowUp,
            shortcut: `${alt}↑`,
            disabled: !actions.moveUp,
            onSelect: () => actions.moveUp?.(),
          },
          {
            label: t('field.block.moveDown'),
            icon: icons.ArrowDown,
            shortcut: `${alt}↓`,
            disabled: !actions.moveDown,
            onSelect: () => actions.moveDown?.(),
          },
          { kind: 'separator' },
          { label: t('field.block.addAbove'), icon: icons.Plus, onSelect: actions.addAbove },
          { label: t('field.block.addBelow'), onSelect: actions.addBelow },
          { label: t('field.block.duplicate'), icon: icons.Copy, onSelect: actions.duplicate },
          { kind: 'separator' },
          { label: t('common.remove'), icon: icons.Trash, danger: true, onSelect: actions.remove },
        ]}
      />
    </span>
  )
}

/**
 * The block editor: a list of keyed items that can be added anywhere,
 * dragged, reordered, duplicated and edited in place. Items are addressed
 * by `_key`.
 */
function ArrayInput(props: FieldInputProps) {
  const { field, path, value, doc, onChange, issues, readOnly, epoch } = props
  const { manifest } = useStudio()
  const t = useT()
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  // Which add menu is open: the one before the item at this index, or at the end (the item count).
  const [adding, setAdding] = useState<number | null>(null)
  const list = useRef<HTMLOListElement>(null)
  const { drag, start } = useListDrag(list, (key, to) => onChange(moveToStep(doc, path, key, to)))
  const of = field.of
  if (!of) return null
  if (SCALARS.has(of.kind))
    return of.kind === 'string' && of.studio?.multiline !== true ? (
      <TokenListInput {...props} />
    ) : (
      <ScalarArrayInput {...props} />
    )

  const items = (Array.isArray(value) ? value : []).filter(
    (item): item is Record_ & { _key: string } => isRecord(item) && typeof item._key === 'string',
  )
  const members = of.kind === 'union' ? (of.members ?? {}) : undefined
  const always = of.kind === 'reference' || of.kind === 'asset'
  const toggle = (key: string) =>
    setOpen((previous) => {
      const next = new Set(previous)
      if (!next.delete(key)) next.add(key)
      return next
    })
  /** Adds an item of `tag` before the item at `at`, or at the end. */
  const add = (tag: string | undefined, at = items.length) => {
    const blank =
      members && tag
        ? { _type: tag, ...blankValue(members[tag]?.fields) }
        : of.kind === 'object'
          ? blankValue(of.fields)
          : {}
    const before = items[at]?._key
    const steps = insertStep(doc, path, blank, undefined, before)
    const key = (steps[0] as { insert: { value: { _key: string } } }).insert.value._key
    onChange(steps)
    setOpen((previous) => new Set(previous).add(key))
  }
  const noun = of.kind === 'object' ? t('field.block.item') : humanize(of.kind)
  const options: AddOption[] = members
    ? Object.entries(members).map(([name, member]) => ({
        name,
        label: fieldLabel(name, member),
        ...(member.description ? { hint: member.description } : {}),
      }))
    : []
  // A list of one kind adds at once; a list of several asks which, in the menu.
  const openAdd = (at: number) => {
    if (!members) return add(undefined, at)
    // After the item's own menu has closed and given focus back, or it would take it from the search.
    requestAnimationFrame(() => setAdding(at))
  }
  const addMenu = (at: number, trigger: ReactElement) => (
    <AddMenu
      trigger={trigger}
      options={options}
      open={adding === at}
      onOpenChange={(next) => setAdding(next ? at : null)}
      onPick={(tag) => add(tag, at)}
    />
  )
  const insertPoint = (at: number) => {
    const point = (
      <button
        type="button"
        className="vs-insert"
        // A pointer shortcut: the keyboard adds above and below from the item's menu.
        tabIndex={-1}
        aria-label={t('field.block.addHere')}
        {...(members ? {} : { onClick: () => add(undefined, at) })}
      >
        <icons.Plus />
      </button>
    )
    return members ? addMenu(at, point) : point
  }

  return (
    <FieldShell props={props} group>
      {items.length ? (
        <ol className={cx('vs-list', drag && 'vs-list-dragging')} ref={list}>
          {items.map((item, index) => {
            const key = item._key
            const itemPath: Path = [...path, { _key: key }]
            const tag = typeof item._type === 'string' ? item._type : undefined
            const member = members && tag ? members[tag] : undefined
            const kind = members
              ? tag
                ? member
                  ? fieldLabel(tag, member)
                  : humanize(tag)
                : t('field.block.unknown')
              : of.kind === 'object'
                ? t('field.block.item')
                : humanize(of.kind)
            const isOpen = always || open.has(key)
            const itemField: FieldManifest | undefined = members ? member : of
            const actions: BlockItemActions | undefined = readOnly
              ? undefined
              : {
                  ...(index > 0 ? { moveUp: () => onChange(moveStep(doc, path, key, -1)) } : {}),
                  ...(index < items.length - 1
                    ? { moveDown: () => onChange(moveStep(doc, path, key, 1)) }
                    : {}),
                  addAbove: () => openAdd(index),
                  addBelow: () => openAdd(index + 1),
                  duplicate: () => {
                    const { _key: _dropped, ...copy } = rekey(item)
                    onChange(insertStep(doc, path, copy, key))
                  },
                  remove: () => onChange([{ remove: { path, key, expect: structuredClone(item) } }]),
                }
            const drop = dropMark(drag, index, items.length)
            return (
              <Slot
                key={key}
                name="BlockItem"
                Default={BlockItem}
                props={{
                  item,
                  index,
                  count: items.length,
                  path: itemPath,
                  kind,
                  summary: summarize(item, manifest),
                  problems: issuesUnder(issues, itemPath),
                  open: isOpen,
                  ...(always ? {} : { onToggle: () => toggle(key) }),
                  ...(actions ? { actions } : {}),
                  ...(readOnly ? {} : { insert: insertPoint(index) }),
                  ...(readOnly || items.length < 2
                    ? {}
                    : {
                        drag: {
                          handle: (
                            <DragHandle
                              active={drag?.key === key}
                              onPointerDown={(event) => start(event, key, index)}
                            />
                          ),
                          dragging: drag?.key === key,
                          ...(drop ? { drop } : {}),
                        },
                      }),
                  children: isOpen ? (
                    !itemField ? (
                      <p className="vs-field-help">{t('field.block.noMember', { name: tag ?? '' })}</p>
                    ) : of.kind === 'reference' ? (
                      <ReferenceInput {...props} bare field={of} path={itemPath} value={item} />
                    ) : of.kind === 'asset' ? (
                      <AssetInput {...props} bare field={of} path={itemPath} value={item} />
                    ) : (
                      <FieldSet
                        fields={itemField.fields ?? {}}
                        path={itemPath}
                        value={item}
                        doc={doc}
                        onChange={onChange}
                        issues={issues}
                        readOnly={readOnly}
                        epoch={epoch}
                      />
                    )
                  ) : undefined,
                }}
              />
            )
          })}
        </ol>
      ) : (
        <p className="vs-field-note">{t('field.list.empty')}</p>
      )}
      {readOnly ? null : (
        <div className="vs-add">
          {members ? (
            addMenu(
              items.length,
              <Button size="sm" icon={icons.Plus} iconEnd={icons.ChevronDown}>
                {t('field.block.addMenu')}
              </Button>,
            )
          ) : (
            <Button size="sm" icon={icons.Plus} onClick={() => add(undefined)}>
              {t('field.block.add', { kind: noun, kindLower: noun.toLowerCase() })}
            </Button>
          )}
        </div>
      )}
    </FieldShell>
  )
}

/**
 * The language that localised fields show. The document editor holds one for
 * the whole form, so switching it on one field switches every field, and the
 * palette can switch it too. Without it each field keeps its own.
 */
export interface FormLanguage {
  locale: string
  setLocale(locale: string): void
}
export const FormLanguageContext = createContext<FormLanguage | undefined>(undefined)

/** True when a field of these, at any depth, is localised per field. */
export function hasLocalizedFields(fields: Record<string, FieldManifest> | undefined): boolean {
  return Object.values(fields ?? {}).some(
    (field) =>
      field.localized === true ||
      hasLocalizedFields(field.fields) ||
      hasLocalizedFields(field.members) ||
      (field.of ? hasLocalizedFields({ of: field.of }) : false),
  )
}

/** A language's name in the Studio's own language, such as "German" for `de`; the tag when `Intl` has none. */
export function languageName(tag: string, uiLocale: string): string {
  try {
    return new Intl.DisplayNames([uiLocale], { type: 'language' }).of(tag) ?? tag
  } catch {
    return tag
  }
}

/** Nothing entered: no value, an empty string, list or object. */
function isEmptyValue(value: unknown): boolean {
  if (value === undefined || value === null || value === '') return true
  if (Array.isArray(value)) return value.length === 0
  if (isRecord(value)) return Object.keys(value).length === 0
  return false
}

/**
 * A field localised per field holds one value per locale. It shows one
 * language at a time, with a switch above the input that marks the
 * languages still empty and those with problems.
 */
function LocalizedInput(props: FieldInputProps) {
  const { manifest } = useStudio()
  const strings = useStrings()
  const t = useT()
  const shared = useContext(FormLanguageContext)
  const { field, path, value, issues, name } = props
  const first = manifest.defaultLocale ?? manifest.locales[0] ?? ''
  const [own, setOwn] = useState(first)
  const chosen = shared?.locale ?? own
  const setLocale = shared?.setLocale ?? setOwn
  const current = manifest.locales.includes(chosen) ? chosen : first
  const { localized: _dropped, ...plain } = field
  const map = isRecord(value) ? value : {}
  const label = props.label ?? fieldLabel(name, field)
  const ref = useRef<HTMLDivElement>(null)
  // A problem or a click on the preview can lead into another language: switch to it, then go on into the input.
  const reach = useRef({ locales: manifest.locales, setLocale })
  reach.current = { locales: manifest.locales, setLocale }
  useEffect(() => {
    const element = ref.current
    if (!element) return
    const onFocusPath = (event: Event) => {
      const [locale, ...rest] = (event as CustomEvent<unknown[]>).detail
      if (typeof locale !== 'string' || !reach.current.locales.includes(locale)) return
      event.preventDefault()
      reach.current.setLocale(locale)
      window.setTimeout(() => {
        const one = element.querySelector<HTMLElement>('.vs-locale-one')
        const inner = one?.querySelector<HTMLElement>('[data-focus-path]')
        const took =
          inner != null &&
          rest.length > 0 &&
          !inner.dispatchEvent(new CustomEvent('vandra:focus-path', { detail: rest, cancelable: true }))
        if (!took)
          one
            ?.querySelector<HTMLElement>('input, textarea, select, [contenteditable="true"], button')
            ?.focus({ preventScroll: true })
      }, 30)
    }
    element.addEventListener('vandra:focus-path', onFocusPath)
    return () => element.removeEventListener('vandra:focus-path', onFocusPath)
  }, [])
  return (
    <div className="vs-locale-field" ref={ref} data-focus-path="">
      {/* biome-ignore lint/a11y/useSemanticElements: a row of toggle buttons, not a fieldset of inputs */}
      <div className="vs-locale-switch" role="group" aria-label={t('field.locale.switch', { field: label })}>
        {manifest.locales.map((locale) => {
          const language = languageName(locale, strings.locale)
          const problems = issuesUnder(issues, [...path, locale])
          const empty = isEmptyValue(map[locale])
          return (
            <Tooltip key={locale} content={language}>
              <Button
                size="sm"
                variant="quiet"
                className="vs-locale-tab"
                aria-pressed={locale === current}
                onClick={() => setLocale(locale)}
              >
                {/* The name starts with the code it shows (WCAG 2.5.3), then says the language and its state. */}
                {locale.toUpperCase()}
                <VisuallyHidden>
                  {' '}
                  {problems
                    ? t('field.locale.problems', { language, count: problems })
                    : empty
                      ? t('field.locale.empty', { language })
                      : language}
                </VisuallyHidden>
                {problems ? (
                  <span className="vs-locale-mark vs-locale-problem" aria-hidden="true" />
                ) : empty ? (
                  <span className="vs-locale-mark vs-locale-empty" aria-hidden="true" />
                ) : null}
              </Button>
            </Tooltip>
          )
        })}
      </div>
      <div className="vs-locale-one" lang={current}>
        <FieldInput
          {...props}
          key={current}
          label={label}
          field={plain}
          path={[...path, current]}
          value={map[current]}
        />
      </div>
      <IssueList issues={issuesAt(issues, path)} />
    </div>
  )
}

/** The input for one field. A custom input registered for its type name wins. */
export function FieldInput(props: FieldInputProps) {
  const { inputs } = useStudio()
  const strings = useStrings()
  const { field } = props
  if (field.localized) return <LocalizedInput {...props} />
  const Custom = field.typeName ? inputs[field.typeName] : undefined
  if (Custom) return <Custom {...props} strings={strings} />
  switch (field.kind) {
    case 'string':
      return <StringInput {...props} />
    case 'number':
      return <NumberInput {...props} />
    case 'boolean':
      return <BooleanInput {...props} />
    case 'datetime':
    case 'date':
      return <DateTimeInput {...props} />
    case 'enum':
      return <EnumInput {...props} />
    case 'object':
      return <ObjectInput {...props} />
    case 'union':
      return <UnionInput {...props} />
    case 'array':
      return <ArrayInput {...props} />
    case 'reference':
      return <ReferenceInput {...props} />
    case 'asset':
      return <AssetInput {...props} />
    case 'richText':
      return (
        <FieldShell props={props} group>
          <RichTextInput {...props} />
        </FieldShell>
      )
    default:
      return <JsonInput {...props} />
  }
}
