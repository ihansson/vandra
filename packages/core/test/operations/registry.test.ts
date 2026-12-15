import { describe, expect, it } from 'vitest'
import {
  builtinOperations,
  createRegistry,
  defineOperation,
  NO_CAPABILITIES,
  operationName,
  s,
  toolName,
} from '../../src/index.js'
import { editor, failure, readToken, setup } from './helpers.js'

describe('the input builder', () => {
  const input = s.object({
    documents: s.array(s.object({ id: s.string(), ifRev: s.string().optional() })).min(1),
    force: s.boolean().optional(),
  })

  it('accepts a valid value and returns it', () => {
    const value = { documents: [{ id: 'a' }], force: true }
    expect(input.parse(value)).toBe(value)
  })

  it('reports every problem with its path', () => {
    const issues = input.issues({ documents: [{ id: 1, extra: true }], force: 'yes' })
    expect(issues.map((issue) => [issue.path.join('.'), issue.rule])).toEqual([
      ['documents.0.extra', 'unknown_field'],
      ['documents.0.id', 'type'],
      ['force', 'type'],
    ])
    expect(input.issues({ documents: [] })[0]).toMatchObject({ path: ['documents'], rule: 'min' })
    expect(input.issues({})[0]).toMatchObject({ path: ['documents'], rule: 'required' })
    expect(input.issues({ documents: [{ id: 'a', ifRev: null }] })[0]).toMatchObject({ rule: 'type' })
  })

  it('throws the structured validation error', () => {
    expect(() => input.parse({ documents: 'x' })).toThrowError(
      expect.objectContaining({ code: 'validation', path: ['documents'] }),
    )
  })

  it('produces JSON Schema for tool definitions', () => {
    expect(input.toJSONSchema()).toEqual({
      type: 'object',
      properties: {
        documents: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            properties: { id: { type: 'string' }, ifRev: { type: 'string' } },
            required: ['id'],
            additionalProperties: false,
          },
        },
        force: { type: 'boolean' },
      },
      required: ['documents'],
      additionalProperties: false,
    })
  })
})

describe('the operation registry', () => {
  const noop = (name: string) =>
    defineOperation({
      name,
      description: 'Does nothing.',
      input: s.object({}),
      output: s.object({}),
      permission: name,
      mutates: false,
      run: async () => ({}),
    })

  it('rejects names that would not map to a tool name and back', () => {
    for (const name of ['publish', 'documents.discard_draft', 'documents..x', '1.x', 'documents.'])
      expect(() => noop(name)).toThrowError(expect.objectContaining({ code: 'invalid_schema' }))
    expect(toolName('documents.discardDraft')).toBe('documents_discardDraft')
    expect(operationName('documents_discardDraft')).toBe('documents.discardDraft')
  })

  it('maps every built-in operation to a distinct tool name', () => {
    const tools = builtinOperations.map((operation) => toolName(operation.name))
    expect(new Set(tools).size).toBe(tools.length)
    for (const operation of builtinOperations)
      expect(operationName(toolName(operation.name))).toBe(operation.name)
  })

  it('rejects an operation defined twice', () => {
    expect(() =>
      createRegistry([noop('seo.audit'), noop('seo.audit')], { capabilities: NO_CAPABILITIES }),
    ).toThrow(/twice/)
  })

  it('leaves out operations the store cannot support', async () => {
    const { core, ed } = setup({ capabilities: { drafts: false, history: false } })
    const names = core.operations.list().map((operation) => operation.name)
    expect(names).toContain('documents.patch')
    for (const name of [
      'documents.publish',
      'documents.unpublish',
      'documents.discardDraft',
      'documents.history',
    ])
      expect(names).not.toContain(name)
    expect(
      core.operations.unavailable().find((entry) => entry.name === 'documents.publish')?.missing,
    ).toEqual(['drafts'])
    const error = await failure(ed.call('documents.publish', { documents: [{ id: 'a' }] }))
    expect(error.code).toBe('unsupported')
    expect((await failure(ed.call('documents.nothing', {}))).code).toBe('not_found')
  })

  it('describes operations for surfaces, with annotations and schemas', () => {
    const { core } = setup()
    const info = core.operations.describe().find((entry) => entry.name === 'documents.unpublish')!
    expect(info).toMatchObject({
      tool: 'documents_unpublish',
      mutates: true,
      destructive: true,
      idempotent: true,
      permission: 'documents.unpublish',
    })
    expect(info.input).toMatchObject({ type: 'object', required: ['id'] })
    for (const entry of core.operations.describe()) expect(entry.description.length).toBeGreaterThan(20)
  })

  it('lists only the operations an actor may run', () => {
    const { core } = setup()
    expect(core.operationsFor(readToken).map((entry) => entry.name)).toEqual([
      'schema.get',
      'system.capabilities',
      'system.info',
      'system.permissions',
      'documents.query',
      'documents.get',
      'documents.translations',
      'documents.usedBy',
    ])
    expect(core.operationsFor(editor).length).toBe(core.operations.list().length)
  })

  it('registers plugin operations, but not under a prefix core keeps', async () => {
    const audit = defineOperation({
      name: 'seo.audit',
      description: 'Counts the documents of a type.',
      input: s.object({ type: s.string() }),
      output: s.object({ count: s.number() }),
      permission: 'seo.audit',
      mutates: false,
      async run(ctx, input) {
        const found = (await ctx.call('documents.query', { from: input.type, count: true })) as {
          count: number
        }
        return { count: found.count }
      },
    })
    const { ed } = setup({ config: { operations: [audit] } })
    expect(await ed.call('seo.audit', { type: 'person' })).toEqual({ count: 0 })
    expect(() => setup({ config: { operations: [noop('documents.audit')] } })).toThrow(/belongs to core/)
  })

  it('checks input before running and reports where it is wrong', async () => {
    const { ed } = setup()
    const error = await failure(ed.call('documents.get', { id: 5 } as never))
    expect(error).toMatchObject({ code: 'validation', path: ['id'] })
  })

  it('reports capabilities and a schema limited to readable types', async () => {
    const { core, ed } = setup({
      access: { read: (_actor, type) => type !== 'organisation', permits: () => true },
    })
    expect(await ed.call('system.capabilities', {})).toMatchObject({
      store: 'test',
      capabilities: { drafts: true },
      assets: false,
    })
    const manifest = await core.call('schema.get', {}, { actor: editor })
    const names = manifest.types.map((type) => type.name)
    expect(names).toContain('post')
    expect(names).not.toContain('organisation')
  })
})
