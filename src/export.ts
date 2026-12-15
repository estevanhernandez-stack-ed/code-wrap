import { randomBytes } from 'node:crypto';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { serve, type SaveKind } from './serve.js';
import { readUpload } from './video-ffmpeg.js';
import { hiddenBrowser } from './browser.js';

export interface ExportOptions {
  reportPath: string; pageDir: string; outDir: string; year: number; browser: string;
  theme: 'dark' | 'light'; showNames: boolean; video: boolean;
  onStep?: (step: string) => void;
  startMs?: number;   // give up when the page has not loaded by then
  quietMs?: number;   // give up when a loaded page has said nothing for this long
  launch?: typeof hiddenBrowser;   // a seam for tests
}
export interface Exported { cards: number; cardsDir: string; video?: string }
export class ExportError extends Error {}

const CARD_FILE = /^\d{2}-[a-z0-9-]+\.png$/;

/** Cards and video with nobody at the screen: the page exports itself in a hidden browser and posts the files back here. */
export async function exportReport(o: ExportOptions): Promise<Exported> {
  const cardsDir = join(o.outDir, 'cards');
  const got: Exported = { cards: 0, cardsDir };
  const token = randomBytes(24).toString('hex');
  let settle!: (e?: Error) => void;
  const finished = new Promise<void>((ok, bad) => { settle = (e) => (e ? bad(e) : ok()); });
  finished.catch(() => {});   // it may fail before anyone waits on it
  let timer: NodeJS.Timeout | undefined;
  const giveUp = (ms: number, why: string) => { clearTimeout(timer); timer = setTimeout(() => settle(new ExportError(why)), ms); };
  const heard = () => giveUp(o.quietMs ?? 5 * 60_000, 'The browser stopped answering, so the export stopped.');
  const save = async (kind: SaveKind, body: Buffer) => {
    heard();
    if (kind === 'step-cards') o.onStep?.('Rendering cards');
    else if (kind === 'step-video') o.onStep?.('Making the video');
    else if (kind === 'cards') {
      const rows = readUpload(body);
      mkdirSync(cardsDir, { recursive: true });
      // An earlier export can hold more cards or other numbers: two sets must not mix. Only card files are removed.
      for (const n of readdirSync(cardsDir)) if (CARD_FILE.test(n)) rmSync(join(cardsDir, n));
      for (const r of rows) writeFileSync(join(cardsDir, `${r.nn}-${r.cardId}.png`), r.png);
      got.cards = rows.length;
    } else if (kind === 'mp4' || kind === 'webm') {
      if (!body.length) throw new Error('empty video');
      const file = join(o.outDir, `code-wrap-${o.year}.${kind}`);
      mkdirSync(o.outDir, { recursive: true });
      writeFileSync(file, body);
      got.video = file;
    } else if (kind === 'error') settle(new ExportError('The page could not finish the export.'));
    else if (!got.cards || (o.video && !got.video)) settle(new ExportError('The export ended early.'));
    else settle();
  };
  const s = await serve({ reportPath: o.reportPath, pageDir: o.pageDir, ffmpeg: false, save: { token, handle: save } });
  // After the #, so the token never reaches a server log or a referrer.
  const q = new URLSearchParams({ auto: token, theme: o.theme, names: o.showNames ? '1' : '0', video: o.video ? '1' : '0' });
  let browser: ReturnType<typeof hiddenBrowser> | undefined;
  try {
    giveUp(o.startMs ?? 60_000, `The page did not load in the browser at ${o.browser}. Try another one with --browser.`);
    o.onStep?.('Starting the browser');
    browser = (o.launch ?? hiddenBrowser)(o.browser, `${s.url}#${q}`);
    browser.child.once('error', () => settle(new ExportError(`Could not start the browser at ${o.browser}.`)));
    browser.child.once('exit', () => settle(new ExportError('The browser closed before the export finished.')));
    await finished;
    return got;
  } catch (e) {
    if (e instanceof ExportError && got.cards) throw new ExportError(`${e.message} The cards were saved to ${cardsDir}; the video was not made.`);
    throw e;
  } finally {
    clearTimeout(timer);
    await browser?.close();
    await s.close();
  }
}
