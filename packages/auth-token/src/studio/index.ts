/**
 * The Studio half of `@vandracms/auth-token`: an "API tokens" screen on the
 * rail, to make, list and revoke tokens without a terminal. Register it in
 * the Studio config:
 *
 * ```ts
 * import { tokenStudio } from '@vandracms/auth-token/studio'
 * export default defineStudio({ plugins: [tokenStudio()] })
 * ```
 *
 * It depends on React, `@vandracms/ui` and core's plugin contract, never on
 * `@vandracms/studio`, which nothing may depend on (spec section 11).
 */
import { defineStudioPlugin, type StudioPlugin } from '@vandracms/core'
import type { ComponentType } from 'react'
import { TokensTool } from './TokensTool.js'
import { AUTH_TOKEN_ENGLISH } from './tokens.js'

export { CreatedToken, TokensTool, type TokensToolProps, TokenTable } from './TokensTool.js'
export {
  AUTH_TOKEN_ENGLISH,
  type AuthTokenStringKey,
  createToken,
  type DateWriter,
  describeState,
  listTokens,
  type NewToken,
  resolveNames,
  revokeToken,
  type TokenInfo,
  type TokenState,
  type TokensApi,
  tokenState,
} from './tokens.js'

/** The Studio plugin: the API tokens screen. */
export function tokenStudio(): StudioPlugin<ComponentType<any>> {
  return defineStudioPlugin<ComponentType<any>>({
    name: 'auth-token',
    tools: { tokens: { title: 'auth-token.title', component: TokensTool, permission: 'authToken.manage' } },
    strings: { en: AUTH_TOKEN_ENGLISH },
  })
}
