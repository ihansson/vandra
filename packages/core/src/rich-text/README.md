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
| Code, image, table, rule    | `markdownBlocks`, `markdownRichTable`, `markdownBlocksOf`         | `blocks.ts`, `markdown.ts`                                  |
| A keyed list as block steps | `diffBlocks`                                                      | `diff.ts`                                                   |

`diffBlocks`, `markdownBlocks` and `markdownRichTable` are exported from `@vandra/core`, because they need no library. Everything else here is exported from `@vandra/core/markdown`.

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
- An annotation named `link` with a string `href` is an ordinary link. `f.richText()` allows one by default (see decision 29).
- Every other annotation is a link whose target names it and whose title holds its fields as JSON: `[the guide](annotation:internalLink '{"target":{"_ref":"guide"}}')`.

## Code blocks, images, tables and horizontal rules

Markdown has its own syntax for these four, and Portable Text has no text block for them. A rich text field takes them when it declares the matching blocks. Core ships the definitions:

```ts
import { f, markdownBlocks } from '@vandra/core'

body: f.richText({ blocks: { ...markdownBlocks, callToAction: f.object({ label: f.string() }) } })
```

| Block            | Fields                                       | Markdown                                   |
| ---------------- | -------------------------------------------- | ------------------------------------------ |
| `code`           | `language`, `code`                           | A fenced code block                        |
| `image`          | `src`, `alt`, `title`                        | `![alt](src "title")` on a line of its own |
| `table`          | `rows` of `{ cells: string[] }`, `alignment` | A pipe table. The first row is the header  |
| `horizontalRule` | none                                         | `---`                                      |

The mapping finds a block by its name and shape, not by identity, so a schema can write its own under the same name with more fields or a description of its own. A field Markdown does not show, such as a `caption` on an image, is kept through an edit. A block with one of the names and another shape is an ordinary custom block, written as a `json:object` fence.

There are two table shapes:

- **Plain**, in `markdownBlocks`: each cell is a string. Text between backticks is code, and nothing else is formatted. Markdown with bold text, a link or an image in a cell is refused.
- **Rich**, from `markdownRichTable(cell?)`: the shape the Portable Text table tools use. `rows` holds `row` objects, each with `cells` of `cell` objects, each with a rich text `value`, and `headerRows` says how many rows are the header. Cells take bold, italic, code and plain links. Pass your own cell field to allow more.

An edit through Markdown keeps the `_key` of each of these blocks, and the keys of the table rows it did not change. A change inside a table is one `set` on the whole table with `expect`, so two people editing the same table at once is a conflict, not a merge.

## References and assets inside rich text

A reference or asset field in a custom block or an annotation is a real reference (spec sections 03 and 09). That was already true of content written as Portable Text: `collectReferences` finds them, validation checks their targets, the publish and delete checks count them, and queries resolve them. Content written as Markdown is parsed to Portable Text before any of that runs, so it is covered the same way. `test/rich-text/references.test.ts` checks tracking, validation and query resolution for references and assets in custom blocks, in annotations, in lists inside blocks and in rich text nested inside a block.

In a query with `richText: 'markdown'`, references and assets inside the Markdown are left as stored, so the text can be written back unchanged.

## Design decisions

These are the settled decisions that matter inside this package. What Vandra promises to the people who use it is in the [specification](../../../../spec/README.md), here [section 03](../../../../spec/03-data-model.md). Where the two differ, the specification is right and this list has a bug.

