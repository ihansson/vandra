# Rich text as Markdown

Spec section 07, "Rich text for agents". Rich text is stored as Portable Text. Any operation that reads or writes it can use Markdown instead, and a Markdown write keeps the `_key` of every block it did not change.

```ts
const { document } = await core.call(
  'documents.get',
  { id, perspective: 'draft', richText: 'markdown' },
  { actor },
)
// document.body is a Markdown string

await core.call(
  'documents.patch',
  {
    id,
    ifRev: document._rev,
    patch: [{ set: { path: ['body'], value: document.body.replace('Write to us.', 'Call us.') } }],
    richText: 'markdown',
  },
  { actor },
)
// One block changes. Every other block, span and annotation keeps its key.
```

| Piece                       | Entry points                                                      | Source                                                      |
| --------------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------- |
| On the operations           | `richText: 'markdown'`                                            | `../operations/documents/markdown.ts`, `../engine/shape.ts` |
| Documents and patches       | `documentToMarkdown`, `fieldsFromMarkdown`, `expandMarkdownSteps` | `convert.ts`                                                |
| One value                   | `toMarkdown`, `fromMarkdown`, `reconcileMarkdown`                 | `markdown.ts`                                               |
| The libraries' schema       | `toPortableTextSchema`                                            | `schema.ts`                                                 |
| A keyed list as block steps | `diffBlocks`                                                      | `diff.ts`                                                   |

`diffBlocks` is exported from `@vandra/core`. Everything else here is exported from `@vandra/core/markdown`.

## What a patch can say

With `richText: 'markdown'`, in `documents.patch`, `documents.patchMany` and `documents.validate`:

| Step                                                    | What happens                                                                                                                            |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `set` on a rich text field, value a Markdown string     | Becomes the fewest block steps: `remove` with `expect`, `move`, `insert`, and `set` with `expect` for each changed block. Needs `ifRev` |
| `set` on one block (`[..., field, { _key }]`), a string | Replaces that block and keeps its `_key`. If the Markdown holds several blocks, the rest are inserted after it                          |
| `insert` into a rich text field, a string               | Inserts each block of the Markdown in order at the anchor                                                                               |
| Any other `set` or `insert`                             | Markdown strings inside the value are parsed wherever the schema expects rich text, at any depth                                        |

A localised rich text field is addressed per locale, as `['body', 'en']`.

## How Markdown is written

- Styles, lists and the decorators `strong`, `em`, `code`, `strike-through` and `underline` use the converter's syntax. Underline is `<u>…</u>`.
- A custom block is a `json:object` fence holding the block as stored, `_key` included. A new block is the same fence without a `_key`.
- An annotation named `link` with a string `href` is an ordinary link.
- Every other annotation is a link whose target names it and whose title holds its fields as JSON: `[the guide](annotation:internalLink '{"target":{"_ref":"guide"}}')`.

## References and assets inside rich text

A reference or asset field in a custom block or an annotation is a real reference (spec sections 03 and 09). That was already true of content written as Portable Text: `collectReferences` finds them, validation checks their targets, the publish and delete checks count them, and queries resolve them. Content written as Markdown is parsed to Portable Text before any of that runs, so it is covered the same way. `test/rich-text/references.test.ts` checks tracking, validation and query resolution for references and assets in custom blocks, in annotations, in lists inside blocks and in rich text nested inside a block.

In a query with `richText: 'markdown'`, references and assets inside the Markdown are left as stored, so the text can be written back unchanged.

## Choices made where the spec was silent

These are open to change.

