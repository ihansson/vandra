import { resolveActors } from './actors.js'
import { get as assetsGet, completeUpload, requestUpload, upload } from './assets.js'
import { check } from './check.js'
import type { InputOf, OutputOf } from './define.js'
import { create, createTranslation } from './documents/create.js'
import { history, restore } from './documents/history.js'
import { patch, patchMany, validate } from './documents/patch.js'
import { discardDraft, publish, remove, unpublish } from './documents/publish.js'
import { get, query } from './documents/read.js'
import { translations } from './documents/translations.js'
import { usedBy } from './documents/used-by.js'
import { permissions } from './permissions.js'
import { preview } from './preview.js'
import { capabilities, info, schemaGet } from './system.js'

/**
 * The operations core registers. The `assets.` operations are left out when
 * no asset store is configured, the two direct-upload ones unless the asset
 * store takes direct uploads, and `documents.preview` unless the config has
 * `preview`.
 */
export const builtinOperations = [
  schemaGet,
  capabilities,
  info,
  permissions,
  check,
  resolveActors,
  query,
  get,
  create,
  createTranslation,
  translations,
  patch,
  patchMany,
  validate,
  publish,
  unpublish,
  discardDraft,
  remove,
  history,
  restore,
  usedBy,
  preview,
  upload,
  requestUpload,
  completeUpload,
  assetsGet,
] as const

export type BuiltinOperation = (typeof builtinOperations)[number]
export type BuiltinName = BuiltinOperation['name']
export type BuiltinInput<N extends BuiltinName> = InputOf<Extract<BuiltinOperation, { name: N }>>
export type BuiltinOutput<N extends BuiltinName> = OutputOf<Extract<BuiltinOperation, { name: N }>>
