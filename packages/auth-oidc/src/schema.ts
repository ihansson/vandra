/**
 * The schema half of `@vandracms/auth-oidc`: one account document per person
 * who has signed in, so history can show names and pictures without asking
 * the provider. Add it to `schema.ts`, with the same `provider` as the
 * server half when that sets one:
 *
 * ```ts
 * import { oidcSchema } from '@vandracms/auth-oidc/schema'
 * export default defineSchema({ types: [...], plugins: [oidcSchema()] })
 * ```
 *
 * Only the plugin itself reads or writes these documents.
 */
import { defineSchemaPlugin, defineType, f, VandraError } from '@vandracms/core'

/** The provider id when none is given. */
export const DEFAULT_PROVIDER = 'oidc'

/** A provider id: lowercase letters and digits, starting with a letter. */
const PROVIDER = /^[a-z][a-z0-9]{0,31}$/
/** Actor id namespaces core keeps for itself. */
const RESERVED = new Set(['system', 'local', 'preview', 'anonymous'])

export interface OidcNames {
  provider: string
  /** The plugin name both halves share: `auth-oidc`, or `auth-oidc-<provider>`. */
  plugin: string
  /** `authOidc`, or `authOidc<Provider>`. */
  prefix: string
  /** The account document type. */
  accountType: string
  /** The line the host quotes when the schema half is missing. */
  schemaImport: string
}

/** The names one provider's halves use. Throws on a provider id that cannot be used. */
export function oidcNames(provider: string | undefined): OidcNames {
  const id = provider ?? DEFAULT_PROVIDER
  if (typeof id !== 'string' || !PROVIDER.test(id) || RESERVED.has(id))
    throw new VandraError(
      'invalid_schema',
      `oidcAuth: the provider "${String(id)}" must be lowercase letters and digits, starting with a letter, and not one of ${[...RESERVED].join(', ')}.`,
    )
  const isDefault = id === DEFAULT_PROVIDER
  const prefix = isDefault ? 'authOidc' : `authOidc${id[0]!.toUpperCase()}${id.slice(1)}`
  return {
    provider: id,
    plugin: isDefault ? 'auth-oidc' : `auth-oidc-${id}`,
    prefix,
    accountType: `${prefix}.account`,
    schemaImport: `import { oidcSchema } from '@vandracms/auth-oidc/schema' and add oidcSchema(${isDefault ? '' : `{ provider: '${id}' }`})`,
  }
}

export interface OidcSchemaOptions<P extends string = string> {
  /** The same `provider` the server half was given. Defaults to `oidc`. */
  provider?: P
}

/**
 * The account type's name as a literal, so a typed client still knows the
 * project's own type names: `authOidc.account`, or `authOidcOkta.account`.
 */
export type OidcAccountType<P extends string = typeof DEFAULT_PROVIDER> = P extends typeof DEFAULT_PROVIDER
  ? 'authOidc.account'
  : `authOidc${Capitalize<P>}.account`

export function oidcSchema<P extends string = typeof DEFAULT_PROVIDER>(options: OidcSchemaOptions<P> = {}) {
  const names = oidcNames(options.provider)
  const accountType = defineType({
    name: names.accountType as OidcAccountType<P>,
    description:
      'A person who has signed in with OpenID Connect. Holds the public profile only, never a token.',
    fields: {
      sub: f.string().required(),
      name: f.string(),
      email: f.string(),
      picture: f.string(),
      // Sessions that began at or before this time are refused: the plugin's `signOut` operation sets it.
      signedOutAt: f.datetime(),
    },
  })
  return defineSchemaPlugin({ name: names.plugin, prefix: names.prefix, types: [accountType] })
}
