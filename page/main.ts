import type { WrappedReport } from '../src/crunch/types.js';
import { renderCard, fitCard, sourcesLine, type NameMap } from './cards.js';
import { openReview, loadCaps, listedNames, nameMap } from './review.js';
import { exportAll, exportOne, exportNarrated, download } from './export.js';
import { recordVideo, videoSeconds } from './video.js';
import { autoFrom, runAuto } from './auto.js';

export { sourcesLine };
export let names: NameMap = (s) => s;
export function setNames(m: NameMap) { names = m; }

export type Theme = 'dark' | 'light';
export const THEME_KEY = 'code-wrap-theme';
const HIDE_KEY = 'code-wrap-hide-names';
const root = document.documentElement;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const storedTheme = (): Theme | null => {
  try { const t = localStorage.getItem(THEME_KEY); return t === 'dark' || t === 'light' ? t : null; } catch { return null; }
};
const preferred = (): Theme => (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');

/** The current look. Exports read it from <html data-theme>. */
export function setTheme(t: Theme) {
  root.dataset.theme = t;
  try { localStorage.setItem(THEME_KEY, t); } catch { /* private mode: the pick lasts this visit */ }
  const btn = document.getElementById('theme');
  if (btn) btn.setAttribute('aria-label', t === 'dark' ? 'Theme: switch to light mode' : 'Theme: switch to dark mode');
}

// Scale the 1080x1920 card to the viewport; the card's own box stays full size for export.
const fitStage = () => {
  const nav = document.getElementById('controls')?.offsetHeight ?? 0;
  const fit = Math.min(1, innerWidth / 1080, (innerHeight - nav) / 1920);
  root.style.setProperty('--fit', String(Math.max(0.1, fit)));
};

export function startPlayer(r: WrappedReport, stage: HTMLElement) {
  let i = 0;
  const total = r.cards.length;
  // Names on screen: shown, or the aliases an export uses, for a shared screen or someone at your shoulder. The pick sticks.
  let hidden = false;
  try { hidden = localStorage.getItem(HIDE_KEY) === '1'; } catch { /* private mode */ }
  const aliases = nameMap(r, new Set());
  const namesBtn = $<HTMLButtonElement>('names');
  namesBtn.hidden = !listedNames(r).length;
  const show = () => {
    const frame = document.createElement('div');
    frame.className = 'frame';
    const card = renderCard(r.cards[i], hidden ? aliases : names, r.year, { index: i, total }, hidden ? {} : r.projectIcons ?? {}, r.scope);
    namesBtn.textContent = hidden ? 'Show names' : 'Hide names';
    frame.append(card);
    stage.replaceChildren(frame);
    void document.fonts.ready.then(() => fitCard(card));
    $('pos').textContent = `${i + 1} / ${total}`;
    $<HTMLButtonElement>('prev').disabled = i === 0;
    $<HTMLButtonElement>('next').disabled = i === total - 1;
  };
  $('prev').onclick = () => { i = Math.max(0, i - 1); show(); };
  $('next').onclick = () => { i = Math.min(total - 1, i + 1); show(); };
  namesBtn.onclick = () => {
    hidden = !hidden;
    try { localStorage.setItem(HIDE_KEY, hidden ? '1' : '0'); } catch { /* the pick lasts this visit */ }
    show();
  };
  $('theme').onclick = () => {
    setTheme(root.dataset.theme === 'dark' ? 'light' : 'dark');
    const card = stage.querySelector<HTMLElement>('.card');   // the two looks lay out differently: fit again
    if (card) fitCard(card);
  };
  const exportBtn = $<HTMLButtonElement>('export');
  exportBtn.onclick = async () => {
    const at = i;   // the player must not drift under the dialog
    const res = await openReview(r, at);
    if (!res) return;
    const status = $('status');
    exportBtn.disabled = true;
    try {
      if (res.narrated) {
        status.textContent = 'Rendering narrated video.';
        try { await exportNarrated(res); status.textContent = ''; }
        catch (e) {
          // Show the server's message only when it is one of ours; anything else gets the plain line.
          const m = e instanceof Error ? e.message : '';
          status.textContent = /^(narration failed: [\w .:]+|video render failed)$/.test(m) ? m : 'Video export failed.';
          await new Promise((ok) => setTimeout(ok, 4000));
          status.textContent = '';
        }
      } else if (res.video) {
        const secs = videoSeconds(res.report);
        try {
          const { blob, ext } = await recordVideo(res.report, res.names, res.music, {
            icons: res.icons,
            onPath: (p) => { status.textContent = p === 'webcodecs'
              ? `Rendering video, about ${secs} seconds.`
              : `Recording, about ${secs} seconds. Keep this tab in front.`; },
          });
          download(blob, `code-wrap-${res.report.year}.${ext}`);
          status.textContent = '';
        } catch (e) {
          status.textContent = 'Video export failed.';
          console.error('video export', e instanceof Error ? e.name : typeof e);
          await new Promise((ok) => setTimeout(ok, 2500));
          status.textContent = '';
        }
      } else {
        exportBtn.textContent = 'Exporting';
        try { await (res.action === 'card' ? exportOne(res, at) : exportAll(res)); }
        catch { exportBtn.textContent = 'Export failed'; await new Promise((ok) => setTimeout(ok, 2500)); }
      }
    } finally { exportBtn.disabled = false; exportBtn.textContent = 'Export'; }
  };
  addEventListener('keydown', (e) => {
    if ((document.getElementById('review') as HTMLDialogElement | null)?.open) return;   // arrows belong to the dialog
    if (e.key === 'ArrowRight') $('next').click();
    if (e.key === 'ArrowLeft') $('prev').click();
  });
  $('controls').hidden = false;
  fitStage();
  show();
}

/** First visit: ask dark or light before card 1. Resolves once a theme is set. */
function preroll(): Promise<void> {
  const saved = storedTheme();
  if (saved) { setTheme(saved); return Promise.resolve(); }
  const pref = preferred();
  root.dataset.theme = pref;          // style the question itself; not stored until picked
  const box = $('preroll');
  box.hidden = false;
  const buttons = [...box.querySelectorAll<HTMLButtonElement>('button[data-pick]')];
  const preset = buttons.find((b) => b.dataset.pick === pref);
  preset?.setAttribute('aria-pressed', 'true');
  preset?.focus();
  return new Promise((done) => {
    for (const b of buttons) b.onclick = () => { setTheme(b.dataset.pick as Theme); box.hidden = true; done(); };
  });
}

async function start() {
  addEventListener('resize', fitStage);
  const stage = $('stage');
  try {
    const res = await fetch('./wrapped.json');
    if (!res.ok) throw new Error(String(res.status));
    const r = (await res.json()) as WrappedReport;
    (window as unknown as { __report: WrappedReport }).__report = r;
    if (!r.cards?.length) { stage.innerHTML = '<p class="notice">No cards yet: the report has no data for this year.</p>'; return; }
    const auto = autoFrom(location.hash);
    if (auto) { await runAuto(r, auto); return; }
    await preroll();
    await loadCaps();
    startPlayer(r, stage);
  } catch {
    root.dataset.theme ||= preferred();
    stage.innerHTML = '<p class="notice">Could not load wrapped.json. Run <code>code-wrap open wrapped-&lt;year&gt;.json</code>.</p>';
  }
}
start();
