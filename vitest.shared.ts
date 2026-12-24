import { defineConfig } from 'vitest/config'

/**
 * Shared Vitest settings. The `@vandracms/source` condition makes workspace
 * packages resolve to their TypeScript sources, so tests never need a build.
 */
export default defineConfig({
  resolve: { conditions: ['@vandracms/source'] },
  ssr: { resolve: { conditions: ['@vandracms/source'] } },
  test: {
    include: ['test/**/*.test.ts'],
  },
})
