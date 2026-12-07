import { lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { extname, join, sep } from 'node:path';

/** Where a project's own icon may live, relative to its repo root. First regular file wins. */
export const ICON_CANDIDATES = [
  'icon.png', 'logo.png', 'logo.svg', 'icon.svg', 'favicon.png', 'favicon.svg', 'favicon.ico',
  'public/favicon.svg', 'public/favicon.png', 'public/favicon.ico', 'public/logo.svg', 'public/logo.png',
  'assets/icon.png', 'assets/logo.png', 'assets/logo.svg', '.github/logo.png', '.github/logo.svg',
  'docs/logo.png', 'docs/logo.svg', 'src-tauri/icons/icon.png', 'build/icon.png', 'resources/icon.png',
];

export const MAX_ICON_BYTES = 256 * 1024;

/** The first candidate that is a regular file inside the repo. A symlink that resolves outside it is skipped. */
export function findIcon(root: string): string | undefined {
  let realRoot: string;
  try { realRoot = realpathSync(root); } catch { return undefined; }
  for (const rel of ICON_CANDIDATES) {
    const p = join(root, ...rel.split('/'));
    try {
      lstatSync(p);
      const real = realpathSync(p);
      if (!real.startsWith(realRoot.endsWith(sep) ? realRoot : realRoot + sep)) continue;
      if (!statSync(real).isFile()) continue;
      return p;
    } catch { /* missing or unreadable: next candidate */ }
  }
  return undefined;
}

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const ICO = [0x00, 0x00, 0x01, 0x00];
const startsWith = (b: Buffer, sig: number[]) => b.length >= sig.length && sig.every((x, i) => b[i] === x);
// Optional BOM, XML prolog, comments, doctype and whitespace, then an <svg root.
const SVG_ROOT = /^\uFEFF?\s*(?:<\?xml[\s\S]*?\?>\s*)?(?:<!--[\s\S]*?-->\s*)*(?:<!DOCTYPE[^>]*(?:\[[\s\S]*?\])?\s*>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg[\s>/]/i;

/** A data URL for the icon file, or undefined when it is missing, too big, or its bytes do not match its extension. */
export function iconDataUrl(path: string): string | undefined {
  try {
    const ext = extname(path).toLowerCase();
    if (ext !== '.png' && ext !== '.svg' && ext !== '.ico') return undefined;
    const st = statSync(path);
    if (!st.isFile() || st.size > MAX_ICON_BYTES) return undefined;
    const b = readFileSync(path);
    if (b.length > MAX_ICON_BYTES) return undefined;
    if (ext === '.png') return startsWith(b, PNG) ? `data:image/png;base64,${b.toString('base64')}` : undefined;
    if (ext === '.ico') return startsWith(b, ICO) ? `data:image/x-icon;base64,${b.toString('base64')}` : undefined;
    return SVG_ROOT.test(b.toString('utf8')) ? `data:image/svg+xml;base64,${b.toString('base64')}` : undefined;
  } catch { return undefined; }
}
