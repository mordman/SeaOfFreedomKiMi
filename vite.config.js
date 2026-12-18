import { defineConfig } from 'vite';

// @dimforge/rapier3d-compat встраивает WASM в base64, поэтому отдельная раздача
// .wasm файлов не требуется, но пакет нужно исключить из prebundle-оптимизаций Vite,
// иначе инициализация физического движка может ломаться в dev-режиме.
export default defineConfig({
  base: './',
  assetsInclude: ['**/*.wasm'],
  server: {
    port: 5173,
    host: false
  },
  build: {
    target: 'esnext',
    chunkSizeWarningLimit: 6000
  },
  optimizeDeps: {
    exclude: ['@dimforge/rapier3d-compat']
  }
});
