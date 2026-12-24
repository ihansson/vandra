# @vandracms/comments

Comments on a document, or on one field of it (spec [section 09](../../spec/09-content-lifecycle.md)): threads with replies, resolving, and mentions of the people who work on the document. Threads live in the site's store as documents of the plugin's own type, so they need no service of their own, and the Studio shows them beside History and Used by.

```ts
// schema.ts
import { commentsSchema } from '@vandracms/comments/schema'
export default defineSchema({ types: [...], plugins: [commentsSchema()] })

// vandra.config.ts
import { comments } from '@vandracms/comments'
export default defineConfig({ schema, store, plugins: [comments()] })

// vandra.studio.ts
import { commentsStudio } from '@vandracms/comments/studio'
export default defineStudio({ plugins: [commentsStudio()] })
```

## Operations

| Operation          | Permission                                       | Does                                                                           |
| ------------------ | ------------------------------------------------ | ------------------------------------------------------------------------------ |
| `comments.list`    | `documents.readDrafts`, and reading the document | A document's threads, oldest first, each saying whether its field is gone      |
| `comments.add`     | `documents.readDrafts`, and reading the document | Start a thread on the document, or on a field with `field: ['body', { _key }]` |
| `comments.reply`   | `documents.readDrafts`, and reading the document | Add a message to a thread, which opens it again if it was resolved             |
| `comments.edit`    | the message's author                             | Change the text of your own message                                            |
| `comments.resolve` | `documents.patch` on the document                | Resolve a thread, or open it again with `resolved: false`                      |

Text is plain text, at most 5,000 characters. A mention is written `<@actor id>`, at most 20 to a message, and the Studio shows it as the person's name. An address written out in full is shown as a link when `linkHref()` takes it; nothing else is ever markup.

## Mentions and webhooks

A mention sends no email. Each change to a thread is a `document.updated` (or `document.created`) event of type `comments.thread`, so a webhook endpoint that lists that type receives it. Pass `mentionFilter` to send only the changes that mention someone new, and read who with `newMentions`:

```ts
import { mentionFilter, newMentions } from '@vandracms/comments'
webhooks({ endpoints: [{ url, secret, types: ['comments.thread'], filter: mentionFilter }] })

// in the receiver
for (const { actor, thread, document, by } of newMentions(event)) notify(actor, ...)
```

## Options

| Option | Default    |                      |
| ------ | ---------- | -------------------- |
| `now`  | `Date.now` | The clock, for tests |

`commentsStudio({ types })` limits the view, badge and markers to those document types.

## Running the package

```sh
pnpm --filter @vandracms/comments test  # the operations against core
pnpm --filter @vandracms/comments dev   # the Studio with the plugin on an in-memory project as Ada, Ben or Cleo, http://localhost:5179
pnpm --filter @vandracms/comments e2e   # 12 browser checks, two people at once, axe in both themes and densities; starts its own server
```

## Design decisions

These are the settled decisions that matter inside this package. What Vandra promises to the people who use it is in the [specification](../../spec/README.md), here [section 09](../../spec/09-content-lifecycle.md). Where the two differ, the specification is right and this list has a bug.

1. **Comments are not content.** Threads are written straight to the store through the operation pipeline as the plugin, never as drafts, so they make no document history, are never validated or published, and `vandra export` leaves them out unless `--comments` is given. Reads go to the store's published side directly, raw, so a schema change never hides one.
2. **Reading the document is the test.** Every operation reads the document as the caller first (draft, else published), so roles, type rules and document rules all apply without a grant of their own, and a document the caller cannot read answers `not_found`, the same as one that is not there. The thread type itself is closed to everyone but the plugin, so no one reaches threads through `documents.*`.
3. **Resolving goes with changing the document**: whoever `system.permissions` says may `documents.patch` it. A reply reopens a resolved thread, since a reply means it is not done. Only an author edits a message, and nobody deletes one in 1.0.
4. **A thread whose field is gone stays**, marked detached and listed with the document's own threads. Only a sure answer counts: a path into rich text, a reference, JSON or an unknown shape is taken to be there, and a list item counts as gone only when the list holds no item with that key.
5. **Who can be mentioned** is whoever wrote a version of the document, commented on it or was mentioned in it, and you, named by `actors.resolve`. Vandra keeps no list of a site's people, and an auth plugin may know thousands; people who worked on the page are the ones worth telling.
6. **No email, no tasks.** A mention is a webhook event (above); sending mail or a chat message is the receiver's. Assigning a thread or giving it a due date is not in 1.0.
7. **Live through the change feed.** Each change calls `ctx.changed([document])`, so the feed tells the people who read drafts that the document changed, and the Studio loads its comments again. A store with `watch` passes the thread's own write on to other server processes, where the thread is not readable through the feed, so on a site with several processes another person's comment may show only when the page is next loaded.
8. **The Studio marks only fields with open threads**, at the end of the label row so the mark is not part of the field's name. A new comment on a field is started in the view, from a picker of the document's fields and list items, rather than a button on every field. The marker opens the view at the field's threads.
9. **Deleting a document deletes its threads**, in a hook after `documents.delete` or `documents.discardDraft` when no copy of the document is left. Discarding only a draft keeps them.
10. **Limits**: 500 messages to a thread, 1,000 threads to a document, paths of at most 24 steps. Past them the operation says so.
