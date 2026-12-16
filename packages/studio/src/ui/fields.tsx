/**
 * The form editor, generated from the schema manifest. One input per core
 * field kind, drawn with the `@vandra/ui` controls. Every input reports its
 * change as patch steps, never as a new whole value, so concurrent edits to
 * other fields merge (spec section 09).
 *
 * Each built-in input sits in the `FieldWrapper` slot with its label from
 * the `FieldLabel` slot, and each item of a block list is the `BlockItem`
 * slot, so a project can restyle these without rewriting the inputs.
 */
import type { FieldManifest, PatchStep, Path, ValidationIssue } from '@vandra/core'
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
  useStrings,
  VisuallyHidden,
} from '@vandra/ui'
import {
  createContext,
  type KeyboardEvent,
  type ReactNode,
  useContext,
  useEffect,
  useId,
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
  rekey,
  setStep,
  summarize,
} from '../model.js'
import { RichTextInput } from '../richtext/RichTextInput.js'
import { type BlockItemActions, Slot, type StudioSlotProps } from '../slots.js'
import { useT } from '../strings/index.js'
import { useStudio } from './context.js'
import { AssetInput, ReferenceInput } from './pickers.js'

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
 * `@vandra/ui`, which wires its id, help and errors to the control. A group
 * of controls is a `fieldset` named by its label as the legend.
 */
export function FieldWrapper({
  field,
  label,
  issues,
  group,
  disabled,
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
      >
        {children}
      </Field>
    )
  const helpId = field.description ? `${id}-help` : undefined
  const errorId = messages.length ? `${id}-error` : undefined
  return (
    <fieldset
      aria-describedby={[helpId, errorId].filter(Boolean).join(' ') || undefined}
      className={cx('vs-field', 'vs-field-set', messages.length > 0 && 'vs-field-invalid')}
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
          children,
        }}
      />
      <WarningList warnings={warnings} />
    </>
  )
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
  const [text, setText] = useState(() => format(value))
  const [problem, setProblem] = useState<string>()
  const t = useT()
  // biome-ignore lint/correctness/useExhaustiveDependencies: only an outside change replaces what was typed
  useEffect(() => {
    setText(format(value))
    setProblem(undefined)
  }, [epoch])
  return (
    <FieldShell props={props}>
      <TextArea
        mono
        rows={5}
        value={text}
        readOnly={readOnly}
        spellCheck={false}
        onChange={(event) => setText(event.target.value)}
        onBlur={() => {
          if (text.trim() === '') {
            setProblem(undefined)
            return onChange(setStep(doc, path, undefined))
          }
          try {
            const parsed: unknown = JSON.parse(text)
            setProblem(undefined)
            if (parsed === null) return onChange(setStep(doc, path, undefined))
            onChange(setStep(doc, path, parsed))
          } catch {
            setProblem(t('field.json.invalid'))
          }
        }}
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

/** Whether shortcuts are written with the Mac's symbols. */
export const isMac = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)

/**
 * The default `BlockItem`: a head that opens and closes the item, with its
 * kind, a summary, a count of problems and the item's actions, then its
 * fields while open.
 *
 * Keyboard: the head's toggle is a button (Enter or Space). With focus
 * anywhere in the head, Alt + Up and Alt + Down move the item; focus stays
 * on it.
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
    <li className={cx('vs-item', open && 'vs-item-open')} data-key={item._key}>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the head only passes on Alt+arrow keys from the buttons in it */}
      <div className="vs-item-head" onKeyDown={onKeyDown}>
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
        {actions ? <BlockActions actions={actions} alt={alt} /> : null}
      </div>
      {open && children ? <div className="vs-item-body">{children}</div> : null}
    </li>
  )
}

function BlockActions({ actions, alt }: { actions: BlockItemActions; alt: string }) {
  const t = useT()
  return (
    <span className="vs-item-actions">
      <IconButton
        size="sm"
        icon={icons.ArrowUp}
        label={t('field.block.moveUp')}
        shortcut={`${alt}↑`}
        disabled={!actions.moveUp}
        onClick={actions.moveUp}
      />
      <IconButton
        size="sm"
        icon={icons.ArrowDown}
        label={t('field.block.moveDown')}
        shortcut={`${alt}↓`}
        disabled={!actions.moveDown}
        onClick={actions.moveDown}
      />
      <IconButton
        size="sm"
        icon={icons.Copy}
        label={t('field.block.duplicate')}
        onClick={actions.duplicate}
      />
      <IconButton size="sm" icon={icons.Trash} label={t('common.remove')} onClick={actions.remove} />
    </span>
  )
}

