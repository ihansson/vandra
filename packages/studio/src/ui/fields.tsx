/**
 * The form editor, generated from the schema manifest. One input per core
 * field kind. Every input reports its change as patch steps, never as a new
 * whole value, so concurrent edits to other fields merge (spec section 09).
 */
import type { FieldManifest, PatchStep, Path, ValidationIssue } from '@vandra/core'
import { type ReactNode, useEffect, useId, useState } from 'react'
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

function IssueList({ issues }: { issues: ValidationIssue[] }) {
  if (issues.length === 0) return null
  return (
    <ul className="vs-issues">
      {issues.map((issue) => (
        <li key={`${issue.rule}:${issue.message}`}>{issue.message}</li>
      ))}
    </ul>
  )
}

export function FieldShell({
  props,
  htmlFor,
  group,
  bare,
  children,
}: {
  props: FieldInputProps
  htmlFor?: string
  /** Leaves out the label and help text, for an input that is an item of a list. */
  bare?: boolean
  /** A field made of several controls is a group with a caption, not a labelled control. */
  group?: boolean
  children: ReactNode
}) {
  const { field, name, path, issues } = props
  const own = issuesAt(issues, path)
  const label = props.label ?? fieldLabel(name, field)
  if (bare)
    return (
      <>
        {children}
        <IssueList issues={own} />
      </>
    )
  const head = (
    <>
      {label}
      {field.required ? (
        <span className="vs-required" title="Required to publish">
          {' '}
          *
        </span>
      ) : null}
    </>
  )
  return (
    <div className={`vs-field${own.length ? ' vs-field-invalid' : ''}`} data-field={name}>
      {group ? (
        <div className="vs-label">{head}</div>
      ) : (
        <label className="vs-label" htmlFor={htmlFor}>
          {head}
        </label>
      )}
      {field.description ? <p className="vs-help">{field.description}</p> : null}
      {children}
      <IssueList issues={own} />
    </div>
  )
}

// ---------------------------------------------------------------------------
// Scalars
// ---------------------------------------------------------------------------