1. **The converter is behind `@vandra/core/markdown`, and core loads it on first use.** `@vandra/core` itself does not import it, so the Studio and frontends that import core for the schema builder do not bundle a Markdown parser. `@portabletext/markdown` and `@portabletext/schema` are pinned to exact versions and are core's only dependencies. Only `markdown.ts` and `schema.ts` import them.
2. **Seven operations take the option**: `documents.get`, `documents.query`, `documents.create`, `documents.createTranslation`, `documents.patch`, `documents.patchMany` and `documents.validate`. `documents.history` and `documents.restore` do not yet.
3. **The option covers both directions of a call.** A write with `richText: 'markdown'` also returns its document with rich text as Markdown.
4. **With the option, Portable Text is still accepted.** A string where rich text is expected is parsed as Markdown, and an array is taken as it is. Without the option a string is a type error, as before.
5. **In a query, Markdown replaces the selection inside the field.** The field comes back as one string, as stored. The typed builder does not set the option, so its row types always describe Portable Text.
6. **Annotations other than a plain link use the `annotation:` form** described above. A `link` that carries more than `href` and `title` is written that way too, so nothing is lost. A link title is kept only when the annotation declares a `title` field.
7. **A block the edit did not touch is written back exactly as stored.** The edited Markdown is compared with what the stored value itself looks like after a trip through Markdown. This is what keeps the workaround for the converter's bold-whitespace bug (below) from rewriting blocks nobody edited.
8. **A Markdown write that is not faithful is refused whole**, as a `validation` error with `details.rule: 'markdown'` and a list of `problems`. There are three kinds. `markdown`: the Markdown holds something the field does not allow, such as a heading level, a block type or an annotation it does not declare, or a table. `stored`: a block the edit changes holds something Markdown cannot show, such as a custom decorator. `identity`: no key could be kept.
9. **A write whose keys cannot be reconciled is refused**, following the prototype. The converter then makes fresh keys for every block, which would become a `remove` and an `insert` of every block. Every block would then be replaced whether or not the writer touched it. `remove` now carries `expect`, so this would no longer undo a concurrent edit unseen, and the refusal stays as a second guard. The error says to patch single blocks instead, which always works. A known case is a list item with a heading style.
10. **Stored content Markdown cannot express only blocks an edit to its own block.** Other blocks of the same field can still be edited through Markdown.
11. **Markdown written against an older revision is merged against that revision.** When `ifRev` is not the current revision, the block steps are worked out against the copy at `ifRev`, taken from the store's history, so each `expect` says what the writer actually saw and the merge rules of spec 09 decide. Where the store has no history, or not that revision, the write is a `conflict` with `details.reason: 'markdown_base'`. Working the steps out against the current copy instead would put the writer's stale text over someone else's edit without anyone noticing.
12. **A whole field given as Markdown over stored blocks needs `ifRev`.** Without it the write is refused as a `validation` error with `details.reason: 'markdown_needs_ifRev'`. Which blocks the writer changed is worked out by comparing the Markdown with a stored copy, and without `ifRev` nothing says which copy the writer read: a paragraph someone else fixed since would look like the writer's change and be put back. A single-block `set`, an `insert`, and a `set` on a field with nothing stored do not need `ifRev`.
13. **`expect` on a Markdown `set` of a field that has blocks is not used.** The block steps carry their own, on `remove` as well as `set`. On a field with nothing stored it is kept, so `expect: null` works.
14. **Empty Markdown for a field removes every block.** Empty Markdown for one block is an error that points to `remove`.
15. **History records the block steps**, not the Markdown that produced them.
16. **New keys are the converter's**, twelve random hex characters. `fromMarkdown` and `reconcileMarkdown` take a `generateKey` option. The operations do not expose it.
17. **Rich text inside a custom block stays Portable Text on the way out**, inside its block's fence. On the way in, a Markdown string is accepted there too.
18. **Markdown the field has no place for is refused, not flattened.** Images, tables, code blocks and horizontal rules are reported as problems. The converter can map them onto block types with particular names when a schema declares those. That mapping is not set up or tested here.

## What Vandra owns around the converter

Carried over from the M0 prototype (`prototypes/portable-text/README.md`), checked against `@portabletext/markdown` 2.9.7.

- **Whitespace at the edge of a decorated span.** A bold `"Plans "` is serialised as `**Plans **`, which CommonMark does not read as bold. It came back as literal asterisks and made the converter give up on keys for the whole field. `normalizeMarkWhitespace` moves the whitespace out of the decorator before serialising. It applies to every decorator, including strike-through. This should be reported upstream.
- **Annotations.** The converter only knows links and drops every other annotation when serialising. The `annotation:` form above is ours.

## Not here yet

- `documents.history` with Markdown, and a Markdown form of `expect`.
- The MCP and HTTP surfaces. They only need to pass `richText` through.
- A real-article, real-agent test of how well identity survives (open question 7 in the spec).
