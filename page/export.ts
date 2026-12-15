import { toBlob } from 'html-to-image';
import { zipSync } from 'fflate';
import type { Card, WrappedReport } from '../src/crunch/types.js';
import { renderCard, fitCard, type CardPos, type NameMap, type ProjectIcons } from './cards.js';
import type { ReviewResult } from './review.js';

const two = (n: number) => String(n).padStart(2, '0');

// html-to-image drops the stylesheet rules on SVG parts (the clock dial's spokes and ring, the token sparkline), so
// they came out black or missing in PNGs and video. Write each SVG element's computed paint onto it as attributes
// first; the card is a throwaway off-screen copy, so nothing on screen changes.
const SVG_PAINT = ['fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-linecap', 'stroke-linejoin',
  'stroke-dasharray', 'opacity', 'stop-color', 'stop-opacity', 'font-family', 'font-size', 'font-weight', 'letter-spacing'];
export function inlineSvgPaint(root: Element): void {
  for (const el of root.querySelectorAll('svg, svg *')) {
    const cs = getComputedStyle(el);
    for (const p of SVG_PAINT) {
      const v = cs.getPropertyValue(p);
      if (v) el.setAttribute(p, v);
    }
    const color = cs.getPropertyValue('color');   // currentColor in fills and gradient stops
    if (color) (el as SVGElement).style.color = color;
  }
}

/** One card as a 1080x1920 PNG. It is rendered off-screen under <html>, so it takes the current theme. */
export async function cardPng(card: Card, names: NameMap, r: Pick<WrappedReport, 'year' | 'sources' | 'scope'>,
  pos: CardPos, icons: ProjectIcons = {}): Promise<Blob> {
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:-20000px;top:0;width:1080px;height:1920px;pointer-events:none;';
  host.setAttribute('aria-hidden', 'true');
  const el = renderCard(card, names, r.year, pos, icons, r.scope);
  host.append(el);
  document.body.append(host);
  // Test hook, same gate as __exportPreview: which theme the off-screen card actually resolves to.
  if (location.hostname === '127.0.0.1')
    (window as unknown as { __lastExportTheme?: string | null }).__lastExportTheme = el.closest('[data-theme]')?.getAttribute('data-theme') ?? null;
  try {
    await document.fonts.ready;
    fitCard(el);
    inlineSvgPaint(el);
    const b = await toBlob(el, { width: 1080, height: 1920, pixelRatio: 1, cacheBust: true });
    if (!b) throw new Error('card render failed');
    return b;
  } finally { host.remove(); }
}

const pngOf = (r: WrappedReport, x: ReviewResult, i: number) =>
  cardPng(r.cards[i], x.names, r, { index: i, total: r.cards.length }, x.icons);

/** The report in video order: the archetype opens it, because most people watch a few seconds and it sat near the end. */
export function videoOrder(r: WrappedReport): WrappedReport {
  const a = r.cards.filter((c) => c.id === 'archetype');
  return { ...r, cards: [...a, ...r.cards.filter((c) => c.id !== 'archetype')] };
}

/** Every reviewed card as NN-<cardId>.png in one zip: names already mapped, icons and the pick applied. */
export async function zipCards(x: ReviewResult): Promise<Blob> {
  const r = x.report;
  const files: Record<string, Uint8Array> = {};
  for (const [i, c] of r.cards.entries())
    files[`${two(i + 1)}-${c.id}.png`] = new Uint8Array(await (await pngOf(r, x, i)).arrayBuffer());
  return new Blob([zipSync(files, { level: 0 }) as BlobPart], { type: 'application/zip' });
}

export async function exportAll(x: ReviewResult) {
  download(await zipCards(x), `code-wrap-${x.report.year}-cards.zip`);
}

/** The same zip, posted to the CLI, which builds a narrated mp4 with ffmpeg. The server never re-renders a card,
 *  so what the review screen decided is all it sees. A failure throws the server's plain-text message. */
export async function exportNarrated(x: ReviewResult) {
  const res = await fetch('./api/video', { method: 'POST', headers: { 'content-type': 'application/zip' }, body: await zipCards({ ...x, report: videoOrder(x.report) }) });
  if (!res.ok) throw new Error(await res.text());
  download(await res.blob(), `code-wrap-${x.report.year}-narrated.mp4`);
}

export async function exportOne(x: ReviewResult, index: number) {
  const r = x.report;
  download(await pngOf(r, x, index), `code-wrap-${r.year}-${two(index + 1)}-${r.cards[index].id}.png`);
}

export function download(b: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(b);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}
