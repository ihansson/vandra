# Studio design review

Written 15 December 2026, on `main` at `b9b9c26`, before the M3 rework (stream D). It is the list of what to change, measured against the design brief (`spec/m3-studio-design.md`). The screens themselves are reworked in stream D; stream A gives them the tokens and primitives to do it with.

## How the screenshots were taken

`pnpm --filter @vandra/studio shots` (with `pnpm --filter @vandra/studio dev` running) takes every screen below in the light and dark scheme at 1440, 1024 and 390 px wide: 15 screens, 90 pictures, in `design-review/shots/` (git-ignored, about 7.5 MB). A selection is kept in `design-review/` as WebP so this file can show them.

| Screen               | Route                               | Kept here                                                                                                                                |
| -------------------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Document list        | `#/type/post`                       | [light](design-review/list-light-1440.webp), [dark](design-review/list-dark-1440.webp), [phone, dark](design-review/list-dark-390.webp)  |
| List with paging     | `#/type/person`                     |                                                                                                                                          |
| Editor               | `#/doc/hello-world`                 | [light](design-review/editor-light-1440.webp), [dark](design-review/editor-dark-1440.webp), [phone](design-review/editor-light-390.webp) |
| Editor with blocks   | `#/doc/home`                        | [dark, 1024](design-review/editor-blocks-dark-1024.webp)                                                                                 |
| New document         | `#/new/post`                        |                                                                                                                                          |
| Singleton            | `#/type/settings`                   |                                                                                                                                          |
| Issues beside fields | `#/doc/hello-world`, title emptied  |                                                                                                                                          |
| Actions menu         | `#/doc/hello-world`, More           | [light, 1024](design-review/menu-light-1024.webp)                                                                                        |
| Reference picker     | `#/doc/hello-world`, Author, Change | [light, 1024](design-review/picker-light-1024.webp)                                                                                      |
| Preview pane         | `#/doc/hello-world`, Preview        | [light](design-review/preview-light-1440.webp), [dark](design-review/preview-dark-1440.webp)                                             |
| History and compare  | `#/doc/hello-world/history`         | [dark, 1024](design-review/history-dark-1024.webp)                                                                                       |
| Conflict             | `#/doc/grace`, two edits at once    | [light](design-review/conflict-light-1440.webp), [dark](design-review/conflict-dark-1440.webp)                                           |
| Media library        | `#/media`                           |                                                                                                                                          |
| Asset                | `#/doc/asset-desk`                  |                                                                                                                                          |
| Unpublished changes  | `#/drafts`                          |                                                                                                                                          |

The login screen and the "signed out" banner need a hosted server with a login, so they were reviewed from `src/ui/login.tsx` and the `e2e:hosted` run, not screenshotted here.

## What works and should stay

- **Everything is a `.vs-*` class under `.vs-root`, with colours in custom properties.** Mapping onto the new tokens is a rename, not a rewrite.
- **Issues sit beside the field they belong to**, and the publish button says how many there are ("1 to fix before publishing").
- **The conflict screen is clear**: field, theirs, yours, a choice per row, and "keep all" either way. The content of this screen stays; only its frame changes.
- **History is a timeline plus a comparison**, with restore. It becomes the History view under the document title.
- **Every list and picker has a search field and a count.**
- **Labels, help text and required marks are consistent** across every input kind.

## What to change

Numbered so stream D can refer to them. "Brief" points to the section of `m3-studio-design.md` that settles it.

Ian's feedback on the first mock (15 December) changed the brief the same day: no accent colour (colour only for status and document state; what was blue is black in light and white in dark), one document at a time with no document tabs, no status bar, and no fourth column. History, Used by and Problems become quiet text tabs under the document title ("document views"), and Preview is a button that splits the document area while it is on. The items below are written against the revised brief.

### Layout

