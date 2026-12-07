import { toBlob } from 'html-to-image';
import { zipSync } from 'fflate';
import type { Card, WrappedReport } from '../src/crunch/types.js';
import { renderCard, sourcesLine, type CardPos, type NameMap, type ProjectIcons } from './cards.js';
import type { ReviewResult } from './review.js';

const two = (n: number) => String(n).padStart(2, '0');

/** One card as a 1080x1920 PNG. It is rendered off-screen under <html>, so it takes the current theme. */
export async function cardPng(card: Card, names: NameMap, r: Pick<WrappedReport, 'year' | 'sources' | 'scope'>,
  pos: CardPos, icons: ProjectIcons = {}): Promise<Blob> {
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:-20000px;top:0;width:1080px;height:1920px;pointer-events:none;';
  host.setAttribute('aria-hidden', 'true');
  const el = renderCard(card, names, r.year, sourcesLine(r), pos, icons, r.scope);
  host.append(el);
  document.body.append(host);
  // Test hook, same gate as __exportPreview: which theme the off-screen card actually resolves to.
  if (location.hostname === '127.0.0.1')
    (window as unknown as { __lastExportTheme?: string | null }).__lastExportTheme = el.closest('[data-theme]')?.getAttribute('data-theme') ?? null;
  try {
    await document.fonts.ready;
    const b = await toBlob(el, { width: 1080, height: 1920, pixelRatio: 1, cacheBust: true });
    if (!b) throw new Error('card render failed');
    return b;
  } finally { host.remove(); }
}

const pngOf = (r: WrappedReport, x: ReviewResult, i: number) =>
  cardPng(r.cards[i], x.names, r, { index: i, total: r.cards.length }, x.icons);

export async function exportAll(x: ReviewResult) {
  const r = x.report;
  const files: Record<string, Uint8Array> = {};
  for (const [i, c] of r.cards.entries())
    files[`${two(i + 1)}-${c.id}.png`] = new Uint8Array(await (await pngOf(r, x, i)).arrayBuffer());
  download(new Blob([zipSync(files, { level: 0 }) as BlobPart], { type: 'application/zip' }), `coding-wrapped-${r.year}-cards.zip`);
}

export async function exportOne(x: ReviewResult, index: number) {
  const r = x.report;
  download(await pngOf(r, x, index), `coding-wrapped-${r.year}-${two(index + 1)}-${r.cards[index].id}.png`);
}

export function download(b: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(b);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}
