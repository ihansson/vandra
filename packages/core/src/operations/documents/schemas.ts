/** Input and output pieces the document operations share. */
import type { DraftStatusFields, StoredDocument } from '../../document.js'
import type { PatchStep } from '../../patch.js'
import type { ValidationIssue } from '../../validation/index.js'
import { type JsonSchema, s } from '../input.js'

function isPlain(value: unknown): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export const idInput = () => s.string().min(1).max(128)

/** The type the caller expects the document to be. A document of another type is refused. */
export const expectedTypeInput = () =>
  s
    .string()
    .optional()
    .describe('The type you expect the document to be. If it is another type, the call is refused.')

export const documentOutput = s.custom<StoredDocument>({
  jsonSchema: {
    type: 'object',
    description: 'A document as stored: system fields (_id, _type, _rev, ...) and the fields of its type.',
    additionalProperties: true,
  },
})

export const readDocumentOutput = s.custom<(StoredDocument & DraftStatusFields) | null>({
  jsonSchema: {
    type: ['object', 'null'],
    description: 'The document, or null when it does not exist or cannot be read.',
    additionalProperties: true,
  },
})

/** The user fields of a document, as `documents.create` takes them. */
export const fieldsInput = s.custom<Record<string, unknown>>({
  jsonSchema: {
    type: 'object',
    description:
      'Field values by field name, as the schema defines them. Leave out system fields (those starting with "_").',
    additionalProperties: true,
  },
  check: (value) => (isPlain(value) ? undefined : 'Expected an object of field values.'),
})

const pathSchema: JsonSchema = {
  type: 'array',
  description:
    'Field names and { "_key": "..." } selectors. Array items are addressed by key, never by position.',
  items: {
    anyOf: [
      { type: 'string' },
      { type: 'object', properties: { _key: { type: 'string' } }, required: ['_key'] },
    ],
  },
}

const step = (name: string, description: string, properties: JsonSchema, required: string[]): JsonSchema => ({
  type: 'object',
  description,
  properties: {
    [name]: {
      type: 'object',
      properties: { path: pathSchema, ...properties },
      required: ['path', ...required],
    },
  },
  required: [name],
  additionalProperties: false,
})

const expectSchema: JsonSchema = {
  description:
    'The value you believe you are replacing. null means the field was absent. With it, your change merges with concurrent edits to other fields.',
}

export const patchStepsInput = s.custom<PatchStep[]>({
  jsonSchema: {
    type: 'array',
    description: 'Steps applied in order to one document.',
    items: {
      anyOf: [
        step('set', 'Set the value at a path.', { value: {}, expect: expectSchema }, ['value']),
        step('unset', 'Remove the field at a path.', { expect: expectSchema }, []),
        step(
          'insert',
          'Insert an item into the array at a path, before or after the item with the given _key, or at the end.',
          { value: {}, before: { type: 'string' }, after: { type: 'string' } },
          ['value'],
        ),
        step(
          'move',
          'Move the item with `key` within the array at a path.',
          { key: { type: 'string' }, before: { type: 'string' }, after: { type: 'string' } },
          ['key'],
        ),
        step(
          'remove',
          'Remove the item with `key` from the array at a path.',
          {
            key: { type: 'string' },
            expect: {
              type: 'object',
              description:
                'The item as you last saw it. With it, the removal is refused if someone else has changed the item since.',
            },
          },
          ['key'],
        ),
      ],
    },
  },
  check: (value) => (Array.isArray(value) ? undefined : 'Expected a list of patch steps.'),
})

export const issuesOutput = s.array(
  s.custom<ValidationIssue>({
    jsonSchema: {
      type: 'object',
      description: 'One failed check: where, which rule, at which level, and what was expected.',
      properties: {
        path: { type: 'array' },
        rule: { type: 'string' },
        level: { type: 'string', enum: ['structural', 'complete'] },
        message: { type: 'string' },
        expected: { type: 'string' },
      },
      required: ['path', 'rule', 'level', 'message'],
    },
  }),
)

/** Warnings from `.warn()` validators. They never block. */
export const warningsOutput = () =>
  issuesOutput.describe('Warnings from the schema. They never block saving or publishing.')

export const dryRunInput = () =>
  s.boolean().optional().describe('Check everything and return the result without writing.')
export const forceInput = (what: string) => s.boolean().optional().describe(what)
