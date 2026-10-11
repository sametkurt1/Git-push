import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import electron from 'vite-plugin-electron'
import renderer from 'vite-plugin-electron-renderer'
import tailwindcss from '@tailwindcss/vite'
import path from 'path'

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    electron([
      {
        entry: 'electron/main.ts',
        vite: {
          build: {
            outDir: 'dist-electron',
            rollupOptions: {
              external: ['electron', 'path', 'fs', 'child_process', 'crypto', 'os'],
            },
          },
        },
      },
      {
        entry: 'electron/preload.ts',
        onstart(options) {
          options.reload()
        },
        vite: {
          build: {
            outDir: 'dist-electron',
            rollupOptions: {
              external: ['electron'],
            },
          },
        },
      },
      // Test suite'inin gerçek GitService/ProjectScanner kodunu CJS olarak yüklemesi için
      {
        entry: 'test/entry.ts',
        vite: {
          build: {
            outDir: 'dist-electron',
            lib: {
              entry: 'test/entry.ts',
              formats: ['cjs'],
              fileName: () => 'test-entry.cjs',
            },
            rollupOptions: {
              external: ['electron'],
            },
            minify: false,
            emptyOutDir: false,
          },
        },
      },
    ]),
    renderer(),
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  build: {
    emptyOutDir: false,
  },
})
