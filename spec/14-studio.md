# 14. The Studio

The Studio is the editing UI: a React single-page app that draws its forms from the schema manifest, adapts to the store's capabilities, and does everything through registered operations. It can be served by the Vandra server, embedded in a route of the user's own app, or built to static files and hosted anywhere.

How a plugin's Studio half is wired and built is in [section 08](08-plugins-and-auth.md). This section is what the Studio is and what it promises.

## What holds it together

- **The Studio has no private API.** Its data layer is one method, `call(operation, input)`. A test that is part of `pnpm check` fails if the source names an operation that is not registered, if it has any other way out of the page, or if a run of everything the Studio does sends a request whose route is not a registered operation. Anything a person can do in the Studio, an agent can do over MCP. The one request that is not an operation is a file sent straight to the address a signed upload returned, without credentials.
- **Every change is patch steps.** An input never sends a new whole value. It sends `set`, `unset`, `insert`, `move` and `remove` steps, each with the value it expects to replace, so two people editing different fields or blocks merge and two editing the same field get a clear conflict ([section 09](09-content-lifecycle.md)).
- **Changes are saved to the draft as they are made**, applied locally at once and sent in order. On a store without drafts nothing is written until Save, because every write there is live. A new document is created by its first save, so an abandoned form leaves nothing behind.
- **It never imports `schema.ts` or `vandra.config.ts`.** It learns the schema from the manifest, the logins from `system.info`, what the store supports from `system.capabilities`, and what the signed-in person may do from `system.permissions`. What cannot work is hidden, and every operation still checks when it runs: Publish, Unpublish, Discard, Delete, Translate and Restore are offered, in the header, the More menu and the palette, only when `system.permissions` says the person may run them on that document, and a plugin tool that names a permission (`permission: 'authToken.manage'`) is left off the rail and out of the palette for anyone without it.
- **Nothing is rendered as raw HTML.**

## Layout

Three fixed regions, read left to right, so an editor always sees where they are.

```
┌──┬──────────┬───────────────┬────────────────────────────────────────┐
│  │ Types    │ Documents     │ Title · state · saved   Preview Publish│
│R │          │ search/filter │ Edit  History  Used by 3  Problems 1   │
│a │ Pages    │ ───────────── │ ────────────────────────────────────── │
│i │ Posts    │ row           │ form (or the chosen view)              │
│l │ Authors  │ row           │                                        │
│  │ Settings │ row           │                                        │
└──┴──────────┴───────────────┴────────────────────────────────────────┘
```

- **A rail of tools**: Content, Media, the tools plugins add, the count of unpublished drafts, then the command palette (a search glyph, since it is also the search) and the signed-in person's avatar. A tool without an icon of its own shows the first letter of its title in a square.
- **The account menu** opens from the avatar: the person's name and roles (or "local mode"), the colour scheme and density, and Sign out when a login names a logout route. The login screen is a card in the middle of the window with the theme's brand logo, or the title's first letter, in both schemes.
- **Types, documents and the document**, each with a fixed role. The two side panes resize by pointer or keyboard, and each hides with a button in its header; a hidden pane leaves a narrow strip with its name, which shows it again. Sizes and hidden panes are remembered per browser. Under 640 px one region shows at a time with a back control.
- **The document column does not move.** A singleton, which has no list, still has the documents pane, holding its one row. A file opened from Media keeps Media around it: the first pane is the way back to all files and the second lists the files, so the form sits where every other document's does and the rail still says Media.
- **Tool screens** (Media, Unpublished changes, the tools plugins add) are centred at their reading width, as documents are, so a screen's main button never ends up in the middle of a wide window.
- **One document at a time.** There are no tabs for open documents. A reference opens in place, with a back control, and the browser's back button returns the same way. Recently opened documents are in the command palette, kept per browser and per person, and forgotten when the sign-in ends or someone else signs in.
- **Document views** are a quiet row of tabs under the title: Edit, History, Used by, Problems, and the views plugins add. A view takes the full width of the document, and each has an address. Problems shows only when there are any, and each problem leads to its field.
- **Preview** is a button that splits the document region in two. It is the only thing that adds a column, and only while it is on. A page that runs `@vandra/preview` updates in place after each save, and a click on its text opens the field it came from ([section 09](09-content-lifecycle.md)). An address line under the pane's header, with Back and Reload, moves around the site while click to edit takes the page's own links; it shows where the page is, and an address typed into it on the same site keeps the preview token. A line under it says that Alt follows a link.
- **The document's header is one line, pinned** while the form scrolls under it: title, type, state, save state, then Preview, Publish and More. As the region narrows the title shortens, the type and save state drop out and Preview keeps only its icon; the actions never wrap or leave the line. Under about 1200 px an open preview takes the documents pane's place, so the form keeps its width, and the preview's own controls never leave its header.
- **There is no status bar.** Save state and draft or published sit beside the title. Conflicts and a lost sign-in are banners.
- **The command palette**, on Cmd or Ctrl + K, goes to any type, tool or document and runs the open document's actions. Every action the Studio offers is a command, which is also what gives every task a keyboard route. What takes a document down or away (discard, unpublish, delete) is listed after its other commands, so Enter on a freshly opened palette never runs it. A command with a shortcut shows it in its row, as the button's tooltip and the menu do.
- **Publish is Cmd + Alt + P** (Ctrl + Alt + P elsewhere) from anywhere while a document is open, read by key position so it holds on every keyboard layout. It runs only what the Publish button would: a document with problems goes to the first one.

