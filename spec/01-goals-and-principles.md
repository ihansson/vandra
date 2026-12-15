# 01. Goals and principles

Vandra aims to be the default CMS for a marketing website: free, open source, and usable with no account, server or database.

## Who it is for

| Person | What they need from Vandra |
| --- | --- |
| Developer building a marketing site | A CMS running in minutes, types that match the content, no vendor account |
| Content editor | A clear editing UI with drafts, preview and publish, without touching git |
| AI agent working for either of them | The full content model and every operation available as tools |
| Community contributor | A small, documented interface for adding a store, a login or a field type |

The developer is the adopter. Editors and agents arrive because a developer chose Vandra, so the first-run developer experience is the priority.

## Goals

1. A working CMS from one command, with content in the project's own repository and no account, server or database.
2. The same schema, queries and Studio work unchanged when the project moves from local files to a hosted database.
3. One consistent way to query content, whatever store it lives in.
4. Full type inference from schema to query result with no generated files in the common case.
5. Every read and write is available over HTTP and MCP with the same validation and permissions.
6. A plugin and connector API small enough that a community member can ship a new store or login provider in a weekend.

## Non-goals for 1.0

- **A hosted Vandra cloud.** The project ships software, not a service.
- **A page builder or theme system.** Vandra is headless. Frontends are the user's own.
- **Real-time co-editing of one document.** Concurrent edits are handled by revision checks and field-level patches.
- **Schema editing in the Studio.** The schema lives in code. Changing it is a code change.
- **E-commerce, forms, analytics and similar product features.** These are plugin territory.

## Principles

1. **Core has no opinions about content.** There are no built-in posts, pages, categories or tags. A category is a document type the user defines and references.
2. **Capabilities degrade, they do not block.** A connector declares what it supports. Core fills gaps where it can and the Studio hides what remains unavailable.
3. **One path for every change.** Studio, CLI, HTTP and MCP all call the same operations layer. A feature that exists in only one of them is a bug.
4. **Content is portable.** The canonical document form is plain JSON, and rich text uses the Portable Text format. Any store can be exported and imported into any other.
5. **No lock-in at the edges.** Core depends only on web standard `Request`, `Response`, `fetch` and `crypto`, so it runs on Node, Bun, Deno and Workers-style runtimes.
6. **Free means free to run.** No feature in the first-party packages requires a paid service or an API key. Anything that does, such as AI text generation, is a plugin the user opts into.
7. **If it changes inferred types, it is in the schema file.** Anything that affects what the compiler infers is declared in `schema.ts`, which has no server dependencies. Everything else is wired in the server config.

## Where Vandra sits

A developer choosing a CMS for a marketing site today picks between two families. File-based tools keep content in the repository and need no account, but have no database mode to grow into and no query engine across references. Database-based tools have both, but need a database, and often a hosted account, from the first day. Vandra is the bridge between them: one schema, one query interface and one editing UI that work on files and keep working when the project outgrows them.

## How success is measured

| Measure | Target |
| --- | --- |
| Time from `npm create vandra` to editing content in the Studio | Under 2 minutes on a normal connection |
| Accounts required for the local mode | Zero |
| Generated files required for full type inference in a single repository | Zero |
| Operations reachable from the Studio but not from MCP | Zero, enforced by a test |
| Lines of code in a minimal conforming store connector | Under 200 |

Each one has a matching test or benchmark:

- The Studio's route test, part of `pnpm check`, fails if the Studio calls anything that is not a registered operation.
- The type-performance benchmark type checks reference schemas of up to 200 types and fails over budget ([section 04](04-schema-and-type-inference.md)).
- The docs guide "Write a store" is built around a key-value store that passes the conformance kit, and its code is tested in `pnpm check`.
