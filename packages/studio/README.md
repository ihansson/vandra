# @vandra/studio

The editing UI (spec section 08, and the M1 scope in section 12). A React 19 single-page app that draws its forms from the schema manifest and does everything through registered operations.

```tsx
import { createCoreAdapter, createHttpAdapter, Studio } from '@vandra/studio'

// Against a running server, which is how the prebuilt Studio runs:
<Studio adapter={createHttpAdapter({ url: 'https://cms.example.com' })} />

// In-process on a core instance, for tests and the development harness:
<Studio adapter={createCoreAdapter(core)} />
```

`vandra dev` serves the prebuilt Studio at `/studio/` once this package is installed in the project. It finds `@vandra/studio/serve`, which answers requests under that path with the static files from `dist/app`.

| Piece                            | Entry points                                                             | Source                                    |
| -------------------------------- | ------------------------------------------------------------------------ | ----------------------------------------- |
| The data layer                   | `StudioAdapter`, `createHttpAdapter`, `createCoreAdapter`, `StudioError` | `src/adapter.ts`, `src/http.ts`           |
| The operations used              | `STUDIO_OPERATIONS`, `createApi`                                         | `src/api.ts`                              |
| One document being edited        | `DocumentSession`                                                        | `src/session.ts`                          |
| Manifest helpers and patch steps |                                                                          | `src/model.ts`                            |
| Forms                            | `FieldInputProps`                                                        | `src/ui/fields.tsx`, `src/ui/pickers.tsx` |
| Rich text                        |                                                                          | `src/richtext/`                           |
| Screens                          | `Studio`, `mountStudio`                                                  | `src/ui/`                                 |
| The prebuilt Studio              | `@vandra/studio/serve`: `createStudioServer`                             | `src/bundle/`, `src/serve.ts`             |
| Studio config                    | `defineStudio`                                                           | `src/define.ts`                           |

## What it does

- **Document lists** per type: search, sort by any plain field, filter by enum and boolean fields, by language and by published only, 25 to a page with a count.
- **A generated form** with an input for every core field kind, field descriptions as help text, and the issues that block publishing shown beside the field they belong to.
- **List-based block editing** for arrays and unions: add, reorder, duplicate, remove and edit in place, at any depth.
- **Rich text** on `@portabletext/editor`, configured by the styles, lists, decorators, annotations and custom blocks the field allows. Annotations and custom blocks are edited with the same generated form.
- **References and assets** chosen from a searchable picker. An asset field keeps its own alternative text and extra fields per use.
- **A media library** with upload. Width, height and a small preview are computed in the browser.
- **Draft and publish controls**: every change is saved to the draft as it is made, with publish, unpublish, discard and delete, a count of unpublished drafts in the header, and a screen that publishes everything that is ready. Linked documents that must go live together can be published together.
- **Localisation as core has it**: one input per locale for a field localised per field, and a language per document, with "Translate to", for a type localised per document.
- **Singletons** open straight into their one document.

## How it is put together

**The Studio has no private API.** Everything is `adapter.call(operation, input)`. `STUDIO_OPERATIONS` lists every operation it uses, and a test checks each is a registered operation. Over HTTP the adapter is `@vandra/client`'s transport, so the Studio and a frontend talk to the server the same way.

**Every change is patch steps.** An input never sends a new whole value. It sends `set`, `unset`, `insert`, `move` and `remove` steps, each `set` and `unset` with the value it expects to replace and each `remove` with the item it expects to take out, so two people editing different fields or blocks merge and two editing the same field get a clear conflict (spec section 09).

**`DocumentSession` applies steps locally at once and sends them in order**, one request at a time, half a second after the last change. Consecutive writes to one path fold into one step. A save that fails keeps its steps and sends them again with the next change. A conflict stops saving until the other person's version is loaded.

**The editor library is used only in `src/richtext/`.** `schema.ts` maps a manifest field to the editor's schema, and `patches.ts` translates the editor's patches into Vandra steps. Both come from the M0 prototype in `prototypes/portable-text`. The versions are pinned exactly, as that prototype's findings recommend.

## Running it

```sh
pnpm --filter @vandra/studio dev        # the Studio on an in-memory demo project, http://localhost:5175
pnpm --filter @vandra/studio test       # unit tests: steps, the session on core and over HTTP, the static server
pnpm --filter @vandra/studio e2e        # 26 browser checks, with the dev server running
node packages/studio/e2e/bundle.e2e.mjs # the prebuilt Studio against @vandra/server, after pnpm build
pnpm --filter @vandra/studio notices    # regenerate THIRD-PARTY-NOTICES.md after changing dependencies
```

`http://localhost:5175/?drafts=off` runs the demo on a store without drafts. The browser checks are not part of `pnpm check`.

## Third-party code

`THIRD-PARTY-NOTICES.md` lists every package in the bundle with its licence text, and is copied into `dist/app`. `@vercel/stega` is MPL-2.0 and comes in through `@portabletext/html`. It must be used unmodified from npm: do not patch or vendor it.

## Not here yet

- **History, restore and the conflict screen** (M2). A conflict today offers to load the other version. It does not show the two side by side.
- **The preview pane and the "used by" panel** (M2).
- **Crop and hotspot** on asset fields. The stored shape allows them. There is no control for them.
- **Custom inputs, views, tools and `vandra.studio.ts`** (M4). `defineStudio` exists and `inputs` keyed by field type name are honoured by the `Studio` component, but nothing loads a project's Studio file, and `createStudioServer` ignores `studioConfig` with a warning.
- **Field groups** from the `studio.groups` hint.
- **Signed uploads** straight to the asset store. Uploads go through the server.
- **Deleting a document that is still referenced** is refused with core's message. There is no "delete anyway".

## Choices made where the spec was silent

These are open to change.

1. **The data layer is one method**, `call(operation, input)`, plus an optional `watch`. Uploads are the `assets.upload` operation with the file as `body`, which the HTTP transport sends as a streamed `PUT`.
2. **Lists and pickers ask for assets as stored** (`raw: true`). A list needs no asset URLs, and it then also works when no asset store is configured.
3. **A new document is created by its first save**, not by pressing New, so abandoning the form leaves nothing behind. Core fills in defaults at that moment.
4. **On a store without drafts nothing is written until Save** (or Create), because every write there is live and must pass complete validation.
5. **Without change notifications the Studio reads again when its window gets focus.** With `watch` (in-process only so far) it reads on every change, and an open document reloads only when the change is one it has not seen and nothing in it is unsaved.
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

## Known rough edges

- The rich text editor reports changes in batches, up to about a second after a keystroke. The page says "Unsaved" from the keystroke on, and closing the tab then asks first.
- A rich text field remounts when its document is reloaded from outside, which loses the caret.
- Issues shown inside a custom block's dialog are the saved ones, so they stay until the dialog is saved.
- The bundle is 792 kB minified, 230 kB gzipped, in one chunk.