## What it does

- **Document lists** per type with search, filter and sort, and state marks that tell a draft never published from a published document with changes. Search waits for typing to rest (a quarter of a second) before it asks. Search, filter and sort stay as they were left for each type while the tab is open, across types and reloads, and start afresh in a new tab.
- **Rows that read without setup.** A type with an image field shows the image in each row, from the tiny preview stored on the file, so a list costs one more query and no file loads; a row without one keeps an empty frame so titles stay in line. Each type in the type list shows how many documents it has, counted by the server; a type localised per document counts its documents in the default language, a singleton has no count, and with more than 50 types there are no counts.
- **The language versions of one document share a row**, led by the default language's version, with a mark for every language of the schema and the missing ones struck through. The row opens the version chosen in the list if any, else the default language's. Filtered to one language, rows are versions again. A new document of such a type is started in a language chosen from the plus button's menu, where the decision is made.
- **Duplicate** is in the More menu and the palette: it starts a new draft with the document's values, in the same language, without the values that must be unique (such as a slug), and opens it. Singletons and files have no Duplicate.
- **A form generated from the schema**, with an input for every core field kind, field descriptions as help text, and the issues that block publishing shown beside their field. Field groups from the `studio.groups` hint are sections on one page, not tabs, so every field and every problem stays visible. Every titled section can be collapsed; the schema's `collapsed` only sets how it starts, the Studio remembers the editor's choice per browser and type, a collapsed section shows its problem count, and following a problem opens it.
- **How the form reads.** Inputs are on their own `field` surface, lighter than the page in light mode and a step under the pane in dark, so an empty form reads as something to fill in rather than as disabled. A field's help text is under its input, so every label sits right above its control. A checkbox stands before its label, with the help under both. Short fields (numbers, booleans, dates, choices) sit two to a row; one with no short neighbour to pair with takes the whole row rather than sit beside a gap, and in a pair a checkbox lines up with its neighbour's control, not its label. The row of links to the form's sections shows from three titled sections up; with fewer it would repeat the first heading, and each heading then carries its own problem count.
- **The document header** says when the document last changed as a relative time ("Saved 5 min ago"), kept current while it is open, with the exact time as its tooltip. A count of problems is one red shape wherever it appears: the Problems tab, a section link, a section heading.
- **While a document loads**, the region shows the shape of the editor (header, tabs and fields) rather than nothing, and an empty document region centres its sentence and its button.
- **Conditional fields.** A field's `hidden` and `readOnly` hints and its `requiredWhen` are read against the values beside it on every change, with core's `matchesCondition`. A hidden field leaves the form but keeps its value. One with a problem stays, marked as hidden, so no problem is out of reach. A field required by its condition shows as required while the condition holds. The caller's roles, for `$role`, come from `system.permissions`, which the Studio asks only when a condition tests a role.
- **Warnings** from `.warn()` validators are amber beside their field and listed under the problems in the Problems view. Publish does not ask about them.
- **Type groups** from `defineSchema({ studio: { typeGroups } })` are collapsible sections of the type list, with ungrouped types after them. A type with `studio.hidden` (by role or always) leaves the type list and "Go to"; its documents still open from references, search and plugin screens.
- **Block editing as a list** for arrays and unions: add, reorder, duplicate, remove and edit in place, at any depth. Visual in-page editing is not in 1.0; click to edit on the preview page leads to the field in the form instead.
- **Moving and adding blocks.** An item is dragged by the grip at the start of its head to any place in its list, with a line where it will land; Escape while dragging puts it back. Every drag has a way without one: Alt + Up and Down on the item, and Move up and Move down in the item's menu (WCAG 2.5.7). A list of several kinds has one "Add block" button that opens a menu with a search field, so it holds fifteen kinds as well as two; a list of one kind adds at once. Hovering the gap between two items shows an insert point that adds there; from the keyboard, the item's menu has Add above and Add below. The item's other actions (duplicate, remove) are in the same menu, so a head is the grip, the toggle and one button.
- **A list of strings is a token input**: type and press Enter, and each token has a remove button; Backspace in the empty field removes the last one, a pasted list of lines adds one token per line, and what is still typed when the field is left is added rather than lost. Lists of numbers, choices and multi-line strings stay one input per item.
- **Rich text** on the Portable Text editor, configured by the styles, lists, decorators, annotations and custom blocks the field allows. Annotations and custom blocks are edited with the same generated form, in a dialog.
- **References and assets** chosen from a searchable picker; for assets it is a grid of pictures, and a file dropped anywhere in it is uploaded and chosen. An asset field keeps its own alternative text, crop and focus point for each use. Filled, it shows the thumbnail and name, then Crop, a Replace menu (choose from the library, upload) and More (open the asset, remove); empty, Choose and Upload; a file dropped on it replaces it. The crop is set by dragging the edges and corners of the crop on the image, with the numbers beside it kept for the keyboard and for exact values.
- **A media library** with upload by button or by drop. Width, height and a small preview are computed in the browser. Where the asset store signs uploads, the file goes straight to it and never through the Vandra server. A file goes live with the document that uses it, so its page says where it is used ("Used in 2 documents", "Not used yet") rather than whether it is published. Changed details of a file in use (such as its alternative text) wait in a draft like any document's and are made current with "Apply changes"; a file has no Unpublish, and one never used has no Discard, since Delete does that.
- **Draft and publish controls**, with a screen that publishes everything that is ready, and documents that must go live together published together. Discard, unpublish and delete ask first. Publish on a document with problems goes to the first one and says how many there are, naming the document by its title. A draft that has come back to what is published, such as after typing a letter and deleting it, is not a change: the Studio drops it, so nothing says "unpublished changes". An emptied field counts as one never filled.
- **History**, on stores that keep it: every write with who made it and when, a field-by-field comparison between any two versions, and restore, which writes the old version as a new draft. An agent acting for a person is shown as that person's agent.
- **A conflict screen.** When someone else changed the same fields, the document's place is taken by their version and yours side by side for each of those fields. Each starts on "keep mine", since the person was in the middle of typing. Every other unsaved change is kept and saved on top of their version.
- **Sign-in that runs out mid-edit loses nothing.** The editor keeps its unsaved changes and stops sending them, the login opens in a window of its own, and afterwards everything kept is saved. If a different person signs in, nothing is sent until they choose to save the held changes under their own name or discard them, so history never names the wrong author unasked.
- **Localisation as core has it**: one input per locale for a localised field, and a language per document with "Translate to" for a localised type. The translation workflow (status per locale, side-by-side source and target) is the `@vandra/i18n` plugin.
- **The inputs of `@vandra/fields`** are built into the prebuilt Studio, and a project's own Studio build keeps them.

