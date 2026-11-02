import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // Integration suites share a configured real PostgreSQL database in CI.
    // Run them sequentially to prevent one suite's cleanup from deleting
    // another suite's live fixtures.
    fileParallelism: false,
  },
})
