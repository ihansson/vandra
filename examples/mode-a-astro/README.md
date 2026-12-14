# vandra-example-mode-a-astro

A site whose content lives in this repository, edited with [Vandra](https://github.com/vandra-cms/vandra). No account, server or database is needed.

```sh
npm run studio   # the Studio and API on http://127.0.0.1:4321
npm run dev      # the site on http://localhost:3000, in a second terminal
npm run build    # vandra check, then a static build
```

## Where things are

| Path               | What it is                                                     |
| ------------------ | -------------------------------------------------------------- |
| `schema.ts`        | The content model. Query types are inferred from it            |
| `vandra.config.ts` | Where content and uploads are kept                             |
| `content/`         | Published content, one JSON file per document. Commit it       |
| `public/media/`    | Published uploads. Commit them                                 |
| `.vandra/`         | Drafts, new uploads and cache, on this machine only. Ignored   |
| `.mcp.json`        | Lets a coding agent read and edit content through `vandra mcp` |

The site is an Astro project in `src/`. `src/lib/vandra.ts` reads the content, and `npm run build` writes a static site to `dist/`.

## Save, publish, deploy

| Step    | What happens                                | Where the content is                 |
| ------- | ------------------------------------------- | ------------------------------------ |
| Save    | The Studio saves a draft                    | `.vandra/drafts`, on this machine    |
| Publish | The draft is validated and becomes the file | `content/`, as an uncommitted change |
| Deploy  | You commit and push                         | The repository, then the live site   |

Drafts are never committed, so an unfinished page cannot reach the site. Run `npm run check` before you push: it validates every document and tells you how many drafts are still unpublished.

Uploads follow the same rule: a new upload waits in `.vandra/assets` and moves into `public/media/` when the first page that uses it is published, so commit `public/media/` together with `content/`.

## Changing the content model

Add a type or a field in `schema.ts`. The Studio picks it up on reload, and the frontend's queries are checked against it by TypeScript. `npm run check` lists documents that no longer fit.
