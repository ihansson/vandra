import type { TypeManifest } from '@vandracms/core'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { withBuiltins } from '../src/boot.js'
import { collectComponents, collectInputs, defineStudio, defineStudioPlugin } from '../src/define.js'
import {
  collectPlugins,
  PluginProvider,
  runPluginCommand,
  useDocumentActions,
  useDocumentBadges,
  useDocumentViews,
  useFieldMarkers,
  useStudioTools,
} from '../src/plugins.js'

const View = () => null
const Tool = () => null
const A = () => null
const B = () => null
const C = () => null
const seen: Record<string, string[]> = {}
const seenParts: Record<string, string[]> = {}
function Probe({ type }: { type: TypeManifest['name'] }) {
  seen[type] = useDocumentViews(type).map((view) => view.key)
  seen.tools = useStudioTools().map((tool) => tool.key)
  seenParts[`${type}:actions`] = useDocumentActions(type).map((action) => `${action.key}:${action.title}`)
  seenParts[`${type}:badges`] = useDocumentBadges(type).map((badge) => badge.key)
  seenParts[`${type}:markers`] = useFieldMarkers(type).map((marker) => `${marker.plugin}:${marker.key}`)
  return null
}

describe('Studio plugins', () => {
  it('collects views and tools in plugin order, with titles', () => {
    const one = defineStudioPlugin({ name: 'one', views: { 'word-count': View }, tools: { stats: Tool } })
    const two = defineStudioPlugin({
      name: 'two',
      views: { seo: { title: 'SEO', component: View, types: ['post'] } },
    })
    const { views, tools } = collectPlugins(defineStudio({ plugins: [one, two] }))
    expect(views.map((view) => [view.key, view.title, view.plugin])).toEqual([
      ['word-count', 'Word count', 'one'],
      ['seo', 'SEO', 'two'],
    ])
    expect(tools).toEqual([{ key: 'stats', title: 'Stats', plugin: 'one', component: Tool }])
  })

  it('leaves out a tool that needs a permission the person does not hold', () => {
    const tools = defineStudioPlugin({
      name: 'tools',
      tools: { open: Tool, tokens: { component: Tool, permission: 'authToken.manage' } },
    })
    const config = defineStudio({ plugins: [tools] })
    const keys = (permissions?: ReadonlySet<string>) => {
      renderToString(
        createElement(
          PluginProvider,
          { config, ...(permissions ? { permissions } : {}) },
          createElement(Probe, { type: 'post' }),
        ),
      )
      return seen.tools
    }
    expect(keys(new Set(['documents.read']))).toEqual(['open'])
    expect(keys(new Set(['authToken.manage']))).toEqual(['open', 'tokens'])
    expect(() =>
      defineStudioPlugin({ name: 'bad', tools: { x: { component: Tool, permission: '' } } }),
    ).toThrow(/permission/)
  })

  it('collects document actions and badges, leaving out an action whose permission is not held', () => {
    const plugin = defineStudioPlugin({
      name: 'sched',
      actions: {
        later: { title: 'Publish later', component: View, permission: 'documents.publish', types: ['post'] },
        copy: View,
      },
      badges: { when: { component: View, types: ['post'] } },
    })
    const config = defineStudio({ plugins: [plugin] })
    expect(collectPlugins(config).actions.map((action) => action.key)).toEqual(['later', 'copy'])
    const render = (type: string, permissions: ReadonlySet<string>) => {
      renderToString(createElement(PluginProvider, { config, permissions }, createElement(Probe, { type })))
      return [seenParts[`${type}:actions`], seenParts[`${type}:badges`]]
    }
    expect(render('post', new Set(['documents.publish']))).toEqual([
      ['later:Publish later', 'copy:Copy'],
      ['when'],
    ])
    expect(render('post', new Set())).toEqual([['copy:Copy'], ['when']])
    expect(render('page', new Set(['documents.publish']))).toEqual([['copy:Copy'], []])
    expect(() =>
      defineStudioPlugin({ name: 'bad', actions: { x: { component: View, permission: '' } } }),
    ).toThrow(/permission/)
    expect(() => defineStudioPlugin({ name: 'bad', badges: { Bad: View } })).toThrow(/lowercase/)
    const twice = defineStudioPlugin({ name: 'other', actions: { later: View } })
    expect(() => defineStudio({ plugins: [plugin, twice] })).toThrow(/both add an action named "later"/)
    for (const key of Object.keys(seen)) delete seen[key]
  })

  it('collects field markers in plugin order, for the types they name', () => {
    const one = defineStudioPlugin({ name: 'one', markers: { notes: View } })
    const two = defineStudioPlugin({ name: 'two', markers: { flags: { component: View, types: ['post'] } } })
    const config = defineStudio({ plugins: [one, two] })
    expect(collectPlugins(config).markers.map((marker) => marker.key)).toEqual(['notes', 'flags'])
    const render = (type: string) => {
      renderToString(createElement(PluginProvider, { config }, createElement(Probe, { type })))
      return seenParts[`${type}:markers`]
    }
    expect(render('post')).toEqual(['one:notes', 'two:flags'])
    expect(render('page')).toEqual(['one:notes'])
    expect(() => defineStudioPlugin({ name: 'bad', markers: { Bad: View } })).toThrow(/lowercase/)
    expect(() => defineStudioPlugin({ name: 'bad', markers: { x: { component: 1 as never } } })).toThrow(
      /must be a component/,
    )
    expect(() =>
      defineStudioPlugin({ name: 'bad', markers: { x: { component: View, types: 'post' as never } } }),
    ).toThrow(/array of type names/)
    const twice = defineStudioPlugin({ name: 'three', markers: { notes: View } })
    expect(() => defineStudio({ plugins: [one, twice] })).toThrow(/both add a marker named "notes"/)
    expect(defineStudioPlugin({ name: 'none' }).markers).toEqual({})
    for (const key of Object.keys(seen)) delete seen[key]
  })

  it('collects palette commands, leaves out those needing a permission, and turns a failure into a message', async () => {
    const calls: string[] = []
    const plugin = defineStudioPlugin({
      name: 'one',
      commands: {
        hello: { run: () => calls.push('hello') },
        audit: { scope: 'document', types: ['post'], run: () => calls.push('audit') },
        tokens: { permission: 'authToken.manage', run: () => {} },
        broken: {
          run: async () => {
            throw new Error('it broke')
          },
        },
      },
    })
    const { commands } = collectPlugins(defineStudio({ plugins: [plugin] }))
    expect(commands.map((command) => [command.key, command.scope, command.plugin])).toEqual([
      ['hello', 'global', 'one'],
      ['audit', 'document', 'one'],
      ['tokens', 'global', 'one'],
      ['broken', 'global', 'one'],
    ])
    const failures: string[] = []
    const context = {} as Parameters<typeof runPluginCommand>[1]
    const quiet = console.error
    console.error = () => {}
    try {
      for (const command of commands) runPluginCommand(command, context, (problem) => failures.push(problem))
      await new Promise((resolve) => setTimeout(resolve, 0))
    } finally {
      console.error = quiet
    }
    expect(calls).toEqual(['hello', 'audit'])
    expect(failures).toEqual(['it broke'])
  })

  it('refuses two plugins that add a view of the same name', () => {
    const one = defineStudioPlugin({ name: 'one', views: { score: View } })
    const two = defineStudioPlugin({ name: 'two', views: { score: View } })
    expect(() => defineStudio({ plugins: [one, two] })).toThrow(
      'Studio plugins "one" and "two" both add a view named "score"',
    )
  })

  it('refuses something that is not the Studio half of a plugin', () => {
    expect(() => defineStudio({ plugins: [{ name: 'seo' } as never] })).toThrow(
      /plugins\[0\] is not a Studio plugin/,
    )
  })

  it('checks the slot names a plugin overrides', () => {
    const plugin = defineStudioPlugin({ name: 'brand', components: { Sidebar: View } })
    expect(() => defineStudio({ plugins: [plugin] })).toThrow(
      'Studio plugin "brand": "Sidebar" is not a Studio slot',
    )
  })

  it('lets the project override a slot over a plugin, and a later plugin over an earlier one', () => {
    const first = defineStudioPlugin({ name: 'first', components: { Login: A, Shell: A } })
    const second = defineStudioPlugin({ name: 'second', components: { Shell: B } })
    const components = collectComponents(defineStudio({ plugins: [first, second], components: { Login: C } }))
    expect(components.Shell).toBe(B)
    expect(components.Login).toBe(C)
  })

  it('keeps the project inputs over a plugin one', () => {
    const plugin = defineStudioPlugin({ name: 'seo', inputs: { 'seo.text': View } })
    expect(collectInputs(defineStudio({ plugins: [plugin], inputs: { 'seo.text': A } }))['seo.text']).toBe(A)
  })

  it('shows a view only on the types it names', () => {
    const plugin = defineStudioPlugin({
      name: 'seo',
      views: { everywhere: View, posts: { component: View, types: ['post'] } },
      tools: { audit: Tool },
    })
    const config = defineStudio({ plugins: [plugin] })
    renderToString(
      createElement(
        PluginProvider,
        { config },
        createElement(Probe, { type: 'post' }),
        createElement(Probe, { type: 'author' }),
      ),
    )
    expect(seen).toEqual({ post: ['everywhere', 'posts'], author: ['everywhere'], tools: ['audit'] })
  })

  it('adds the inputs of @vandracms/fields unless the config has them', () => {
    expect(withBuiltins({}).plugins?.map((plugin) => plugin.name)).toEqual(['fields'])
    const own = defineStudioPlugin({ name: 'fields', inputs: {} })
    expect(withBuiltins({ plugins: [own] }).plugins).toEqual([own])
  })
})