## The design system

`@vandra/ui` is the design system the Studio and its plugins are built from. It has React as its only peer dependency and depends on neither the Studio nor core, so a plugin screen can look like the rest of the Studio without importing it.

- **There is no key colour.** Primary buttons, selection, focus rings and links use the text colour. Colour is kept for status (danger, warning, success) and document state, so anything coloured means something. The click to edit overlay, which draws on the project's own site, follows the same rule: an ink outline, tag and switch, each with a light halo around it, so it holds on a light page and a dark one alike. In forced colours it uses the system's highlight.
- **State is never shown by hue alone.** A draft is a hollow amber ring, unpublished changes a filled amber dot, published a filled green dot, each with a text label.
- **Light and dark everywhere.** The scheme switch has three states (system, light, dark), is stored per browser and is applied before first paint, so a reload never flashes the wrong scheme. The rich text editor, the media library, the login screen and every plugin panel use the same tokens.
- **Compact by default**, with a comfortable setting one switch away: 13 px type and 28 px controls against 14 px and 34 px. Density is one attribute that changes a handful of size tokens, and no component has density-specific rules. Pointer targets stay at or above 24 by 24 px.
- **Tokens in three tiers**, all CSS custom properties: twelve-step colour scales per scheme, semantic tokens (surfaces, text, lines, interaction, status, document state), and size and shape tokens. Components read only semantic tokens, and a test fails if a component style holds a raw colour, so a theme never has to restyle components.
- **Styles sit in cascade layers**, so a project's own CSS wins without `!important`, and ship as a string in a `<style>` tag, so no CSS loader is needed.
- **Dates and times are Vandra's own controls**, not the browser's, whose glyph, focus ring and `dd/mm/yyyy` placeholder differ between browsers and follow neither scheme nor density. A date is typed as the locale writes it, with the month as a number or a name, or as ISO, and is shown back in the locale's form; a calendar picks it by pointer or keyboard. A date-time adds a time input in the same box, on the locale's clock. The calendar starts the week on the locale's first day.
- **A menu keeps room for icons only when one of its items has one**, so a menu of words is not indented.
- **Menus, dialogs, popovers and comboboxes sit on Base UI**, an unstyled, MIT-licensed accessibility library, pinned and wrapped by Vandra's own components so it can be replaced.
- **Each primitive has a keyboard contract**, documented in the package README and exercised in its gallery.

