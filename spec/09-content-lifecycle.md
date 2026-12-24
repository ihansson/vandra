# 09. Content lifecycle

A document moves between a draft copy and a published copy, and every write is checked against what the writer last saw. The lifecycle is the same on every store that supports drafts. On a store without drafts, every write is live and this section reduces to revisions and validation.

## Draft and published

A document id can have up to two copies: a draft and a published version. That gives three states.

| State | Draft copy | Published copy | Visible to `published` queries |
| --- | --- | --- | --- |
| Draft | Yes | No | No |
| Published | No | Yes | Yes |
| Published with changes | Yes | Yes | Yes, the published copy |

Both copies share one `_id`, so references never need rewriting when a document is published. The `draft` perspective returns the draft where one exists and the published copy otherwise, which is exactly what a preview needs.

| Operation | Effect |
| --- | --- |
| `documents.create` | Creates a draft, applying field defaults (a patch applies them to each item it inserts). On stores without drafts, creates a published document after complete validation |
| `documents.patch` | Changes the draft. If there is none, starts one from the published copy and records that copy's revision as `_baseRev` |
| `documents.publish` | Takes one or more documents. Runs complete validation on all of them, then replaces each published copy with its draft and removes the drafts. Atomic where the store has transactions |
| `documents.unpublish` | Removes the published copy. If a draft exists it is kept untouched. If not, the published content becomes the draft, so nothing is lost |
| `documents.discardDraft` | Removes the draft and leaves the published copy as it was. With `ifPublishedRev` it is refused when that copy is gone or has changed, so a caller that only means to undo never removes a document someone unpublished |
| `documents.delete` | Removes both copies, subject to the reference checks below |

Two details matter:

