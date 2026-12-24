import { defineStudioPlugin, getAtPath, type PatchStep, type Path } from '@vandracms/core'
import type { FieldInputProps } from '@vandracms/studio'
import { Button, Field, RadioGroup } from '@vandracms/ui'
import type { ComponentType } from 'react'
import { RATING } from './rating.js'

/** The key the Studio files validation issues under. */
const keyOf = (path: Path) =>
  path.map((part) => (typeof part === 'object' ? `[${part._key}]` : String(part))).join('/')

/**
 * The step that writes `value`, or removes the field. `expect` is the value
 * the editor saw, so the change merges with other people's edits.
 */
export function ratingStep(doc: unknown, path: Path, value: number | undefined): PatchStep[] {
  const current = getAtPath(doc, path)
  const expect = current === undefined ? null : current
  if (value === undefined) return current === undefined ? [] : [{ unset: { path, expect } }]
  return value === current ? [] : [{ set: { path, value, expect } }]
}

export function RatingInput({
  name,
  field,
  path,
  value,
  doc,
  onChange,
  issues,
  readOnly,
  label,
}: FieldInputProps) {
  const stars = typeof field.studio?.stars === 'number' ? field.studio.stars : 5
  const current = typeof value === 'number' ? String(value) : null
  const options = Array.from({ length: stars }, (_, i) => ({
    value: String(i + 1),
    label: '★'.repeat(i + 1),
  }))
  return (
    <Field
      label={label ?? name}
      help={field.description}
      required={field.required === true}
      disabled={readOnly}
      error={(issues.get(keyOf(path)) ?? []).map((issue) => issue.message)}
      actions={
        current !== null && !readOnly ? (
          <Button size="sm" variant="quiet" onClick={() => onChange(ratingStep(doc, path, undefined))}>
            Clear
          </Button>
        ) : null
      }
    >
      <RadioGroup
        value={current}
        options={options}
        onChange={(next) => onChange(ratingStep(doc, path, Number(next)))}
      />
    </Field>
  )
}

/** The Studio half of the plugin. Its `name` is the same as the other halves'. */
export function reviewsStudio() {
  return defineStudioPlugin<ComponentType<any>>({
    name: 'reviews',
    inputs: { [RATING]: RatingInput },
  })
}
