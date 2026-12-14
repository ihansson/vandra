# The file store benchmark

This is the M1 benchmark of spec sections 06 and 12. It writes a content folder of 10,000 documents for a typical marketing site (posts with rich text, pages built from blocks, people, categories and assets), then measures a filtered, sorted query after warm-up, the memory the index takes, and how long the index takes to build. It also times the candidates for the on-disk cache of the index.

```bash
pnpm bench:store
```

The run fails when the criterion query takes more than 50 ms. Each engine measurement runs in its own process, so its memory figure is the index alone. Memory is the growth of the JavaScript heap after a forced collection.

## Results

Measured on 2026-12-14.

Node v24.22.3 on darwin arm64, Apple M2, 8 GB.

The content folder: 10,000 documents, 74.4 MB on disk, 7.6 kB a document on average.

### Queries after warm-up

| Query                                                   | Rows | Median   | 95th percentile | Note                                                                 |
| ------------------------------------------------------- | ---- | -------- | --------------- | -------------------------------------------------------------------- |
| Filtered, sorted, first 20, listing fields              | 20   | 1.97 ms  | 3.46 ms         | The M1 criterion                                                     |
| The same with a count and the author expanded           | 20   | 2.04 ms  | 5.07 ms         |                                                                      |
| The same returning whole documents, page already read   | 20   | 2.58 ms  | 9.92 ms         | Rich text comes from the cache of documents read back                |
| The same returning whole documents, page read from disk | 20   | 3.48 ms  | 5.59 ms         | 20 files are read for each run                                       |
| Filter through a reference, with a tag and a date range | 20   | 1.75 ms  | 2.14 ms         |                                                                      |
| People with their five newest posts                     | 20   | 0.44 ms  | 0.56 ms         | A reverse lookup for each of 20 rows                                 |
| Pages in German, sorted by title                        | 50   | 1.10 ms  | 1.30 ms         |                                                                      |
| Every post, sorted, no limit, listing fields            | 8000 | 24.7 ms  | 28.2 ms         | The whole type in one response                                       |
| Text search over every post                             | 20   | 383.2 ms | 421.1 ms        | Not a target. Reads every file, as the basic text match has no index |

### The index

|                                | Lean index | Index of whole documents |
| ------------------------------ | ---------- | ------------------------ |
| Memory after building          | 19.0 MB    | 93.7 MB                  |
| Memory for each document       | 1.94 kB    | 9.60 kB                  |
| Memory after the queries above | 22.3 MB    |                          |
| Time to build from the files   | 882 ms     | 467 ms                   |

### Writing

|                                              | Time    |
| -------------------------------------------- | ------- |
| Writing all 10,000 documents, 500 to a write | 1970 ms |
| One write of one document, with the lock     | 0.58 ms |

### Candidates for the on-disk cache of the index

Reading and reducing every file took 386 ms. Checking the size and time of all 10,000 files, which a cache needs to know it is current, took 48 ms.

| Format                       | Size   | Write   | Read    |
| ---------------------------- | ------ | ------- | ------- |
| One JSON file                | 6.7 MB | 15.0 ms | 17.0 ms |
| JSON lines, one row per line | 6.7 MB | 25.4 ms | 19.1 ms |
| V8 serialisation             | 6.2 MB | 15.5 ms | 18.9 ms |

## What the numbers say

- **The 50 ms target is met with room to spare.** The criterion query takes about 2 ms. Returning all 8,000 posts in one sorted response takes about 25 ms.
- **The lean index is about a fifth of the size of an index of whole documents**, 1.9 kB a document against 9.6 kB. What remains is scalar fields, references and the maps that find documents by type and by reference. It grows with the number of documents and with the length of their scalar fields, and not with rich text or blocks.
- **Whole documents cost one file read each.** A page of 20 read from disk adds about 1.5 ms.
- **Building the lean index takes longer than building the whole one**, about 0.9 s against 0.5 s with the files in the system's cache. Reducing each document is extra work at start-up. This was not looked into further.
- **Text search reads every file**, about 0.4 s for 8,000 posts. It is the basic text match the spec allows for stores without search, and it is the one query here that does not scale.

## The on-disk cache format

The spec leaves the format of the cache in `.vandra/cache` to this benchmark. The three candidates read back in 17 to 19 ms and differ by less than the noise between runs. The cache also has to check that it is current, which means looking at the size and time of every file: about 50 ms. So a cached start is about 70 ms against 400 to 900 ms for a build from the files.

The choice is **one JSON file**: the rows of the lean index with the size and modification time of the file each came from. V8 serialisation is no faster, is tied to Node and can change between Node versions. JSON lines gain nothing at this size.

The cache is not built yet. Half a second at start-up for 10,000 documents does not need it in `vandra dev`. It matters for static builds that start many worker processes, and is best added when the first starter shows that cost.
