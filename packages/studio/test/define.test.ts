import { createElement, type ReactNode } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { collectComponents, defineStudio, defineTheme, resolveTheme } from '../src/define.js'
import { SLOT_NAMES, Slot, SlotProvider, type StudioComponents } from '../src/slots.js'
import { STYLES } from '../src/ui/styles.js'

const Default = ({ title }: { title: string; route: string }) => createElement('h1', null, title)

function render(components: StudioComponents, node: ReactNode) {
  return renderToString(createElement(SlotProvider, { value: components }, node))
}

describe('defineStudio', () => {
  it('turns a plain theme object into a theme', () => {
    const config = defineStudio({ theme: { radius: 'sm', light: { 'surface-raised': '#ffffff' } } })
    expect(resolveTheme(config)).toMatchObject({ kind: 'vandra.theme', radius: 'sm' })
  })

  it('keeps a theme made with defineTheme as it is', () => {
    const theme = defineTheme({ accent: '#7c3aed' })
    expect(resolveTheme(defineStudio({ theme }))).toBe(theme)
    expect(resolveTheme(defineStudio({}))).toBeUndefined()
  })

  it('rejects an unknown token in a theme', () => {
    expect(() => defineStudio({ theme: { light: { 'not-a-token': '#000' } as never } })).toThrow(
      /not a Vandra colour token/,
    )
  })

  it('rejects a component for a slot that does not exist', () => {
    expect(() => defineStudio({ components: { Sidebar: () => null } as never })).toThrow(
      /"Sidebar" is not a Studio slot/,
    )
  })

  it('lists the slots of the M3 brief', () => {
    expect(SLOT_NAMES).toEqual([
      'Shell',
      'Rail',
      'TypeList',
      'DocumentList',
      'DocumentListItem',
      'DocumentHeader',
      'DocumentViews',
      'DocumentActions',
      'Form',
      'FieldWrapper',
      'FieldLabel',
      'BlockItem',
      'Login',
      'EmptyState',
    ])
  })
})

describe('slots', () => {
  const props = { title: 'Acme', route: '#/' }

  it('draws the default when nothing overrides the slot', () => {
    expect(render({}, createElement(Slot<'Shell'>, { name: 'Shell', Default, props }))).toBe('<h1>Acme</h1>')
  })

  it('draws the override with the props and the default', () => {
    const components = collectComponents(
      defineStudio({
        components: {
          Shell: ({ Default: Inner, ...rest }) =>
            createElement('div', { className: 'brand' }, createElement(Inner, rest)),
        },
      }),
    )
    expect(render(components, createElement(Slot<'Shell'>, { name: 'Shell', Default, props }))).toBe(
      '<div class="brand"><h1>Acme</h1></div>',
    )
  })
})

describe('screen styles', () => {
  it('sit in the screens layer and use tokens, not colours or !important', () => {
    expect(STYLES.trim().startsWith('@layer vandra.screens {')).toBe(true)
    expect(STYLES).not.toMatch(/!important/)
    const raw = STYLES.replace(/\/\*[\s\S]*?\*\//g, '').match(
      /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(|(?<![-\w])(white|black)(?![-\w])/gi,
    )
    expect(raw).toBeNull()
  })

  it('no longer sets its own tokens or follows the system scheme by itself', () => {
    expect(STYLES).not.toMatch(/prefers-color-scheme/)
    expect(STYLES).not.toMatch(/--vs-[a-z-]+\s*:/)
  })
})
