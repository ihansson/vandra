# {{name}}

A site whose content lives in this repository, edited with [Vandra](https://github.com/vandra-cms/vandra). No account, server or database is needed.

{{run}}

## Where things are

| Path               | What it is                                                     |
| ------------------ | -------------------------------------------------------------- |
| `schema.ts`        | The content model. Query types are inferred from it            |
| `vandra.config.ts` | Where content and uploads are kept                             |
| `content/`         | Published content, one JSON file per document. Commit it       |
| `public/media/`    | Uploaded files. Commit them                                    |
| `.vandra/`         | Drafts and cache, on this machine only. Ignored by git         |
| `.mcp.json`        | Lets a coding agent read and edit content through `vandra mcp` |

{{layout}}

## Save, publish, deploy

| Step    | What happens                                | Where the content is                 |
| ------- | ------------------------------------------- | ------------------------------------ |
| Save    | The Studio saves a draft                    | `.vandra/drafts`, on this machine    |
| Publish | The draft is validated and becomes the file | `content/`, as an uncommitted change |
| Deploy  | You commit and push                         | The repository, then the live site   |

Drafts are never committed, so an unfinished page cannot reach the site. Run `{{check}}` before you push: it validates every document and tells you how many drafts are still unpublished.

Uploads are different: a file is written to `public/media/` as soon as it is uploaded, and it is public once that folder is deployed, even while the page that uses it is a draft.

## Changing the content model

Add a type or a field in `schema.ts`. The Studio picks it up on reload, and the frontend's queries are checked against it by TypeScript. `{{check}}` lists documents that no longer fit.
