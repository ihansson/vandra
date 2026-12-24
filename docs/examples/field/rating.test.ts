import { createHost, defineSchema, defineType, f, LOCAL_ACTOR } from '@vandracms/core'
import { memoryStore } from '@vandracms/store-memory'
import { describe, expect, it } from 'vitest'
import { RATING, rating } from './rating.js'
import { ratingStep, reviewsStudio } from './rating-input.js'

const schema = defineSchema({
  types: [defineType({ name: 'review', fields: { title: f.string(), score: rating().required() } })],
})
const host = createHost({ schema, store: memoryStore() }, { mode: 'local' })
const call = (name: string, input: unknown) => host.core.call(name, input, { actor: LOCAL_ACTOR })

let next = 0
async function publish(score: unknown) {
  const id = `review-${next++}`
  await call('documents.create', { type: 'review', id, document: { title: 'Soup', score } })
  return call('documents.publish', { documents: [{ id }] })
}

describe('rating', () => {
  it('shows its type name and hint in the manifest, on a plain number field', () => {
    expect(schema.toJSON().types[0]!.fields.score).toMatchObject({
      kind: 'number',
      typeName: RATING,
      required: true,
      min: 1,
      max: 5,
      studio: { stars: 5 },
    })
  })

  it('publishes a whole number of stars and refuses anything else', async () => {
    await expect(publish(4)).resolves.toBeDefined()
    const problem = (score: number) =>
      publish(score).then(
        () => undefined,
        (error) => error.details.issues.map((issue: { message: string }) => issue.message),
      )
    expect(await problem(6)).toHaveLength(1)
    expect(await problem(2.5)).toEqual(['Use whole stars.'])
  })

  it('writes and clears through patch steps that carry what the editor saw', () => {
    const doc = { score: 3 }
    expect(ratingStep(doc, ['score'], 5)).toEqual([{ set: { path: ['score'], value: 5, expect: 3 } }])
    expect(ratingStep(doc, ['score'], undefined)).toEqual([{ unset: { path: ['score'], expect: 3 } }])
    expect(ratingStep({}, ['score'], undefined)).toEqual([])
  })

  it('registers its input under the type name', () => {
    expect(Object.keys(reviewsStudio().inputs)).toEqual([RATING])
  })
})
