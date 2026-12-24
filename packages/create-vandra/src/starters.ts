/**
 * What each starter adds to the base project: its template folder, its
 * scripts and its dependencies. The base project (schema, config, sample
 * content, `.mcp.json`) is the same for all three.
 */

export const STARTERS = ['next', 'astro', 'none'] as const
export type StarterName = (typeof STARTERS)[number]

export interface Starter {
  readonly name: StarterName
  /** Shown in the prompt. */
  readonly label: string
  /** The command that starts the site, or null when there is no site. */
  readonly devScript: string | null
  readonly scripts: Readonly<Record<string, string>>
  readonly dependencies: Readonly<Record<string, string>>
  readonly devDependencies: Readonly<Record<string, string>>
  /** Vandra packages the site uses besides `VANDRA_DEPENDENCIES`, at create-vandra's own version. */
  readonly vandra: readonly SitePackage[]
  /** Lines added to `.gitignore`. */
  readonly ignore: readonly string[]
}

/** The Vandra packages every project installs, all at create-vandra's own version. */
export const VANDRA_DEPENDENCIES = [
  'vandra',
  '@vandracms/client',
  '@vandracms/store-fs',
  '@vandracms/assets-fs',
] as const
/** Installed for `vandra dev`, which serves the Studio when it can find it. */
export const VANDRA_DEV_DEPENDENCIES = ['@vandracms/studio'] as const
/** Installed by starters with a site: live preview and click to edit in the browser. */
export type SitePackage = '@vandracms/preview'
export type VandraPackage =
  (typeof VANDRA_DEPENDENCIES)[number] | (typeof VANDRA_DEV_DEPENDENCIES)[number] | SitePackage

const base = {
  studio: 'vandra dev',
  check: 'vandra check',
  publish: 'vandra publish',
}

const typescript = { typescript: '^5.9.3', '@types/node': '^24.0.0' }

export const starters: Readonly<Record<StarterName, Starter>> = {
  next: {
    name: 'next',
    label: 'Next.js',
    devScript: 'dev',
    scripts: { dev: 'next dev --port 3000', build: 'vandra check && next build', ...base },
    dependencies: {
      next: '^16.5.1',
      react: '^19.3.1',
      'react-dom': '^19.3.1',
      '@portabletext/react': '^8.0.2',
    },
    devDependencies: { ...typescript, '@types/react': '^19.3.3', '@types/react-dom': '^19.3.0' },
    vandra: ['@vandracms/preview'],
    ignore: ['.next/', 'out/', 'next-env.d.ts', '*.tsbuildinfo'],
  },
  astro: {
    name: 'astro',
    label: 'Astro',
    devScript: 'dev',
    scripts: { dev: 'astro dev', build: 'vandra check && astro build', ...base },
    dependencies: { astro: '^7.5.1', '@portabletext/to-html': '^6.0.0' },
    devDependencies: { ...typescript },
    vandra: ['@vandracms/preview'],
    ignore: ['dist/', '.astro/'],
  },
  none: {
    name: 'none',
    label: 'None, content only',
    devScript: null,
    scripts: { ...base },
    dependencies: {},
    devDependencies: { ...typescript },
    vandra: [],
    ignore: [],
  },
}

export function isStarterName(value: string): value is StarterName {
  return (STARTERS as readonly string[]).includes(value)
}