1. **The converter is behind `@vandra/core/markdown`, and core loads it on first use.** `@vandra/core` itself does not import it, so the Studio and frontends that import core for the schema builder do not bundle a Markdown parser. `@portabletext/markdown` and `@portabletext/schema` are pinned to exact versions and are core's only dependencies. Only `markdown.ts` and `schema.ts` import them.
2. **Seven operations take the option**: `documents.get`, `documents.query`, `documents.create`, `documents.createTranslation`, `documents.patch`, `documents.patchMany` and `documents.validate`. `documents.history` and `documents.restore` do not yet.
3. **The option covers both directions of a call.** A write with `richText: 'markdown'` also returns its document with rich text as Markdown.
4. **With the option, Portable Text is still accepted.** A string where rich text is expected is parsed as Markdown, and an array is taken as it is. Without the option a string is a type error, as before.
5. **In a query, Markdown replaces the selection inside the field.** The field comes back as one string, as stored. The typed builder does not set the option, so its row types always describe Portable Text.
6. **Annotations other than a plain link use the `annotation:` form** described above. A `link` that carries more than `href` and `title` is written that way too, so nothing is lost. A link title is kept only when the annotation declares a `title` field.
7. **A block the edit did not touch is written back exactly as stored.** The edited Markdown is compared with what the stored value itself looks like after a trip through Markdown. This is what keeps the workaround for the converter's bold-whitespace bug (below) from rewriting blocks nobody edited.
8. **A Markdown write that is not faithful is refused whole**, as a `validation` error with `details.rule: 'markdown'` and a list of `problems`. There are three kinds. `markdown`: the Markdown holds something the field does not allow, such as a heading level, an annotation or a block type it does not declare, or a code block, image, table or rule in a field without that block. `stored`: a block the edit changes holds something Markdown cannot show, such as a custom decorator. `identity`: no key could be kept.
9. **A write whose keys cannot be reconciled is refused**, following the prototype. The converter then makes fresh keys for every block, which would become a `remove` and an `insert` of every block. Every block would then be replaced whether or not the writer touched it. `remove` now carries `expect`, so this would no longer undo a concurrent edit unseen, and the refusal stays as a second guard. The error says to patch single blocks instead, which always works. A known case is a list item with a heading style.
10. **Stored content Markdown cannot express only blocks an edit to its own block.** Other blocks of the same field can still be edited through Markdown.
11. **Markdown written against an older revision is merged against that revision.** When `ifRev` is not the current revision, the block steps are worked out against the copy at `ifRev`, taken from the store's history, so each `expect` says what the writer actually saw and the merge rules of spec 09 decide. Where the store has no history, or not that revision, the write is a `conflict` with `details.reason: 'markdown_base'`. Working the steps out against the current copy instead would put the writer's stale text over someone else's edit without anyone noticing.
12. **A whole field given as Markdown over stored blocks needs `ifRev`.** Without it the write is refused as a `validation` error with `details.reason: 'markdown_needs_ifRev'`. Which blocks the writer changed is worked out by comparing the Markdown with a stored copy, and without `ifRev` nothing says which copy the writer read: a paragraph someone else fixed since would look like the writer's change and be put back. A single-block `set`, an `insert`, and a `set` on a field with nothing stored do not need `ifRev`.
13. **`expect` on a Markdown `set` of a field that has blocks is not used.** The block steps carry their own, on `remove` as well as `set`. On a field with nothing stored it is kept, so `expect: null` works.
14. **Empty Markdown for a field removes every block.** Empty Markdown for one block is an error that points to `remove`.
15. **History records the block steps**, not the Markdown that produced them.
16. **New keys are the converter's**, twelve random hex characters. `fromMarkdown` and `reconcileMarkdown` take a `generateKey` option. The operations do not expose it.
17. **Rich text inside a custom block stays Portable Text on the way out**, inside its block's fence. On the way in, a Markdown string is accepted there too.
18. **Markdown the field has no place for is refused, not flattened.** A code block, an image, a table or a horizontal rule in a field that does not declare the matching block is reported as a problem. So is an image in the middle of a sentence, which the converter would otherwise move into a block of its own.
19. **Core ships the four block definitions and maps them** (`markdownBlocks`, above). They live in core, not in a starter or a fields package, so the mapping and the definitions it looks for cannot drift apart.
20. **The shapes are the ones the docs site already stored**: `code` with `language` and `code`, and `table` with rows of string cells and the first row as the header. The docs content reads and writes as Markdown without a migration. This was checked against every page in `docs/content`.
21. **The plain table is the default and the rich table is opt-in.** String cells are easy to edit in a plain form and are what the docs use. The cost is that an agent's table with a link or bold text in a cell is refused, with a message that says why. A site that wants formatted cells declares `table: markdownRichTable()`.
22. **The rule block is `horizontalRule`.** The converter's own name, `horizontal-rule`, is not a name a Vandra block can have.
23. **An image block holds an address, not an asset.** `![alt](src)` gives a URL and nothing says which asset it is. An image from the asset store stays a custom block with an asset field, written as a fence.
24. **Table alignment says `none` where Markdown says nothing**, because a Vandra list cannot hold `null`. The list is left out when no column is aligned. A table without an `alignment` field refuses aligned columns, and a rich table without `headerRows` refuses a header row.
25. **Two stored values have no Markdown form and go in a fence**: a table with no rows, and an image whose `src` has a space, a bracket or a backslash. Written the converter's way they would not read back, and the converter would then give up on every key in the field.
26. **A plain cell must read back as the same string.** Code that itself holds a backtick is refused, because the cell's string could not tell where the code ends.
27. **Rows of an edited plain table keep their keys by content**, then by position when the number of rows is unchanged. For the rich shape the converter matches rows and cells itself, and gives new keys where it cannot.
28. **The converter also maps blocks named `html` and `callout`** when a schema declares them with its field names. Vandra does not ship or test those.
29. **`f.richText()` allows a `link` annotation unless it names its own**. The default is `link` with a required string `href`, exported as `defaultAnnotations()`. Its `href` is checked by `linkHref()`: an address with a scheme must use `http`, `https`, `mailto` or `tel`, so content never carries `javascript:` or `data:` to the sites that render it. A schema that names its own annotations gets the same check with `f.string().validate(linkHref())`. Without it neither the Studio nor Markdown could make a link in a field declared as plain `f.richText()`, and an agent's Markdown with a link was refused. Naming any `annotations` replaces the default, so a schema that wants other fields on its links declares `link` itself, and `annotations: {}` allows none.

## What Vandra owns around the converter

Carried over from the M0 prototype editor, which is in the repository's history, and checked against `@portabletext/markdown` 2.9.7.

- **Whitespace at the edge of a decorated span.** A bold `"Plans "` is serialised as `**Plans **`, which CommonMark does not read as bold. It came back as literal asterisks and made the converter give up on keys for the whole field. `normalizeMarkWhitespace` moves the whitespace out of the decorator before serialising. It applies to every decorator, including strike-through. This should be reported upstream.
- **Annotations.** The converter only knows links and drops every other annotation when serialising. The `annotation:` form above is ours.

## Not here yet

- `documents.history` with Markdown, and a Markdown form of `expect`.
- The MCP and HTTP surfaces. They only need to pass `richText` through.
- A real-article, real-agent test of how well identity survives (open question 7 in the spec).
