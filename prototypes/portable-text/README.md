# Portable Text prototype (M0, workstream 4)

> The Markdown path from this prototype now lives in core (`packages/core/src/rich-text`) and the editor bridge in the Studio (`packages/studio/src/richtext`). This folder is kept for its findings, which both cite.

This answers open question 3 in the spec: are the Portable Text libraries suitable to depend on? It covers the licences read first hand and a prototype that puts the editor and the Markdown converter behind Vandra's own interfaces.

**Short answer: yes, with three things for Vandra to own.** The licences fit an MIT project. The editor and the converter both work against one shared schema that a Vandra `f.richText` field maps onto cleanly. The gaps found are listed under "What Vandra has to own".

Checked on 14 December 2026 against `@portabletext/editor` 8.3.0, `@portabletext/markdown` 2.9.7, `@portabletext/schema` 3.1.2 and `@portabletext/patches` 4.0.0.

## Licences

Read from the `LICENSE` files in the GitHub repositories and in the installed npm tarballs, not from registry metadata.

| What                                                                               | Licence                    | Notes                                                                                                                                                                                                                                                         |
| ---------------------------------------------------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The Portable Text specification (`portabletext/portabletext`)                      | MIT, © 2018 portabletext   | The spec is the README of that repository                                                                                                                                                                                                                     |
| `@portabletext/editor`                                                             | MIT, © 2016–2026 Sanity.io | The engine is a fork of Slate, vendored in February 2026. The npm `LICENSE` carries Slate's MIT notice (© 2016–2023 Ian Storm Taylor) as well. The repository's root `LICENSE` does not, but the published package does, and the package is what Vandra ships |
| `@portabletext/markdown`, `schema`, `patches`, `html`, `react`, `toolkit`, `types` | MIT, © Sanity.io           |                                                                                                                                                                                                                                                               |

Everything the editor and the converter pull in at runtime, from `pnpm licenses list --prod`:

| Licence      | Packages                                             | Effect on Vandra                                                                                                                                                            |
| ------------ | ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MIT          | 28 packages, including React, XState and markdown-it | None beyond keeping the notices                                                                                                                                             |
| Apache-2.0   | `@sanity/diff-match-patch`                           | Permissive. Keep its licence text in the Studio's third-party notices                                                                                                       |
| BSD-2-Clause | `entities`                                           | Permissive                                                                                                                                                                  |
| PSF-2.0      | `argparse` (via markdown-it)                         | Permissive                                                                                                                                                                  |
| MPL-2.0      | `@vercel/stega`, via `@portabletext/html`            | File-level copyleft. Using it unmodified from npm is fine in an MIT project. Only changes to its own files would have to be published. Vandra should not patch or vendor it |

Nothing is GPL or otherwise incompatible. The Studio bundle needs a third-party notices file that includes the Slate, Apache and MPL texts.

## What the prototype is

- `src/schema.ts` maps a Vandra `f.richText({ styles, lists, decorators, annotations, blocks })` field to a `@portabletext/schema` definition. The editor and the Markdown converter both read that one definition, so one mapping serves the Studio and agents.
- `src/patches.ts` translates the editor's patches into Vandra patch steps (spec 09): index paths become `{ _key }` paths, multi-item inserts become single-item inserts anchored by key, string diffs become a `set` of the span text, and every `set` and `unset` carries `expect`. It also has `diffBlocks`, which turns a whole-value change into the fewest `remove`, `move`, `insert` and `set` steps by `_key`.
- `src/markdown.ts` is the agent path from spec 07: `readMarkdown`, and `writeMarkdown`, which keeps the keys of unchanged blocks with the library's `applyMarkdownEdit` and returns a minimal patch plus the reasons to refuse the write.
- `app/` is a browser editor for the article body from spec 03 (headings, lists, bold, links and a `callToAction` custom block). The page keeps a stand-in for the Vandra store that only changes by applying the translated patch steps with core's `applyPatchSteps`, and shows whether it still equals the editor.

