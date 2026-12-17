import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 90_000,
    // Each file gets its own Miniflare instance with an in-memory D1 database.
    fileParallelism: false,
  },
})