1. **The editor uses a narrow column of a wide screen.** `.vs-main` stops at 60 rem, so at 1440 px a third of the window is empty to the right of the form while the form is one field wide. Brief: three regions (types, documents, document), with the document taking the rest of the width and short fields two to a row.
2. **Moving between documents goes back to the list each time.** The list and the editor are separate screens. Brief: types, documents and the document side by side.
3. **History is a whole screen**, which hides the form. Brief: a History view under the document title, at full width.
4. **"Used by" is a fold at the bottom of the form**, below the fold on any real document. Brief: a Used by view with a count on its tab.
5. **The preview halves the editor.** At 1440 px the form and the frame get about 450 px each, the form's inputs are cramped and the frame shows a phone-width site. Brief: Preview splits the document area only while it is on; the form side keeps at least its compact width.
6. **The header carries only the title, a draft count and the user name**, at 42 px, on every screen. Brief: the rail (40 px wide) holds these, and the draft count moves to the document list.
7. **Field after field in one column.** Short fields (status, date, number, a checkbox) take a full row each, so the post editor is 1,600 px tall for ten fields. Brief: two to a row where wide enough (`studio.width: 'half'`).
8. **Under 720 px the navigation becomes wrapped links above the screen** and the header actions wrap onto two or three lines (editor, phone). Brief: one pane at a time with a back control under 640 px.

### Density and type

9. **15 px type, 34 px controls, 20 px between fields.** Against the brief's compact default: 13 px, 28 px, 12 px. A list row is 42 px against 30.
10. **Headings are large for a tool**: the document title is 24 px bold and repeats the title field right under it.
11. **Help text sits between the label and the input**, which pushes every input down a line. Keep it, but in `--vs-text-muted` at `--vs-text-sm`, and let the label row take a short hint inline (as the mock does for Summary).

### Colour, schemes and tokens

12. **Dark mode follows the system only.** There is no switch, nothing is stored, and a project cannot fix the scheme. Brief: `data-vs-scheme`, three states, applied before first paint.
13. **Input and button borders fail WCAG 1.4.11.** `--vs-border` is 1.42:1 on the surface in light and 1.45:1 in dark; the mock's `--strong` is 1.72:1 and 1.77:1. Controls need 3:1. The new tokens split this: `--vs-border` for dividers (no minimum), `--vs-border-strong` for control edges (3:1, checked by the test).
14. **Status colours are mixed up.** `.vs-badge` with no modifier uses the warning background, `.vs-badge-warn` uses the danger colours, and "Draft, incomplete" and "Published, with unpublished changes" look alike. Brief: one status token set (`danger`, `warn`, `ok`, `info`), each with `-bg`, `-border`, `-text`, and separate document state tokens (draft, published, changed).
15. **A disabled primary button is the accent at half opacity**, which in dark is a muddy navy that reads as a different colour rather than as disabled (Publish on a saved document, both schemes). Use a quiet disabled style from tokens.
16. **Raw colours outside the tokens**: the menu shadow `rgb(0 0 0 / .15)`, the dialog backdrop, and the preview frame's `background: #fff`, which is the one white rectangle in dark mode. All three become tokens (`--vs-shadow-2`, `--vs-backdrop`, `--vs-surface-raised`).
17. **`!important` in five rules** (brand link, primary text colour, media card, danger text). The cascade layers in `@vandra/ui` remove the need, and a project's CSS then wins without it.
18. **Blue is used for links, the primary button, focus rings, the selected nav item and rich text annotations.** With no accent colour (Ian, 15 December) all of these move to ink: primary buttons are near-black with white text (inverted in dark), links are text-coloured and underlined, focus is a 2 px ink ring with a surface-coloured gap, selection is a grey fill.
    18a. **The conflict banner is red over the whole form width with green cells inside it**, so in dark the chosen side is green on dark red. The conflict stays a banner (brief), but on `--vs-danger-bg` with neutral cells and the chosen cell marked by `--vs-selected` and a check, not colour alone.

### Controls

19. **Native `select`, date and checkbox controls** take the system look, which in dark on macOS is a different grey from everything around them, and the date control has its own calendar glyph. Use `Select`, `DateInput` and `Checkbox` from `@vandra/ui` (the native element stays underneath where it works with assistive tech).
20. **"History" is a button drawn as a link** (accent text in a bordered button), next to "Preview" drawn as a plain button. One button style per kind of action.
21. **The More menu is a `<details>` element.** It opens and closes, but has no arrow-key movement, no `role="menu"`, does not close on Escape or on a click outside, and the first item is not focused. Brief: `Menu` on the accessibility library.
22. **Array item controls are text glyphs** (↑ ↓ ⧉ ✕) in 23 px wide buttons, under the 24 px target minimum, with no tooltip. Use `IconButton` with the icon set, a label and a tooltip; move up and down also from the keyboard.
23. **Rich text toolbar buttons are words** ("Bulleted list", "Numbered list", "<>" for code). Icons with tooltips and shortcuts, words only in the overflow menu.
24. **The reference picker is a long unstyled list** in a `<dialog>`: no keyboard movement through results, no highlighted first result, no type column alignment. It becomes a `Combobox` in a `Dialog` (or a popover beside the field).
25. **Links in the document list are underlined accent text** in every row. The whole row should be the target, with the title in `--vs-text`.
26. **The status pill wraps onto two lines at 390 px** ("Draft, incomplete"). Pills never wrap; the list row shows a `StatusDot` with the words as its label on narrow screens.

