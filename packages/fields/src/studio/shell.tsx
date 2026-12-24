/**
 * What every input here shares: the props the Studio passes, the step that
 * writes a value, and a field frame with the Studio's own class names, so the
 * inputs look like the built-in ones without importing the Studio.
 */
import {
  type FieldManifest,
  getAtPath,
  type PatchStep,
  type Path,
  type ValidationIssue,
} from '@vandracms/core'
import type { ReactNode } from 'react'

/**
 * The props the Studio gives a custom input. The same shape as
 * `FieldInputProps` in `@vandracms/studio`; a type test keeps the two in step.
 */
export interface FieldInputProps {
  name: string
  field: FieldManifest
  path: Path
  value: unknown
  doc: Record<string, unknown>
  onChange(steps: PatchStep[]): void
  issues: Map<string, ValidationIssue[]>
  readOnly: boolean
  epoch: number
  label?: string
  /** The Studio's strings, in its locale. Without them the inputs speak English. */
  strings?: { t(key: string, values?: Record<string, string | number>): string }
}

/** The words of these inputs, in English. A Studio translates them under the same keys. */
export const FIELDS_ENGLISH = {
  'fields.required': 'Required to publish',
  'fields.slug.generate': 'Generate from {source}',
  'fields.slug.setTo': 'Set to {slug}',
  'fields.slug.fillSource': 'Fill in {source} first',
  'fields.colour.pick': 'Pick a colour',
  'fields.colour.opacity': 'Opacity',
  'fields.url.placeholder': 'https://…',
  'fields.url.placeholderRelative': 'https://… or /path',
  'fields.url.open': 'Open',
  'fields.seo.count': '{count} of about {length} characters.',
  'fields.seo.over': '{count} of about {length} characters. Search results may cut the rest.',
} as const

export type FieldsStringKey = keyof typeof FIELDS_ENGLISH

/** A message in the Studio's locale, or in English when the Studio gives no strings. */
export function say(
  props: Pick<FieldInputProps, 'strings'>,
  key: FieldsStringKey,
  values: Record<string, string | number> = {},
): string {
  if (props.strings) return props.strings.t(key, values)
  return FIELDS_ENGLISH[key].replace(/\{(\w+)\}/g, (whole, name: string) =>
    name in values ? String(values[name]) : whole,
  )
}

/** The step that writes `value` at `path`, or removes the field for an empty value, as the Studio's own inputs do. */
export function setStep(doc: unknown, path: Path, value: string | undefined): PatchStep[] {
  const current = getAtPath(doc, path)
  const expect = current === undefined ? null : structuredClone(current)
  if (value === undefined || value === '') return current === undefined ? [] : [{ unset: { path, expect } }]
  if (value === current) return []
  return [{ set: { path, value, expect } }]
}

/** The key the Studio indexes issues by. */
function pathKey(path: ReadonlyArray<Path[number] | number>): string {
  return path
    .map((segment) => (typeof segment === 'object' ? `[${segment._key}]` : String(segment)))
    .join('/')
}

function label(props: FieldInputProps): string {
  if (props.label) return props.label
  const title = props.field.studio?.title
  if (typeof title === 'string' && title) return title
  const words = props.name
    .replace(/[._-]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .trim()
    .toLowerCase()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

export const STYLES = /* css */ `
.vf-row { display: flex; gap: .4rem; align-items: center; }
.vf-row > .vs-input { flex: 1; min-width: 0; }
.vf-hint { color: var(--vs-muted); font-size: .85rem; margin: .25rem 0 0; }
.vf-hint-warn { color: var(--vs-danger); }
.vf-swatch { width: 2.4rem; height: 2.1rem; padding: 0; border: 1px solid var(--vs-border); border-radius: 6px; background: none; cursor: pointer; flex: none; }
.vf-swatch:disabled { cursor: default; }
.vf-presets { display: flex; flex-wrap: wrap; gap: .3rem; margin-top: .35rem; }
.vf-preset { width: 1.6rem; height: 1.6rem; border-radius: 50%; border: 1px solid var(--vs-border); cursor: pointer; padding: 0; }
.vf-preset[aria-pressed="true"] { outline: 2px solid var(--vs-accent); outline-offset: 1px; }
.vf-alpha { display: flex; gap: .5rem; align-items: center; margin-top: .35rem; font-size: .9rem; color: var(--vs-muted); }
.vf-checker { background-image: conic-gradient(#ccc 25%, #fff 0 50%, #ccc 0 75%, #fff 0); background-size: 10px 10px; }
.vf-counter { font-variant-numeric: tabular-nums; }
`

/** The field frame: label, help text, the controls, a live hint and the server's issues. */
export function Shell({
  props,
  htmlFor,
  hint,
  warn,
  children,
}: {
  props: FieldInputProps
  htmlFor: string
  /** A note under the input, such as a character count or why a value will not validate. */
  hint?: ReactNode
  /** Show the hint as a problem. */
  warn?: boolean
  children: ReactNode
}) {
  const { field, name, path, issues } = props
  const own = issues.get(pathKey(path)) ?? []
  return (
    <div className={`vs-field${own.length ? ' vs-field-invalid' : ''}`} data-field={name}>
      <style href="vandra-fields" precedence="default">
        {STYLES}
      </style>
      <label className="vs-label" htmlFor={htmlFor}>
        {label(props)}
        {field.required ? (
          <span className="vs-required" title={say(props, 'fields.required')}>
            {' '}
            *
          </span>
        ) : null}
      </label>
      {field.description ? <p className="vs-help">{field.description}</p> : null}
      {children}
      {hint ? (
        <p className={`vf-hint${warn ? ' vf-hint-warn' : ''}`} aria-live="polite">
          {hint}
        </p>
      ) : null}
      {own.length ? (
        <ul className="vs-issues">
          {own.map((issue) => (
            <li key={`${issue.rule}:${issue.message}`}>{issue.message}</li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}
