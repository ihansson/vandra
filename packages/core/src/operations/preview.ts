/**
 * Preview (spec section 09): the project's own frontend, rendered with the
 * draft of one document. `documents.preview` gives the Studio the URL to open
 * and a short-lived token. The frontend hands the token to its client, whose
 * reads then run as a preview actor.
 *
 * A preview token shows what publishing that one document would show: the
 * document's draft, the unpublished assets it uses (publishing takes those
 * along), and everything else as the public sees it. It can read and nothing
 * else.
 */
import { type Actor, ASSET_TYPE, type StoredDocument } from '../document.js'
import { VandraError } from '../errors.js'
import { createSigner, type Signer } from '../plugins/signing.js'
import type { AnySchema } from '../schema/schema.js'
import type { DocumentStore } from '../store.js'
import { defineOperation } from './define.js'
import { expectedTypeInput, idInput } from './documents/schemas.js'
import { assertType, loadCopies, notFound, readableIds, workingPerspective } from './documents/shared.js'
import { s } from './input.js'
import { collectReferences } from './walk.js'

/** Asking for a preview link to a document. */
export const PREVIEW_DOCUMENTS = 'documents.preview'
/** What a preview token starts with, so it is told apart from any other bearer token. */
export const PREVIEW_TOKEN_PREFIX = 'vpt_'
/** The query parameter the preview URL carries the token in, unless configured. */
export const PREVIEW_PARAM = 'vandra-preview'
const PURPOSE = 'vandra.preview'
const DEFAULT_MAX_AGE = 60 * 60

export interface PreviewOptions {
  /**
   * Where each type's documents are shown on the site, as a path or a full
   * URL: `post: (doc) => '/blog/' + doc.slug`. The function gets the document
   * as stored. Return nothing when the document has no page yet.
   */
  urls: Record<string, (doc: StoredDocument) => string | null | undefined>
  /** The site's origin, such as `https://example.com`, for paths. Without it paths stay relative to the Studio. */
  origin?: string
  /**
   * Signs preview tokens. At least 32 characters, from the environment. A
   * list rotates it. Required on a hosted server. Without one, a local
   * server hands out the URL with no token, since its dev site shows drafts
   * anyway.
   */
  secret?: string | readonly string[]
  /** How long a token lasts, in seconds. Defaults to one hour. */
  maxAge?: number
  /** The query parameter that carries the token. Defaults to `vandra-preview`. */
  param?: string
}

/** The preview settings as core holds them. */
export interface Preview {
  readonly options: PreviewOptions
  readonly signer: Signer | undefined
  readonly maxAge: number
  readonly param: string
}

function invalid(message: string): never {
  throw new VandraError('invalid_schema', `vandra.config: "preview" ${message}`)
}

export function resolvePreview(options: PreviewOptions, schema: AnySchema): Preview {
  if (typeof options !== 'object' || options === null || typeof options.urls !== 'object' || !options.urls)
    invalid('needs "urls", a function per type that returns where its documents are shown.')
  for (const [type, url] of Object.entries(options.urls)) {
    if (!Object.hasOwn(schema.types, type)) invalid(`names "${type}", which is not a type in the schema.`)
    if (typeof url !== 'function') invalid(`needs a function for "${type}".`)
  }
  if (options.origin !== undefined) {
    let parsed: URL | undefined
    try {
      parsed = new URL(options.origin)
    } catch {}
    if (!parsed || parsed.origin !== options.origin || !/^https?:$/.test(parsed.protocol))
      invalid(`has the origin "${options.origin}". Write the scheme and host with no path.`)
  }
  const maxAge = options.maxAge ?? DEFAULT_MAX_AGE
  if (!Number.isInteger(maxAge) || maxAge <= 0)
    invalid('has a "maxAge" that is not a whole number of seconds.')
  const param = options.param ?? PREVIEW_PARAM
  if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(param)) invalid(`has the parameter name "${param}".`)
  return {
    options,
    signer:
      options.secret === undefined
        ? undefined
        : createSigner(options.secret, 'vandra.config: "preview.secret"'),
    maxAge,
    param,
  }
}

/** The id of the document a preview actor was issued for, or undefined for any other actor. */
export function previewOf(actor: Actor): string | undefined {
  return actor.id.startsWith('preview:') && typeof actor.claims.preview === 'string'
    ? actor.claims.preview
    : undefined
}

/**
 * Whether the actor stands for a preview link. A preview actor reads its one
 * draft and otherwise what an anonymous request may. `claims.preview` is the
 * document id and `claims.issuer`, when set, the id of whoever made the link.
 * It does not carry the issuer's rights.
 */
export function isPreviewActor(actor: Actor): boolean {
  return previewOf(actor) !== undefined
}

/** Everything a preview actor may call. All of it reads. */
export const PREVIEW_OPERATIONS: ReadonlySet<string> = new Set([
  'documents.query',
  'documents.get',
  'assets.get',
  'schema.get',
  'system.info',
  'system.capabilities',
])