function StringInput(props: FieldInputProps) {
  const id = useId()
  const { value, doc, path, onChange, readOnly, field } = props
  const text = typeof value === 'string' ? value : ''
  const change = (next: string) => onChange(setStep(doc, path, next))
  const multiline = field.studio?.multiline === true
  return (
    <FieldShell props={props} htmlFor={id}>
      {multiline ? (
        <textarea
          id={id}
          className="vs-input"
          rows={4}
          value={text}
          readOnly={readOnly}
          onChange={(event) => change(event.target.value)}
        />
      ) : (
        <input
          id={id}
          className="vs-input"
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
  const id = useId()
  const { value, doc, path, onChange, readOnly, field, epoch } = props
  // The text is kept apart from the number so that "1." and "-" can be typed.
  const [text, setText] = useState(typeof value === 'number' ? String(value) : '')
  // biome-ignore lint/correctness/useExhaustiveDependencies: only an outside change replaces what was typed
  useEffect(() => {
    setText(typeof value === 'number' ? String(value) : '')
  }, [epoch])
  return (
    <FieldShell props={props} htmlFor={id}>
      <input
        id={id}
        className="vs-input vs-input-short"
        type="number"
        value={text}
        min={field.min}
        max={field.max}
        readOnly={readOnly}
        onChange={(event) => {
          setText(event.target.value)
          const parsed = event.target.value === '' ? undefined : Number(event.target.value)
          if (parsed === undefined || Number.isFinite(parsed)) onChange(setStep(doc, path, parsed))
        }}
      />
    </FieldShell>
  )
}

function BooleanInput(props: FieldInputProps) {
  const id = useId()
  const { value, doc, path, onChange, readOnly } = props
  return (
    <FieldShell props={props} htmlFor={id}>
      <input
        id={id}
        type="checkbox"
        className="vs-checkbox"
        checked={value === true}
        disabled={readOnly}
        onChange={(event) => onChange(setStep(doc, path, event.target.checked))}
      />
    </FieldShell>
  )
}

const pad = (n: number) => String(n).padStart(2, '0')

/** A stored UTC datetime as the local value a `datetime-local` control takes. */
export function toLocalInput(value: unknown): string {
  if (typeof value !== 'string') return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function DateTimeInput(props: FieldInputProps) {
  const id = useId()
  const { value, doc, path, onChange, readOnly, field } = props
  const dateOnly = field.kind === 'date'
  return (
    <FieldShell props={props} htmlFor={id}>
      <input
        id={id}
        className="vs-input vs-input-short"
        type={dateOnly ? 'date' : 'datetime-local'}
        value={dateOnly ? (typeof value === 'string' ? value : '') : toLocalInput(value)}
        readOnly={readOnly}
        onChange={(event) => {
          const raw = event.target.value
          if (raw === '' || dateOnly) return onChange(setStep(doc, path, raw))
          const date = new Date(raw)
          if (!Number.isNaN(date.getTime())) onChange(setStep(doc, path, date.toISOString()))
        }}
      />
    </FieldShell>
  )
}

function EnumInput(props: FieldInputProps) {
  const id = useId()
  const { value, doc, path, onChange, readOnly, field } = props
  return (
    <FieldShell props={props} htmlFor={id}>
      <select
        id={id}
        className="vs-input vs-input-short"
        value={typeof value === 'string' ? value : ''}
        disabled={readOnly}
        onChange={(event) => onChange(setStep(doc, path, event.target.value))}
      >
        <option value="">Not set</option>
        {(field.values ?? []).map((option) => (
          <option key={option} value={option}>
            {humanize(option)}
          </option>
        ))}
      </select>
    </FieldShell>
  )
}

function JsonInput(props: FieldInputProps) {
  const id = useId()
  const { value, doc, path, onChange, readOnly, epoch } = props
  const format = (v: unknown) => (v === undefined ? '' : JSON.stringify(v, null, 2))
  const [text, setText] = useState(() => format(value))
  const [problem, setProblem] = useState<string>()
  // biome-ignore lint/correctness/useExhaustiveDependencies: only an outside change replaces what was typed
  useEffect(() => {
    setText(format(value))
    setProblem(undefined)
  }, [epoch])
  return (
    <FieldShell props={props} htmlFor={id}>
      <textarea
        id={id}
        className="vs-input vs-code"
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
            setProblem('This is not valid JSON, so it has not been saved.')
          }
        }}
      />
      {problem ? <p className="vs-issues">{problem}</p> : null}
    </FieldShell>
  )
}

// ---------------------------------------------------------------------------
// Structure
// ---------------------------------------------------------------------------

/** The inputs for a record of fields, at a path. Used for documents, objects and blocks. */
export function FieldSet({
  fields,
  path,
  value,
  doc,
  onChange,
  issues,
  readOnly,
  epoch,
}: {
  fields: Record<string, FieldManifest>
  path: Path
  value: unknown
  doc: Record_
  onChange(steps: PatchStep[]): void
  issues: IssueIndex
  readOnly: boolean
  epoch: number
}) {
  const record = isRecord(value) ? value : {}
  return (
    <>
      {Object.entries(fields).map(([name, field]) => (
        <FieldInput
          key={name}
          name={name}
          field={field}
          path={[...path, name]}
          value={record[name]}
          doc={doc}
          onChange={onChange}
          issues={issues}
          readOnly={readOnly}
          epoch={epoch}
        />
      ))}
    </>
  )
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
  const id = useId()
  const { field, path, value, doc, onChange, issues, readOnly, epoch } = props
  const members = field.members ?? {}
  const tag = isRecord(value) && typeof value._type === 'string' ? value._type : ''
  const member = members[tag]
  return (
    <FieldShell props={props} htmlFor={id}>
      <select
        id={id}
        className="vs-input vs-input-short"
        value={tag}
        disabled={readOnly}
        onChange={(event) => {
          const next = event.target.value
          // Another member has other fields, so the whole value is replaced.
          onChange(
            setStep(doc, path, next ? { _type: next, ...blankValue(members[next]?.fields) } : undefined),
          )
        }}
      >
        <option value="">Not set</option>
        {Object.keys(members).map((name) => (
          <option key={name} value={name}>
            {humanize(name)}
          </option>
        ))}
      </select>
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
  const of = field.of as FieldManifest
  const write = (next: unknown[]) => onChange(setStep(doc, path, next.length ? next : undefined))
  return (
    <FieldShell props={props} group>
      <div className="vs-list">
        {items.map((item, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: plain values have no identity but their position
          <div className="vs-scalar-item" key={index}>
            <FieldInput
              name={`${props.name} ${index + 1}`}
              label={`Item ${index + 1}`}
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
              <button
                type="button"
                className="vs-button vs-button-quiet"
                aria-label={`Remove item ${index + 1}`}
                onClick={() => write(items.filter((_, i) => i !== index))}
              >
                Remove
              </button>
            )}
          </div>
        ))}
      </div>
      {readOnly ? null : (
        <button
          type="button"
          className="vs-button"
          onClick={() => write([...items, of.kind === 'boolean' ? false : of.kind === 'number' ? 0 : ''])}
        >
          Add item
        </button>
      )}
    </FieldShell>
  )
}

