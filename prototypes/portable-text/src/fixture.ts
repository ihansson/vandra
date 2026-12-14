import { f, type PortableText } from '@vandra/core'

/** The article body from spec section 03, as a Vandra field. */
export const body = f.richText({
  styles: ['normal', 'h2', 'h3', 'blockquote'],
  lists: ['bullet', 'number'],
  decorators: ['strong', 'em', 'code'],
  annotations: { link: f.object({ href: f.string() }) },
  blocks: { callToAction: f.object({ label: f.string(), page: f.reference('page') }) },
})

export const article: PortableText = [
  {
    _type: 'block',
    _key: 'k1',
    style: 'h2',
    markDefs: [],
    children: [{ _type: 'span', _key: 's1', text: 'Pricing', marks: [] }],
  },
  {
    _type: 'block',
    _key: 'k2',
    style: 'normal',
    children: [
      { _type: 'span', _key: 's1', text: 'See the ', marks: [] },
      { _type: 'span', _key: 's2', text: 'full list', marks: ['strong', 'm1'] },
      { _type: 'span', _key: 's3', text: ' before you choose.', marks: [] },
    ],
    markDefs: [{ _type: 'link', _key: 'm1', href: '/pricing' }],
  },
  { _type: 'callToAction', _key: 'k3', label: 'Start now', page: { _ref: 'signup' } },
  {
    _type: 'block',
    _key: 'k4',
    style: 'normal',
    listItem: 'bullet',
    level: 1,
    markDefs: [],
    children: [{ _type: 'span', _key: 's1', text: 'No card needed', marks: [] }],
  },
  {
    _type: 'block',
    _key: 'k5',
    style: 'normal',
    listItem: 'bullet',
    level: 1,
    markDefs: [],
    children: [{ _type: 'span', _key: 's1', text: 'Cancel any time', marks: [] }],
  },
  {
    _type: 'block',
    _key: 'k6',
    style: 'normal',
    markDefs: [],
    children: [{ _type: 'span', _key: 's1', text: 'Questions? Write to us.', marks: [] }],
  },
]