/** The actor a preview token stands for. Throws `unauthenticated` for a token that is wrong or has run out. */
export async function previewActor(preview: Preview | undefined, token: string, now: number): Promise<Actor> {
  const refuse = (message: string) => new VandraError('unauthenticated', message)
  if (!preview?.signer) throw refuse('This server does not accept preview tokens.')
  const body = token.startsWith(PREVIEW_TOKEN_PREFIX)
    ? ((await preview.signer.verify(PURPOSE, token.slice(PREVIEW_TOKEN_PREFIX.length))) as
        | { id?: unknown; e?: unknown; by?: unknown; t?: unknown }
        | undefined)
    : undefined
  if (typeof body !== 'object' || body === null || typeof body.id !== 'string' || typeof body.e !== 'number')
    throw refuse('That preview token is not valid.')
  if (body.e * 1000 <= now)
    throw refuse('That preview link has expired. Open the preview again from the Studio.')
  return {
    id: `preview:${body.id}`,
    kind: 'system',
    name: 'Preview',
    claims: {
      preview: body.id,
      // Kept so that asset URLs through the server's route can carry it.
      token,
      ...(typeof body.by === 'string' ? { issuer: body.by } : {}),
      // A token limited to some types hands that limit on.
      ...(Array.isArray(body.t) ? { types: body.t.filter((type) => typeof type === 'string') } : {}),
    },
  }
}

/**
 * The documents a preview of `id` shows as drafts: the document itself, and
 * the assets its draft uses that have never been published.
 */
export async function previewDrafts(
  schema: AnySchema,
  store: DocumentStore,
  id: string,
): Promise<ReadonlySet<string>> {
  const ids = new Set([id])
  const [draft] = await store.get([id], { perspective: 'draft' })
  if (!draft) return ids
  const refs = [...new Set(collectReferences(schema, draft).map((ref) => ref.id))]
  if (refs.length === 0) return ids
  const published = await store.get(refs, { perspective: 'published' })
  const drafts = await store.get(refs, { perspective: 'draft' })
  for (const [at, ref] of refs.entries()) if (!published[at] && drafts[at]?._type === ASSET_TYPE) ids.add(ref)
  return ids
}

export const preview = defineOperation({
  name: 'documents.preview',
  description:
    "Where a document is shown on the project's own site, for previewing its draft there. Returns the URL to open and, on a server that signs them, a short-lived token that lets the site read this one document's draft. The URL already carries the token.",
  input: s.object({ id: idInput(), type: expectedTypeInput() }),
  output: s.object({
    url: s.string().describe('The page to open. A path is relative to the Studio.'),
    token: s.string().optional().describe('The preview token, also in the URL.'),
    expiresAt: s.string().optional().describe('When the token stops working.'),
  }),
  permission: PREVIEW_DOCUMENTS,
  mutates: false,
  readsDrafts: true,
  async run(ctx, input) {
    const settings = ctx.preview
    if (!settings) throw new VandraError('unsupported', 'No preview is configured.')
    const [copies] = await loadCopies(ctx, [input.id])
    const doc = copies?.current
    if (!doc || !(await readableIds(ctx, [doc], workingPerspective(ctx))).has(doc._id))
      throw notFound(input.id)
    assertType(doc, input.type)
    const pattern = Object.hasOwn(settings.options.urls, doc._type)
      ? settings.options.urls[doc._type]
      : undefined
    if (!pattern)
      throw new VandraError('unsupported', `No preview URL is configured for the type "${doc._type}".`, {
        details: { type: doc._type },
      })
    const place = pattern(structuredClone(doc))
    if (typeof place !== 'string' || place === '')
      throw new VandraError(
        'validation',
        `"${doc._id}" has no page to preview yet. Fill in what its address is made from, such as the slug.`,
        { details: { id: doc._id, type: doc._type } },
      )
    // A page on the site: a path from its root, or an http(s) address. Nothing a browser would run.
    const absolute = /^https?:\/\//i.test(place)
    if (!absolute && (!place.startsWith('/') || place.startsWith('//') || place.includes('\\')))
      throw new VandraError(
        'internal',
        `The preview URL for "${doc._type}" must be a path starting with "/" or an http(s) address, not "${place}".`,
      )
    const origin = settings.options.origin
    const url = new URL(place, origin ?? 'http://relative.invalid')

    let token: string | undefined
    let expiresAt: string | undefined
    if (settings.signer) {
      const issued = Math.floor(Date.parse(ctx.now()) / 1000)
      const expires = issued + settings.maxAge
      const types = Array.isArray(ctx.actor.claims.types) ? ctx.actor.claims.types : undefined
      token =
        PREVIEW_TOKEN_PREFIX +
        (await settings.signer.sign(PURPOSE, {
          id: doc._id,
          i: issued,
          e: expires,
          by: ctx.actor.id,
          ...(types ? { t: types } : {}),
        }))
      expiresAt = new Date(expires * 1000).toISOString()
      url.searchParams.set(settings.param, token)
    }
    return {
      url: absolute || origin !== undefined ? url.href : `${url.pathname}${url.search}${url.hash}`,
      ...(token !== undefined && expiresAt !== undefined ? { token, expiresAt } : {}),
    }
  },
})
