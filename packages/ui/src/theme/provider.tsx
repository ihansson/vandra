/**
 * `ThemeProvider` draws the `.vs-root` element every Vandra screen sits in,
 * with its tokens and component styles in one `<style>` tag (no CSS loader
 * needed), the scheme and density attributes, and the element overlays
 * portal into, so menus and dialogs get the same tokens as the page.
 */
import {
  createContext,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { COMPONENT_CSS } from '../styles.js'
import type { Scheme } from '../tokens/scale.js'
import type { Density } from '../tokens/size.js'
import {
  contrastFailures,
  DEFAULT_THEME,
  formatFailure,
  type SchemeSetting,
  type Theme,
  tokensCss,
} from './define.js'
import { readDensity, readScheme, STORAGE_KEYS, systemScheme, writeDensity, writeScheme } from './scheme.js'

interface ThemeState {
  theme: Theme
  scheme: SchemeSetting
  setScheme: (scheme: SchemeSetting) => void
  density: Density
  setDensity: (density: Density) => void
  portal: RefObject<HTMLDivElement | null>
}

const ThemeContext = createContext<ThemeState | null>(null)

export interface ThemeProviderProps {
  theme?: Theme
  children?: ReactNode
  /**
   * Fix the scheme for this subtree instead of reading the stored choice,
   * as the gallery does to show light and dark side by side.
   */
  scheme?: SchemeSetting
  density?: Density
  className?: string
  /** Extra CSS, put after the component styles (the Studio's screens use this). */
  css?: string
  /** The language of the screens inside, as a BCP 47 tag, for screen readers and hyphenation. */
  lang?: string
}

const warned = new WeakSet<Theme>()

/** Development builds only: say which token pairs of a custom theme fail WCAG AA. */
function warnContrast(theme: Theme) {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env
  if (theme === DEFAULT_THEME || warned.has(theme) || env?.NODE_ENV === 'production') return
  warned.add(theme)
  const failures = contrastFailures(theme)
  if (failures.length)
    console.warn(
      `Vandra theme: ${failures.length} colour pairs fail WCAG 2.2 AA.\n${failures.map(formatFailure).join('\n')}`,
    )
}

export function ThemeProvider({
  theme = DEFAULT_THEME,
  children,
  scheme: fixedScheme,
  density: fixedDensity,
  className,
  css,
  lang,
}: ThemeProviderProps) {
  const outer = useContext(ThemeContext)
  const nested = outer !== null
  const [storedScheme, setStoredScheme] = useState<SchemeSetting>(() => readScheme(theme))
  const [storedDensity, setStoredDensity] = useState<Density>(() => readDensity(theme))
  const portal = useRef<HTMLDivElement | null>(null)
  const scheme = fixedScheme ?? (nested ? outer.scheme : storedScheme)
  const density = fixedDensity ?? (nested ? outer.density : storedDensity)

  const setScheme = useCallback(
    (next: SchemeSetting) => {
      if (nested && fixedScheme === undefined) return outer.setScheme(next)
      if (theme.lockScheme) return
      writeScheme(next)
      setStoredScheme(next)
    },
    [nested, outer, fixedScheme, theme.lockScheme],
  )
  const setDensity = useCallback(
    (next: Density) => {
      if (nested && fixedDensity === undefined) return outer.setDensity(next)
      writeDensity(next)
      setStoredDensity(next)
    },
    [nested, outer, fixedDensity],
  )

  // The outermost provider keeps <html> in step, so the page behind the Studio matches it.
  useEffect(() => {
    if (nested || typeof document === 'undefined') return
    const root = document.documentElement
    if (scheme === 'system') root.removeAttribute('data-vs-scheme')
    else root.setAttribute('data-vs-scheme', scheme)
    root.setAttribute('data-vs-density', density)
  }, [nested, scheme, density])

  // Another tab switched the scheme or density.
  useEffect(() => {
    if (nested || typeof window === 'undefined') return
    const onStorage = (event: StorageEvent) => {
      if (event.key === STORAGE_KEYS.scheme) setStoredScheme(readScheme(theme))
      if (event.key === STORAGE_KEYS.density) setStoredDensity(readDensity(theme))
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [nested, theme])

  useEffect(() => warnContrast(theme), [theme])

  const value = useMemo<ThemeState>(
    () => ({ theme, scheme, setScheme, density, setDensity, portal }),
    [theme, scheme, setScheme, density, setDensity],
  )
  // A nested provider with another theme scopes its tokens to its own element.
  const ownTheme = nested && outer.theme !== theme
  const scope = `vs-theme-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  const sheet = [
    nested ? (ownTheme ? tokensCss(theme, `.${scope}`) : '') : `${tokensCss(theme)}\n${COMPONENT_CSS}`,
    css ?? '',
  ]
    .filter(Boolean)
    .join('\n')
  const classes = ['vs-root', ownTheme ? scope : '', className ?? ''].filter(Boolean).join(' ')

  return (
    <ThemeContext.Provider value={value}>
      <div
        className={classes}
        data-vs-scheme={scheme === 'system' ? undefined : scheme}
        data-vs-density={density}
        lang={lang}
      >
        {sheet ? <style>{sheet}</style> : null}
        {children}
        <div ref={portal} className="vs-portal" />
      </div>
    </ThemeContext.Provider>
  )
}

function useTheme(): ThemeState {
  const state = useContext(ThemeContext)
  if (!state) throw new Error('Vandra UI components need a <ThemeProvider> above them.')
  return state
}

/** The active theme. */
export const useThemeValue = () => useTheme().theme

/** Where overlays render: inside the nearest `.vs-root`, so they carry its tokens. */
export const usePortalContainer = () => useContext(ThemeContext)?.portal ?? undefined

const subscribeSystem = (onChange: () => void) => {
  if (typeof window === 'undefined' || !window.matchMedia) return () => {}
  const query = window.matchMedia('(prefers-color-scheme: dark)')
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}

export interface SchemeControl {
  /** The stored choice: `system`, `light` or `dark`. */
  scheme: SchemeSetting
  /** What is painted now. */
  resolved: Scheme
  setScheme: (scheme: SchemeSetting) => void
  /** System, then light, then dark, then system. */
  cycle: () => void
  /** True when the theme fixes the scheme and the switch should not be shown. */
  locked: boolean
}

export function useScheme(): SchemeControl {
  const { scheme, setScheme, theme } = useTheme()
  const system = useSyncExternalStore(subscribeSystem, systemScheme, () => 'light' as Scheme)
  const order: SchemeSetting[] = ['system', 'light', 'dark']
  return {
    scheme,
    resolved: scheme === 'system' ? system : scheme,
    setScheme,
    cycle: () => setScheme(order[(order.indexOf(scheme) + 1) % order.length] as SchemeSetting),
    locked: theme.lockScheme === true,
  }
}

export function useDensity(): {
  density: Density
  setDensity: (density: Density) => void
  toggle: () => void
} {
  const { density, setDensity } = useTheme()
  return { density, setDensity, toggle: () => setDensity(density === 'compact' ? 'comfortable' : 'compact') }
}
