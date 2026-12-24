import { createHighlighter } from 'shiki'
import { codeTheme } from './code-theme.mjs'

const langs = ['graphql', 'js', 'json', 'md', 'sh', 'toml', 'ts', 'tsx', 'yaml']
const highlighter = await createHighlighter({ themes: [codeTheme], langs })

/** A code sample as HTML. A language that is not listed above is shown as plain text. */
export function highlight(code: string, language?: string): string {
  const lang = language && langs.includes(language) ? language : 'text'
  return highlighter.codeToHtml(code, { lang, theme: 'vandra' })
}
