import { defineConfig } from 'vitest/config'
import { resolve } from 'node:path'

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx'],
    environment: 'node',
    testTimeout: 60_000,
    hookTimeout: 60_000,
    // suites here spawn Electron instances, embedded postgres and agent CLI
    // processes — parallel files contend for ports/profiles/CPU and flake
    fileParallelism: false,
  },
  resolve: {
    alias: {
      '@shared': resolve(__dirname, 'shared'),
      '@nexus/shared': resolve(__dirname, '../../packages/shared/src'),
      '@nexus/luau-analyzer': resolve(__dirname, '../../packages/luau-analyzer/src'),
    },
  },
})
