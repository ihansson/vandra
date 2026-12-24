# @vandracms/preview

Live preview and click to edit for a site that shows Vandra content (spec section 09, "Live preview" and "Seeing where content comes from"). It runs in the browser, on the preview page only, and has no framework in it. Framework adapters are subpaths.

```ts
// Any site: one call on the preview page.
import { enablePreview } from '@vandracms/preview'
enablePreview({ server: 'http://127.0.0.1:4321' })
```

```tsx
// Next.js: in the root layout, while previewing.
import { VandraPreview } from '@vandracms/preview/next'
{
  preview ? <VandraPreview server="http://127.0.0.1:4321" /> : null
}
```

What it does:

- **Updates the page in place** when content changes. Inside the Studio's preview pane the Studio tells the page after each save. Anywhere else, with `server` set, the page listens to the server's change feed, `GET /v1/events`. The default refresh fetches the page again and morphs the document to match, keeping every node that did not change; the Next.js adapter calls `router.refresh()` instead.
- **Click to edit**, when the page's queries ask for source markers with `createClient({ ..., stega: true })`. Marked text is outlined under the pointer with its type and field, and a click opens that field in the Studio. A switch in the corner turns it off, so the page's links work; Alt does the other thing for one click.

| Option        | What it does                                                                                           |
| ------------- | ------------------------------------------------------------------------------------------------------ |
| `refresh`     | Brings the page up to date, given `{ ids }`. Defaults to `morphPage()`. Calls never overlap            |
| `server`      | The Vandra server, for the change feed when the page was not opened from the Studio                    |
| `studio`      | Where click to edit opens fields outside the Studio. Defaults to `<server>/studio/`                    |
| `token`       | A preview token for the change feed. Defaults to the page URL's `vandra-preview` parameter             |
| `overlay`     | Click to edit. On by default, shown only when the page has marked text                                 |
| `settleMs`    | How long to wait after a change before refreshing. 120 by default; 0 suits a site that reads over HTTP |
| `handshakeMs` | How long to wait for the Studio to answer before using the change feed. 1500 by default                |
| `onError`     | Told when a refresh fails. Defaults to `console.error`                                                 |

| Piece         | Entry points                                                           | Source            |
| ------------- | ---------------------------------------------------------------------- | ----------------- |
| Live preview  | `enablePreview`                                                        | `src/live.ts`     |
| The morph     | `morphPage`, `morphDocument`, `morphChildren`, `KEEP_ATTRIBUTE`        | `src/morph.ts`    |
| Click to edit | `createOverlay`                                                        | `src/overlay.ts`  |
| Messages      | `PROTOCOL`, `isPageMessage`, `isStudioMessage`, `editRoute`            | `src/protocol.ts` |
| Markers       | `stegaClean`, `stegaSources`, `hasStega`, from `@vandracms/core/stega` | core              |
| Next.js       | `VandraPreview`                                                        | `src/next.tsx`    |

A page whose content is drawn in the browser from data, rather than rendered on the server, passes its own `refresh` that loads its data again: `enablePreview({ server, refresh: () => queryClient.invalidateQueries() })`.

The server must let the page listen: the page's origin is `preview.origin` in the config, or one of `origins`.

## Design decisions

These are the settled decisions that matter inside this package. What Vandra promises to the people who use it is in the [specification](../../spec/README.md), here [section 09](../../spec/09-content-lifecycle.md). Where the two differ, the specification is right and this list has a bug.

1. **The Studio is asked first.** A framed page, or one opened by another window, says `ready` and waits `handshakeMs` for `hello`. Only a page nobody answers for opens the change feed, so a page in the pane never refreshes twice for one save.
2. **Messages go to the window that framed or opened the page, with target `*`.** They carry document ids, paths and the page's own URL, nothing a page shown to an editor does not already show. Each side listens only to the other window (`event.source`), so other frames and windows cannot drive either.
3. **The morph keeps nodes by position and tag, and by `id` where there is one.** Elements are never replaced when they can be changed, so scroll, focus, `<details>` state and event listeners survive. A focused form control keeps what the person typed. Scripts already in the page are kept and not run again. `data-vandra-keep` leaves an element and its contents alone.
4. **In the head, only the title, `meta` tags and new stylesheets change.** Replacing the head would reload styles and flash.
5. **The overlay lives in a shadow root on `<html>`, outside `<body>`**, so the site's CSS cannot reach it, it cannot reach the site, and neither the morph nor a framework's render of `<body>` removes it.
6. **The element marked is the text node's parent**, or the element whose `alt`, `title`, `aria-label` or `placeholder` carries the marker. A click anywhere inside it, a link included, opens the field. The nearest marked ancestor wins, so nested text leads to the innermost field.
7. **Outside the Studio, fields open in one named window, `vandra-studio`**, so repeated clicks reuse one Studio tab.
8. **The Next.js adapter keeps its effect for the life of the layout.** Props are read through a ref when a change comes in, so a re-render (which `router.refresh()` itself causes) does not reconnect.
9. **`settleMs` is there for local files.** A site that reads `content/` in its own process hears of a save from a file watcher a few milliseconds after the server answers the Studio. Refreshing at once could render the old content.
10. **The overlay is ink with a light halo, not a colour.** It draws on someone else's site, where any colour may clash or vanish. An ink outline and tag with a white halo around them hold on a light page (the ink shows) and on a dark one (the halo shows), and keep to the Studio's rule of no key colour. The switch is the same: white with ink when off, ink with white when on, with a filled dot when on so the state is not only light and dark. In forced colours they use `Highlight`.
11. **A page in the Studio says `location` when its address changes without a load**, as a client-side router does (the Navigation API's `navigatesuccess` where there is one, else `popstate` and `hashchange`), so the pane's address line follows. A load says `ready` with its address, as before. The Studio never asks the page to move: the frame shares its history with the Studio's own routes, so the pane loads the frame afresh instead (see the Studio's README).
