# Vandra specification

This is the specification of Vandra: what it is, how it is put together and what it promises. It describes Vandra as it is built today. Where something is designed but not built, the text says so.

**Status.** Milestones M0 to M3 are built: the core, the local-files mode, the SQL stores and hosted server, and the plugin ecosystem with the Studio's design pass. The plugin API is frozen. Nothing is published to npm yet, so Vandra runs from a clone of the repository. What is left before 1.0 is in [section 12](12-roadmap.md).

Numbers given as measurements name the benchmark they come from. Numbers given as targets are design goals.

## What Vandra is

Vandra is a free, open source, TypeScript-native headless CMS in which the editing UI, the content API and the data store are three separate layers joined by connectors. The same project can keep content as JSON files in a git repository and read it at build time with no server, or run as a hosted service on a database with HTTP and MCP delivery. Content is queried the same way wherever it is stored.

The target user is a developer building a marketing website who needs a CMS without creating an account or paying anyone. The target outcome is that `npm create vandra` becomes the default first step for that job.

Four commitments define the product:

- **Runs anywhere, stores anywhere.** Core is plain TypeScript on web standard APIs. Stores, asset stores, API surfaces and runtimes are swappable packages.
- **Types without codegen.** The schema is a TypeScript value. Document types and query result types are inferred from it by the compiler, and queries are checked against it.
- **AI enabled from day one.** Every capability is an operation exposed identically over HTTP and MCP. The Studio has no private API.
- **Small core, plugin everything else.** Core knows documents, references, assets, actors and locales. Logins, roles, workflows, field types and UI extensions are plugins.

## Sections

| # | Section | What it settles |
| --- | --- | --- |
| 01 | [Goals and principles](01-goals-and-principles.md) | Who it is for, what 1.0 includes and excludes |
| 02 | [Architecture](02-architecture.md) | The four layers, the operations layer, the three config files |
| 03 | [Data model](03-data-model.md) | Documents, references, assets, actors, rich text, localisation |
| 04 | [Schema and type inference](04-schema-and-type-inference.md) | How types are inferred without codegen, and where that stops working |
| 05 | [Queries](05-queries.md) | The typed query builder, selection rules, the JSON query protocol, GraphQL |
| 06 | [Connectors](06-connectors.md) | Store and asset interfaces, capabilities, each first-party store, the conformance kit |
| 07 | [AI and MCP](07-ai-and-mcp.md) | Agents as first-class clients |
| 08 | [Plugins, logins and access](08-plugins-and-auth.md) | Plugin entry points, hooks and routes, logins, tokens, roles, webhooks |
| 09 | [Content lifecycle](09-content-lifecycle.md) | Drafts, publishing, patches, conflicts, history, migrations, preview, translations |
| 10 | [Deployment modes](10-deployment-modes.md) | The supported ways to run Vandra and what each can do |
| 11 | [Packages and repository](11-packages-and-repository.md) | Package list, CLI, tooling, API freeze, licence, governance |
| 12 | [Roadmap](12-roadmap.md) | What each milestone delivered, what 1.0 still needs, what comes later |
| 13 | [Open questions and known risks](13-open-questions.md) | What still needs evidence, and the risks accepted |
| 14 | [The Studio](14-studio.md) | Layout, design system, theming, Studio plugins, accessibility |
| 15 | [Interface freeze](15-interface-freeze.md) | What 1.0 promises not to break, and what stays free to change |

Section numbers are stable. Code comments and package READMEs cite them as "spec section 06", so a new section is added at the end and an old one is never renumbered.

Each package's README documents that package: its options, its API and the smaller decisions that only matter inside it. Anything that changes what Vandra promises to a user, a plugin author or a receiver is here.

## Questions the design answers

**Can query types be inferred without generating types?** Yes. The schema is a TypeScript value and both document types and query result types are computed by the compiler. The one real limit is a frontend that lives in a different repository from the schema. See [section 04](04-schema-and-type-inference.md).

**Can queries be type checked against the schema?** Yes. A query that names a missing type or field, or uses an operator that does not fit the field, is a compile error. See [section 05](05-queries.md).

**Document store or relational?** Document store, with references as a first-class primitive. See [section 03](03-data-model.md).

**Are more primitives than documents and users required?** Four primitives: documents, references, assets and actors. Users are not one of them. See [section 03](03-data-model.md).

**How is data queried consistently when it is stored in different ways?** Through one JSON query form that core answers the same way on every store, pushing down what the store can run and evaluating the rest itself. See [section 05](05-queries.md).

## The design in ten decisions

| # | Decision | Section |
| --- | --- | --- |
| 1 | Every capability is a registered operation. HTTP, MCP, the CLI and the Studio are generated from or limited to that registry | 02 |
| 2 | Content is documents with typed references. Users are not a core concept | 03 |
| 3 | The schema is TypeScript, and everything that affects inferred types lives in `schema.ts` | 04 |
| 4 | One JSON query form for every store, with a typed builder on top | 05 |
| 5 | Stores implement three methods and declare capabilities. Core fills the gaps | 06 |
| 6 | Drafts and published copies share an id. Concurrent edits merge by expected values, with no locks and no history needed | 09 |
| 7 | Local drafts are private working copies. Save, publish and deploy are three separate steps | 06, 10 |
| 8 | Plugins have separate schema, server and Studio entry points, so secrets never reach the browser | 08 |
| 9 | Rich text is Portable Text. Localisation works per field or per document | 03 |
| 10 | MIT licence, no contributor licence agreement, no hosted service | 11 |

## Changing this specification

The spec changes with the code. A change that alters what Vandra promises updates the section that holds the promise in the same commit, and a change to a frozen interface goes through an RFC first ([section 11](11-packages-and-repository.md)). The spec is not a history: git holds that.
