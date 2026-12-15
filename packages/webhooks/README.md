# @vandra/webhooks

Signed HTTP callbacks on document events (spec sections 08 and 09). The usual use is to rebuild a static site when something is published in the database mode, or to tell a search index or a cache that a document changed. In the git-backed modes the commit is the trigger and no webhook is needed.

```ts
// vandra.config.ts
import { webhooks } from '@vandra/webhooks'

export default defineConfig({
  schema,
  store,
  plugins: [
    tokenAuth(),
    webhooks({
      endpoints: [
        // A deploy hook url is its own secret, so it is sent unsigned.
        { name: 'rebuild', url: process.env.DEPLOY_HOOK_URL!, secret: false, publishedOnly: true },
        { name: 'search', url: 'https://search.example.com/vandra', secret: process.env.WEBHOOK_SECRET! },
      ],
    }),
  ],
})
```

Each change a signed endpoint wants becomes one delivery, and an unsigned endpoint gets one delivery for each operation, listing its changes: written to the outbox before the operation returns, then sent as a `POST` with a JSON body, and retried until the receiver answers 2xx or the retries run out.

## The request

The body has the [Standard Webhooks](https://www.standardwebhooks.com/) shape, `{ type, timestamp, data }`:

```json
{
  "type": "document.published",
  "timestamp": "2026-12-15T10:00:00.000Z",
  "data": {
    "type": "document.published",
    "id": "hello",
    "documentType": "post",
    "rev": "...",
    "operation": "documents.publish",
    "actor": "github:1",
    "time": "2026-12-15T10:00:00.000Z",
    "before": { "draft": { "...": "..." }, "published": null },
    "after": { "draft": null, "published": { "...": "..." } }
  }
}
```

`include: 'summary'` leaves out `before` and `after`.

An endpoint with `batch` on gets one request for each operation instead, however many documents it changed. That is the default for an unsigned endpoint, so publishing twenty documents starts one rebuild:

```json
{
  "type": "documents.changed",
  "timestamp": "2026-12-15T10:00:00.000Z",
  "data": {
    "operation": "documents.publish",
    "actor": "github:1",
    "changes": [{ "type": "document.published", "id": "hello", "...": "..." }]
  }
}
```

Each entry of `changes` is what `data` holds in a single request. The log names the first document of the list.

Headers: `webhook-id` (the delivery's id, the same on every retry), `webhook-timestamp` (seconds) and `webhook-signature` (`v1,<base64 HMAC-SHA256 of "<id>.<timestamp>.<body>">`). Any Standard Webhooks library verifies them, and so does this package, with nothing else from Vandra:

```ts
import { verifyWebhook } from '@vandra/webhooks/verify'

export async function POST(request: Request) {
  const { payload } = await verifyWebhook({
    secret: process.env.WEBHOOK_SECRET!,
    headers: request.headers,
    body: await request.text(),
  })
  // ...
}
```

`generateSecret()` makes a `whsec_` secret. A plain string of at least 32 characters works too.

## Endpoint options

| Option          | Default        | What it does                                                                                     |
| --------------- | -------------- | ------------------------------------------------------------------------------------------------ |
| `name`          | required       | Names the endpoint in the log. Lowercase letters, digits and `-`                                 |
| `url`           | required       | `https://`, or `http://` to localhost                                                            |
| `secret`        | required       | A secret, a list while rotating (each signs), or `false` to send unsigned                        |
| `events`        | all five       | `document.created`, `.updated`, `.published`, `.unpublished`, `.deleted`                         |
| `types`         | the site's own | Document types to send. Types with a dot in the name (plugins', `vandra.asset`) only when listed |
| `publishedOnly` | `false`        | Only changes to the published copy. Right for rebuilds                                           |
| `include`       | `full`         | `full` sends both copies before and after, `summary` the event alone                             |
| `headers`       | none           | Extra request headers                                                                            |
| `filter`        | none           | `(event) => boolean`, a last say                                                                 |
| `batch`         | unsigned: on   | One request for each operation, listing its changes, in place of one for each changed document   |

## Plugin options

| Option        | Default          | What it does                                                              |
| ------------- | ---------------- | ------------------------------------------------------------------------- |
| `outbox`      | `memoryOutbox()` | Where deliveries wait. `storeOutbox()` keeps them in the site's own store |
| `delivery`    | `inline`         | `inline` sends before the operation returns; `background` sends after     |
| `timeout`     | `5000`           | Milliseconds to wait for a receiver                                       |
| `retryDelays` | see below        | Seconds before each retry                                                 |
| `retryTimer`  | `true`           | Retry from a timer in this process                                        |
| `keepDays`    | `7`              | Days to keep delivered and failed deliveries in the log                   |

Retries wait 5 s, 5 min, 30 min, 2 h, 5 h, 10 h and 10 h: eight attempts over about 28 hours.

## Operations

All need `webhooks.manage`, which the default policy gives to people and `write` tokens.

| Operation             | What it does                                                                         |
| --------------------- | ------------------------------------------------------------------------------------ |
| `webhooks.deliver`    | Send what is due: retries, and anything a stopped process left. Call it from a cron  |
| `webhooks.deliveries` | The log, newest first, by `status`, `endpoint` or `documentId`. Bodies are not shown |
| `webhooks.redeliver`  | `{ id }`. Send one again now, same id and body, retries starting over                |
| `webhooks.endpoints`  | Names, hosts, filters and whether each is signed. Never the full url or the secret   |

## On a serverless host

A timer does not outlive a function call, and memory does not outlive the function. Keep deliveries in the store and call `webhooks.deliver` on a schedule:

```ts
// vandra.config.ts
webhooks({ endpoints, outbox: storeOutbox() })

// schema.ts
import { webhooksSchema } from '@vandra/webhooks/schema'
export default defineSchema({ types, plugins: [webhooksSchema()] })
```

`storeOutbox()` uses the config's `store`, which the plugin hands it at startup.

With `delivery: 'background'`, pass the platform's `waitUntil` to the server so the function stays alive until the request is made: `createHandler(config, { waitUntil })` with `waitUntil` from `@vercel/functions`, or `handler(request, ctx)` on Cloudflare.

Then, from any scheduler with a `write` token (a Vercel cron, a GitHub Actions schedule):

```sh
curl -X POST https://cms.example.com/v1/op/webhooks.deliver \
  -H "authorization: Bearer $VANDRA_TOKEN" -H 'content-type: application/json' -d '{}'
```

## Design decisions

These are the settled decisions that matter inside this package. What Vandra promises to the people who use it is in the [specification](../../spec/README.md), here [section 08](../../spec/08-plugins-and-auth.md) and [section 09](../../spec/09-content-lifecycle.md). Where the two differ, the specification is right and this list has a bug.

1. **Built on `committed`, not `after`.** A `committed` hook hears about every change once the store has it, with both copies, also when the operation fails after writing (core operations decision 67). An `after` hook misses those.
2. **Standard Webhooks for the body and the signature**, so receivers can use an existing library in any language, and a secret rotates by signing with both for a while.
3. **Outbox first, then send.** The delivery is in the outbox before the caller hears back, so an acknowledged write never loses its webhook once the outbox is durable. The memory outbox is the default because it needs nothing; a restart loses what was waiting. `storeOutbox()` survives restarts.
4. **`inline` delivery is the default**: the operation waits for the receivers, at most `timeout`, all endpoints at once. It is the only mode that works on a serverless host without a schedule. It also means a slow receiver slows publishing. `background` is for a server that keeps running, or a serverless host that passes `waitUntil`.
5. **A secret is required**, or an explicit `secret: false` for a url that is its own secret (Netlify and Vercel deploy hooks, Cloudflare Pages deploy hooks). Unsigned is never the result of a forgotten line, as with `auth: 'none'`.
6. **Every non-2xx answer is retried**, 4xx included, as Svix and most senders do: a receiver that is misconfigured is often fixed within the retry window. Redirects are not followed and count as failures.
7. **One delivery per endpoint per changed document for a signed endpoint, and one per operation for an unsigned one** (`batch`). Publishing twenty documents sends a rebuild hook one request. Signed endpoints keep one event for each request, as Standard Webhooks receivers expect, unless they set `batch: true`.
8. **Plugin and core types are left out unless listed**, so a stored token, a migration record or an asset upload does not trigger a rebuild. Any type name with a dot counts.
9. **The log never shows a body**, since a full body can hold drafts. `webhooks.endpoints` shows only the host, since a deploy hook's path is its secret.
10. **A claim is a lease.** A process sending a delivery holds it for `timeout` plus 30 s. If the process dies, the next `webhooks.deliver` after that sends it. A receiver may then get a delivery twice and should dedupe on `webhook-id`. With the store outbox the claim is a conditional write, so two processes never claim the same delivery at once.
11. **The store outbox writes to the store directly**, not through operations, so that recording a delivery never runs other plugins' hooks or access rules. These writes have no history and fire no hooks. The plugin's access rules hide `webhooks.delivery` documents from every actor but `system:webhooks`.
12. **No ordering across retries.** A delivery that is retried can arrive after a later one for the same document. `data.rev` and `timestamp` tell a receiver which is newer.
13. **Old entries are pruned by `webhooks.deliver`**, after `keepDays`. The memory outbox also keeps at most 1000 entries.

## Not done

- Coalescing across operations: two publishes a second apart are still two requests.
- A Studio screen for the log. The operations are there for it.
- A docs page. It belongs with the guides.
