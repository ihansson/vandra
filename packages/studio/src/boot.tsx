/**
 * Starts the Studio in a page served beside the API: the entry of the
 * prebuilt bundle, and of the bundle built from a project's
 * `vandra.studio.ts`. It talks to the server it was loaded from, and to
 * nothing else.
 *
 * The inputs of `@vandracms/fields` are always there, since a project using
 * them would otherwise have to list the plugin itself. A project that lists
 * it, or a plugin of its own named `fields`, keeps its own.
 */
import { fieldsStudio } from '@vandracms/fields/studio'
import { defineStudio, resolveTheme, type StudioConfig } from './define.js'
import { createHttpAdapter } from './http.js'
import { mountStudio } from './mount.js'

/** The config with `@vandracms/fields`'s inputs first, unless it already has them. */
export function withBuiltins(config: StudioConfig = {}): StudioConfig {
  const plugins = config.plugins ?? []
  if (plugins.some((plugin) => plugin.name === 'fields')) return config
  return { ...config, plugins: [fieldsStudio(), ...plugins] }
}

export function bootStudio(
  config: StudioConfig = {},
  root: HTMLElement | null = document.getElementById('root'),
) {
  if (!root) throw new Error('The Studio page has no element with the id "root".')
  const full = defineStudio(withBuiltins(config))
  const mounted = document.querySelector<HTMLMetaElement>('meta[name="vandra-api"]')?.content ?? ''
  const url = new URL(mounted || '/', window.location.origin).href
  const brand = resolveTheme(full)?.brand?.name
  if (brand) document.title = `${brand} Studio`
  return mountStudio(root, {
    // Same-origin cookies carry a hosted login. A local server needs none.
    adapter: createHttpAdapter({ url, credentials: 'same-origin' }),
    config: full,
    ...(brand ? { title: brand } : {}),
  })
}
