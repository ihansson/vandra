# @vandracms/studio

The editing UI (spec section 14, and section 08 for Studio plugins). A React 19 single-page app that draws its forms from the schema manifest and does everything through registered operations.

```tsx
import { createCoreAdapter, createHttpAdapter, Studio } from '@vandracms/studio'

// Against a running server, which is how the prebuilt Studio runs:
<Studio adapter={createHttpAdapter({ url: 'https://cms.example.com' })} />

// In-process on a core instance, for tests and the development harness:
<Studio adapter={createCoreAdapter(core)} />
```

`vandra dev` serves the prebuilt Studio at `/studio/` once this package is installed in the project. It finds `@vandracms/studio/serve`, which answers requests under that path with the static files from `dist/app`. A project with a `vandra.studio.ts` gets a Studio built for it with Vite instead (see "Studio plugins" below).

| Piece                             | Entry points                                                                           | Source                                                  |
| --------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| The data layer                    | `StudioAdapter`, `createHttpAdapter`, `createCoreAdapter`, `StudioError`               | `src/adapter.ts`, `src/http.ts`                         |
| Signing in, and running out       | `SignInWatch`, `LOGIN_WINDOW`                                                          | `src/auth.ts`, `src/ui/login.tsx`                       |
| Uploads                           | `Uploader`, `hashFile`                                                                 | `src/upload.ts`                                         |
| Preview and "used by"             |                                                                                        | `src/ui/panels.tsx`                                     |
| The operations used               | `STUDIO_OPERATIONS`, `createApi`                                                       | `src/api.ts`                                            |
| History, comparisons, actor names | `diffDocuments`, `operationLabel`, `actorLabel`, `ActorNames`                          | `src/history.ts`, `src/actors.ts`, `src/ui/history.tsx` |
| One document being edited         | `DocumentSession`                                                                      | `src/session.ts`                                        |
| Manifest helpers and patch steps  |                                                                                        | `src/model.ts`                                          |
| Forms                             | `FieldInputProps`                                                                      | `src/ui/fields.tsx`, `src/ui/pickers.tsx`               |
| Rich text                         |                                                                                        | `src/richtext/`                                         |
| Screens                           | `Studio`, `mountStudio`                                                                | `src/ui/`                                               |
| The prebuilt Studio               | `@vandracms/studio/serve`: `createStudioServer`                                        | `src/bundle/`, `src/serve.ts`                           |
| A project's Studio build          | `@vandracms/studio/build`: `buildStudio`; `@vandracms/studio/boot`: `bootStudio`       | `src/build.ts`, `src/boot.tsx`                          |
| Studio config                     | `defineStudio`, `defineStudioPlugin`                                                   | `src/define.ts`                                         |
| Plugin views and tools            | `useDocumentViews`, `useStudioTools`, `DocumentViewProps`, `ToolProps`                 | `src/plugins.tsx`, `src/ui/plugin-screens.tsx`          |
| Plugin actions and badges         | `useDocumentActions`, `useDocumentBadges`, `DocumentActionProps`, `DocumentBadgeProps` | `src/plugins.tsx`, `src/ui/DocumentEditor.tsx`          |

## What it does

- **A shell of three regions** (spec section 14): a rail of tools on the left (Content, Media, plugin tools, unpublished drafts, then the command palette, the scheme and density switches and the signed-in person), then types, documents and the open document, left to right. The two side panes resize by dragging or with the arrow keys on their edge, hide with a button in their header (or Enter or a double click on the edge) and leave a strip that shows them again, and keep their sizes per browser. Under 640 px one region shows at a time, with a back control.
- **One document at a time.** A reference opens in place, with a "Back to …" control, and the browser's back button returns the same way. The list beside a document is always that document's type.
- **Document views** as tabs under the title: Edit, History, Used by (with a count), Problems (with a count, shown only when there are any, each problem a way to its field) and the views plugins add. Each is an address, `#/doc/<id>`, `#/doc/<id>/history`, `#/doc/<id>/used-by`, `#/doc/<id>/problems`, `#/doc/<id>/view/<key>`.
- **A command palette** on Cmd or Ctrl + K: go to a type, a tool or any document by search, recently opened documents, the open document's actions and views, new documents, and the scheme and density settings.
- **Document lists** per type: search, then a filter and sort popover (any plain field, enum and boolean fields, language, published only), state marks that tell a draft never published from a published document with changes, the `studio.subtitle` or `studio.columns` hint as the second line, 50 at a time with "Show more" and a count.
- **A generated form** on the `@vandracms/ui` controls (text, number with steps, select, checkbox, date), with an input for every core field kind, field descriptions as help text, and the issues that block publishing shown beside the field they belong to. Short fields (number, boolean, date, enum) sit two to a row where the form is wide enough; `studio({ width: 'half' | 'full' })` on a field overrides that.
- **Form groups** from the type's `studio.groups` hint: one titled section per group in order, the fields in no group last under "Other", and a row of links to the sections with a problem count on each.
- **List-based block editing** for arrays and unions: add, reorder (also Alt + Up and Alt + Down from an item's head), duplicate, remove and edit in place, at any depth, with icon buttons and tooltips. More than three kinds of block go in an "Add" menu.
- **Rich text** on `@portabletext/editor`, configured by the styles, lists, decorators, annotations and custom blocks the field allows. The toolbar is one Tab stop with arrow keys inside: a style select, icon buttons for marks and lists with the editor's own shortcuts in their tooltips (Cmd or Ctrl + B, I, U and '), the link icon, and "Insert" buttons for custom blocks (a menu past two). Annotations and custom blocks are edited with the same generated form, in a dialog.
- **References and assets** chosen from a searchable picker: type to search, Up and Down move through the results with focus left in the search field, Enter picks. A reference shows its target's title, type and state. An asset field keeps its own alternative text and extra fields per use, takes an upload by button or by dropping a file on it, and the asset picker can upload too.
- **Crop and focus point** per use of an image: a dialog with the image, the crop as four "cut from" percentages, the focus point set by clicking or dragging, or with the arrow keys on its handle (Shift for 10 %), and previews at square, 16:9 and 3:4. Stored as the reserved `crop` and `hotspot` of the use (spec section 03).
- **Results of actions as toasts** (published, unpublished, draft discarded, deleted, uploaded), and a dialog before discarding a draft or deleting a document.
- **A media library** with upload by button or by dropping files anywhere on the screen, search and a filter by kind. Width, height and a small preview are computed in the browser. Where the asset store signs uploads, the browser hashes the file, sends it straight to the asset store (`assets.requestUpload`, then `assets.completeUpload`) and the file never passes through the Vandra server. Otherwise it goes through `assets.upload`.
- **A login screen** with a button for every login `system.info` lists. **A sign-in that runs out mid-edit loses nothing**: the next refused call shows a banner, the editor keeps its unsaved changes and stops sending them, the login opens in a window of its own, and once `system.info` names a person again everything kept is saved.
- **A preview** that splits the document region, for types with a preview URL in the config: the project's own site in a frame, with the token from `documents.preview`, loaded again after every save. The frame can fill the pane or take a tablet (768 px) or phone (390 px) width, and be loaded again by hand. It stays open from one document to the next.
- **A "used by" view** for every document and asset, from `documents.usedBy`, which follows references anywhere inside a document, rich text and asset fields included.
- **The inputs of `@vandracms/fields`** (slug, colour, URL, SEO) are built into the prebuilt Studio.
- **Draft and publish controls**: every change is saved to the draft as it is made, with publish, unpublish, discard and delete, a count of unpublished drafts on the rail, and a screen that publishes everything that is ready. Linked documents that must go live together can be published together.
- **Localisation as core has it**: one input per locale for a field localised per field, and a language per document, with "Translate to", for a type localised per document.
- **Singletons** open straight into their one document.
- **History** on stores that keep it, as the History view under the document title: every write, newest first and grouped by day, each with who made it (an avatar and a name from the `actors.resolve` operation) and when, the current version marked. Choosing one compares it, field by field and side by side, with the version before it or any other (or an empty document). **Restore** asks first, then writes that version as a new draft (or live, on a store without drafts), says so in a toast and returns to Edit. The timeline is one Tab stop, moved with Up, Down, Home and End, and "Restore this version" is also in the command palette.
- **A conflict screen.** When someone else changed the same fields, the document's place is taken by a banner naming who and when, then their version and yours side by side for each of those fields. Keep either, field by field (the kept side is marked with the selection grey, an ink bar and a check), or all of one side, then save. Your other changes are kept and saved on top of their version. The three actions are also commands in the palette. A publish over a changed published copy shows the published copy and the draft side by side before "Publish this version anyway".