- **Publishing several documents at once** is what allows documents that reference each other to go live together. Neither could be published first on its own.
- **Publishing over a changed base is a conflict.** If the published copy has changed since the draft was started (its revision no longer equals the draft's `_baseRev`), publish fails with a `conflict` error that shows both versions. The caller reviews and repeats with `force: true`. This happens in practice when a colleague's change arrives through `git pull`, or when two editors start drafts from the same published page.

### Where drafts live

| Store | Draft copies are kept | Notes |
| --- | --- | --- |
| `store-fs` | In `.vandra/drafts`, ignored by git | Local working copies. Publish writes into `content/`. Commit and push deploys. Can be moved into the repository to share drafts, or turned off |
| SQL stores | As rows with `perspective = 'draft'` | |

In the local mode the whole path is: edit (a draft is saved), publish (the file appears in `content/`), then commit and push (the site rebuilds). The Studio and the CLI show how many drafts are unpublished, and `vandra publish --all` publishes everything that passes validation.

## Patches

A patch is a list of small steps on paths inside one document.

```json
{
  "id": "hello-world",
  "ifRev": "9f2c1b7e",
  "patch": [
    { "set": { "path": ["title"], "value": "Hello again", "expect": "Hello, world" } },
    { "set": { "path": ["blocks", { "_key": "a1f3" }, "heading"], "value": "Welcome back", "expect": "Welcome" } },
    { "insert": { "path": ["blocks"], "after": "b82d", "value": { "_type": "quote", "text": "New." } } },
    { "set": { "path": ["subtitle"], "value": "A fresh start", "expect": null } },
    { "unset": { "path": ["publishedAt"], "expect": "2026-12-01T09:00:00.000Z" } },
    { "remove": { "path": ["blocks"], "key": "c900", "expect": { "_key": "c900", "_type": "quote", "text": "Third." } } }
  ]
}
```

- The steps are `set`, `unset`, `insert`, `move` and `remove`.
- A path is an array of field names and `{ _key }` selectors. Array items are addressed by key, never by position, so a patch still means the same thing after someone else reorders the array. Paths are structured data, not strings, so there is nothing to parse or escape.
- `expect` is the value the writer believes it is replacing. It is optional, and it is what makes safe merging possible on every store. `set` and `unset` both take it. `remove` takes it too: there it is the item the writer believes it is taking out, so a removal cannot carry away an edit someone else has just made to that item.
- An item added with `insert` gets its field defaults, as a new document does. A block has the same values whether a person adds it in the Studio or an agent inserts it.
- `expect: null` means "this field was absent". Vandra never stores `null`, so the meaning is unambiguous, and unlike `undefined` it survives being sent as JSON. Leaving `expect` out altogether means "no expectation stated".

### How patches are typed

The typed client checks top-level field names and their values at compile time. A document id carries no type, so the call names the type as a value. The compiler infers the fields from it, and the server refuses the patch if the document is of another type:

```ts
await vandra.documents.patch({ type: 'post', id: 'hello-world' }, (p) => p.set('title', 'Hello again'))   // checked
```

The same type value types `documents.get`, `restore` and `createTranslation`. Without it the call is untyped.

Deep paths (`p.setIn([...], value)`) are checked at runtime against the schema, with the same structured errors as any other validation failure. Compile-time checking of deep paths is deliberately not attempted. It cannot be sound, because the compiler does not know which union member a given `_key` refers to, and the type machinery it needs is a well-known cause of slow editors.

## Revisions and concurrent edits

Vandra uses optimistic concurrency. There are no locks, and no store needs to keep history for it to work.

1. A write carries `ifRev`, the revision the writer last saw. If it matches the stored revision, the patch is applied.
2. If it does not match, someone else has written in between. Core then looks at each step's `expect`:
   - If every step has an `expect` and each still equals the current value at its path, the two sets of changes did not overlap. The patch is applied on top of the current document.
   - For `insert` and `move`, the check is that the items they name by key still exist.
   - `remove` of an item that is already gone counts as done, not as a conflict. A `remove` that carries `expect` is applied only if the item still equals it.
3. Otherwise the write fails with a `conflict` error that includes the current document and the paths that differ.
4. A write with no `ifRev` makes no claim about the revision, but any `expect` it states is still honoured. A step that carries `expect` is applied only if the expectation holds, and the write fails with a `conflict` if it does not. A step without `expect` is last-writer-wins.

Because the comparison is between the writer's expected values and the current document, core needs nothing but the current document. It works the same on a file store and a database.

In practice two editors working on different fields or different blocks of one page never see a conflict, and two editors changing the same field get a clear choice in the Studio. An agent receives the same structured error and can re-read and retry. The Studio always sends `expect`. A caller that sends `ifRev` and omits `expect` gets strict behaviour: any intervening write is a conflict. A write with neither `ifRev` nor `expect` is last-writer-wins. An `expect` is never ignored because `ifRev` was left out: a writer that says what it expects to replace is guarded either way.

## History

On stores that declare `history`, every write appends an entry: the revision, the actor, the time, the operation and the patch. The Studio shows this as a timeline with a diff between any two revisions, with actor names supplied by the auth plugins.

`documents.restore` writes an old revision's content as a new draft. History is never rewritten, so a restore can itself be undone.

How history is kept depends on the store. SQL stores keep a history table, thinned by the same rule as the file store below, which the store's `history` option changes or turns off. On both, the history of a deleted document is kept for the same 30 days, which is how long it can be restored, and then dropped. The SQL stores look for such documents once a day, after a write. Records a plugin keeps for itself, such as webhook deliveries, schedules, releases and comment threads, are written with `history: false` and appear in none. `store-fs` never commits on its own, and its drafts are not in git, so it keeps a local revision log in `.vandra/history`: the newest 100 revisions of each document, then one an hour for 30 days. The log is local to one machine, like drafts. Git remains the history of what was committed.

## Reference integrity

| Situation | Behaviour |
| --- | --- |
| Saving a draft that references a missing document | Rejected. Structural validation checks that targets exist |
| Publishing a document that references an unpublished one | Rejected, with the list of documents to publish with it |
| Deleting or unpublishing a document that published documents reference | Rejected, with the list of referrers. `force: true` overrides and leaves dangling references |
| A reference declared `.weak()` | Exempt from the publish and delete checks. Queries return `null` for a missing target |

References are found wherever they occur, including inside rich text: in custom blocks, in annotations such as internal links, and in asset fields at any depth.

Reference edges are tracked per perspective. A draft that stops referencing an author does not make that author deletable while the published copy still points at them.

A document cannot be deleted while a draft still references it either. Core finds referrers from its reference index, or from the store where it keeps reference edges.

Dangling references never break a query. They resolve to `null`, and `vandra check` lists them.

## Schema changes and existing content

Because the schema is code and stores hold plain JSON, changing the schema never touches the store. Content that predates the change is handled by three rules.

1. **Reads never fail.** A stored document that no longer matches the schema is still returned. Unknown fields are kept in storage and omitted from typed results. Missing fields are `undefined`.
2. **Drift is reported, not hidden.** `vandra check` validates every document against the current schema and lists the mismatches. It exits non-zero, so it can gate CI.
3. **Changes to content are explicit migrations.**

```ts
// migrations/2026-12-20-split-name.ts
import { defineMigration } from 'vandra'

export default defineMigration({
  name: 'split-name',
  types: ['person'],
  up(doc) {
    const [first, ...rest] = String(doc.name ?? '').split(' ')
    return { ...doc, firstName: first, lastName: rest.join(' '), name: undefined }
  },
})
```

`vandra migrate` runs pending migrations in file order and records each one in a `vandra.migration` document, so every environment knows what it has applied. `vandra migrate --dry-run` prints the diffs.

A migration is applied to **both copies** of every affected document, each on its own. The published copy must pass complete validation afterwards and the draft must pass structural validation. If any copy would fail, or `up` throws, the whole migration stops before writing anything and lists the documents to fix. In a git-backed project a migration produces an ordinary commit that is reviewed with the schema change that needed it.

- **`up` returns the whole document.** A field set to `undefined` is removed, system fields are kept from the stored copy whatever is returned, and a copy that comes back equal is not written.
- **The changed copies and the record are one store write**, so a store with transactions applies a migration whole or not at all.
- **A draft started from a published copy the migration changed is pointed at the new published revision**, so publishing it later is not taken for a conflict.
- **The run is recorded as `system:migrate`**, not as whoever ran it, so committed files name the migration. History records the operation as `migrate:<name>`.
- **Migrations run no hooks and emit no events**, as an import does not. They write through the store. A project that needs a rebuild afterwards triggers one itself.
- **A dry run checks everything and writes nothing**, and later migrations in the same run see what the earlier ones would have left.

Adding an optional field, adding a type, and adding an enum value need no migration. Renaming or removing a field, tightening a constraint, and changing a field's type do.

## Preview

Preview is the user's own frontend rendered with the `draft` perspective.

- The config names a preview URL pattern per type, for example `post: (doc) => '/blog/' + doc.slug`.
- The Studio opens that URL in a pane with a short-lived preview token, which it gets from the `documents.preview` operation. The frontend passes the token to the client, which switches to the draft perspective.
- A preview token shows what publishing that one document would show: the document's draft, the unpublished assets it uses, and everything else as published. It cannot write. Tokens are signed with `preview.secret` from the config, last an hour by default, and are not stored.
- **A token can show a set of drafts.** `documents.preview` takes `with`, up to 50 other document ids whose drafts the token shows too, so one link shows what publishing them all together would show, such as a release (below). The page it opens is the first document's. Each must be one the asker can read now, so a link never shows more than its maker sees; the ids travel in the signed token and the actor carries them as `claims.previewWith`.
- A preview token is core's own credential. The host recognises it before asking any auth plugin, its actor is `preview:<document id>`, and core refuses that actor everything but reading. It never carries its issuer's roles or rights ([section 08](08-plugins-and-auth.md)).
- The token travels as a bearer token, or in the `vandra-preview` query parameter on a `GET`. The second exists because a browser loading an image sends no header. It is acceptable because the token is short-lived, read-only and limited to the documents it was made for.
- Draft results carry `_status` and `_incomplete`, so the frontend can flag unfinished documents. See [section 05](05-queries.md).

In the local mode the frontend dev server reads drafts through the in-process client, so preview is simply the dev server with the draft perspective switched on. The in-process client is anonymous unless told otherwise, so the dev server makes it with `createClient({ config, actor: 'local', perspective: 'draft' })`, which runs as the local user and is refused when `NODE_ENV` is `production`. The starters do exactly this while `NODE_ENV` is `development`, so `npm run dev` shows drafts and `npm run build` never does. There is no shareable preview link in this mode. The starters set `preview` in their config to the dev server's address, `http://localhost:3000`, so the Studio's Preview button shows it, and in preview they serve the homepage at its slug as well as at `/`, so every page has an address.

### Live preview

A preview page updates itself in place when content changes. It does not reload, so it keeps its scroll position, focus and anything a script set up, and it never goes blank. The page runs `enablePreview` from `@vandracms/preview`, a small browser package with no framework in it, or a framework adapter built on it.

- **Inside the Studio**, the pane and the page talk by `postMessage`. The page says `ready` when it loads; the Studio answers `hello`, and from then on tells the page after each save which documents changed, instead of loading the frame again. A page that never says `ready` is loaded again after each save, as before. A tab opened with the pane's "Open in a new tab" keeps its link to the Studio and is told the same way.
- **Anywhere else**, such as the site open in its own tab beside the Studio, the page listens to the server's change feed, `GET /v1/events`, a server-sent event stream that sends `change` with the ids of changed documents. Each batch is filtered by what the caller may read, by running it through `documents.query` as the caller, so a preview token hears of its own draft and published content only, and an anonymous caller of published content only. A deleted document can no longer be read, so it is not announced. The feed hears of every write made through the server and, on a store with `watch`, of writes made elsewhere too. A plugin that keeps something about a document in documents of its own, such as comments, says so with `ctx.changed(ids)`; the feed passes that news, the document's id, only to callers who read drafts, since a reader of the published site has nothing to load again. The site named in `preview.origin` may listen from its own origin even when it is not in `origins`, since the feed only sends ids; nothing else is opened to it. The Studio listens to the same feed, to refresh its lists and the open document ([section 14](14-studio.md)).
- **What the page does with the news** is its `refresh`. The default fetches the page again and morphs the document to match: nodes that are the same are kept, only what changed is touched, and scripts are not run again. The Next.js adapter, `<VandraPreview />` from `@vandracms/preview/next`, calls `router.refresh()` instead, which renders the server components again and keeps client state. A page drawn in the browser from data passes its own `refresh` that loads the data again.
- **Refreshes never overlap.** A change that arrives during one waits, and several waiting changes make one refresh. Each starts a moment after the news (120 ms by default), because a site that reads content files in its own process, as in the local mode, learns of a change from a file watcher slightly after the save.
- **Saves drive it.** The Studio saves half a second after typing stops, so the page follows the editor at that pace. Sending unsaved edits to the page is not done: the page's queries run on the server, and only saved content can be queried.

### Seeing where content comes from

A preview page can show an editor which document and field any text on it came from, and open that field in the Studio with one click.

- **Source markers.** A query with `stega: true` ends each string an editor wrote with an invisible marker naming its document id, type and field path. The client sets it on every query with `createClient({ ..., stega: true })`, which the starters do in preview only. The marker is the JSON `{"v":1,"id":...,"type":...,"path":[...]}` written in Unicode tag characters (U+E0001, then each ASCII character moved into the tag block, then U+E007F). Tag characters are default-ignorable, so browsers draw nothing for them and they take no space. Non-ASCII in ids is written as `\u` escapes, so the payload stays within the block.
- **The schema decides which strings are marked**, so markers never land where code reads the value. Plain `string` fields and the text of rich text spans are marked. Not marked: other field kinds, field types from plugins (`typeName`, such as a slug, URL or colour), unique strings, values that read as an address or a date, the fields of annotations (a link's `href`), assets, unkeyed list items, and fields with a name from a short list of machine names (`slug`, `href`, `url`, `src`, `id`, `key`, `language`, `style`, `className`, `variant`, `layout` and a few more). A field's `studio: { stega: false }` turns marking off, and `stega: true` turns it on whatever the rule says.
- **A referenced document is the source of its own fields**, so the title of a page in a menu leads to that page, not to the menu.
- **Markers are for previews only.** A marked string is not equal to the stored one. `stegaClean` takes the markers out of a value at any depth, for code that compares a string or puts it in a URL. A build never asks for them.
- **Click to edit.** `enablePreview` finds marked text in the page and in the `alt`, `title`, `aria-label` and `placeholder` attributes. Under the pointer it outlines the element and names its type and field. A click opens the field: in the Studio around the page, or else in a Studio tab at `#/doc/<id>/edit/<path>`, the path as JSON. The Studio scrolls to the field, or to the nearest one around it the form shows, focuses it and marks it for a moment. In rich text the caret goes to the start of the span that was clicked, in its block, and the block scrolls into view. A switch in the corner turns clicking through off so the page's links work, and holding Alt does the other thing for one click. The overlay draws in a shadow root, outside `body`, so the site's styles and the morph leave it alone.

This is not in-page editing: text is still edited in the Studio's form. Editing on the page itself is not in 1.0.

## Publishing events

Every mutating operation emits an event for each document it changed: `document.created`, `document.updated`, `document.published`, `document.unpublished`, `document.deleted`. `committed` hooks receive them once the store has the write ([section 08](08-plugins-and-auth.md)). The webhooks plugin forwards these as HTTP requests, which is how a static site is rebuilt on publish in the database mode. In mode A the push to the production branch is the trigger and no webhook is needed.

- **A delivery is recorded before it is sent.** The plugin writes each delivery to an outbox before the operation returns, so an acknowledged write does not lose its webhook once the outbox is durable. The default outbox is in memory. `storeOutbox()` keeps deliveries in the site's store.
- **Delivery is `inline` by default**: the operation waits for the receivers, up to a timeout. It is the only mode that works on a serverless host with no schedule. `background` is for a server that keeps running.
- **A deploy hook gets one request for each operation**, however many documents it changed. Signed endpoints get one for each document ([section 08](08-plugins-and-auth.md)).
- **Failed deliveries are retried** for about a day, and `webhooks.deliver` sends what is due when called on a schedule. A receiver may get a delivery twice and should dedupe on its id.

## Localised content

- **Field-level localisation** has no lifecycle of its own. The document is drafted and published as a whole, with every language in it. Complete validation requires the default locale's value for a required localised field.
- **Document-level localisation** gives each language its own document, so each is drafted, published, unpublished and restored independently. `documents.createTranslation` starts a new language version from an existing one and links them with the shared `_translationKey`. The new document's id is the source id with the locale appended (`hello-world-de`) when that id is free, and a generated id otherwise. Deleting one version leaves the others.
- **Localised singletons** follow the document-level rules, with fixed ids of the type name and locale.
- **`documents.translations` reports the translation status of a document for every locale of the schema**: which versions exist, which have unpublished changes, and for localised fields which are still empty.
- **A translation is stale when the default locale's version changed after it did**, by `_updatedAt`. This needs no stored marker and survives export and import. Its known limit: publishing the source after the translation marks the translation stale though nothing in the text changed.

## Scheduling and releases

Scheduled publishing needs a clock, which a static deployment does not have, so it is a plugin, `@vandracms/schedule`, with a schema half (`scheduleSchema()`) and a Studio half (`scheduleStudio()`).

- **A schedule publishes or unpublishes one or more documents at a set time.** `schedule.publish` and `schedule.unpublish` take the ids and the time. The documents of one publish are published together, in one `documents.publish`, so documents that reference each other can be scheduled as a group. A publish and an unpublish can wait side by side for one document, such as an offer that goes live on Monday and comes down on Friday, but not two of one kind: a second is refused, and the first is moved by passing its id.
- **The draft is published as it is then**, not as it was when the schedule was set, so editing can go on until the time. Setting a schedule tries the publish without writing (`dryRun`) and answers whether it would work now, and what is missing, such as documents that would have to be published with it. A schedule that would not work is still kept, since the draft can still be fixed.
- **It runs as the person who set it, under the access rules of the day it runs.** Setting it needs the same permission and write rule as doing it now (`documents.publish` or `documents.unpublish` on each document), checked the way `system.permissions` answers. When it runs, the operation goes through the whole pipeline as that person, so history names them, hooks and webhooks fire as for a publish by hand, and someone who has since lost the right to publish is refused.
- **Revoking an API token cancels what it left waiting.** A schedule keeps the claims of whoever set it, so a token revoked with `authToken.revoke` takes its waiting schedules with it. A person who loses a role or leaves the provider is not seen by the plugin, and their schedules run with the claims they had ([section 13](13-open-questions.md)).
- **`schedule.run` carries out what is due.** A server that keeps running calls it on a timer of its own, set for the next waiting schedule; on a serverless host, or a site served from a static build, a cron calls it, a free CI schedule included, with a token that holds `schedule.run`. Schedules are claimed before they run, so two runs at once carry each out once. A local site has no server while `vandra dev` is stopped: what came due meanwhile runs when it next starts.
- **An error that the same call would meet again fails the schedule at once**: a validation problem, a refused permission, a changed published copy, a deleted document. Anything else, such as a store that did not answer, is tried again after one, five and thirty minutes. A failed schedule keeps its error, which the Studio shows. Unpublishing a document already down, or publishing one with no draft, is done, not failed.
- **Schedules are documents of the plugin's own type**, `schedule.entry`, in the site's store, written straight to the store so they appear in no history and send no webhooks. Only the plugin reads them, since each keeps the claims the scheduling person signed in with; `schedule.list` shows them to anyone who may read drafts, limited to documents they can read. Done and failed schedules are kept for 30 days.
- **In the Studio**, "Schedule…" in a document's actions opens a dialog with the action, a date and time in the person's time zone, and what is already scheduled for the document, which it moves or cancels. While a document is scheduled its header says when; a failed schedule says so in red. A "Scheduled" screen on the rail lists what is waiting, soonest first, and what was done or failed.

### Releases

A release is a named group of drafts that is previewed together and published together, now or at a set time. It is a plugin, `@vandracms/releases`, with a schema half (`releasesSchema()`) and a Studio half (`releasesStudio()`), and it pairs with `@vandracms/schedule` for the timed publish.

- **A release is a list of documents whose current drafts it publishes.** Each document keeps its one draft, and a document is in at most one open release, so releases change nothing in the stores or the document format. A second version of one document per release, as some CMSs keep, would be a new perspective in every store; it is not in 1.0. `releases.create`, `.update`, `.add` and `.remove` build one, at most 50 documents; `releases.list` and `releases.get` show them, `get` with what publishing does to each document (new, changed, no changes); `releases.archive` gives an open release up, its documents keeping their drafts, or puts a published one away.
- **A document in an open release is published with it or not at all.** Publishing it alone, or scheduling it alone, is refused with a `conflict` that names the release and lists its other documents as `publishWith`, which the Studio offers to publish with it. A publish that includes every document of the release, by any route, publishes the release. To publish one document on its own, take it out first. Its own waiting publish schedule keeps a document out of a release until that is cancelled.
- **All or nothing.** `releases.publish` publishes every document in one `documents.publish`, so documents that reference each other go live together, atomically on a store with transactions. On a store without them a failure partway says which documents went (`applied`), and the release stays open with its error for the person to finish or fix.
- **What is not ready is said first.** `releases.check` tries the publish without writing and returns each problem with its document and field, and the unpublished documents outside the release that its documents reference, which would have to join it. A release that could not be published now cannot be scheduled. After it is scheduled its drafts can still change, as with any schedule, and a schedule that then fails keeps its error, which the release shows.
- **Who may publish a release** is whoever may publish every document in it, checked per document the way `system.permissions` answers. A release holding a document the person cannot read shows them how many, and is not theirs to publish. Building one needs `documents.patch` on each document put in or taken out; reading releases needs `documents.readDrafts`.
- **Timed publish is `@vandracms/schedule`'s.** `releases.schedule` sets one publish schedule for all the release's documents, which runs as the person who set it, with its retries and failures. Adding or taking out a document moves the schedule with it; publishing the release by hand before its time, archiving it or `releases.unschedule` cancels it. A schedule moved or cancelled on its own, from the Scheduled screen or by an agent, moves or takes the time off the release too, since the release's time is read from its schedule. Without the schedule plugin a release publishes on demand only.
- **One link previews it whole.** `releases.preview` makes a preview link (above) with every document of the release, opening the page of the one named, or of the first that has a page.
- **Deleting a document takes it out of its release**, as does discarding the draft of one never published.
- **Releases are documents of the plugin's own type**, `releases.release`, written straight to the store as comment threads are: never drafts, in no document's history, closed to `documents.*`. Each change tells the change feed about the release's documents, so a header that names the release is redrawn.
- **In the Studio**, "Add to release…" in a document's actions puts it in an open release or a new one, or, for a document already in one, opens it or takes the document out. The header names the release a document is in, and when it publishes. A "Releases" screen on the rail lists the current releases, soonest to publish first, with the published and archived ones behind a button, and shows one release with its documents, Preview, Publish, Schedule, Edit details and Archive, each offered only to whoever may do it. Publish checks first and lists what is not ready, each problem a link to its document, and adds the referenced drafts the release is missing with one button.

## Comments

People working on a document leave each other notes on it, or on one field of it, in `@vandracms/comments`, with a schema half (`commentsSchema()`) and a Studio half (`commentsStudio()`).

- **A thread is about a document, or a field of it**: a path with `{ _key }` for an item of a list, the form a validation problem uses. It holds messages, each with its author, time and text, and whether it is resolved, by whom and when. `comments.add` starts one, `comments.reply` adds to it, `comments.edit` changes a message, `comments.resolve` resolves it or opens it again, and `comments.list` gives a document's threads, oldest first.
- **Comments are not content.** Threads are documents of the plugin's own type, `comments.thread`, written straight to the site's store as schedules are: never drafts, in no document's history, and never validated or published. `vandra export` leaves them out unless `--comments` is given. Deleting a document deletes its threads; discarding only its draft keeps them.
- **Whoever may read a document's draft may read its comments and write their own.** The plugin checks it by reading the document as the caller, so roles and type rules apply, and a document the caller cannot read has no comments, the same as one that is not there. Only a message's author edits it. Whoever may change the document (`documents.patch`, as `system.permissions` answers for it) resolves a thread or opens it again; a reply to a resolved thread opens it again too. Nobody deletes a message in 1.0.
- **A thread on a field that was removed stays**, marked detached: the field is gone from the schema, or its item from the list. Only a sure answer counts, so a path into rich text, a reference or JSON is taken to be there.
- **Text is plain text with mentions, never HTML.** A mention is written `<@actor id>` and shown as the person's name. An address written out in full is shown as a link only when `linkHref()` takes it. A message holds at most 5,000 characters and 20 mentions.
- **A mention sends no email.** Each change to a thread is a `document.created` or `document.updated` event of type `comments.thread`, so `@vandracms/webhooks` delivers it to an endpoint that lists that type, and the plugin's `mentionFilter` sends only the changes that mention someone new. `newMentions(event)` names them. Sending the mail, or the chat message, is the receiver's.
- **Who can be mentioned** is whoever wrote a version of the document, commented on it or was mentioned in it, by the names `actors.resolve` gives. Vandra keeps no list of a site's people of its own.
- **Live.** Each change tells the change feed that the document's comments changed (above), so two people on one document see each other's comments as they are written.
- **In the Studio**, a Comments view beside History and Used by starts a thread on the document or any field and item, lists the open threads with their replies and the resolved ones behind a button. The document's header counts its open threads, and a field with open threads has a marker beside its label that opens the view at them.

Assigning a thread to someone, or giving it a due date, is not in 1.0: that belongs to a review workflow, which comes after.

## Assets

Uploading creates the binary in the asset store and a `vandra.asset` document, in that order.

An asset is never edited as a draft, but a new upload is not public straight away either. The asset document is created in the draft perspective and is published automatically, in the same operation, with the first document that uses it. Until then it is visible in the Studio and to draft queries only. On an asset store with staging the file itself stays private until then ([section 06](06-connectors.md)). An asset can be published directly for the rare case where it is wanted on its own.

An asset that nothing references is listed as unused in the media library, and deleting an asset is subject to the same reference check as any other document.
