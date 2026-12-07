import { defineConfig } from 'vite';
export default defineConfig({ root: 'page', base: './', build: { outDir: '../dist/page', emptyOutDir: true },
  server: { proxy: { '/wrapped.json': 'http://127.0.0.1:4789', '/api': 'http://127.0.0.1:4789' } } });
