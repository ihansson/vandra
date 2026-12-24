# @vandracms/connector-testkit

The conformance suite every document store and asset store runs against itself (spec section 06). A store that passes it can be listed in the connector directory.

```ts
// test/conformance.test.ts
import { runAssetStoreConformance, runStoreConformance } from '@vandracms/connector-testkit'
import { myAssets, myStore } from '../src/index.js'
import { testConfig } from './config.js'

runStoreConformance(() => myStore(testConfig))
runAssetStoreConformance(() => myAssets(testConfig))
```

The factory is called once per check and must return a new, empty store. The suite is registered with Vitest, which is a peer dependency. `@vandracms/connector-testkit/checks` has the same checks with no test runner: `checkStore(factory)` and `checkAssetStore(factory)` return a report.

## What it checks

| Group                           | Checks                                                                                                                                                                                                                                                                             |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Interface                       | `name`, `apiVersion`, a boolean for every capability, the required methods, and that each optional method is present exactly when its capability is declared                                                                                                                       |
| Reads                           | Starts empty, `get` order and nulls, `list` by type and for all types, exact round trip of every JSON shape, returned documents are copies                                                                                                                                         |
| Writes                          | `_rev` assigned and returned, `_updatedAt` and `_updatedBy` kept as written, `already_exists`, `not_found`, `ifRev` conflicts with `currentRev`, whole-document replace, delete, order within a write, stop at the first failure, atomic or partial failure as `transactions` says |
| Drafts                          | Separate copies and revisions per perspective, publish and unpublish, or refusal of draft writes when `drafts` is off                                                                                                                                                              |
| History, watch, version, search | Each run only when declared                                                                                                                                                                                                                                                        |
| References                      | `referencing`, when the store has it: references at any depth, kept current by replace and delete, one perspective at a time                                                                                                                                                       |
| Query                           | `{ from }` must be answered. Other queries may return `Unsupported`, but an answer must be right, including a top-level `_status` in the draft perspective. A store with `bind` is given the kit's own schema first, as core would give it the project's                           |
| Assets                          | Bytes kept exactly from a `Uint8Array` or a stream, missing keys, repeated puts, delete, `url`, the upload request from `signedUploadUrl` when declared, `stat` when present, `publish` and `unpublish` when `staging` is declared                                                 |

`concurrentWriters` cannot be tested from one process. The kit records the claim in the capability table and does not verify it.

## The capability table

`runStoreConformance` prints the table for the store's README after the suite. Pass `printCapabilities: false` to turn it off, or call `capabilityTable(store.capabilities)` yourself.

## Design decisions

These are the settled decisions that matter inside this package. What Vandra promises to the people who use it is in the [specification](../../spec/README.md), here [section 06](../../spec/06-connectors.md). Where the two differ, the specification is right and this list has a bug.

1. A store without drafts may refuse a draft write by throwing or by returning `ok: false`. If it throws, nothing from that write may be applied.
2. Deleting a missing asset key is not an error.
3. `url` may return a root-relative path, for stores that serve files from the site itself.
4. `version` must hold still across reads and change on every successful write. A failed write may or may not change it.
5. A store using `contentRev` may give an unchanged document the same revision. The kit only requires a new revision when the content changes.
6. **Aggregates are checked through core's engine on every store**, against fixed rows, so a store without `query` is checked too and every store must give the same answer. A store that declares `aggregate` is also asked directly, and must answer with `groups` or `Unsupported`.
7. **`aggregate` may be left out of a store's capabilities**, which means false. It came after the first store interface, and a store written before it still passes.