## Accessibility

The target is WCAG 2.2 AA, in both schemes and both densities. `e2e:a11y` checks it in a browser:

- **axe-core** (WCAG 2.0 to 2.2, A and AA rules) on every screen: lists with the filter popover, every document view, a singleton, a new document, the command palette, the More menu and its dialog, the reference and asset pickers, crop, the text style list, the link dialog, block lists, media, drafts, history with a comparison, the conflict screen and the narrow layout, each in light and dark, compact and comfortable. Any violation fails, whatever axe calls its impact. The hosted suite runs it on the login screen (light and dark) and the sign-in-again banner.
- **Every task by keyboard alone**, with no clicks and no `focus()` from the test: create, edit (found from the palette), publish, restore an old version, resolve a conflict, unpublish and delete, a dialog keeping focus inside and returning it on Escape, and Tab leaving rich text.
- **What axe cannot see**: every Tab stop on the list, document (also dark and comfortable), history, media and drafts screens has a visible focus indicator and is not covered or off screen (2.4.7, 2.4.11), and the screens reflow at 320 CSS pixels with no sideways scrolling (1.4.10).

What the Studio does for it:

- **A skip link**, the first Tab stop, to the main region.
- **Focus is never dropped on the page.** When the focused control goes away (a deleted document, Publish turning off once published, a conflict replacing the form, Restore returning to Edit), focus moves to the region's marked target, else its heading, else the region (`src/ui/focus.ts`). A click on empty space is left alone.
- **A new document starts at its first field**, from the New button or the palette.
- **Tab leaves rich text.** `@portabletext/editor` keeps Tab to indent list items, and also swallows it when its selection is not yet in step with the page. The Studio lets Tab through except in a list item, and Escape then Tab always moves on. The editor's description says so to screen readers.
- Colour pairs are checked against AA for every theme in `@vandracms/ui`'s tests; splitters have a focus ring, not only a hover line.

## How it is put together

**The Studio has no private API.** Everything is `adapter.call(operation, input)`. `STUDIO_OPERATIONS` lists every operation it uses, and `test/routes.test.ts` (part of `pnpm check`) checks it three ways: the source names no other operation and has no other way out of the page, every listed operation is registered, and a run of everything the Studio does over HTTP against `@vandracms/server` sends no request whose route is not a registered operation. The prebuilt bundle check does the same for the real page. Over HTTP the adapter is `@vandracms/client`'s transport, so the Studio and a frontend talk to the server the same way.

**Every change is patch steps.** An input never sends a new whole value. It sends `set`, `unset`, `insert`, `move` and `remove` steps, each `set` and `unset` with the value it expects to replace and each `remove` with the item it expects to take out, so two people editing different fields or blocks merge and two editing the same field get a clear conflict (spec section 09).

**`DocumentSession` applies steps locally at once and sends them in order**, one request at a time, half a second after the last change. Consecutive writes to one path fold into one step. A save that fails keeps its steps and sends them again with the next change. A conflict stops saving until the other person's version is loaded.

**The editor library is used only in `src/richtext/`.** `schema.ts` maps a manifest field to the editor's schema, and `patches.ts` translates the editor's patches into Vandra steps. Both come from the M0 prototype in `prototypes/portable-text`. The versions are pinned exactly, as that prototype's findings recommend.

**Looks come from `@vandracms/ui`.** The Studio renders inside its `ThemeProvider`, which brings the tokens, the light, dark and system schemes, the compact and comfortable densities and the primitives. `src/ui/styles.ts` lays out the current screens on those tokens in the `vandra.screens` cascade layer. The pages in `app/` and `src/bundle/` put `schemeHead()` in their head, so a reload never flashes the wrong scheme. `pnpm --filter @vandracms/studio shots` takes a screenshot of every screen in both schemes at three widths, for a design review, with the dev server running.

**A project can theme the Studio and replace parts of it** through `defineStudio`:

```tsx
import { defineStudio, defineTheme } from '@vandracms/studio'

export default defineStudio({
  theme: defineTheme({ radius: 'sm', brand: { name: 'Acme' } }),
  components: {
    Login: ({ Default, ...props }) => (
      <div className="acme-login">
        <Default {...props} />
      </div>
    ),
  },
})
```

`theme` takes `defineTheme`'s result or the same options as a plain object. Each entry of `components` replaces a named slot and gets the slot's props plus `Default`, the Studio's own component. The slots are `Shell`, `Rail`, `TypeList`, `DocumentList`, `DocumentListItem`, `DocumentHeader`, `DocumentViews`, `DocumentActions`, `Form`, `FieldWrapper`, `FieldLabel`, `BlockItem`, `Login` and `EmptyState`. All but `Form`, `FieldWrapper`, `FieldLabel` and `BlockItem` are drawn through their slots; those four follow with the editing screens. The props of each are `StudioSlotProps` in `src/slots.tsx`: `Rail` gets the rail's `items`, so an override can add, drop or reorder them and draw `Default`; `DocumentActions` gets the document's `actions` as data (`{ id, label, run, primary?, danger?, disabled? }`). `defineStudio` throws on a name that is not a slot. Plugins can carry `components` too: the project's own win, then later plugins over earlier ones.

## Studio plugins

**A project's `vandra.studio.ts` (or `.tsx`) is the entry of its own Studio build.** `vandra dev` builds it with Vite at start and again on every change to it or anything it imports, and an open Studio page reloads itself when the new build lands. A build that fails shows its error in a bar across the page, and the page keeps running the last good build. `vandra start` builds it once before listening, and `vandra build` writes it to a folder for static hosting.

