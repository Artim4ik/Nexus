import { resolve } from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin({ exclude: ['@nexus/shared', '@nexus/luau-analyzer'] })],
    resolve: {
      alias: {
        '@shared': resolve(__dirname, 'shared'),
        '@nexus/shared': resolve(__dirname, '../../packages/shared/src'),
        '@nexus/luau-analyzer': resolve(__dirname, '../../packages/luau-analyzer/src'),
      },
    },
    build: {
      // embedded-postgres selects a platform-specific native package at runtime.
      // Never bundle another OS binary into the Windows Electron entry.
      rollupOptions: { external: [/^@embedded-postgres\\//] },
      outDir: 'out/main',
      lib: {
        entry: {
          index: resolve(__dirname, 'electron/main/index.ts'),
          'nexus-mcp': resolve(__dirname, 'electron/mcp/nexus-stdio.ts'),
        },
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin({ exclude: ['@nexus/shared'] })],
    resolve: {
      alias: {
        '@shared': resolve(__dirname, 'shared'),
        '@nexus/shared': resolve(__dirname, '../../packages/shared/src'),
      },
    },
    build: {
      outDir: 'out/preload',
      lib: { entry: resolve(__dirname, 'electron/preload/index.ts') },
    },
  },
  renderer: {
    root: resolve(__dirname, 'src'),
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        '@': resolve(__dirname, 'src'),
        '@shared': resolve(__dirname, 'shared'),
        '@nexus/shared': resolve(__dirname, '../../packages/shared/src'),
        '@nexus/luau-analyzer': resolve(__dirname, '../../packages/luau-analyzer/src'),
      },
    },
    build: {
      outDir: 'out/renderer',
      rollupOptions: {
        input: {
          desktop: resolve(__dirname, 'src/index.html'),
          remote: resolve(__dirname, 'src/remote.html'),
        },
      },
    },
  },
})
