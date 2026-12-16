export { ActorNames, type ActorProfile } from './actors.js'
export {
  type CoreAdapterOptions,
  createCoreAdapter,
  type StudioAdapter,
  type StudioChange,
  StudioError,
  toStudioError,
  type UploadRequest,
} from './adapter.js'
export {
  createApi,
  STUDIO_OPERATIONS,
  type StudioApi,
  type StudioOperation,
} from './api.js'
export {
  LOGIN_WINDOW,
  SIGNED_IN_MESSAGE,
  type SignedInActor,
  type SignInState,
  SignInWatch,
} from './auth.js'
export {
  defineStudio,
  defineStudioPlugin,
  defineTheme,
  type StudioConfig,
  type StudioInput,
  type StudioPlugin,
  type Theme,
  type ThemeInput,
} from './define.js'
export { actorLabel, type Difference, diffDocuments, operationLabel } from './history.js'
export { createHttpAdapter, type HttpAdapterOptions } from './http.js'
export { mountStudio } from './mount.js'
export {
  type CommandEntry,
  type DocumentActionEntry,
  type DocumentActionProps,
  type DocumentBadgeEntry,
  type DocumentBadgeProps,
  type DocumentViewEntry,
  type DocumentViewProps,
  type FieldMarkerEntry,
  type FieldMarkerProps,
  type PluginRegistry,
  type StudioCommandContext,
  type ToolEntry,
  type ToolProps,
  useDocumentActions,
  useDocumentBadges,
  useDocumentViews,
  useFieldMarkers,
  useStudioTools,
} from './plugins.js'
export {
  type ConflictChoice,
  DocumentSession,
  type SessionConflict,
  type SessionEditor,
  type SessionOptions,
  type SessionState,
} from './session.js'
export {
  type BlockItemActions,
  type BlockItemDrag,
  type DocumentAction,
  type DocumentEditorPresence,
  type DocumentHeaderState,
  type DocumentViewItem,
  type FormSection,
  type RailItem,
  SLOT_NAMES,
  type SlotName,
  type SlotOverride,
  type StudioComponents,
  type StudioSlotProps,
} from './slots.js'
export {
  type StudioCatalogue,
  type StudioStringKey,
  studioStrings,
} from './strings/index.js'
export type { FieldInputProps } from './ui/fields.js'
export { Studio, type StudioProps } from './ui/Studio.js'
export { hashFile, Uploader, type UploadFile, type UploadResult } from './upload.js'
