# @vandracms/i18n

The translation workflow in the Studio (spec sections 03 and 08), on top of the localisation already in core. It is a Studio plugin only: core keeps the storage shape, the query rules and `documents.translations`, and this package draws them.

```ts
// vandra.studio.ts
import { defineStudio } from '@vandracms/studio'
import { i18nStudio } from '@vandracms/i18n/studio'
import { schema } from './schema'

export default defineStudio({ plugins: [i18nStudio({ schema })] })
```

It adds two things:

- **A Translations tab on each translated document**, beside Edit and History, at `#/doc/<id>/view/translations`. It lists every locale of the schema with its state, opens the other language versions, and starts a missing one with `documents.createTranslation`. Below that, **the source and one target side by side**, field by field. Plain text fields of the target are edited in place and saved when they lose focus; "Copy source" fills one in from the source. Other fields (rich text, references, assets, lists) are shown as text with a link to the editor.
- **A Translations screen on the rail**, at `#/tool/translations`: every translated document and the state of each language, filtered to what needs work, what is missing or what is out of date, in one language or all. The filter is in the address (`#/tool/translations/missing/de`), so a list of "everything missing in German" can be shared.

Both kinds of localisation are covered. A type with `localized: true` has a document per language, and a version is **out of date** when its source changed after it did. A type with `.localized()` fields keeps every language in one document, and a language is **incomplete** while some of those fields are empty in it.

| State       | Means                                                     |
| ----------- | --------------------------------------------------------- |
| Source      | The default locale, which translations are made from      |
| Up to date  | Translated, and not older than the source                 |
| Out of date | A version of its own, older than the source's last change |
| Incomplete  | Localised fields, some still empty in this locale         |
| Missing     | Nothing in this locale yet                                |

`schema` is optional. With it the tab is only on types with something to translate; without it every type gets the tab, and it says so where there is nothing to translate. `types` names the types outright.

The status rules are exported without React from `@vandracms/i18n` (`statusFromResult`, `documentRows`, `fieldRows`, `filterRows` and the rest), for scripts and tests.

## Running it

```sh
pnpm --filter @vandracms/i18n dev   # the Studio with the plugin on an in-memory project in three locales, http://localhost:5177
pnpm --filter @vandracms/i18n test  # the status rules against core, and the plugin definition
pnpm --filter @vandracms/i18n e2e   # 8 browser checks on the same project; starts its own server
```

## Design decisions

These are the settled decisions that matter inside this package. What Vandra promises to the people who use it is in the [specification](../../spec/README.md), here [section 09](../../spec/09-content-lifecycle.md). Where the two differ, the specification is right and this list has a bug.

1. **The source is the schema's default locale.** Translations are compared with it and go out of date against it, as `documents.translations` reports.
2. **Edits in the side-by-side view are saved straight away**, as one `documents.patch` each, into the draft. Publishing stays in the document's header. The Studio's own editor reloads the document when it next opens it; with an editor open on the same document over HTTP, its next save can meet a conflict, which it already handles.
3. **Only plain string fields are edited in place.** Anything else opens the editor, so there is one editor for rich text and references, not two.
4. **The screen reads at most 5,000 documents per type** and says when it stopped there. A server-side index of missing translations can come later without changing what the screen shows.
5. **It does not import `@vandracms/studio`.** The props it gets are written out in `src/studio/props.ts`, and `@vandracms/ui` is a peer dependency so the plugin and the Studio share one copy of the theme.
6. **Its words are a catalogue** (`I18N_ENGLISH`, keys `i18n.*`), given to the Studio as the plugin's `strings`, and the view and tool titles are keys. Language names come from `Intl.DisplayNames` in the Studio's locale, and dates from its `Intl` formatting.
