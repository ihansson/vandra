# RFC 0001: The conformance report

- Status: proposed, 15 December 2026
- Affects: `@vandracms/connector-testkit`, the community directory in `docs/`
- Spec: section 06 (conformance kit), section 11 (directory)

## Summary

A store or asset store package ships a `conformance.json` in its npm package: the outcome of the conformance kit for the exact version published. The community directory reads it and gives the package a badge when it says every check passed. This RFC fixes the file's format, and asks the kit to write it, so authors stop copying the helper from the docs.

## Why a file in the package

The spec says that connectors that pass the kit get a badge, and that listing is automatic. The directory cannot run the kit itself: most stores need a database, a bucket or an account to run, and running arbitrary packages from npm in the docs build is not something to do. So the package reports on itself, and the directory checks that the report fits the package. Anyone can run the kit to check the rest. The badge therefore reads "kit <version>: self-reported" and not "passes", so nobody takes it for a check the project made; a verified badge can follow for stores the project runs itself. This matches the spec's "listing is automatic and is not an endorsement".

The file goes in the package, not in a registry of our own, so it is versioned with the code it describes and nothing needs to be kept in sync.

## The format, version 1

```json
{
  "format": 1,
  "package": "vandra-store-kv",
  "version": "1.0.0",
  "kit": "1.0.0",
  "generatedAt": "2026-12-15T10:00:00.000Z",
  "reports": [
    {
      "kind": "store",
      "name": "kv",
      "passed": true,
      "apiVersion": 1,
      "capabilities": {
        "query": false,
        "transactions": false,
        "drafts": true,
        "history": false,
        "search": false,
        "watch": false,
        "version": false,
        "concurrentWriters": false
      },
      "counts": { "pass": 22, "fail": 0, "skip": 11 },
      "failures": []
    }
  ]
}
```

| Field                                    | Meaning                                                                                                          |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `format`                                 | `1`. A reader refuses formats it does not know                                                                   |
| `package`, `version`                     | The package this report is for. The directory gives no badge when they do not match the published `package.json` |
| `kit`                                    | The version of `@vandracms/connector-testkit` that ran                                                           |
| `generatedAt`                            | When it ran, as an ISO time                                                                                      |
| `reports`                                | One entry per store and asset store the package exports. A package may export both                               |
| `reports[].kind`                         | `store` or `assets`                                                                                              |
| `reports[].name`                         | The store's `name`                                                                                               |
| `reports[].passed`                       | No check failed. Skipped checks are capabilities the store does not declare                                      |
| `reports[].apiVersion`                   | Document stores only: the store's `apiVersion`                                                                   |
| `reports[].capabilities`                 | As the store declares them, for the directory to show                                                            |
| `reports[].counts`, `reports[].failures` | What ran, and what failed with its message                                                                       |

The badge is given when the format is known, `package` and `version` match, there is a report of the package's kind (from its name, `vandra-store-*` or `vandra-assets-*`), every report passed, and a document store's `apiVersion` is the current `STORE_API_VERSION`. The rules are `badgeOf` in `docs/src/lib/directory.ts`, with tests.

## What the kit should add

Today the guide "Publish a package" gives a helper of about 80 lines, `docs/examples/store/conformance-file.ts`, built on `checkStore` and `checkAssetStore` from `@vandracms/connector-testkit/checks`. It has to read the kit's version from `node_modules`, because the kit exports no version. Proposed, for the stream that owns the kit:

1. **`conformanceFile({ pkg, stores, assets })`** in `@vandracms/connector-testkit/checks`, returning the format above with `kit` filled in by the kit itself.
2. **`writeConformance(options, dir)`** that reads `package.json` from `dir` and writes `conformance.json` beside it.
3. **A `vandra-conformance` bin**, or a `vandra conformance` CLI command, for `prepublishOnly`.
4. **`checkStore` binds the kit's schema**, as `runStoreConformance` does (`store.bind?.({ schema: KIT_SCHEMA })`). It does not today, so a store that pushes queries down can answer differently under `checkStore` than under the test suite.

Once these land, the guide drops its helper and calls the kit.

## Not in this RFC

- Signing reports, or a hosted runner that re-checks them. A report is a claim by the author, as the README is.
- Badges for plugins. There is no kit for them.
- Keeping a history of reports per version. The directory only looks at the latest version.

## Open questions

- The badge address uses the docs site's domain, which is not chosen yet (spec section 13, item 14).
- Whether `kit` should have to be within one major version of the current kit for the badge. Until 1.0 there is only one.
