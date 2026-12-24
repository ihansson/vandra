# @vandracms/ui

The design system the Studio and its plugins are built from: tokens in three tiers, light and dark schemes with a system default, a compact and a comfortable density, and accessible primitives on [Base UI](https://base-ui.com). The Studio uses it, and a plugin that builds an input, a document view or a tool uses it too, so plugin screens look like the rest of the Studio.

There is no key colour. Primary buttons, selection, focus rings and links use the text colour. Colour is kept for status (danger, warning, success) and for document state, and state is never shown by hue alone: a draft is a hollow amber ring, a changed document a filled amber dot, a published one a filled green dot, each with a text label for screen readers.

## Use it

```tsx
import { Button, Field, TextInput, ThemeProvider } from '@vandracms/ui'

export function Panel() {
  return (
    <ThemeProvider>
      <Field label="Title" required>
        <TextInput />
      </Field>
      <Button variant="primary">Publish</Button>
    </ThemeProvider>
  )
}
```

`ThemeProvider` renders one `<style>` with the tokens and the component styles, a `.vs-root` element that carries the scheme and density, and a portal container inside it, so menus, dialogs and tooltips get the same tokens. A plugin rendered inside the Studio is already inside one and does not add its own.

To avoid a flash of the wrong scheme, put `schemeHead()` in the page's `<head>`. It is a small inline script and style that read the stored choice before anything paints.

```ts
import { schemeHead } from '@vandracms/ui/theme'
const head = `<head>${schemeHead()}</head>`
```

## Themes

```ts
import { defineTheme } from '@vandracms/ui/theme'

export const theme = defineTheme({
  accent: '#7c3aed', // optional: adds an accent scale and uses it for primary actions
  radius: 'sm', // none, sm, md or lg
  density: 'compact', // the default; people can still switch
  scheme: 'system', // or light or dark; lockScheme: true hides the switch
  font: 'Inter, system-ui, sans-serif',
  light: { 'surface-raised': '#ffffff' }, // any semantic token, per scheme
  dark: { bg: 'oklch(0.16 0.004 88)' },
})
```

`defineTheme` throws on a token name it does not know and on a colour it cannot read. The contrast test checks every theme the package ships, and in development `ThemeProvider` warns in the console when a theme fails a pair.

## Tokens

Three tiers, all CSS custom properties on `.vs-root`.

1. **Scales**: `--vs-grey-1` to `--vs-grey-12`, and the same for `red`, `amber` and `green` (and `accent` when a theme sets one). Twelve steps in OKLCH, one set per scheme: 1 and 2 are page backgrounds, 3 to 5 component backgrounds, 6 to 8 borders, 9 and 10 solid colour, 11 and 12 text.
2. **Semantic**: what the Studio and plugins use. `--vs-bg`, `--vs-surface`, `--vs-surface-raised`, `--vs-surface-sunken`, `--vs-field` (where text is typed), `--vs-text`, `--vs-text-muted`, `--vs-text-faint`, `--vs-text-on-accent`, `--vs-border`, `--vs-border-strong`, `--vs-focus`, `--vs-hover`, `--vs-active`, `--vs-selected`, `--vs-accent`, `--vs-accent-hover`, `--vs-danger` (with `-bg`, `-border`, `-text`), the same for `warn`, `ok` and `info`, `--vs-state-draft`, `--vs-state-changed`, `--vs-state-published`, `--vs-backdrop`, and shadows `--vs-shadow-1` and `--vs-shadow-2`.
3. **Component**: sizes that change with density, such as `--vs-control-h`, `--vs-row-h`, `--vs-text-md` and `--vs-field-gap`, plus fixed ones such as `--vs-space-1` to `--vs-space-8`, `--vs-radius-*` and `--vs-rail-w`.

The M2 names `--vs-muted` and `--vs-accent-text` still work, as aliases of `--vs-text-muted` and `--vs-text-on-accent`.

Styles sit in cascade layers, `vandra.tokens`, `vandra.base`, `vandra.components` and `vandra.screens`, so a project's own unlayered CSS always wins without `!important`.

## Scheme and density

`data-vs-scheme` is `light` or `dark` on `.vs-root` and on `<html>`; with no attribute the system setting applies. `data-vs-density` is `compact` or `comfortable`. The choices are kept in `localStorage` under `vandra.scheme` and `vandra.density`. `useScheme()` and `useDensity()` read and change them, and `SchemeSwitch` and `DensitySwitch` are ready-made buttons.

## Primitives

| Group    | Components                                                                                                                                                          |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Basic    | `Button`, `ButtonLink`, `IconButton`, `Toolbar`, `Kbd`, `Badge`, `Count`, `StatusDot`, `Avatar`, `Banner`, `EmptyState`, `Skeleton`, `ListRow`, `Pane`, `DataTable` |
| Form     | `Field`, `FieldGroup`, `Fieldset`, `TextInput`, `TextArea`, `NumberInput`, `Select`, `Combobox`, `Checkbox`, `Switch`, `RadioGroup`, `DateInput`, `Calendar`        |
| Layout   | `Tabs` (quiet text tabs with counts), `PaneGroup` (side panes that resize and collapse, plus an optional split), `ScrollArea`, `Tree`                               |
| Overlays | `Tooltip`, `Menu`, `Popover`, `Dialog`, `ToastRegion` and `useToast`, `CommandPalette` and `useCommandShortcut`                                                     |
| Icons    | `icons` and `Icon`: inline SVG on a 16 px grid, `currentColor`, no icon font                                                                                        |

A control inside `Field` gets its label, hint and errors wired up by id, with `aria-invalid` and `aria-describedby`. Help text sits under the control, so a label stays next to what it labels. `layout="inline"` puts a checkbox or switch before its label on one line; in a half-width pair that line sits level with the neighbour's control. `Count` is the one shape for a number beside a label, red with `tone="danger"` when it counts problems.

`DateInput` is Vandra's own date and date-time control, not the browser's: a text input that reads the date as the locale writes it (`Dec 16, 2026`, `16/12/2026`) or as ISO, a time input for `time`, and a `Calendar` in a popover. Its value is `2026-12-16` or `2026-12-16T09:00`, local time with no zone; `onChange` gets the next value, or `''` when the date is cleared. What is typed stays as typed until it is a date, and a note says so when the input is left on something that is not. An `IconButton` must have a `label`, which is its accessible name and its tooltip.

## Words

The few words the primitives say themselves, such as a dialog's Close or a select's placeholder, are messages in `uiStrings`. `createStrings(locale, catalogues)` makes a `Strings` object (`t`, `rich`, `has`, and `date`, `number` and `list` with `Intl` in the locale); `StringsProvider` hands it down and `useStrings()` reads it, English when there is no provider. A message is a string with `{name}` placeholders or a plural object (`{ one: '{count} item', other: '{count} items' }`), and a locale falls back from `pt-BR` to `pt` to English. `useStrings(english)` puts a plugin's own English under whatever the provider gives, `checkCatalogues` and `mergeCatalogues` check and combine catalogues, and `pseudoCatalogue` makes a pseudo-locale for finding untranslated text. `ThemeProvider` takes `lang` for its root.

## Keyboard

| Component        | Keys                                                                                                                                                     |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Toolbar`        | Arrow keys move between controls, Home and End go to the ends; the toolbar is one Tab stop                                                               |
| `Menu`           | Enter, Space or Arrow Down opens with the first item focused; arrows move; typing jumps; Escape closes and returns focus                                 |
| `Select`         | As `Menu`, and the choice is announced                                                                                                                   |
| `Combobox`       | Typing filters, arrows move, Enter picks, Escape clears then closes                                                                                      |
| `Tabs`           | Arrow keys move between tabs; with `activateOnFocus` moving also selects                                                                                 |
| `Tree`           | Arrows move, Right opens or goes to the first child, Left closes or goes to the parent, Enter selects                                                    |
| `PaneGroup`      | A splitter takes focus; arrows resize by 16 px (Shift for 64), Enter collapses and restores                                                              |
| `Dialog`         | Focus moves in and is trapped; Escape closes and returns focus                                                                                           |
| `Calendar`       | Opens on the chosen day; arrows move a day or a week, Page Up and Down a month (Shift: a year), Home and End the week's ends, Enter picks, Escape closes |
| `CommandPalette` | Cmd+K or Ctrl+K opens, with focus in the search at once; typing filters; arrows move; Enter runs                                                         |

## Gallery and checks

`pnpm --filter @vandracms/ui dev` serves the gallery on port 5176: every primitive in light and dark side by side, a theme picker, both densities and a contrast table. `pnpm --filter @vandracms/ui test` runs the contrast test (WCAG 2 ratios: 4.5:1 for text, 3:1 for borders, focus rings and state marks, in both schemes, for the default theme and a set of accent themes) and checks that no component style holds a raw colour.

## Licences

Base UI and its dependencies (`@base-ui/utils`, Floating UI, `@babel/runtime`, `reselect`, `use-sync-external-store`) are MIT licensed. The Studio's prebuilt bundle lists them with their licence texts in its `THIRD-PARTY-NOTICES.md`.