```tsx
// vandra.studio.tsx
import { defineStudio, defineStudioPlugin, type DocumentViewProps, type ToolProps } from '@vandracms/studio'
import { seoStudio } from 'vandra-plugin-seo/studio'

function WordCount({ document }: DocumentViewProps) {
  const words = String(document?.body ?? '')
    .split(/\s+/)
    .filter(Boolean).length
  return <p>{words} words</p>
}

function Stats({ manifest }: ToolProps) {
  return <p>{manifest.types.length} types</p>
}

export default defineStudio({
  plugins: [
    seoStudio(),
    defineStudioPlugin({
      name: 'editorial',
      views: { 'word-count': { title: 'Words', component: WordCount, types: ['post'] } },
      tools: { stats: Stats },
      commands: {
        'copy-id': {
          title: 'Copy the document id',
          scope: 'document',
          run: ({ documentId, notify }) =>
            navigator.clipboard.writeText(documentId ?? '').then(() => notify('Copied', 'ok')),
        },
      },
    }),
  ],
})
```

- **A view is a tab under a document's title**, beside Edit, at `#/doc/<id>/view/<key>`. It gets the document as the editor sees it (the draft, else the published version), the published version, the type from the manifest, the operations (`api`) and `navigate`. `api` has every built-in operation, typed, such as `api['documents.translations']` for `@vandracms/i18n`, and `api.call(name, input)` for a plugin's own operations. `types` limits it to some document types.
- **A tool is a screen of its own** with a button on the rail, at `#/tool/<key>`. Everything after that in the address is the tool's: it gets it as `route` and changes it with `navigateTool`.
- **Plugin components get what they need as props**, so a plugin package does not have to import `@vandracms/studio`, and each is drawn inside an error boundary: one that throws shows its error in its own place and the rest of the Studio keeps working.
- **A command is a line in the command palette.** `run` gets a `StudioCommandContext`: the manifest, capabilities, `api`, `navigate`, `strings` and `notify(message, tone)` for a toast. One with `scope: 'document'` is listed under the open document's commands, only while a document (of `types`, if given) is open, and also gets `documentId`, `schemaType` and `document`. A command that names a `permission` is left out for anyone without it. When `run` throws or its promise rejects, the Studio shows the error in a toast and logs it.
- **The rail and the view tabs read `useStudioTools` and `useDocumentViews`**, as a replacement `Rail` or `DocumentViews` slot can.

## Words and languages

Every word the Studio shows is a message in a catalogue: English is in `src/strings/en.ts`, and `@vandracms/ui`'s own words (`uiStrings`) are merged under it. Components read them with `useT()` (`src/strings/index.ts`), which returns `t(key, values)` and `t.rich(key, values)` for messages that hold React elements. A project picks the language and adds catalogues in its config:

```ts
export default defineStudio({
  locale: 'sv',
  strings: {
    sv: {
      'document.publish': 'Publicera',
      'list.count': { one: '{count} dokument', other: '{count} dokument' },
      'i18n.translate': 'Översätt', // a plugin's key too
    },
  },
})
```

`studioStrings` lists every key with its English. A plugin passes `strings: { en: { '<name>.<key>': '…' } }` to `defineStudioPlugin`, and its components get the Studio's strings as the `strings` prop; `useStrings(english)` from `@vandracms/ui` does the same for a component that uses the UI package. `?locale=pseudo` on the demo shows the pseudo-locale, and `pnpm --filter @vandracms/studio e2e:strings` walks the screens on it and fails on text that did not come from a catalogue.

## Running it

```sh
pnpm --filter @vandracms/studio dev        # the Studio on an in-memory demo project, http://localhost:5175
pnpm --filter @vandracms/studio test       # unit tests: steps, the session on core and over HTTP, the static server
pnpm --filter @vandracms/studio e2e        # 39 browser checks on the demo project; starts its own dev server
pnpm --filter @vandracms/studio e2e:bundle # the prebuilt Studio against @vandracms/server in local mode, after pnpm build
pnpm --filter @vandracms/studio e2e:together # two people typing in the prebuilt Studio over a slow connection, and leaving while offline, after pnpm build
pnpm --filter @vandracms/studio e2e:hosted # the prebuilt Studio on a hosted server: login, running out, preview, direct uploads, after pnpm build
pnpm --filter @vandracms/studio e2e:strings # every screen in the pseudo-locale: fails on any text that is not from the catalogue; starts its own dev server
pnpm --filter @vandracms/studio e2e:a11y   # WCAG 2.2 AA: axe on every screen in both schemes and densities, every task by keyboard, focus and reflow; starts its own dev server
pnpm --filter @vandracms/studio notices    # regenerate THIRD-PARTY-NOTICES.md after changing dependencies
pnpm --filter @vandracms/studio shots      # the design review screenshots, light and dark at three widths, with the dev server running
```

`http://localhost:5175/?drafts=off` runs the demo on a store without drafts. The demo's asset store takes direct uploads, and its "site" for the preview pane is `app/preview.html`, which reads the draft with the token as a frontend would. The browser checks are not part of `pnpm check`. `e2e` and `e2e:a11y` start the demo's dev server on a free port, or use the one at `STUDIO_URL` (such as `STUDIO_URL=http://localhost:5175` with `dev` running).

## Third-party code

`THIRD-PARTY-NOTICES.md` lists every package in the bundle with its licence text, `@vandracms/ui`'s dependencies included, and is copied into `dist/app`. `@vercel/stega` is MPL-2.0 and comes in through `@portabletext/html`. It must be used unmodified from npm: do not patch or vendor it.

## Not here yet

- **Deleting a document that is still referenced** is refused with core's message. There is no "delete anyway".
- **Server messages in the Studio's language.** Validation issues and errors from core and the HTTP layer are shown in English, as they arrive.
- **A language per person**, and right-to-left layout.

## Design decisions

These are the settled decisions that matter inside this package. What Vandra promises to the people who use it is in the [specification](../../spec/README.md), here [section 08](../../spec/08-plugins-and-auth.md) and [section 14](../../spec/14-studio.md). Where the two differ, the specification is right and this list has a bug.

1. **The data layer is one method**, `call(operation, input)`, plus an optional `watch`. Uploads are the `assets.upload` operation with the file as `body`, which the HTTP transport sends as a streamed `PUT`.
2. **Lists and pickers ask for assets as stored** (`raw: true`). A list needs no asset URLs, and it then also works when no asset store is configured.
3. **A new document is created by its first save**, not by pressing New, so abandoning the form leaves nothing behind. Core fills in defaults at that moment.
4. **On a store without drafts nothing is written until Save** (or Create), because every write there is live and must pass complete validation.
5. **Without change notifications the Studio reads again when its window gets focus.** With `watch` it reads on every change, and an open document reloads only when the change is one it has not seen and nothing in it is unsaved. The HTTP adapter's `watch` is the server's change feed; the in-process adapter's is `core.changes`, on a store that can watch.
6. **An emptied field is unset**, since `null` and empty values are never stored. `false` and `0` are values.
7. **A list of plain values is saved whole.** Its items have no keys to address. Lists of objects, blocks, references and assets are patched item by item.
8. **Static defaults from the manifest are shown on a new block or list item at once.** Core fills in the defaults of every inserted item when the step is saved, including the ones written as functions, so a block gets the same values whoever inserts it. The browser copy only keeps the form from showing empty fields until the save comes back, and it leaves localised fields to core.
9. **Duplicating a block gives every nested item a new key.**
10. **The document title** is the field named by the `studio.title` hint, else a string field called `title`, `name`, `label`, `heading` or `filename`, else the first string field. Type labels come from the type name, or a `studio.label` hint.
11. **A string field is one line** unless it has the hint `studio({ multiline: true })`.
12. **A custom block in rich text is edited in a dialog**, and written back through the editor so it stays the one owner of the field's value.
13. **The drafts count is a count query** on `_status: 'draft'` across every type but assets, so no document is read for it. The unpublished changes screen reads the drafts themselves, 200 at a time until there are no more.
14. **The media library shows the small stored preview**, and asks the asset store for a file's URL only where one asset is shown on its own.
15. **The prebuilt page finds the API from a `<meta name="vandra-api">` tag** that the static server writes into it, and otherwise uses the root of its own origin.
16. **Styles ship as a string in a `<style>` tag** under one root class, so using the package needs no CSS loader.
17. **What a rich text step expects is read from the saved document**, not from the editor's own copy. The editor is not given what the server added on saving, such as a default computed there, so its own copy of a block would not match the stored one once someone else has saved. A custom block's dialog shows the saved values for the same reason.

