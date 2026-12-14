import { get as assetsGet, upload } from './assets.js'
import type { InputOf, OutputOf } from './define.js'
import { create, createTranslation } from './documents/create.js'
import { history, restore } from './documents/history.js'
import { patch, patchMany, validate } from './documents/patch.js'
import { discardDraft, publish, remove, unpublish } from './documents/publish.js'
import { get, query } from './documents/read.js'
import { capabilities, info, schemaGet } from './system.js'

/**
 * The operations core registers. The `assets.` operations are left out when
 * no asset store is configured.
 */
export const builtinOperations = [
  schemaGet,
  capabilities,
  info,
  query,
  get,
  create,
  createTranslation,
  patch,
  patchMany,
  validate,
  publish,
  unpublish,
  discardDraft,
  remove,
  history,
  restore,
  upload,
  assetsGet,
] as const

export type BuiltinOperation = (typeof builtinOperations)[number]
export type BuiltinName = BuiltinOperation['name']
export type BuiltinInput<N extends BuiltinName> = InputOf<Extract<BuiltinOperation, { name: N }>>
export type BuiltinOutput<N extends BuiltinName> = OutputOf<Extract<BuiltinOperation, { name: N }>>
