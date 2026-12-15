import { defineConfig } from 'vitest/config'

// The guides' examples are tested here, so a guide cannot drift from the API it describes.
export default defineConfig({
  resolve: { conditions: ['@vandra/source'] },
  ssr: { resolve: { conditions: ['@vandra/source'] } },
  test: { include: ['examples/**/*.test.ts', 'test/**/*.test.ts'] },
})
