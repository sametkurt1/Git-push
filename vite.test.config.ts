import { defineConfig } from 'vite'
import path from 'path'

export default defineConfig({
  build: {
    outDir: 'dist-electron',
    lib: {
      entry: path.resolve(__dirname, 'test/entry.ts'),
      formats: ['cjs'],
      fileName: () => 'test-entry.cjs',
    },
    rollupOptions: {
      external: ['electron', 'path', 'fs', 'child_process', 'crypto', 'os'],
    },
    minify: false,
    emptyOutDir: false,
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
})