### Feedback

27. **Save state is a word in the header line** ("Saved", "Not saved"), next to "Last changed", in the same weight as the badge beside it. Keep it in the document header, as one quiet line with a `StatusDot`.
28. **Errors and loading are bare paragraphs** (`.vs-issues`, "Loading…"). Use `Banner`, `Skeleton` and `EmptyState`.
29. **No toasts.** Publish, discard and restore change the page without saying they happened except by the badge changing. Use `Toast` for the result of an action.

### Login and signing in again

30. **The login screen is the main column with an h1 and buttons**, inside nothing: no brand, no centring, no scheme switch. It becomes the `Login` slot, centred, on the tokens, with `brand.name` and `brand.logo`.
31. **The "signed out" banner** stays a banner (brief), restyled on `Banner` with the danger tokens.

## Contrast today

Measured with the same formula as the contrast test in `@vandra/ui`.

| Pair                                            | Light    | Dark     | Needs |
| ----------------------------------------------- | -------- | -------- | ----- |
| `--vs-muted` on `--vs-bg`                       | 5.58     | 7.14     | 4.5   |
| `--vs-accent` on surface                        | 5.82     | 6.91     | 4.5   |
| `--vs-border` on `--vs-surface` (control edges) | **1.42** | **1.45** | 3.0   |
| `--vs-ok` on `--vs-ok-bg`                       | 5.51     | 7.84     | 4.5   |
| `--vs-danger` on `--vs-danger-bg`               | 5.72     | 6.76     | 4.5   |

Text passes. Control edges fail in both schemes, which item 13 covers. The new default accent is ink (`--vs-grey-12`), so the accent pair is about 15:1 in both schemes.

## What stream A does about it

`@vandra/ui` has tokens for items 9, 12 to 18 and primitives for 19 to 29. The Studio now renders inside its `ThemeProvider`, and `packages/studio/src/ui/styles.ts` lays out the M2 screens on the new tokens in the `vandra.screens` layer. On the current screens that fixes:

- 12: a scheme switch in the header (system, light, dark), stored, and applied before the first paint by `schemeHead()` in the page head.
- 13: inputs, selects, the rich text box and buttons use `--vs-border-strong`, which passes 3:1.
- 14: a draft badge is amber, a problems badge red, published green, each on its own `-bg`, `-border` and `-text` tokens.
- 15: a disabled primary button is quiet grey text on the surface, not a faded accent.
- 16: the menu shadow, dialog backdrop and preview frame use tokens; the screen styles hold no raw colour (tested).
- 17: no `!important` is left (tested).
- 18: nothing is blue any more: primary buttons, links, focus rings, pressed toolbar buttons, the current history entry, native checkboxes and radios all use ink.
- 18a: the chosen side of a conflict is `--vs-selected` with an ink bar, not green.

The text is smaller (13 px, compact) because the density tokens apply everywhere. The layout items (1 to 8) and the per-screen items are stream D's. `pnpm --filter @vandra/studio shots` takes the screenshots again.

## What stream D3 does about it

- 3: History is the History view under the document title, at the document's width: the timeline on the left (grouped by day, avatars, the current version marked), the comparison on the right with "Compared with" and Restore. Under about 720 px the two stack.
- 18a: the conflict screen takes the document's place, a danger banner over a neutral comparison table. The kept side is `--vs-selected` with an ink bar, and its button carries a check and `aria-pressed`, so the choice is not shown by colour alone.
- Restore asks in a `Dialog` (no more `window.confirm`) and reports in a toast.
- `scripts/design-shots.mjs` used `.vs-form > [data-field]`, which stopped matching when the form moved to `.vs-form-top`; the invalid and conflict shots work again.
