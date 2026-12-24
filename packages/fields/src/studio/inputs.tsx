/** The inputs for slug, colour, URL and the SEO group's text fields. */
import { getAtPath, type Path } from '@vandracms/core'
import { useEffect, useId, useState } from 'react'
import { checkColour, checkSlug, checkUrl, normalizeColour, slugify } from '../checks.js'
import { type FieldInputProps, Shell, say, setStep } from './shell.js'

const text = (value: unknown) => (typeof value === 'string' ? value : '')

// ---------------------------------------------------------------------------
// Slug
// ---------------------------------------------------------------------------

/**
 * What the slug's `source` field holds, looked up beside the slug. When the
 * slug is localised per field its path ends in a locale, so the source is
 * looked for under the same locale too, then as a plain value.
 */
export function sourceText(doc: unknown, path: Path, source: string): string {
  const parent = path.slice(0, -1)
  const candidates: Path[] = [[...parent, source]]
  if (path.length >= 2) {
    const grand = path.slice(0, -2)
    candidates.push([...grand, source, path[path.length - 1]!], [...grand, source])
  }
  for (const candidate of candidates) {
    const value = getAtPath(doc, candidate)
    if (typeof value === 'string') return value
  }
  return ''
}

/**
 * Tidy a slug while it is typed: lowercase, spaces and other separators
 * become hyphens, and a trailing hyphen is kept so the next word can follow.
 * The full `slugify` runs when the input loses focus.
 */
export function typingSlug(input: string, segments: boolean, unicode = false): string {
  const out = slugify(input, { segments, unicode })
  if (!out) return ''
  if (segments && input.endsWith('/')) return `${out}/`
  return /[^\p{L}\p{N}]$/u.test(input) ? `${out}-` : out
}

export function SlugInput(props: FieldInputProps) {
  const id = useId()
  const { value, doc, path, onChange, readOnly, field } = props
  const current = text(value)
  const segments = field.studio?.segments === true
  const maxLength = typeof field.studio?.maxLength === 'number' ? field.studio.maxLength : undefined
  const source = typeof field.studio?.source === 'string' ? field.studio.source : undefined
  const unicode = field.studio?.unicode === true
  const rules = maxLength === undefined ? { segments, unicode } : { segments, unicode, maxLength }
  const from = source ? sourceText(doc, path, source) : ''
  const generated = from ? slugify(from, rules) : ''
  const problem = current ? checkSlug(current, rules) : undefined
  const write = (next: string) => onChange(setStep(doc, path, next))
  return (
    <Shell props={props} htmlFor={id} hint={problem} warn={problem !== undefined}>
      <div className="vf-row">
        <input
          id={id}
          className="vs-input"
          type="text"
          spellCheck={false}
          autoCapitalize="off"
          value={current}
          readOnly={readOnly}
          onChange={(event) => write(typingSlug(event.target.value, segments, unicode))}
          onBlur={() => {
            const tidy = slugify(current, rules)
            if (tidy !== current) write(tidy)
          }}
        />
        {source && !readOnly ? (
          <button
            type="button"
            className="vs-button"
            disabled={!generated || generated === current}
            title={
              generated
                ? say(props, 'fields.slug.setTo', { slug: generated })
                : say(props, 'fields.slug.fillSource', { source })
            }
            onClick={() => write(generated)}
          >
            {say(props, 'fields.slug.generate', { source })}
          </button>
        ) : null}
      </div>
    </Shell>
  )
}

// ---------------------------------------------------------------------------
// Colour
// ---------------------------------------------------------------------------

