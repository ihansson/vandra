# @vandracms/store-memory

The in-memory document store (spec section 06). It keeps every document in the process and forgets them when the process ends. It is the reference implementation of the store interface: the smallest store that passes `@vandracms/connector-testkit`, and the one to read before writing your own.

```ts
import { createCore } from '@vandracms/core'
import { memoryStore } from '@vandracms/store-memory'

const core = createCore({ schema, store: memoryStore() })
```

Use it in tests, in examples and in a demo that should start empty every time. It is not for content you want to keep.

## Options

| Option         | Default | Meaning                                                                                                                    |
| -------------- | ------- | -------------------------------------------------------------------------------------------------------------------------- |
| `documents`    | `[]`    | Documents to start with, as published copies                                                                               |
| `drafts`       | `[]`    | Documents to start with, as draft copies                                                                                   |
| `capabilities` | all on  | Turn off `transactions`, `drafts`, `history`, `watch` or `version`, to exercise what core does for a store that lacks them |

The store returned also has `snapshot()`, which gives every copy it holds, for assertions in tests.

## What it declares

Transactions, drafts, history, watch and a version token. It does not run queries or search itself, so core's own query engine answers both from its index, as it does for the file store.

## Design decisions

- **No persistence, on purpose.** A store that wrote to disk would be a second file store. This one exists to show the interface with nothing else in the way.
- **Capabilities can be switched off.** Core has a fallback for each capability a store may lack, and the fallbacks need tests. Turning a capability off here is how core's own suite reaches them.
