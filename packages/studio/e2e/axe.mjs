/**
 * axe-core for the browser suites: `await axe(page, 'what')` runs the WCAG
 * 2.0 to 2.2 A and AA rules on the whole page and throws on any violation,
 * listing each rule and the first few elements it found.
 */
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'

const SOURCE = await readFile(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8')
/** axe's best-practice rules are left out: they are advice, not WCAG. */
export const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa']

export async function axe(page, what) {
  await page.waitForTimeout(200) // let transitions settle
  if (!(await page.evaluate(() => 'axe' in window))) await page.addScriptTag({ content: SOURCE })
  const found = await page.evaluate(
    (tags) =>
      window.axe
        .run(document, { runOnly: { type: 'tag', values: tags }, resultTypes: ['violations'] })
        .then((r) =>
          r.violations.map((v) => ({
            id: v.id,
            impact: v.impact,
            help: v.help,
            count: v.nodes.length,
            nodes: v.nodes
              .slice(0, 4)
              .map((n) => `${n.target.join(' ')} :: ${n.failureSummary?.split('\n')[1]?.trim() ?? ''}`),
          })),
        ),
    WCAG_TAGS,
  )
  if (found.length)
    throw new Error(
      `${what}: ${found
        .map((v) => `[${v.impact}] ${v.id} (${v.count}): ${v.help}\n      ${v.nodes.join('\n      ')}`)
        .join('\n    ')}`,
    )
}