export function ColourInput(props: FieldInputProps) {
  const id = useId()
  const { value, doc, path, onChange, readOnly, field, epoch } = props
  const alpha = field.studio?.alpha === true
  const presets = Array.isArray(field.studio?.presets)
    ? field.studio.presets.filter((preset): preset is string => typeof preset === 'string')
    : []
  const stored = text(value)
  // What is typed is kept apart from the stored value, so "#1f" can be on the way to "#1f5fd0".
  const [typed, setTyped] = useState(stored)
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a change from elsewhere replaces what was typed
  useEffect(() => setTyped(stored), [epoch, stored])
  const write = (next: string | undefined) => onChange(setStep(doc, path, next))
  const commit = (input: string) => {
    setTyped(input)
    if (input.trim() === '') return write(undefined)
    const colour = normalizeColour(input, { alpha })
    if (colour) write(colour)
  }
  const shown = normalizeColour(typed, { alpha })
  const problem = typed.trim() && !shown ? checkColour(typed.trim(), { alpha }) : undefined
  const opaque = (stored || '#000000').slice(0, 7)
  const opacity = stored.length === 9 ? Number.parseInt(stored.slice(7), 16) : 255
  const withOpacity = (rgb: string, level: number) =>
    level >= 255 ? rgb : `${rgb}${level.toString(16).padStart(2, '0')}`
  return (
    <Shell props={props} htmlFor={id} hint={problem} warn={problem !== undefined}>
      <div className="vf-row">
        <span className="vf-swatch vf-checker" style={{ position: 'relative', overflow: 'hidden' }}>
          <input
            type="color"
            aria-label={say(props, 'fields.colour.pick')}
            value={opaque}
            disabled={readOnly}
            onChange={(event) => commit(withOpacity(event.target.value, opacity))}
            style={{
              position: 'absolute',
              inset: 0,
              opacity: 0,
              width: '100%',
              height: '100%',
              cursor: 'inherit',
            }}
          />
          <span
            aria-hidden="true"
            style={{
              position: 'absolute',
              inset: 0,
              background: stored || 'transparent',
              pointerEvents: 'none',
            }}
          />
        </span>
        <input
          id={id}
          className="vs-input vs-input-short"
          type="text"
          spellCheck={false}
          autoCapitalize="off"
          placeholder={alpha ? '#rrggbbaa' : '#rrggbb'}
          value={typed}
          readOnly={readOnly}
          onChange={(event) => commit(event.target.value)}
          onBlur={() => setTyped(stored)}
        />
      </div>
      {alpha ? (
        <label className="vf-alpha">
          {say(props, 'fields.colour.opacity')}
          <input
            type="range"
            min={0}
            max={255}
            value={opacity}
            disabled={readOnly || !stored}
            onChange={(event) => commit(withOpacity(opaque, Number(event.target.value)))}
          />
          <span className="vf-counter">{Math.round((opacity / 255) * 100)}%</span>
        </label>
      ) : null}
      {presets.length ? (
        <div className="vf-presets">
          {presets.map((preset) => (
            <button
              key={preset}
              type="button"
              className="vf-preset vf-checker"
              aria-label={preset}
              aria-pressed={preset === stored}
              title={preset}
              disabled={readOnly}
              onClick={() => commit(preset)}
              style={{ boxShadow: `inset 0 0 0 2rem ${preset}` }}
            />
          ))}
        </div>
      ) : null}
    </Shell>
  )
}

// ---------------------------------------------------------------------------
// URL
// ---------------------------------------------------------------------------

export function UrlInput(props: FieldInputProps) {
  const id = useId()
  const { value, doc, path, onChange, readOnly, field } = props
  const current = text(value)
  const schemes = Array.isArray(field.studio?.schemes)
    ? field.studio.schemes.filter((scheme): scheme is string => typeof scheme === 'string')
    : undefined
  const relative = field.studio?.relative === true
  const rules = schemes ? { schemes, relative } : { relative }
  // Shown once the input is left, so the hint does not nag while the address is typed.
  const [left, setLeft] = useState(true)
  const problem = current && left ? checkUrl(current, rules) : undefined
  const openable = current && !checkUrl(current, rules) && /^https?:\/\//i.test(current)
  return (
    <Shell props={props} htmlFor={id} hint={problem} warn={problem !== undefined}>
      <div className="vf-row">
        <input
          id={id}
          className="vs-input"
          type="text"
          inputMode="url"
          spellCheck={false}
          autoCapitalize="off"
          placeholder={say(props, relative ? 'fields.url.placeholderRelative' : 'fields.url.placeholder')}
          value={current}
          readOnly={readOnly}
          onFocus={() => setLeft(false)}
          onChange={(event) => onChange(setStep(doc, path, event.target.value))}
          onBlur={() => {
            setLeft(true)
            const trimmed = current.trim()
            if (trimmed !== current) onChange(setStep(doc, path, trimmed))
          }}
        />
        {openable ? (
          <a className="vs-button" href={current} target="_blank" rel="noopener noreferrer">
            {say(props, 'fields.url.open')}
          </a>
        ) : null}
      </div>
    </Shell>
  )
}

// ---------------------------------------------------------------------------
// SEO text
// ---------------------------------------------------------------------------

/** A title or description in the SEO group, with a count against what search results usually show. */
export function SeoTextInput(props: FieldInputProps) {
  const id = useId()
  const { value, doc, path, onChange, readOnly, field } = props
  const current = text(value)
  const length = typeof field.studio?.length === 'number' ? field.studio.length : undefined
  const count = [...current].length
  const over = length !== undefined && count > length
  const hint =
    length === undefined
      ? undefined
      : over
        ? say(props, 'fields.seo.over', { count, length })
        : say(props, 'fields.seo.count', { count, length })
  const change = (next: string) => onChange(setStep(doc, path, next))
  return (
    <Shell
      props={props}
      htmlFor={id}
      hint={hint ? <span className="vf-counter">{hint}</span> : undefined}
      warn={over}
    >
      {field.studio?.multiline === true ? (
        <textarea
          id={id}
          className="vs-input"
          rows={3}
          value={current}
          readOnly={readOnly}
          onChange={(event) => change(event.target.value)}
        />
      ) : (
        <input
          id={id}
          className="vs-input"
          type="text"
          value={current}
          readOnly={readOnly}
          onChange={(event) => change(event.target.value)}
        />
      )}
    </Shell>
  )
}
