import { describe, expect, it } from 'vitest'
import { article, outline } from '../src/lib/article'

describe('article', () => {
  it('gives headings an id and a link, and lists them', () => {
    const { html, headings } = article('<h2>Save &amp; <code>publish</code></h2><p>x</p><h3>Next</h3>')
    expect(headings).toEqual([
      { id: 'save-publish', html: 'Save &amp; publish', depth: 2 },
      { id: 'next', html: 'Next', depth: 3 },
    ])
    expect(html).toContain('<h2 id="save-publish">')
    expect(html).toContain('href="#next"')
  })

  it('keeps an id that is there, and never uses one twice', () => {
    const { headings } = article('<h2 id="input">Input</h2><h2>Input</h2><h2>Input</h2>')
    expect(headings.map((heading) => heading.id)).toEqual(['input', 'input-1', 'input-2'])
  })

  it('puts tables in a box that scrolls', () => {
    expect(article('<table><tr></tr></table>').html).toBe('<div class="table"><table><tr></tr></table></div>')
  })
})

describe('outline', () => {
  const heading = (depth: 2 | 3) => ({ id: 'x', html: 'x', depth })
  it('leaves out subsections on a long page, and a list of one', () => {
    expect(outline([heading(2), heading(3)])).toHaveLength(2)
    expect(outline([...Array(3).fill(heading(2)), ...Array(30).fill(heading(3))])).toHaveLength(3)
    expect(outline([heading(2)])).toEqual([])
  })
})
