import { defineConfig } from 'vitest/config'

/**
 * Shared Vitest settings. The `@vandra/source` condition makes workspace
 * packages resolve to their TypeScript sources, so tests never need a build.
 */
export default defineConfig({
  resolve: { conditions: ['@vandra/source'] },
  ssr: { resolve: { conditions: ['@vandra/source'] } },
  test: {
    include: ['test/**/*.test.ts'],
  },
})
