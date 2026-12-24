/**
 * `@vandracms/ui`: Vandra's design system. Tokens in three tiers, light, dark
 * and system schemes with no flash, compact and comfortable density, and
 * the primitives the Studio and its plugins are built from. React is the
 * only peer dependency; overlays and listboxes sit on Base UI.
 */

export * from './components/basic.js'
export { Calendar, type CalendarProps, DateInput, type DateInputProps } from './components/date.js'
export * from './components/form.js'
export * from './components/layout.js'
export * from './components/overlays.js'
export { DensitySwitch, SchemeSwitch } from './components/switches.js'
export type { CalendarDate, ClockTime } from './dates.js'
export { Icon, type IconComponent, type IconName, type IconProps, icons } from './icons.js'
export {
  type Catalogue,
  type Catalogues,
  canonicalLocale,
  checkCatalogues,
  createStrings,
  FALLBACK_LOCALE,
  localeChain,
  type Message,
  type MessageValues,
  mergeCatalogues,
  type PluralMessage,
  placeholders,
  pseudoCatalogue,
  type Strings,
  StringsProvider,
  type UiStringKey,
  uiStrings,
  useStrings,
  withEnglish,
} from './strings.js'
export { BASE_CSS, COMPONENT_CSS } from './styles.js'
export * from './theme/index.js'
export {
  type SchemeControl,
  ThemeProvider,
  type ThemeProviderProps,
  useDensity,
  usePortalContainer,
  useScheme,
  useThemeValue,
} from './theme/provider.js'
