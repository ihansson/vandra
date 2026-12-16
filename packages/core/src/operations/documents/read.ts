import type { Query, QueryResponse } from '../../query/form.js'
import { validateDocument } from '../../validation/index.js'
import { READ_DOCUMENTS } from '../access.js'
import { defineOperation } from '../define.js'
import { s } from '../input.js'
import { outgoing, richTextInput } from './markdown.js'
import { expectedTypeInput, idInput, readDocumentOutput } from './schemas.js'
import { assertType, loadCopies, readableIds } from './shared.js'

const queryInput = s.custom<Query>({
  jsonSchema: {
    type: 'object',
    description: 'A query in the JSON query form. It is checked against the schema.',
    properties: {
      from: {
        description: 'A type name, or a list of type names.',
        anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }],
      },
      where: {
        type: 'object',
        description:
          'A filter. Keys are field names or $and, $or, $not. Values are a bare value or operators: eq, ne, in, nin, lt, lte, gt, gte, contains, startsWith, exists.',
      },
      select: {
        type: 'object',
        description:
          'The fields to return. true for a field, "*" for all, a nested selection to follow a reference.',
      },
      orderBy: {
        type: 'array',
        items: {
          type: 'object',
          properties: { field: { type: 'string' }, direction: { type: 'string', enum: ['asc', 'desc'] } },
          required: ['field'],
        },
      },
      limit: { type: 'integer', minimum: 0 },
      offset: { type: 'integer', minimum: 0 },
      cursor: { type: 'string', description: 'The cursor from a previous response.' },
      locale: { type: 'object', properties: { code: { type: 'string' } }, required: ['code'] },
      perspective: {
        type: 'string',
        enum: ['published', 'draft'],
        description: 'Defaults to published. draft needs the permission to read drafts.',
      },
      search: { type: 'string' },
      count: { type: 'boolean', description: 'Also return the total number of matches.' },
      raw: { type: 'boolean', description: 'Return asset fields as stored.' },
      richText: {
        type: 'string',
        enum: ['markdown'],
        description: 'Return selected rich text fields as Markdown strings, as stored.',
      },
      aggregate: {
        type: 'object',
        description:
          'Return counts and figures instead of documents: items become { group, count, sum?, avg?, min?, max? }. One type in from, and no select, search, count, raw or richText. orderBy then names count, group.<field> or a measure such as sum.<field>, and limit counts groups (1000 unless given).',
        properties: {
          groupBy: {
            type: 'array',
            description:
              'Top-level string, number, boolean, date, datetime, enum or single reference fields, or _createdAt and _updatedAt. A date or datetime can be { field, by } with by year, month or day, in UTC. Omit for one row over every match.',
            items: {
              anyOf: [
                { type: 'string' },
                {
                  type: 'object',
                  properties: {
                    field: { type: 'string' },
                    by: { type: 'string', enum: ['year', 'month', 'day'] },
                  },
                  required: ['field'],
                },
              ],
            },
          },
          sum: { type: 'array', items: { type: 'string' }, description: 'Number fields to add up.' },
          avg: { type: 'array', items: { type: 'string' }, description: 'Number fields to average.' },
          min: {
            type: 'array',
            items: { type: 'string' },
            description: 'Number fields to take the least of.',
          },
          max: {
            type: 'array',
            items: { type: 'string' },
            description: 'Number fields to take the greatest of.',
          },
        },
      },
    },
    required: ['from'],
  },
  check: (value) =>
    typeof value === 'object' && value !== null && !Array.isArray(value)
      ? undefined
      : 'A query must be an object with "from".',
})

export const query = defineOperation({
  name: 'documents.query',
  description:
    'Run a query in the JSON query form: filter, sort, page and select fields across one or more document types, following references, or with aggregate count and sum the matches of one type by group, such as posts per month. Returns { items, count?, cursor? }.',
  input: queryInput,
  output: s.custom<QueryResponse>({
    jsonSchema: {
      type: 'object',
      properties: { items: { type: 'array' }, count: { type: 'integer' }, cursor: { type: 'string' } },
      required: ['items'],
    },
  }),
  permission: READ_DOCUMENTS,
  mutates: false,
  idempotent: true,
  readsDrafts: (input) => input.perspective === 'draft',
  // The read rule is merged into the query before it runs, so pages and counts are correct.
  run: (ctx, input) => ctx.engine.execute(input, ctx.reading),
})

export const get = defineOperation({
  name: 'documents.get',
  description:
    'One document by id, as stored, in a chosen perspective. The draft perspective returns the draft where one exists and the published copy otherwise, with _status and, when it does not yet pass complete validation, _incomplete. Returns null when the document does not exist or cannot be read.',
  input: s.object({
    id: idInput(),
    type: expectedTypeInput(),
    perspective: s.enum(['published', 'draft']).optional().describe('Defaults to published.'),
    richText: richTextInput(),
  }),
  output: s.object({ document: readDocumentOutput }),
  permission: READ_DOCUMENTS,
  mutates: false,
  idempotent: true,
  readsDrafts: (input) => input.perspective === 'draft',
  async run(ctx, input) {
    const perspective = input.perspective ?? 'published'
    const [copies] = await loadCopies(ctx, [input.id])
    const doc = perspective === 'draft' ? copies?.current : copies?.published
    if (!doc) return { document: null }
    if (!(await readableIds(ctx, [doc], perspective)).has(doc._id)) return { document: null }
    assertType(doc, input.type)
    if (perspective !== 'draft') return { document: await outgoing(ctx, doc, input.richText) }
    const complete = await validateDocument(ctx.schema, doc, { level: 'complete', lookups: ctx.lookups })
    return {
      document: {
        ...(await outgoing(ctx, doc, input.richText)),
        _status: copies?.draft ? 'draft' : 'published',
        ...(complete.ok ? {} : { _incomplete: true as const }),
      },
    }
  },
})