/**
 * The block editor: a list of keyed items that can be added, reordered,
 * duplicated and edited in place. Items are addressed by `_key`.
 */
function ArrayInput(props: FieldInputProps) {
  const { field, path, value, doc, onChange, issues, readOnly, epoch } = props
  const { manifest } = useStudio()
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  const of = field.of
  if (!of) return null
  if (SCALARS.has(of.kind)) return <ScalarArrayInput {...props} />

  const items = (Array.isArray(value) ? value : []).filter(
    (item): item is Record_ & { _key: string } => isRecord(item) && typeof item._key === 'string',
  )
  const members = of.kind === 'union' ? (of.members ?? {}) : undefined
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

  return (
    <FieldShell props={props} group>
      <ol className="vs-list">
        {items.map((item, index) => {
          const key = item._key
          const itemPath: Path = [...path, { _key: key }]
          const tag = typeof item._type === 'string' ? item._type : undefined
          const kind = members
            ? tag
              ? humanize(tag)
              : 'Unknown block'
            : of.kind === 'object'
              ? 'Item'
              : humanize(of.kind)
          const isOpen = open.has(key) || of.kind === 'reference' || of.kind === 'asset'
          const problems = issuesUnder(issues, itemPath)
          const itemField: FieldManifest | undefined = members ? (tag ? members[tag] : undefined) : of
          return (
            <li className="vs-item" key={key} data-key={key}>
              <div className="vs-item-head">
                {of.kind === 'reference' || of.kind === 'asset' ? (
                  <span className="vs-item-title">
                    {kind} {index + 1}
                  </span>
                ) : (
                  <button
                    type="button"
                    className="vs-item-title vs-item-toggle"
                    aria-expanded={isOpen}
                    onClick={() => toggle(key)}
                  >
                    <span className="vs-chevron" aria-hidden="true">
                      {isOpen ? '▾' : '▸'}
                    </span>
                    <strong>{kind}</strong>
                    <span className="vs-item-summary">{summarize(item, manifest)}</span>
                    {problems > 0 ? <span className="vs-badge vs-badge-warn">{problems}</span> : null}
                  </button>
                )}
                {readOnly ? null : (
                  <span className="vs-item-actions">
                    <button
                      type="button"
                      className="vs-icon"
                      aria-label="Move up"
                      title="Move up"
                      disabled={index === 0}
                      onClick={() => onChange(moveStep(doc, path, key, -1))}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      className="vs-icon"
                      aria-label="Move down"
                      title="Move down"
                      disabled={index === items.length - 1}
                      onClick={() => onChange(moveStep(doc, path, key, 1))}
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      className="vs-icon"
                      aria-label="Duplicate"
                      title="Duplicate"
                      onClick={() => {
                        const { _key: _dropped, ...copy } = rekey(item)
                        onChange(insertStep(doc, path, copy, key))
                      }}
                    >
                      ⧉
                    </button>
                    <button
                      type="button"
                      className="vs-icon"
                      aria-label="Remove"
                      title="Remove"
                      onClick={() => onChange([{ remove: { path, key, expect: structuredClone(item) } }])}
                    >
                      ✕
                    </button>
                  </span>
                )}
              </div>
              {isOpen ? (
                <div className="vs-item-body">
                  {!itemField ? (
                    <p className="vs-help">The schema has no block named “{tag}”.</p>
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
                  )}
                </div>
              ) : null}
            </li>
          )
        })}
      </ol>
      {items.length === 0 ? <p className="vs-empty">Nothing here yet.</p> : null}
      {readOnly ? null : members ? (
        <div className="vs-add">
          {Object.keys(members).map((tag) => (
            <button type="button" className="vs-button" key={tag} onClick={() => add(tag)}>
              Add {humanize(tag).toLowerCase()}
            </button>
          ))}
        </div>
      ) : (
        <button type="button" className="vs-button" onClick={() => add()}>
          Add {of.kind === 'object' ? 'item' : humanize(of.kind).toLowerCase()}
        </button>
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
  const { field } = props
  if (field.localized) return <LocalizedInput {...props} />
  const Custom = field.typeName ? inputs[field.typeName] : undefined
  if (Custom) return <Custom {...props} />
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
