import type { DocumentViewProps } from '@vandracms/studio'

/** Counts the words in every string field of the document. */
export function WordCount({ document }: DocumentViewProps) {
  const text = Object.entries(document ?? {})
    .filter(([key, value]) => !key.startsWith('_') && typeof value === 'string')
    .map(([, value]) => value as string)
    .join(' ')
  const words = text.split(/\s+/).filter(Boolean).length
  return <p data-testid="word-count">{`${words} words`}</p>
}
