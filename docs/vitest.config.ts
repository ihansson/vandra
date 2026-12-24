import { defineConfig } from 'vitest/config'

// The guides' examples are tested here, so a guide cannot drift from the API it describes.
export default defineConfig({
  resolve: { conditions: ['@vandracms/source'] },
  ssr: { resolve: { conditions: ['@vandracms/source'] } },
  test: { include: ['examples/**/*.test.ts', 'test/**/*.test.ts'] },
})
