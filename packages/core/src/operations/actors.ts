import type { ActorProfile } from '../document.js'
import { defineOperation } from './define.js'
import { s } from './input.js'

/** Reading the names of the people and agents who wrote content. */
export const READ_ACTORS = 'actors.read'

export const resolveActors = defineOperation({
  name: 'actors.resolve',
  description:
    'Names and avatars for actor ids, such as the ids in documents.history and in _updatedBy. Ids nobody knows are left out, so show the id itself for those.',
  input: s.object({
    ids: s.array(s.string().min(1).max(200)).max(100).describe('Up to 100 actor ids.'),
  }),
  output: s.object({
    actors: s.array(
      s.custom<ActorProfile>({
        jsonSchema: {
          type: 'object',
          properties: { id: { type: 'string' }, name: { type: 'string' }, avatarUrl: { type: 'string' } },
          required: ['id'],
        },
      }),
    ),
  }),
  permission: READ_ACTORS,
  mutates: false,
  idempotent: true,
  async run(ctx, input) {
    const wanted = [...new Set(input.ids)]
    const found = await ctx.resolveActors(wanted)
    // Only what was asked for, and only the three fields a profile has.
    return {
      actors: found
        .filter((profile) => profile && wanted.includes(profile.id))
        .map(({ id, name, avatarUrl }) => ({
          id,
          ...(typeof name === 'string' ? { name } : {}),
          ...(typeof avatarUrl === 'string' ? { avatarUrl } : {}),
        })),
    }
  },
})