## Customisation

Three levels, each enough for a larger share of what people want. All are set in `vandra.studio.ts`.

1. **Theme**, with no React: `defineStudio({ theme: defineTheme({ radius: 'sm', font: '...', brand: { name: 'Acme' }, light: { ... }, dark: { ... } }) })`. Any semantic token can be set per scheme. A theme may add an accent colour, which the default does not have, set the default density, and fix or default the scheme. `defineTheme` rejects a token name it does not know, and in development the Studio warns when a theme fails a contrast pair.
2. **Component overrides**, in React: `defineStudio({ components: { Login, DocumentListItem, ... } })`. Each named slot gets the same props as the built-in component plus `Default`, the built-in itself, so an override can wrap it instead of replacing it. The slots are `Shell`, `Rail`, `TypeList`, `DocumentList`, `DocumentListItem`, `DocumentHeader`, `DocumentViews`, `DocumentActions`, `Form`, `FieldWrapper`, `FieldLabel`, `BlockItem`, `Login` and `EmptyState`. A name that is not a slot is an error.
3. **Plugins**: custom inputs keyed by field type name, document views, and tools with a button on the rail. A plugin component gets what it needs as props, so a plugin package does not have to import `@vandra/studio`, and each is drawn inside an error boundary, so one that throws shows its error in its own place and the rest of the Studio keeps working.

The project's own overrides win over a plugin's, and a later plugin's over an earlier one's. View and tool keys go into addresses, so they are lowercase words joined by hyphens, and two plugins with the same key are refused when the config loads.

Presentation that belongs to the content model, such as a type's title field, list columns, default ordering, field groups and field width, is set by `studio` hints in the schema ([section 04](04-schema-and-type-inference.md)).

## Words and languages

Every word the Studio shows comes from a catalogue of messages, so the Studio can be translated without changing its code. It ships in English only.