/** Up to this many kinds of block get a button each; more go in an "Add" menu. */
const ADD_BUTTONS = 3

/**
 * The block editor: a list of keyed items that can be added, reordered,
 * duplicated and edited in place. Items are addressed by `_key`.
 */
function ArrayInput(props: FieldInputProps) {
  const { field, path, value, doc, onChange, issues, readOnly, epoch } = props
  const { manifest } = useStudio()
  const t = useT()
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  const of = field.of
  if (!of) return null
  if (SCALARS.has(of.kind)) return <ScalarArrayInput {...props} />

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
  const add = (tag?: string) => {
    const blank =
      members && tag
        ? { _type: tag, ...blankValue(members[tag]?.fields) }
        : of.kind === 'object'
          ? blankValue(of.fields)
          : {}
    const steps = insertStep(doc, path, blank)
    const key = (steps[0] as { insert: { value: { _key: string } } }).insert.value._key
    onChange(steps)
    setOpen((previous) => new Set(previous).add(key))
  }
  const noun = of.kind === 'object' ? t('field.block.item') : humanize(of.kind)
  const tags = members ? Object.keys(members) : []

  return (
    <FieldShell props={props} group>
      {items.length ? (
        <ol className="vs-list">
          {items.map((item, index) => {
            const key = item._key
            const itemPath: Path = [...path, { _key: key }]
            const tag = typeof item._type === 'string' ? item._type : undefined
            const kind = members
              ? tag
                ? humanize(tag)
                : t('field.block.unknown')
              : of.kind === 'object'
                ? t('field.block.item')
                : humanize(of.kind)
            const isOpen = always || open.has(key)
            const itemField: FieldManifest | undefined = members ? (tag ? members[tag] : undefined) : of
            const actions: BlockItemActions | undefined = readOnly
              ? undefined
              : {
                  ...(index > 0 ? { moveUp: () => onChange(moveStep(doc, path, key, -1)) } : {}),
                  ...(index < items.length - 1
                    ? { moveDown: () => onChange(moveStep(doc, path, key, 1)) }
                    : {}),
                  duplicate: () => {
                    const { _key: _dropped, ...copy } = rekey(item)
                    onChange(insertStep(doc, path, copy, key))
                  },
                  remove: () => onChange([{ remove: { path, key, expect: structuredClone(item) } }]),
                }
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
      {readOnly ? null : members && tags.length > ADD_BUTTONS ? (
        <div className="vs-add">
          <Menu
            align="start"
            trigger={
              <Button size="sm" icon={icons.Plus} iconEnd={icons.ChevronDown}>
                {t('field.block.addMenu')}
              </Button>
            }
            items={tags.map((name) => ({ label: humanize(name), onSelect: () => add(name) }))}
          />
        </div>
      ) : members ? (
        <div className="vs-add">
          {tags.map((name) => (
            <Button size="sm" icon={icons.Plus} key={name} onClick={() => add(name)}>
              {t('field.block.add', { kind: humanize(name), kindLower: humanize(name).toLowerCase() })}
            </Button>
          ))}
        </div>
      ) : (
        <div className="vs-add">
          <Button size="sm" icon={icons.Plus} onClick={() => add()}>
            {t('field.block.add', { kind: noun, kindLower: noun.toLowerCase() })}
          </Button>
        </div>
      )}
    </FieldShell>
  )
}

/** A field localised per field holds one value per locale, each edited on its own. */
function LocalizedInput(props: FieldInputProps) {
  const { manifest } = useStudio()
  const { field, path, value } = props
  const { localized: _dropped, description: _help, ...plain } = field
  const map = isRecord(value) ? value : {}
  return (
    <FieldShell props={props} group>
      <div className="vs-nested vs-locales">
        {manifest.locales.map((locale) => (
          <FieldInput
            {...props}
            key={locale}
            name={locale}
            label={locale}
            field={plain}
            path={[...path, locale]}
            value={map[locale]}
          />
        ))}
      </div>
    </FieldShell>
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
