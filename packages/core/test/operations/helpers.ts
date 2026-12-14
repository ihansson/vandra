import {
  type AccessPolicy,
  type Actor,
  type CoreConfig,
  createCore,
  type StoreCapabilities,
  type StoredDocument,
  type VandraError,
} from '../../src/index.js'
import { schema } from '../fixtures/schema.js'
import { testStore } from './store.js'

export const editor: Actor = { id: 'test:editor', kind: 'person', name: 'Ed', claims: {} }
export const readToken: Actor = { id: 'token:read', kind: 'agent', claims: { scope: 'read' } }
export const draftToken: Actor = { id: 'token:draft', kind: 'agent', claims: { scope: 'draft' } }

export function doc(id: string, type: string, fields: Record<string, unknown> = {}): StoredDocument {
  return {
    _id: id,
    _type: type,
    _rev: `rev-${id}`,
    _createdAt: '2026-01-01T00:00:00.000Z',
    _updatedAt: '2026-01-02T00:00:00.000Z',
    _updatedBy: 'seed',
    ...fields,
  }
}

export function setup(
  options: {
    documents?: StoredDocument[]
    drafts?: StoredDocument[]
    capabilities?: Partial<StoreCapabilities>
    access?: AccessPolicy | AccessPolicy[]
    config?: Partial<CoreConfig>
  } = {},
) {
  const store = testStore(options)
  let ids = 0
  const core = createCore({
    schema,
    store,
    now: () => '2026-06-01T12:00:00.000Z',
    generateId: () => `gen${++ids}`,
    ...(options.access ? { access: options.access } : {}),
    ...options.config,
  })
  /** Call as the editor, who may do everything under the default policy. */
  const as = (actor: Actor) => ({
    call: ((name: string, input: unknown) => core.call(name, input, { actor })) as typeof core.call,
  })
  return { core, store, ed: as(editor), as }
}

/** The error a promise rejects with. Fails when it resolves. */
export async function failure(promise: Promise<unknown>): Promise<VandraError> {
  try {
    await promise
  } catch (error) {
    return error as VandraError
  }
  throw new Error('Expected the call to fail, but it succeeded.')
}

export const ada = doc('ada', 'person', { name: 'Ada Lovelace' })
export const grace = doc('grace', 'person', { name: 'Grace Hopper' })
export const hello = doc('hello', 'post', {
  _locale: 'en',
  _translationKey: 'hello',
  title: 'Hello, world',
  slug: 'hello',
  author: { _ref: 'ada' },
})
