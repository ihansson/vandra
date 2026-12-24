import { createCssVariablesTheme } from 'shiki'

/** Code in tones of grey, from the `--code-*` variables in src/styles/docs.css, so it follows light and dark. */
export const codeTheme = createCssVariablesTheme({ name: 'vandra', variablePrefix: '--code-' })
