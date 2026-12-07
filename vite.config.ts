import { defineConfig, type Plugin } from 'vite';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// The self-hosted fonts are SIL OFL 1.1, which asks that the license travel with them:
// copy page/fonts/*-OFL.txt into dist/page/fonts next to the bundled woff2 files.
const fontsDir = fileURLToPath(new URL('./page/fonts/', import.meta.url));
const fontLicenses = (): Plugin => ({
  name: 'font-licenses',
  apply: 'build',
  generateBundle() {
    for (const f of readdirSync(fontsDir).filter((x) => x.endsWith('-OFL.txt'))) {
      this.emitFile({ type: 'asset', fileName: `fonts/${f}`, source: readFileSync(fontsDir + f, 'utf8') });
    }
  },
});

export default defineConfig({ root: 'page', base: './', build: { outDir: '../dist/page', emptyOutDir: true },
  plugins: [fontLicenses()],
  server: { proxy: { '/wrapped.json': 'http://127.0.0.1:4789', '/api': 'http://127.0.0.1:4789' } } });