```sh
pnpm --filter @vandra/prototype-portable-text test   # 20 unit tests
pnpm --filter @vandra/prototype-portable-text dev    # the editor on http://localhost:5174
node prototypes/portable-text/e2e/editor.e2e.mjs     # 12 browser checks, with the dev server running
```

## What it showed

- **The patch bridge holds.** Across 12 scripted browser edits (typing, Enter, bold, link, style and list changes, inserting a custom block, merging blocks with Backspace, undo, deleting across blocks, pasting, and a Markdown write) the store built only from translated Vandra steps stayed equal to the editor every time. A 2,000-case randomised test checks `diffBlocks` the same way.
- **Key reconciliation does what spec 07 asks.** Reading an article as Markdown, changing one sentence and writing it back gives a one-step patch on that block. Every other key survives, including span and link keys inside the edited block. Adding a paragraph is one `insert`, deleting a list item is one `remove`, and moving a paragraph is one `move`.
- **Custom blocks round-trip** as `json:object` fenced blocks that keep their `_key`, which is the fenced directive spec 07 describes. Markdown the field does not allow, such as an `h4` or an undeclared block type, comes back as a named problem rather than silently changing the content.
- **The editor keeps `_key` on every block, span and mark definition**, which Vandra requires.

## What Vandra has to own

1. **A bug in the Markdown converter, worked around here.** A bold span with a leading or trailing space, such as `"Plans "`, which a double-click in the editor easily produces, is written as `**Plans **`. CommonMark does not read that as bold, so it comes back as literal asterisks in the text, and `applyMarkdownEdit` gives up keeping keys for the whole field. Before the workaround, an agent's one-word edit corrupted the text and rewrote every block. `normalizeMarkWhitespace` moves the space out of the bold before serialising. This should be reported upstream.
2. **Writes that cannot keep keys must be refused.** When a stored value cannot survive its own Markdown round trip, `applyMarkdownEdit` falls back to fresh keys everywhere. One case the editor allows is a list item with a heading style. A fallback write becomes `remove` and `insert` steps for every block, and `remove` carries no `expect` in spec 09, so it would silently undo a concurrent edit to any other block. `writeMarkdown` refuses such a write and tells the caller to patch single blocks instead. Two follow-ups for the spec: say this in section 07, and consider whether Vandra should reject heading styles on list items.
3. **Typing in one span is last-writer-wins.** The editor sends text changes as string diffs that could merge. Vandra has no text-merge step, so a text change becomes a `set` of the whole span with `expect`, and two people typing in the same span at once get a conflict. Different blocks and different spans merge fine. This matches spec 09 as written. A `diffMatchPatch`-style step could be added later without changing the stored format.

Smaller notes:

- The editor re-keys a span when a merge would give two spans the same `_key`, with a `set` on the span's `_key` path. Core's `applyPatch` rightly refuses to change a `_key` in place, so the bridge turns that into a `remove` and an `insert` of the renamed span in the same position.
- The editor's `mutation` event is batched, and its `value` is the editor's state at emit time, which can already include later keystrokes. Compare against the patches, not against `value`.
- `@portabletext/editor` needs React 19 (a peer dependency). Using it decides the Studio's UI framework, which is open question 4 in the spec.
- The prototype page, with React, the editor and the Markdown converter, is 898 kB minified and 273 kB gzipped. The converter belongs on the server, not in the Studio bundle.
- One caret glitch appeared only with synthetic input: a space typed in the same instant as a caret move landed at the old position. A person cannot type that fast, and it was not chased further.

## Stability and maintenance

- `@portabletext/editor` has had seven major versions since June 2024, four of them in 2026 (5.0 in February to 8.0 in August).
- In the last six months one maintainer wrote over 80% of all commits to the editor and every human commit to the converter. Nearly all the rest are bots. That person's work is careful (the converter has fuzz tests for key reconciliation), but it is a bus factor of one.
- This supports the spec's plan: depend on the open format first, and keep the libraries behind Vandra's own interfaces. In this prototype, apart from the editor UI in `app/`, only `src/schema.ts`, `src/patches.ts` and `src/markdown.ts` import the libraries. Pin exact versions in the Studio and core packages and upgrade deliberately.
