# Patches and conflicts

Applying patch steps and merging concurrent edits by expected values, as described in spec section 09. Everything here is pure. It takes the current document and returns a new one. Reading the document, validating the result against the schema, setting the system fields and issuing the `replace` belong to the `documents.patch` operation.

| Function             | What it does                                                                                      |
| -------------------- | ------------------------------------------------------------------------------------------------- |
| `applyPatch`         | Applies a `Patch` to the current copy under the revision rules. Throws `conflict` or `validation` |
| `applyPatchSteps`    | Applies steps with no revision check                                                              |
| `findPatchConflicts` | Lists what would conflict if the revision had moved, without applying anything                    |
| `lookupPath`         | Follows a path and says how far it got: found, absent, a missing item, or the wrong shape         |
| `getAtPath`          | The value at a path, or `undefined`                                                               |
| `valuesEqual`        | The comparison `expect` uses. Key order does not matter, array order does                         |

`applyPatch` returns `{ document, merged, changed }`. The document keeps its current `_rev`, which is the `ifRev` for the `replace` that stores it. If that `replace` reports a conflict, read the document again and call `applyPatch` again with the same patch.

A conflict error carries `details: { id, ifRev, currentRev, current, paths, conflicts }`. `ifRev` is left out when the patch sent none. Each conflict has the step index, the path, a reason (`no_expectation`, `changed`, `missing_item` or `duplicate_key`) and, where they apply, `expected` and `actual`, with `null` standing for absent.

## Design decisions

These are the settled decisions that matter inside this package. What Vandra promises to the people who use it is in the [specification](../../../../spec/README.md), here [section 09](../../../../spec/09-content-lifecycle.md). Where the two differ, the specification is right and this list has a bug.

1. **Each step is checked against the result of the steps before it**, not against the document as it was. For steps on different paths the two are the same. It lets one patch insert an item and then set a field inside it, or set the same field twice.
2. **A conflict lists every step that overlaps**, not only the first. Nothing is applied when any step conflicts.
3. **A step whose outcome is already in place is done, not a conflict.** This extends the spec's rule for `remove` to a `set` whose value is already there, an `unset` of a field that is already absent (or whose item is gone), and an `insert` of an item that is already there with the same `_key` and content. A retry after a lost response therefore merges with its own first attempt.
4. **A `set` inside an item that is gone is a conflict**, even with `expect: null`. The field is absent, but there is nowhere left to put the value.
5. **A target that does not exist is a `validation` error when the revision matched or no `ifRev` was sent.** The writer saw this revision, or claimed nothing about it, so the patch itself is wrong. The same problem after the revision moved is a `conflict`.
6. **`set` makes absent objects on the way to its path.** It never makes an array item. `insert` makes the array when it is absent and no anchor is named.
7. **`set` on an item path replaces the item and keeps its `_key`.** `unset` on an item path is rejected in favour of `remove`.
8. **`insert` and `move` with neither `before` nor `after` put the item at the end.**
9. **Objects inside arrays get a `_key` when they arrive without one**, for an inserted item and for arrays anywhere inside a `set` value. A repeated `_key` in one array is rejected.
10. **Top-level fields starting with `_` cannot be patched**, and neither can the `_key` of an item. Nested `_type` and `_ref` can.
11. **Values must be JSON with no `null` at any depth.** `set` with `null` is rejected and points to `unset`.
12. **`expect` is ignored when `ifRev` matches the current revision.** The writer saw this copy, so there is nothing to compare. When `ifRev` is left out, a step that carries `expect` is checked against the current value and fails with a `conflict` if it does not hold, as spec 09 now says. A step without `expect` is then last-writer-wins.
13. **`remove` takes an optional `expect`, the item as the writer saw it.** It is checked when the revision has moved and when no `ifRev` was sent. An item that is already gone still counts as done. A `remove` without `expect` goes through as before, so only a writer that states what it saw is protected.
14. **The value of `expect` on `remove` must be an object.** `null` has no meaning there, since a missing item is already "done".
15. **A failed `expect` with no `ifRev` is a `conflict`, and every other problem with such a patch stays a `validation` error** (decision 5).
