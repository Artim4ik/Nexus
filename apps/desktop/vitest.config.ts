import { defineConfig } from 'vitest/config'
import { resolve } from 'node:path'

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
  resolve: {
    alias: {
      '@shared': resolve(__dirname, 'shared'),
      '@nexus/shared': resolve(__dirname, '../../packages/shared/src'),
      '@nexus/luau-analyzer': resolve(__dirname, '../../packages/luau-analyzer/src'),
    },
  },
})