18. **`actors.resolve` is an ordinary Studio operation**: input `{ ids }`, at most 100, output `{ actors: [{ id, name?, avatarUrl? }] }`. The Studio asks for each id once, and shows the id when the server has no name for it or refuses the request. The route test allows nothing outside the registered operations.
19. **An agent acting for a person** (an id ending in `:mcp`) is shown as that person's agent, such as "Sam Rivera's agent". `system` and `system:*` are shown as "Vandra".
20. **The timeline joins the entries of one operation.** A publish removes the draft and writes the published copy, and the store records both. Entries next to each other with the same operation, actor and time are one row.
21. **The comparison goes down to the deepest path that means something on its own**: a field, a field of an object, or a keyed array item. A list whose items only moved is one change to the whole list. System fields are left out. Rich text is shown as plain paragraphs.
22. **By default a version is compared with the one before it.** Any other version can be chosen. Versions whose content the store did not keep (a delete) are listed and cannot be chosen.
23. **Restore asks first**, and is disabled on the current version. It then opens the document.
24. **A conflict starts with "keep mine" chosen on every field**, since the person was in the middle of typing. Keeping theirs drops the refused changes on that path. Every other unsaved change is put on top of their version, now expecting what they wrote, and saved at once on a store with drafts. Keeping mine for something inside an item they removed, such as a paragraph or a block, puts the item back beside the neighbour it had, or over their copy when they have put it back themselves. An item added here stays, also when theirs is kept for another item of the list. Any other change that no longer fits their version is dropped.
25. **A conflict without the current document in its details** (one that is not from a patch) still offers only "Load their version".
26. **A login link carries `?return=<Studio address>`** as a hint for the auth plugin. A plugin that has no use for it ignores it. The start route is resolved against where the API is mounted, through `adapter.loginUrl`.
27. **A sign-in counts as run out on the first `unauthenticated` answer**, and only when someone signed in through a login at start. In local mode, or with no login, nothing can run out.
28. **Signing in again happens in a window named `vandra-login`**, so the page with the unsaved work is never navigated away from. The Studio that loads in that window, once signed in, posts a message to the one that opened it and closes. The opener also checks `system.info` when that window closes, when it gets focus, and on "I have signed in". If pop-ups are blocked it offers the same link to open in a new tab.
29. **While signed out, changes are kept in memory and not sent**, so typing does not send a refused request every half second. After signing in they are sent as one save. If a different person signs in, nothing is sent until they choose: the editor says whose changes it is holding and offers to save them under the new name or discard them, so history never names the wrong author without anyone deciding it.
30. **Direct uploads are tried first wherever the adapter can send a file** (`adapter.transfer`). The first `unsupported` answer to `assets.requestUpload` switches the Studio to `assets.upload` until it is reloaded. The file is sent with `credentials: 'omit'`, so no cookie of this server goes to the asset store. The whole file is read into memory to hash it, since Web Crypto has no streaming digest.
31. **The file sent to the signed address is the one request that is not an operation.** The route test checks that it goes only to the address the server returned, and without credentials.
32. **Whether a type has a preview is learnt from the first answer.** The Studio asks `documents.preview` once when a document opens, and shows the button only if the answer is a URL or a reason the page cannot be shown yet (such as a missing slug). An `unsupported` answer hides it for that type, or for every type when the config has no preview at all, until reload. While the pane is open the link is asked again after every save, which also renews the token.
33. **"Used by" lists the first 50**, with the title `documents.usedBy` gives (from the type's `studio.title` hint) or else the id. It is open by default when it lists one to five documents.
34. **`@vandracms/studio` depends on `@vandracms/fields`** for the prebuilt bundle, and `@vandracms/fields` keeps its dev dependency on the Studio for its tests and harness. The build cycle that makes is broken in `packages/studio/turbo.json`, whose `build` waits only for core and the client. Both packages are read from source by the bundle, so neither needs the other built.

35. **A project's Studio build always uses this package's own Studio and React**, by alias, whatever else the project has installed, so a plugin's components and the Studio share one copy of each and their contexts meet. A plugin that brings its own React is given the Studio's.
36. **The generated entry and the dev build live in `node_modules/.vandra/`**, so they are never committed: `studio-entry/` holds the page and a `main.tsx` that imports `vandra.studio.ts` and calls `bootStudio`, and `studio/` the files `vandra dev` serves.
37. **`bootStudio` adds `@vandracms/fields`'s inputs first** unless the config already has a plugin named `fields`, as the prebuilt Studio has them, so a project does not lose them by adding a `vandra.studio.ts`.
38. **The page head is written with the project's theme**, so its page background is right before the Studio's code loads. The theme is read by running `vandra.studio.ts` in Node through Vite, with stand-ins for `@vandracms/studio` and React, since only the plain config is wanted. When that fails, as for a plugin that touches `window` as it loads, the head keeps the default backgrounds and the Studio applies the theme as it starts. `theme.brand.name` also becomes the page title, "Acme Studio", and the name in the header.
39. **Live reload is a server-sent event stream under the Studio's own path** (`/studio/__vandra/events`), only in watch mode. The route test allows that one listener in `serve.ts`.
40. **View and tool keys must be lowercase words joined by hyphens**, since they go into addresses, and two plugins with the same key are refused when the config loads.
41. **Vite and `@vitejs/plugin-react` are dependencies**, not optional, so a project that adds a `vandra.studio.ts` needs nothing more installed.
42. **The back control counts a move as "from inside the document"** when it follows a click in the document region within a second. Moving to another document that way adds a step; going back removes one; moving any other way (the list, the palette, the rail) clears the trail. Views of one document keep it.
43. **The list asks once more for the drafts on the page** in the published perspective (`_id in [...]`), so a row can say "published, with unpublished changes" and not just "draft". A query row does not say whether a published version exists.
44. **Recently opened documents are kept per browser and per person** (`vandra.studio.recent`, eight), with their titles as last seen, and are listed first in the palette before anything is typed. The list is forgotten when the sign-in runs out or someone else signs in, so the next person at a shared computer does not see the titles.
45. **A singleton type and the media library have no documents pane.** A singleton opens its one document beside the types; an asset opens with only the rail's Media marked.
46. **Problems is a view, not a banner.** The old "N to fix before publishing" button is the Problems tab with its count; inline issues beside each field are unchanged.
47. **Form groups are sections on one page, not tabs**, so every field and every problem stays visible, and Problems can lead to a field without switching tabs. A project that wants tabs can draw them with a `Form` override, which gets the sections with their titles and problem counts.
48. **Short kinds default to half width**: number, boolean, date, datetime and enum fields that are not localised. A `studio.width` hint on the field wins. Under about 30 rem of form width every field takes the whole row.
49. **The four editing slots** (`Form`, `FieldWrapper`, `FieldLabel`, `BlockItem`) are drawn for the built-in inputs only. A custom input registered for a field type draws its own frame, as before. The cell around each field (`data-field`, its width) stays the Studio's, so problems still find their field under any `FieldWrapper`.
50. **A read-only form** (during a conflict) keeps text inputs focusable and read-only, and disables the controls that have no read-only state (select, checkbox, number).
51. **A required mark** is drawn by `FieldWrapper`; on a single control it is also the control's `required` attribute, and on a group of controls it is said as "(required)". Forms in dialogs set `noValidate`, since "required" means required to publish, not to save.
52. **Crop is stored only when something is cut**, and the focus point only when it was set or moved from the centre, so opening the dialog and pressing Apply on an untouched image writes nothing. The crop sides stop at 95 % together, and the focus point stays inside the crop.
53. **The framing previews** fill a box of each shape with the cropped image and centre it on the focus point as far as the crop allows (`frame` in `src/ui/pickers.tsx`). What a site does with `crop` and `hotspot` is up to it; this is only the usual reading.
54. **Discard and delete ask in a dialog**, not with `window.confirm`, and every other action runs at once. A toast reports each action that succeeded; failures stay as a banner with what to do next, since a toast never carries the only copy of information.
55. **The rich text toolbar's classes are `vs-rt-*`**, so a plugin tool screen (`.vs-tool`) no longer picks up toolbar button styles.
56. **A conflict replaces the document body** in every view, not only Edit, since nothing saves until it is settled. The view tabs stay.
57. **The conflict's choice is a pair of toggle buttons per row** ("Keep theirs", "Keep mine", `aria-pressed`, named with the field), not radio buttons, because the two choices sit in different table cells. Each row starts on "Keep mine", as before (decision 24).
58. **History groups writes by local day** ("Today", "Yesterday", then the date) and shows only the time on each row; the chosen version's header has the full date. A write that kept no content is listed but cannot be chosen.
59. **Restore asks in a dialog and says what it did in a toast**, like discard and delete (decision 54). After a restore the Studio goes back to Edit, which reads the document again.
60. **"Compared with" offers an empty document** as well as every other version with content, so the first version can be read as "everything that was set". By default the comparison is with the version just before the chosen one.
61. **`DataTable` in `@vandracms/ui` takes `rowProps`** (attributes for each `<tr>`) and passes other attributes to the `<table>`, which the comparison uses for its `data-path` and `data-testid` hooks.
62. **axe-core runs from the e2e scripts** (`e2e/axe.mjs`, pinned 4.14.0, a dev dependency, MPL-2.0 and unmodified, not in the bundle), not through `@axe-core/playwright`, which would bring a second Playwright API. Best-practice rules are left out; every WCAG A and AA violation fails.
63. **The skip link is a button**, because the hash is the Studio's route: a `#main` link would navigate.
64. **Focus that would be lost goes to the region's heading**, which gets `tabindex="-1"` when it first needs it. A screen can mark a better target with `data-focus-target` (the conflict screen does).
65. **In a rich text list, Tab indents** (the editor's own behaviour, kept), and Escape then Tab leaves. Everywhere else in rich text, Tab leaves.
66. **The preview pane loads its page once and then sends it messages** (spec section 09, `@vandracms/preview`'s protocol). After a save, a page that said `ready` is told which document changed; a page that did not, or one at a new address, or one whose token has under five minutes left, is loaded again. Messages are taken only from the pane's frame and from tabs opened with "Open in a new tab", which therefore keeps its opener. A click on the page's text opens the field: in this document, by scrolling to the nearest field cell whose `data-path` leads to it and marking it for a moment, or in another document through the route `#/doc/<id>/edit/<path>`.
67. **The pane's address line, Back and Reload load the frame afresh** at an address, rather than walking history. A frame shares the browser's history with the Studio, whose routes are in the hash, so `history.back()` in the page could undo a Studio route instead. The address shown is where the page last said it was (`ready` or `location`), relative to the preview site and without the token; Back goes to the address before it. A typed address on the preview's own site gets the token, so the next page shows the draft too; a token is never put on an address on another site. Only `http` and `https` addresses load. A page without `@vandracms/preview` never says where it is, so the line shows the document's page and Back stays off.
68. **A click on rich text in the preview puts the caret in the clicked span.** The form finds the deepest field the path reaches, as before. An input that can go further marks itself with `data-focus-path`; it is sent the rest of the path in a cancelable `vandra:focus-path` event and cancels it when it took the focus. The rich text input selects the start of the span (or of its block, if the span is gone) and scrolls the block into view. A path into a custom block, or to a block that is gone, falls back to focusing the field.

69. **Message keys are dotted names by screen** (`document.publish`, `history.restore`), not the English text, so fixing a typo in English does not orphan every translation. A plugin's keys start with its name.
70. **Messages use `{name}` placeholders and plural objects**, not ICU MessageFormat. Plural categories cover what the Studio says, the format needs no parser in the bundle, and a catalogue is plain JSON a translator can read. Gender and select forms are not supported; no message needs them.
71. **Schema names go into messages as `{type}` and `{typeLower}`** (likewise `{kind}`, `{view}`), since a translation may need the name at the start of a sentence or inside one. The placeholder check accepts `{x}` wherever the English gives `{xLower}`.
72. **A view's or tool's title is translated when it is a catalogue key**, and shown as written when it is not, so plugins written before catalogues keep working.
73. **Custom inputs, views and tools get `strings` as a prop.** A plugin need not depend on `@vandracms/ui` to translate; `@vandracms/fields` does not, and falls back to its English when it is rendered without a Studio.
74. **History names a plugin's operation by `history.op.<operation>`** when a catalogue has that key, and by the operation's name otherwise.
75. **The source guard** (`test/strings.test.ts`) fails on JSX text or a literal `aria-label`, `title`, `placeholder`, `label` or `alt` in the Studio's UI files, and on an English key that nothing uses. The build, the static server, the boot screen and the icons are left out: they speak to developers or say nothing.
76. **Conditions are read in `FieldSet`**, the one place every record of fields is drawn (documents, objects, list items, union members and blocks), so the values beside a field are always the record being drawn.
77. **`requiredWhen` shows as required by passing the field on with `required: true`** while the condition holds, so the `FieldWrapper` slot and every input mark it without a new prop.
78. **Roles come from `system.permissions`**, which the Studio asks at start and again when someone else signs in (decision 83), so a `$role` condition sees the same roles the account menu names. It is a core operation, so the Studio does not start without its answer.
79. **The session asks for warnings on load when any type in the schema has `.warn()`**, with the same empty dry-run patch it uses for an incomplete document, because a complete document is never checked on load otherwise.
80. **Warnings are drawn under the `FieldWrapper` slot, not inside it**, so the slot's props stay as they were and a custom wrapper still shows them.
81. **Collapsed sections are kept in `localStorage` under `vandra.studio.collapsed`**, keyed `type:<type>:<group>` and `types:<group>`. A type group with the open type in it is shown open.
82. **A collapsible section is a heading with a disclosure button and a body with `hidden`**, not `details`, so the section keeps its heading and the inputs stay in the page for "follow a problem" to find.
83. **What the person may do comes from `system.permissions`**, asked once with the schema and again when someone else signs in, and per document when the editor opens it or its draft and published copies change. Publish, Unpublish, Discard, Delete, Translate and Restore need both the permission and that document's answer. While a document's answer is on its way the permissions alone decide, so nothing flickers in for a person who may not.
84. **A plugin tool names the permission it needs** (`permission` on the tool in `defineStudioPlugin`). Without it the tool is not collected at all, so its rail button, palette command and address all go; `@vandracms/auth-token`'s tool needs `authToken.manage`. A tool's screen still meets each operation's own check.
85. **Sign out is a POST to every logout route `system.info` lists**, then a reload. The Studio cannot tell which login the session came from, and the logins share one session cookie. A login plugin names its route as `auth.login.logout`; without one, the account menu has no Sign out.
86. **The account menu holds the scheme and density switches**, which moved off the rail. The palette still has both as commands.
87. **The document header is one pinned line.** The type and save state go under 44 rem of document region, Preview keeps only its icon under 34 rem (container queries, so the preview pane's width counts). The views row is pinned under it.
88. **Under 1200 px the preview replaces the documents pane** rather than squeezing the form. Above it both show.
89. **Publish with problems goes to the first problem** and says how many there are, by the document's title, in a toast. A new document is saved first, which is when its problems are known. A refusal from the server about this document says the same and offers "Show the problem"; only other documents' problems are listed in the banner, and the banner hides while the Problems view shows them.
90. **Unpublish asks first**, like discard and delete, since it takes the document off the live site. In the palette, discard, unpublish and delete come after every other command of the document.
91. **A draft equal to the published copy is discarded by the session** right after the save that made it so, with `ifRev`, so a change by someone else in between keeps the draft. Equal means the same fields, in any key order, with an empty string or `null` counted as no value.
92. **Scrolling regions are positioned** (`position: relative`), so a visually hidden label inside the form cannot reach past the shell and make the page itself scroll on a phone.
93. **Inputs use a `field` token**, grey 1 in light (lighter than the page) and grey 2 in dark (as before), rather than `surface-sunken`. A token of its own lets a theme set it apart from wells such as the preview's background, and the contrast test checks text, edges and focus on it like any surface.
94. **Help text goes under the control** in `Field`, for every field, so a label never drifts from its input. A group (object, list) keeps its help under the legend, since its content can be long.
95. **A boolean field is a checkbox before its label** (`Field layout="inline"`), not a switch: the value is saved with the document like every other field, while a switch reads as a setting that applies at once.
96. **Short fields pair two to a row, in order** (`pairHalves`). One left with no short neighbour takes the whole row. The form does not reorder fields to fill gaps, since focus order must follow the schema's order. In a pair, a checkbox sits under a blank label line so its box is level with the neighbour's control.
97. **The date control is a text input with a calendar**, not segmented spin buttons: typing "Dec 16" or pasting "2026-12-16" works the way people expect, and the field reads aloud as one value. Input is read in the locale's order of day, month and year, with month names in the locale, or as ISO in any locale; it is written back in the locale's medium form when the input is left. Something that is not a date stays as typed, is marked invalid and says so, and is not saved; the stored value only changes when the text is a date. Clearing it removes the value rather than storing an empty string. A date-time keeps the stored UTC value and shows local time, as before; a date without a time gets midnight.
98. **The calendar is a table of buttons with one Tab stop** and arrow keys, not an ARIA grid, which axe and screen readers handle unevenly. The chosen day is `aria-pressed`, today is `aria-current="date"`, and each day's name is its full date.
99. **The row of section links shows from three titled sections**. Below that, each section heading shows its problem count.
100. **The header's time is relative**, "Saved" followed by "5 min ago", re-read every 30 seconds, with the absolute time as the `<time>` element's tooltip. `DocumentHeaderState.saved` tells a header override when the document is saved and not new. The save state's own words stay "Saved" alone, so a screen reader hears no ticking clock.
101. **One shape for counts** (`Count` in `@vandracms/ui`): a small pill, neutral or red. Problem counts are red everywhere; other counts, such as Used by, are neutral. `DocumentViewItem` has `countTone` and `countLabel` for it.
102. **A region focused by script draws no ring**: a heading, section, `main`, `nav` or `[data-focus-target]` with `tabindex="-1"`. Keyboard users land there to read on; a ring around a whole conflict table read as a selection.
103. **The loading skeleton mirrors the editor**: header, tabs and fields with a half-width pair and a rich text block. A singleton shows it too while the Studio looks up whether its document exists.
104. **An empty document region centres its message** a little above the middle, with a full-size button and a plus icon.
105. **Drafts on the rail is an inbox**, since a pencil reads as "edit". Its count sits on the glyph's empty corner with a ring of the rail's colour around it.
106. **Used by rows carry the state dot** like every other list of documents, in place of the word "draft".
107. **No "single" beside a singleton type** in the type list: it is the schema's word, and the type opens straight into its document anyway.
108. **Blocks are dragged by a grip, with pointer events rather than HTML drag and drop**, which gives no control over the picture under the pointer and does not work by touch. The drop place is worked out from the middles of the other items, so items of any height work, and the form scrolls when the pointer nears its edge. The grip is hidden from assistive tech and has no Tab stop: Alt + arrows and the item's menu do the same from the keyboard and with one pointer (WCAG 2.5.7). A drop is one `move` step, made by `moveToStep`.
109. **The item's actions are one menu** (Move up, Move down, Add above, Add below, Duplicate, Remove) instead of four icon buttons, so a head is the grip, the toggle and one button, and moving by menu is there for a single pointer. Move up and Move down show their Alt shortcut.
110. **One "Add block" menu with a search field** for every list of several kinds, however few. It is a popover with a combobox over a listbox, like the command palette: typing filters by the kind's title and description, Up and Down mark, Enter adds. A list of one kind (objects, references, assets) keeps its single "Add item" button, which adds at once.
111. **Insert points sit in the gap above each item** and show on hover; on a touch screen they stay hidden, since there is no hover. They have no Tab stop: from the keyboard, Add above and Add below in the item's menu open the same "Add block" menu at that place. `BlockItem` gets `drag` (the grip, whether it is dragged, where the drop line shows) and `insert` (the insert point) already drawn, and `BlockItemActions` has `addAbove` and `addBelow`.
112. **A list of strings is a token input**, since a stack of inputs labelled "Item 1" reads as a form inside a form. Enter adds; a comma does not, since a string may hold one. A paste of several lines adds a token per line. Text still typed when the field is left is added, so nothing typed is lost. Backspace in the empty field removes the last token, and every removal is said in a polite live region. A token with a problem has a red edge, and its problem is listed under the field with the token's text. Multi-line strings, numbers and choices keep one input per item.
113. **The crop is dragged by eight handles** on the crop's edges and corners, drawn mostly inside the crop so the image's edge never cuts them, 24 px to grab. Clicking or dragging anywhere else on the image still places the focus point, which is kept inside the crop. The number fields stay, for the keyboard and exact values; the handles are hidden from assistive tech.
114. **The asset picker is a grid of pictures**, with larger thumbnails, the file name and its size. Up and Down in the search field move through it in reading order, as through the list of documents. A file dropped anywhere in the dialog is uploaded and chosen, like the upload button there.
115. **The asset field has one button style** and a fixed order: thumbnail and name, then Crop (images only), Replace (a menu: choose from the library, upload), and More (open the asset, remove). Remove moved into More because it is the rarest and the one that loses work. Empty, the field has Choose and Upload side by side, and takes a dropped file either way.
116. **A side pane hides with a button in its own header**, not only from its edge, and leaves a strip as wide as a button with the pane's name written down it. The strip is a button that shows the pane again and says so (`aria-expanded`). Focus moves from Hide to the strip and back, so the keyboard never ends up on nothing. The edge keeps Enter for both. The button lives in `@vandracms/ui`'s `Pane`, which adds it whenever a `PaneGroup` holds it, so a plugin's own list in a pane slot gets it too.
117. **Search waits 250 ms after the last keystroke**, and clearing the search answers at once. Search, filter, sort and "Published only" are kept per type in `sessionStorage`: they survive moving between types and a reload, but not a new tab, and a value that no longer fits the type (a removed field) is dropped when read.
118. **The language of a new document is chosen at the plus button**, a menu of the schema's languages by name in the Studio's language (`Intl.DisplayNames`). The filter popover no longer has "Language of new documents". The empty state's button and the palette's "New …" start in the default language.
119. **Language versions are grouped in the list by `_translationKey`**, within what is loaded, so a document's versions that fall on different pages join when Show more loads them. The footer counts documents when everything is loaded, and language versions otherwise, since the server counts versions. The `DocumentListItem` slot gets `translations` (every version listed) and `thumbnail`.
120. **A row's picture comes from the asset documents' tiny previews**, read in one query per page; no file is loaded for a list. The field shown is the first top-level, not localised asset field that takes images (no `accept`, or `image/…`). A type count is a count query per type, made only for up to 50 types, and refreshed with the lists.
121. **A singleton keeps the documents pane** with its one row chosen, and **a file keeps Media around it**: the types pane becomes "All files" and the documents pane lists files with their pictures, no state marks, no plus button and no "Published only". Both keep the same pane ids, so their sizes and hidden state are the ones the editor set.
122. **A file says where it is used, not whether it is published.** The header's state is the Used by count; Publish becomes "Apply changes" and shows only when a file in use has changed details; Unpublish is gone, and Discard only shows for a file that is in use. `DocumentHeaderState.status` has a `file` value for this.
123. **Tool screens are centred at 60 rem**, as the document is at its own width, rather than filling. A full-width table reads worse than a centred one on a wide screen, and the main button stays near the content.
124. **Duplicate creates the copy with `documents.create`**, from the draft as it is, leaving out system fields and every field with `unique()`, in the same language; it needs `documents.create`. The copy is a new document, with a translation key of its own.
125. **Publish is Cmd/Ctrl + Alt + P**, matched on `event.code` because Alt changes the character on a Mac. It is the shortcut Sanity uses, and Cmd + Shift + P is the browser's private window in some. It runs the publish action only when it is enabled, and does nothing on a store without drafts. `DocumentAction.shortcut` carries the text shown in the button's tooltip, the More menu and the palette.
126. **"Not used" asks `documents.usedBy` for each file shown**, six at a time, rather than reading the asset's `_status`. An unpublished asset is one no published document uses, but a published one can lose its last use later, and a draft's use still counts. Two hundred files is two hundred small reads; a `where` on references would be cheaper and can replace it once the query language has one.
127. **Media delete is `documents.delete` once per file, without `force`.** A file that a document uses is refused by the server and kept, and the toast counts those apart from the deleted ones. The file stays in the asset store, as after any delete; it is no longer served.
128. **Selection is kept to what is on screen.** A search, filter or sort that hides a chosen row drops it from the selection, so an action never reaches a row the person cannot see.
129. **The unpublished changes screen publishes the chosen drafts in one `documents.publish` call**, like publishing all of them, so documents that must go live together still do. Only drafts without problems can be chosen, and the boxes appear only when two or more are ready. The Publish button needs `documents.publish` and is gone when nothing is ready.
130. **Media thumbnails load the file, not the small preview**, at their larger size, with `loading="lazy"`. The blurred preview stays while the file loads.
131. **`watch` passes `{ ids }`**, the documents that changed, or `{}` when any may have (after the feed was down). Lists read again on every change, since a list cannot tell from an id whether a document belongs in it; an open document reads again only for its own id or for `{}`.
132. **The HTTP adapter reads the change feed with `fetch`, not the browser's event source**, so it sends the adapter's token, headers and credentials, which an event source cannot. One stream per adapter is shared by every watcher and closed when the last one goes. The route test still forbids the browser's own event source in the Studio's code.
133. **A dropped feed is opened again** after the server's `retry` (2 s), doubling up to 30 s, and at once when the window gets focus or the network comes back. Opened again, it reports one `{}`, so whatever was missed is read. A refusal (401, 403) waits for focus rather than a timer; a server without the feed (404, 405, 501) is not asked again, and focus reads again as before.
134. **Watching starts again when someone else signs in**, so the feed runs as the person signed in now and never goes on sending ids that the last person could read. A sign-in that ran out and comes back as the same person keeps the stream.
135. **"Also editing" is learned from `_updatedBy` and `_updatedAt`**, with no new operation and no new server state: whoever wrote the document last, other than the Studio's own actor, counts as editing for two minutes after that write (`PRESENCE_MS`). The session reads the document for every change to it, also while something is unsaved, so the person shows even when their change has to wait. A time ahead of this machine's clock counts as now. The other half of presence, who has a document open, needs the server to keep that and is left for later.
136. **Presence sits between the title and the actions**: up to three 20 px faces, overlapping with a ring in the page colour, then "Ben is also editing" in the muted text size of the status line. No colour: the faces are the neutral avatar, so it reads as information, not as an alarm. The tooltip names each person and when they last changed it. Under 44rem the words are hidden visually and still read out.
137. **The presence region is always there**, an empty `role="status"` taken out of the row when empty, so a screen reader announces it when someone starts editing. `DocumentHeaderState.editors` carries the names already resolved, for a `DocumentHeader` override.
138. **Plugins add document actions and header badges** (`actions` and `badges` in `defineStudioPlugin`), the first being scheduled publishing. An action is an entry in the More menu and the palette, after the Studio's own and before what removes, labelled by its title (a plugin message key or words). Its component draws its own dialog, so a plugin decides its own buttons; it gets `close()` and `done(message?)`, and `done` reads the document again and shows the message as a toast.
139. **An action goes through the permissions filter like the Studio's own**: one naming a permission the person does not hold is left out, and one naming a document operation's permission (`documents.publish`) also follows `system.permissions` for that document. What was typed is saved before its dialog opens, so it works on the saved document.
140. **A badge sits beside the state in the header** and is drawn in an error boundary like every plugin part. It gets `version`, which changes whenever the Studio wrote something, so a badge that loads its own data, such as a schedule, loads it again.
141. **Rich text has a full screen mode**, a toggle at the end of its toolbar. It is the same editor drawn over the whole window, so nothing is remounted and the caret stays where it was; it is a modal dialog named by the field, and everything else on the page is `inert` until it closes. The text sits in a column of about 46 rem. Escape closes it from inside the editor (otherwise Escape then Tab still leaves the editor), and the field scrolls back into view.
142. **Undo and redo are buttons on the toolbar**, beside full screen, with the editor's own shortcuts in their tooltips (⌘Z and ⇧⌘Z on a Mac, Ctrl+Z and Ctrl+Y elsewhere). They are always enabled: the editor does not say whether it has anything to undo, and pressing one with nothing to undo does nothing.
143. **An annotation's `href` is labelled "Address"** unless the schema gives it a `studio.title`. A link that has a reference field beside `href` gets a "Link to" choice, Address or Document, and shows only the chosen field; switching drops the other value, so a link never holds both. Core's default link (`href` alone) is unchanged, so linking to documents is something a schema opts into.
144. **A localised field shows one language at a time.** A row of language codes sits at the end of the label line, one toggle button each; a hollow ring marks a language still empty and a red dot one with problems, and each button's name says so after the code (WCAG 2.5.3). The input carries the language as `lang`. A problem or a click on the preview in another language switches to it and goes on into the input.
145. **The language is one choice for the whole form**, held by the document editor, so a translator switching to German sees every localised field in German. It starts on the default locale each time a document opens, and the palette has "Show fields in …" for each other language. Outside a document (such as a dialog) each field keeps its own choice.
146. **The document's JSON is a palette command**, "Inspect JSON", not a column or a menu entry. It opens a dialog with the document as stored, tabs for Draft and Published when they differ, and Copy. The text is a focusable region, so it scrolls by keyboard.
147. **Plugin commands are listed after the Studio's own** of the same kind: global ones under "Commands" after "Go to", document ones under "This document" before the commands that take the document down or away, so Enter on a fresh palette never runs a plugin's command either. Their palette ids carry the plugin's name, so two plugins may use the same key.
148. **The Studio page refuses to be shown in another site's frame.** `createStudioServer` sends `Content-Security-Policy: frame-ancestors 'self'`, `X-Frame-Options: SAMEORIGIN`, `X-Content-Type-Options: nosniff` and `Referrer-Policy: same-origin` with the page. It matters most on a local server, which has no login: without it any site a developer visits could frame the Studio as the local user. A Studio built with `vandra build` and served elsewhere must be given the same headers by its host, which the command prints. There is no fuller content security policy yet, because the page carries inline scripts and plugins bring their own code.
149. **The preview pane believes a page's address only when it is a web address on the origin the message came from.** The framed page reports where it is, for the address line, Back and Reload, and a page can report anything. `ownAddress` drops what is not `http(s)` or names another origin, so the address line never shows one site while the frame holds another.
150. **A system actor's write is not presence.** A write by `system` or an actor whose id starts with `system:` (a webhook handler, a migration, a plugin's own actor) changes the document as before, but nobody shows as "also editing" for it. Code that writes on its own, such as a Stripe webhook, should use a `system:<name>` id for this.
151. **A singleton with no title-like field is titled by its type** ("Site style"), not "Untitled". A singleton's title comes from `studio.title` or a field named title, name, label, heading or filename; it skips the guess at the first string field, which for a settings document is usually not a name.
152. **The document list keeps its search at the top and its count at the bottom** while the rows scroll between them, and a short list or a "Nothing matches" note sits under the search, not at the foot of the pane. The rows scroll clear of both when reached by keyboard, so a focused row is never hidden under them.
153. **A row with no picture shows a dashed empty frame**, not a filled square, which read as a hole in the dark scheme.
154. **The form's section links are muted**, so they read as a way through the form rather than as headings, and the conflict screen's two choices are both drawn as buttons, the kept one with a check.
155. **The rich text toolbar draws no rules between its groups when the field is narrow enough to wrap it**, since a rule could end up alone at the end of a line. Space keeps the groups apart.
156. **The hidden types pane's strip and its buttons say "content"**, as the pane's header does.
157. **An action on a document waits for what an input still holds.** The rich text editor reports typing up to a second late, so Publish, Save, a plugin's action and the rest go through `session.saveAll()`, which waits for it (three seconds at most) and stops the action if it does not come. What is typed while the action runs is saved before the document is read again. A draft typed back to the published copy is dropped with `ifPublishedRev`, so it stays when someone unpublished the document meanwhile.
158. **Reading an open document again never replaces what is being typed.** Inputs start again (a new `epoch`) only when the whole document is replaced on purpose: the first load, "keep theirs", or dropping changes. After someone else's save or the person's own publish the new content goes into the inputs that are there, so the caret, an open dialog and full screen stay. When something is typed before the answer arrives, the answer is not shown and the next save merges it.
159. **What an input expects is what the person saw.** When a save brings someone else's change back while more is already typed, the next save still names the revision that typing was based on, so the server compares it with their change. Rich text takes their change in place, and a step for a part it has not shown yet keeps the old expectation: a clash is a conflict, never a silent overwrite.
160. **JSON is a change from the first keystroke.** It counts as unsaved while typed, is written when the field is left (also by leaving the document or publishing with the shortcut), and passing through it writes nothing.
161. **A document left with unsaved changes keeps them** (`KeptDocuments`). When the last save fails, or on a store without drafts was never asked for, a notice above the page names the document with "Open it" and "Discard changes". It is tried again when the connection comes back and every 15 seconds, only as the person who typed it, and closing the tab asks first. The changes live in the page's memory, not in browser storage, so content is not left behind on a shared computer.
162. **Undo in rich text starts over when someone else changes a block it reaches into.** The editor's undo steps are positions in the text as it was, so undoing across their change would cut into their words. The content, the caret and an open dialog stay; a change to any other block leaves undo as it was.

## Known rough edges

- A dev rebuild reloads the whole page; there is no hot module replacement. The Studio saves as it goes, so only the scroll position and an open dialog are lost.

- The rich text editor reports changes in batches, up to about a second after a keystroke. The page says "Unsaved" from the keystroke on, and closing the tab then asks first.
- When the answer to the first save of a new document is lost on the way, trying again creates it a second time.
- A document someone else deletes stays on screen until the next save or read, since the change feed does not announce deletions.
- Typing within about a tenth of a second after clicking into another paragraph can put the rest of the text where the caret was before. The editor library takes up a new caret with that delay.
- Issues shown inside a custom block's dialog are the saved ones, so they stay until the dialog is saved.
- `@vandracms/server` logs the `unsupported` (501) answer of the one `documents.preview` probe on a server without preview settings as an error.
- The bundle is about 810 kB minified, in one chunk.
