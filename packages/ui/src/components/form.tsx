/**
 * Form controls and the `Field` that labels them. A control inside a
 * `Field` takes its id, `aria-describedby` (help and error), `aria-invalid`
 * and `required` from it, so a form never wires these by hand.
 */
import { Checkbox as BaseCheckbox } from '@base-ui/react/checkbox'
import { Combobox as BaseCombobox } from '@base-ui/react/combobox'
import { NumberField } from '@base-ui/react/number-field'
import { Radio } from '@base-ui/react/radio'
import { RadioGroup as BaseRadioGroup } from '@base-ui/react/radio-group'
import { Select as BaseSelect } from '@base-ui/react/select'
import { Switch as BaseSwitch } from '@base-ui/react/switch'
import {
  createContext,
  forwardRef,
  type InputHTMLAttributes,
  type ReactNode,
  type TextareaHTMLAttributes,
  useContext,
  useId,
} from 'react'
import { icons } from '../icons.js'
import { useStrings } from '../strings.js'
import { usePortalContainer } from '../theme/provider.js'
import { cx } from './basic.js'

interface FieldState {
  id: string
  describedBy: string | undefined
  invalid: boolean
  required: boolean
  disabled: boolean
}

const FieldContext = createContext<FieldState | null>(null)

/** The id, description and state a control inside a `Field` should carry. */
export function useField(own?: { id?: string; 'aria-describedby'?: string }) {
  const field = useContext(FieldContext)
  const describedBy = [field?.describedBy, own?.['aria-describedby']].filter(Boolean).join(' ') || undefined
  return {
    id: own?.id ?? field?.id,
    'aria-describedby': describedBy,
    'aria-invalid': field?.invalid || undefined,
    required: field?.required || undefined,
    disabled: field?.disabled || undefined,
  }
}

export interface FieldProps {
  label: ReactNode
  /** A short hint on the label row, such as "up to 160 characters". */
  hint?: ReactNode
  /** Help text, under the control. */
  help?: ReactNode
  /** One message or several. A field with errors is `aria-invalid`. */
  error?: ReactNode | ReactNode[]
  required?: boolean
  disabled?: boolean
  /** `half` sits two to a row inside a `FieldGroup` wide enough. */
  width?: 'full' | 'half'
  /** Extra controls on the label row, such as a locale switch. */
  actions?: ReactNode
  /**
   * `inline` puts the control before its label on one line, for a
   * checkbox or a switch. In a half-width cell the line sits level with
   * the neighbour's control rather than its label.
   */
  layout?: 'stack' | 'inline'
  id?: string
  children: ReactNode
  className?: string
}

/**
 * A label, its control, help and errors. The required mark is drawn and
 * also said ("required") to assistive tech through the control's
 * `required` attribute.
 */
