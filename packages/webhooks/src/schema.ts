/**
 * The schema half of `@vandracms/webhooks`: the document type that holds
 * deliveries, for the store outbox. Only needed with `outbox: storeOutbox()`:
 *
 * ```ts
 * import { webhooksSchema } from '@vandracms/webhooks/schema'
 * export default defineSchema({ types: [...], plugins: [webhooksSchema()] })
 * ```
 *
 * Only the plugin reads and writes these documents, so they do not appear in
 * the Studio, in queries or in tool lists.
 */
import { defineSchemaPlugin, defineType, f } from '@vandracms/core'

export const PLUGIN_NAME = 'webhooks'
export const PREFIX = 'webhooks'
export const DELIVERY_TYPE = 'webhooks.delivery'
/** The line the startup error asks for when the schema half is missing. */
export const SCHEMA_IMPORT = "import { webhooksSchema } from '@vandracms/webhooks/schema'"

export const DELIVERY_STATUSES = ['pending', 'delivered', 'failed'] as const
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number]

const deliveryType = defineType({
  name: DELIVERY_TYPE,
  description:
    'One webhook request, waiting, delivered or given up on. The body is sent byte for byte on every retry.',
  fields: {
    endpoint: f.string().required().describe('The name of the endpoint in the config.'),
    event: f.string().required().describe('The event type, such as document.published.'),
    documentId: f.string().required(),
    documentType: f.string().required(),
    body: f.string().required().describe('The JSON body that is sent.'),
    status: f.string().required().describe('pending, delivered or failed.'),
    attempts: f.number().required(),
    nextAttemptAt: f.datetime(),
    lastAttemptAt: f.datetime(),
    lastStatus: f.number().describe('The HTTP status of the last attempt, when there was a response.'),
    lastError: f.string(),
    deliveredAt: f.datetime(),
  },
})

export function webhooksSchema() {
  return defineSchemaPlugin({ name: PLUGIN_NAME, prefix: PREFIX, types: [deliveryType] })
}
