import { describe, expect, it } from 'vitest'
import { ownAddress } from '../src/ui/panels.js'

describe('the address a previewed page reports', () => {
  it('is believed when it is a web address on the page own origin', () => {
    expect(ownAddress('https://site.example/blog?a=1#top', 'https://site.example')).toBe(
      'https://site.example/blog?a=1#top',
    )
  })

  it('is ignored when it names another site, another scheme or nothing at all', () => {
    for (const claimed of [
      'https://site.example/admin',
      'javascript:alert(1)',
      'data:text/html,hello',
      '/only/a/path',
      '',
    ])
      expect([claimed, ownAddress(claimed, 'https://elsewhere.example')]).toEqual([claimed, undefined])
  })
})