export function Field({
  label,
  hint,
  help,
  error,
  required = false,
  disabled = false,
  width = 'full',
  actions,
  layout = 'stack',
  id,
  children,
  className,
}: FieldProps) {
  const auto = useId()
  const controlId = id ?? `vs-field-${auto}`
  const errors = (Array.isArray(error) ? error : error ? [error] : []).filter(Boolean)
  const helpId = help ? `${controlId}-help` : undefined
  const errorId = errors.length ? `${controlId}-error` : undefined
  const state: FieldState = {
    id: controlId,
    describedBy: [helpId, errorId].filter(Boolean).join(' ') || undefined,
    invalid: errors.length > 0,
    required,
    disabled,
  }
  const labelElement = (
    <label className="vs-field-label" htmlFor={controlId} id={`${controlId}-label`}>
      {label}
      {required ? (
        <span className="vs-field-required" aria-hidden="true">
          *
        </span>
      ) : null}
    </label>
  )
  return (
    <FieldContext.Provider value={state}>
      <div
        className={cx(
          'vs-field',
          width === 'half' && 'vs-field-half',
          layout === 'inline' && 'vs-field-inline',
          errors.length > 0 && 'vs-field-invalid',
          className,
        )}
      >
        {layout === 'inline' ? (
          <>
            {/* Keeps the line level with a neighbour's control in a half-width pair; hidden otherwise. */}
            <div className="vs-field-label-row vs-field-spacer" aria-hidden="true">
              {'\u00a0'}
            </div>
            <div className="vs-field-inline-row">
              {children}
              {labelElement}
              {hint ? <span className="vs-field-hint">{hint}</span> : null}
              {actions ? <span className="vs-field-actions">{actions}</span> : null}
            </div>
          </>
        ) : (
          <>
            <div className="vs-field-label-row">
              {labelElement}
              {hint ? <span className="vs-field-hint">{hint}</span> : null}
              {actions ? <span className="vs-field-actions">{actions}</span> : null}
            </div>
            {children}
          </>
        )}
        {help ? (
          <p className="vs-field-help" id={helpId}>
            {help}
          </p>
        ) : null}
        {errors.length ? (
          <ul className="vs-field-errors" id={errorId}>
            {errors.map((message, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: messages have no identity beyond their position
              <li key={i}>
                <icons.Error />
                <span>{message}</span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </FieldContext.Provider>
  )
}

/** Fields in a grid: one column, or two where wide enough for `width="half"` fields. */
export function FieldGroup({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx('vs-field-group', className)}>{children}</div>
}

/** Related fields under a legend, such as an object field's members. */
export function Fieldset({
  legend,
  help,
  children,
  className,
}: {
  legend: ReactNode
  help?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <fieldset className={cx('vs-fieldset', className)}>
      <legend className="vs-fieldset-legend">{legend}</legend>
      {help ? <p className="vs-field-help">{help}</p> : null}
      {children}
    </fieldset>
  )
}

export type TextInputProps = InputHTMLAttributes<HTMLInputElement> & { mono?: boolean }

/** A one-line text input. Keyboard: as the native input. */
export const TextInput = forwardRef<HTMLInputElement, TextInputProps>(function TextInput(
  { mono, className, ...rest },
  ref,
) {
  const field = useField(rest)
  return <input ref={ref} className={cx('vs-input', mono && 'vs-mono', className)} {...rest} {...field} />
})

/** A multi-line text input that grows with its content up to `maxRows`. Keyboard: as the native textarea. */
export const TextArea = forwardRef<
  HTMLTextAreaElement,
  TextareaHTMLAttributes<HTMLTextAreaElement> & { mono?: boolean }
>(function TextArea({ mono, className, rows = 3, ...rest }, ref) {
  const field = useField(rest)
  return (
    <textarea
      ref={ref}
      rows={rows}
      className={cx('vs-input', 'vs-textarea', mono && 'vs-mono', className)}
      {...rest}
      {...field}
    />
  )
})

export interface NumberInputProps {
  value: number | null
  onChange: (value: number | null) => void
  min?: number
  max?: number
  step?: number
  placeholder?: string
  className?: string
  name?: string
}

/**
 * A number input with step buttons.
 *
 * Keyboard: Up and Down step by `step`, Shift with them by ten steps,
 * Page Up and Page Down likewise, Home and End go to `min` and `max`.
 */
export function NumberInput({
  value,
  onChange,
  min,
  max,
  step = 1,
  placeholder,
  className,
  name,
}: NumberInputProps) {
  const field = useField()
  const { t } = useStrings()
  return (
    <NumberField.Root
      value={value}
      onValueChange={(next) => onChange(next)}
      min={min}
      max={max}
      step={step}
      name={name}
      id={field.id}
      required={field.required}
      disabled={field.disabled}
      className={cx('vs-number', className)}
    >
      <NumberField.Group className="vs-input vs-number-group">
        <NumberField.Input
          className="vs-number-input"
          placeholder={placeholder}
          aria-describedby={field['aria-describedby']}
          aria-invalid={field['aria-invalid']}
        />
        <NumberField.Decrement className="vs-number-step" aria-label={t('ui.decrease')}>
          <icons.Minus />
        </NumberField.Decrement>
        <NumberField.Increment className="vs-number-step" aria-label={t('ui.increase')}>
          <icons.Plus />
        </NumberField.Increment>
      </NumberField.Group>
    </NumberField.Root>
  )
}

export interface Option {
  value: string
  label: string
  /** A second, quieter part, such as the type of a referenced document. */
  hint?: string
  disabled?: boolean
}

export interface SelectProps {
  value: string | null
  onChange: (value: string | null) => void
  options: Option[]
  placeholder?: string
  className?: string
  name?: string
  'aria-label'?: string
}

/**
 * A choice of one from a short list.
 *
 * Keyboard: Enter, Space, Up or Down opens it; Up and Down move, typing
 * jumps to a matching option, Enter or Space chooses and closes, Escape
 * closes without choosing. Focus returns to the trigger.
 */
export function Select({ value, onChange, options, placeholder, className, name, ...rest }: SelectProps) {
  const field = useField()
  const container = usePortalContainer()
  const { t } = useStrings()
  return (
    <BaseSelect.Root
      value={value}
      onValueChange={(next) => onChange((next as string | null) ?? null)}
      items={options.map((o) => ({ value: o.value, label: o.label }))}
      name={name}
      required={field.required}
      disabled={field.disabled}
    >
      <BaseSelect.Trigger
        id={field.id}
        aria-describedby={field['aria-describedby']}
        aria-invalid={field['aria-invalid']}
        aria-label={rest['aria-label']}
        className={cx('vs-input', 'vs-select', className)}
      >
        <BaseSelect.Value className="vs-select-value" placeholder={placeholder ?? t('ui.choose')} />
        <BaseSelect.Icon className="vs-select-icon">
          <icons.ChevronUpDown />
        </BaseSelect.Icon>
      </BaseSelect.Trigger>
      <BaseSelect.Portal container={container}>
        <BaseSelect.Positioner sideOffset={4} className="vs-positioner" alignItemWithTrigger={false}>
          <BaseSelect.Popup className="vs-popup vs-menu vs-listbox">
            <BaseSelect.List>
              {options.map((option) => (
                <BaseSelect.Item
                  key={option.value}
                  value={option.value}
                  disabled={option.disabled}
                  className="vs-menu-item"
                >
                  <BaseSelect.ItemIndicator className="vs-menu-icon">
                    <icons.Check />
                  </BaseSelect.ItemIndicator>
                  <BaseSelect.ItemText className="vs-menu-text">{option.label}</BaseSelect.ItemText>
                  {option.hint ? <span className="vs-palette-hint">{option.hint}</span> : null}
                </BaseSelect.Item>
              ))}
            </BaseSelect.List>
          </BaseSelect.Popup>
        </BaseSelect.Positioner>
      </BaseSelect.Portal>
    </BaseSelect.Root>
  )
}

export interface ComboboxProps {
  value: Option | null
  onChange: (value: Option | null) => void
  options: Option[]
  placeholder?: string
  /** Called as the person types. With it, `options` are taken as already filtered (a server search). */
  onQueryChange?: (query: string) => void
  empty?: ReactNode
  className?: string
}

/**
 * A choice from a long or searched list: references, languages.
 *
 * Keyboard: typing filters; Down opens and moves into the results (focus
 * stays in the input), Up moves back, Enter chooses, Escape closes and a
 * second Escape clears the query.
 */
export function Combobox({
  value,
  onChange,
  options,
  placeholder,
  onQueryChange,
  empty,
  className,
}: ComboboxProps) {
  const field = useField()
  const container = usePortalContainer()
  const { t } = useStrings()
  return (
    <BaseCombobox.Root
      items={options}
      value={value}
      onValueChange={(next) => onChange((next as Option | null) ?? null)}
      itemToStringLabel={(item: Option) => item.label}
      itemToStringValue={(item: Option) => item.value}
      isItemEqualToValue={(a: Option, b: Option) => a.value === b.value}
      filter={onQueryChange ? null : undefined}
      onInputValueChange={onQueryChange ? (query) => onQueryChange(query) : undefined}
      disabled={field.disabled}
      required={field.required}
    >
      <BaseCombobox.InputGroup className={cx('vs-input', 'vs-combobox', className)}>
        <BaseCombobox.Input
          id={field.id}
          className="vs-combobox-input"
          placeholder={placeholder ?? t('ui.search')}
          aria-describedby={field['aria-describedby']}
          aria-invalid={field['aria-invalid']}
        />
        <BaseCombobox.Trigger className="vs-combobox-trigger" aria-label={t('ui.showOptions')}>
          <icons.ChevronDown />
        </BaseCombobox.Trigger>
      </BaseCombobox.InputGroup>
      <BaseCombobox.Portal container={container}>
        <BaseCombobox.Positioner sideOffset={4} className="vs-positioner">
          <BaseCombobox.Popup className="vs-popup vs-menu vs-listbox">
            <BaseCombobox.Empty className="vs-palette-empty">
              {empty ?? t('ui.nothingFound')}
            </BaseCombobox.Empty>
            <BaseCombobox.List>
              {(item: Option) => (
                <BaseCombobox.Item
                  key={item.value}
                  value={item}
                  disabled={item.disabled}
                  className="vs-menu-item"
                >
                  <BaseCombobox.ItemIndicator className="vs-menu-icon">
                    <icons.Check />
                  </BaseCombobox.ItemIndicator>
                  <span className="vs-menu-text">{item.label}</span>
                  {item.hint ? <span className="vs-palette-hint">{item.hint}</span> : null}
                </BaseCombobox.Item>
              )}
            </BaseCombobox.List>
          </BaseCombobox.Popup>
        </BaseCombobox.Positioner>
      </BaseCombobox.Portal>
    </BaseCombobox.Root>
  )
}

export interface CheckboxProps {
  checked: boolean
  onChange: (checked: boolean) => void
  /** A label beside the box. Inside a `Field`, the field's label names it and this can be left out. */
  label?: ReactNode
  indeterminate?: boolean
  name?: string
  className?: string
}

/** A checkbox. Keyboard: Space toggles it. */
export function Checkbox({ checked, onChange, label, indeterminate, name, className }: CheckboxProps) {
  const field = useField()
  const box = (
    <BaseCheckbox.Root
      id={label ? undefined : field.id}
      checked={checked}
      indeterminate={indeterminate}
      onCheckedChange={(next) => onChange(next)}
      name={name}
      required={field.required}
      disabled={field.disabled}
      aria-describedby={field['aria-describedby']}
      aria-invalid={field['aria-invalid']}
      className="vs-checkbox"
    >
      <BaseCheckbox.Indicator className="vs-checkbox-mark">
        {indeterminate ? <icons.Minus /> : <icons.Check />}
      </BaseCheckbox.Indicator>
    </BaseCheckbox.Root>
  )
  return label ? (
    <label className={cx('vs-check-label', className)} htmlFor={field.id}>
      {box}
      <span>{label}</span>
    </label>
  ) : (
    box
  )
}

/** An on/off switch for a setting that applies at once. Keyboard: Space or Enter toggles it. */
export function Switch({
  checked,
  onChange,
  label,
  className,
}: {
  checked: boolean
  onChange: (checked: boolean) => void
  label?: ReactNode
  className?: string
}) {
  const field = useField()
  const control = (
    <BaseSwitch.Root
      id={label ? undefined : field.id}
      checked={checked}
      onCheckedChange={(next) => onChange(next)}
      disabled={field.disabled}
      aria-describedby={field['aria-describedby']}
      className="vs-switch"
    >
      <BaseSwitch.Thumb className="vs-switch-thumb" />
    </BaseSwitch.Root>
  )
  return label ? (
    // biome-ignore lint/a11y/noLabelWithoutControl: Base UI's switch is the control and the label wraps it
    <label className={cx('vs-check-label', className)}>
      {control}
      <span>{label}</span>
    </label>
  ) : (
    control
  )
}

/**
 * One choice from a few, all visible.
 *
 * Keyboard: the group is one Tab stop; arrow keys move and choose.
 */
export function RadioGroup({
  value,
  onChange,
  options,
  className,
  'aria-label': ariaLabel,
}: {
  value: string | null
  onChange: (value: string) => void
  options: Option[]
  className?: string
  'aria-label'?: string
}) {
  const field = useField()
  return (
    <BaseRadioGroup
      value={value ?? undefined}
      onValueChange={(next) => onChange(next as string)}
      className={cx('vs-radio-group', className)}
      aria-labelledby={ariaLabel ? undefined : field.id ? `${field.id}-label` : undefined}
      aria-label={ariaLabel}
      aria-describedby={field['aria-describedby']}
      disabled={field.disabled}
    >
      {options.map((option) => (
        // biome-ignore lint/a11y/noLabelWithoutControl: Base UI's radio is the control and the label wraps it
        <label key={option.value} className="vs-check-label">
          <Radio.Root value={option.value} disabled={option.disabled} className="vs-radio">
            <Radio.Indicator className="vs-radio-mark" />
          </Radio.Root>
          <span>{option.label}</span>
        </label>
      ))}
    </BaseRadioGroup>
  )
}
