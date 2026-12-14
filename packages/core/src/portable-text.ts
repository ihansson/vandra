/**
 * Portable Text, the stored format for rich text (spec section 03).
 * Vandra requires `_key` on every block, span and mark definition.
 */
export interface PortableTextSpan {
  _type: 'span'
  _key: string
  text: string
  marks?: string[]
}

export interface PortableTextMarkDef {
  _type: string
  _key: string
  [field: string]: unknown
}

export interface PortableTextBlock<M = PortableTextMarkDef> {
  _type: 'block'
  _key: string
  style?: string
  listItem?: string
  level?: number
  children: PortableTextSpan[]
  markDefs?: M[]
}

export interface PortableTextCustomBlock {
  _type: string
  _key: string
  [field: string]: unknown
}

/** A rich text value with the custom block and annotation shapes left open. */
export type PortableText = Array<PortableTextBlock | PortableTextCustomBlock>

/** A rich text value whose custom blocks `B` and annotations `M` are known. */
export type TypedPortableText<B, M> = Array<PortableTextBlock<M> | B>

export const DEFAULT_RICH_TEXT_STYLES = ['normal', 'h1', 'h2', 'h3', 'h4', 'blockquote'] as const
export const DEFAULT_RICH_TEXT_LISTS = ['bullet', 'number'] as const
export const DEFAULT_RICH_TEXT_DECORATORS = ['strong', 'em', 'code', 'underline', 'strike-through'] as const