- **A message is found by its key**, such as `document.publish`. It is a string with named placeholders (`Revoke {name}`) or, where a number changes the wording, one string per plural category (`zero`, `one`, `two`, `few`, `many`, `other`), picked with the locale's plural rules. `zero` is used for 0 whenever it is given, so "No changes" can stand in for "0 changes".
- **The language is `locale` in `defineStudio`**, a BCP 47 tag, by default the browser's language when the Studio has messages for it and English when it does not. A message missing in `pt-BR` is looked up in `pt` and then in English, so a partial catalogue still works. A key with no message anywhere shows as the key, with a warning in the console.
- **A project adds languages with `strings`**: `defineStudio({ locale: 'sv', strings: { sv: { 'document.publish': 'Publicera', ... } } })`. `defineStudio` rejects a key the Studio does not have, a placeholder the English does not give, a malformed locale tag, and a fixed `locale` whose language no catalogue covers.
- **A plugin brings its own words** as `strings` in `defineStudioPlugin`, English required, every key starting with the plugin's name (`i18n.translate`). A view's or tool's `title` may be one of those keys. A plugin component gets the Studio's strings as the `strings` prop, so it translates without importing `@vandra/ui`, and a project's `strings` can translate a plugin's keys as well as the Studio's. The first-party plugins (`@vandra/fields`, `@vandra/i18n`, `@vandra/auth-token`) speak only through their catalogues.
- **Dates, times, numbers and lists are formatted with `Intl` in the Studio's locale**, and the Studio's root carries the locale as `lang`.
- **What the schema says stays as the schema says it**: type and field titles, descriptions, option labels and validation messages written in the schema are shown as written. The exception is group titles and descriptions, which a catalogue can translate under `schema.` and their path: `schema.<type>.groups.<group>.title`, `schema.<type>.groups.<group>.description` and `schema.typeGroups.<group>.title`. `defineStudio` accepts any key under `schema.`, since the schema is not known when the config is checked. Messages put schema names in through placeholders (`{type}`, and `{typeLower}` where a sentence needs it in lower case).
- **Words for developers stay in English**: build and server output, errors thrown while the config loads, and console messages.
- **A pseudo-locale checks coverage**: the demo at `?locale=pseudo` shows every message in brackets with accented letters, and a browser check walks the Studio's screens and fails on any text outside them.

## Accessibility

The target is WCAG 2.2 AA, in both schemes and both densities. It is checked in a browser by the Studio's accessibility suite:

- **axe-core**, with the WCAG 2.0 to 2.2 A and AA rules, on every screen, in light and dark, compact and comfortable. Any violation fails.
- **Every task by keyboard alone**: create, edit, publish, restore an old version, resolve a conflict, unpublish and delete.
- **What axe cannot see**: every Tab stop has a visible focus indicator and is not covered or off screen, and the screens reflow at 320 CSS pixels with no sideways scrolling.
- **Contrast** is computed for every token pair of the default theme and a set of accent themes: 4.5:1 for text, 3:1 for control boundaries, focus rings and state marks.

What the Studio does for it: a skip link as the first Tab stop, focus that is never dropped on the page when the focused control goes away (a heading or region given focus that way draws no ring, since it is a place to read from rather than a control), a new document that starts at its first field, and Tab that leaves rich text except inside a list item, where it indents and Escape then Tab moves on.

The browser checks are run separately from `pnpm check`. An audit by people, including a screen reader pass, is part of 1.0 ([section 12](12-roadmap.md)).

## Not there yet

- Messages from the server in the Studio's language. Validation issues, refusals and other errors from core and the HTTP layer arrive in English and are shown as they come.
- A language picked per person. The locale is the project's choice, or the browser's.
- Right-to-left layout. The Studio's styles use physical sides in places, so a right-to-left language would need them changed to logical ones.
- Commands from plugins in the command palette.
- "Delete anyway" for a document that is still referenced. The Studio shows core's refusal.
- Hot module replacement in a project's Studio build. A rebuild reloads the page, and since the Studio saves as it goes only the scroll position is lost.
- Splitting the bundle, which is one chunk of about 810 kB minified.
