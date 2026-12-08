import { toBlob } from 'html-to-image';
import { zipSync } from 'fflate';
import type { Card, WrappedReport } from '../src/crunch/types.js';
import { renderCard, fitCard, sourcesLine, type CardPos, type NameMap, type ProjectIcons } from './cards.js';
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
    fitCard(el);
    const b = await toBlob(el, { width: 1080, height: 1920, pixelRatio: 1, cacheBust: true });
    if (!b) throw new Error('card render failed');
    return b;
  } finally { host.remove(); }
}

const pngOf = (r: WrappedReport, x: ReviewResult, i: number) =>
  cardPng(r.cards[i], x.names, r, { index: i, total: r.cards.length }, x.icons);

/** Every reviewed card as NN-<cardId>.png in one zip: names already mapped, icons and the pick applied. */
async function zipCards(x: ReviewResult): Promise<Blob> {
  const r = x.report;
  const files: Record<string, Uint8Array> = {};
  for (const [i, c] of r.cards.entries())
    files[`${two(i + 1)}-${c.id}.png`] = new Uint8Array(await (await pngOf(r, x, i)).arrayBuffer());
  return new Blob([zipSync(files, { level: 0 }) as BlobPart], { type: 'application/zip' });
}

export async function exportAll(x: ReviewResult) {
  download(await zipCards(x), `coding-wrapped-${x.report.year}-cards.zip`);
}

/** The same zip, posted to the CLI, which builds a narrated mp4 with ffmpeg. The server never re-renders a card,
 *  so what the review screen decided is all it sees. A failure throws the server's plain-text message. */
export async function exportNarrated(x: ReviewResult) {
  const res = await fetch('./api/video', { method: 'POST', headers: { 'content-type': 'application/zip' }, body: await zipCards(x) });
  if (!res.ok) throw new Error(await res.text());
  download(await res.blob(), `coding-wrapped-${x.report.year}-narrated.mp4`);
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
