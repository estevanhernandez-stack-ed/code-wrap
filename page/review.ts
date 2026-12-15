import type { Card, WrappedReport } from '../src/crunch/types.js';
import { renderCard, sourcesLine, type NameMap, type ProjectIcons } from './cards.js';

export interface ReviewResult {
  names: NameMap;                 // hidden names become "Project A", "Project B"...
  icons: ProjectIcons;            // only icons whose project name is revealed
  report: WrappedReport;          // a copy with the chosen decision applied; the player's report is untouched
  action: 'all' | 'card';
  video?: boolean;                // true: record a video of every card instead of exporting PNGs
  narrated?: boolean;             // true: post the reviewed PNGs to the CLI's ffmpeg route for a narrated mp4
  music?: File;                   // optional soundtrack for the video, mixed into the recording only
}

/** Real names the review lists. Crunch records which names are still pseudonyms (standIns); those are already
 *  hidden, so they are neither listed nor aliased. An older report without the field lists every name. */
export const listedNames = (r: Pick<WrappedReport, 'names' | 'standIns'>) => {
  const masked = new Set(r.standIns ?? []);
  return r.names.filter((n) => !masked.has(n));
};

export function nameMap(r: Pick<WrappedReport, 'names' | 'standIns'>, revealed: ReadonlySet<string>): NameMap {
  const alias = new Map(listedNames(r).map((n, i) =>
    [n, `Project ${String.fromCharCode(65 + (i % 26))}${i >= 26 ? Math.floor(i / 26) : ''}`]));
  return (name) => (revealed.has(name) || !alias.has(name) ? name : alias.get(name)!);
}

/** project id -> real name, read off every project reference on the cards. */
function projectNames(cards: Card[]): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (v: unknown) => {
    if (Array.isArray(v)) { v.forEach(walk); return; }
    if (!v || typeof v !== 'object') return;
    const o = v as Record<string, unknown>;
    if (typeof o.id === 'string' && typeof o.name === 'string') out.set(o.id, o.name);
    Object.values(o).forEach(walk);
  };
  cards.forEach((c) => walk(c.data));
  return out;
}

/** A real icon may ride along only while its project's real name is showing. */
export function iconsFor(r: Pick<WrappedReport, 'cards' | 'projectIcons'>, revealed: ReadonlySet<string>): ProjectIcons {
  const byId = projectNames(r.cards);
  const out: ProjectIcons = {};
  for (const [id, url] of Object.entries(r.projectIcons ?? {})) {
    const name = byId.get(id);
    if (name !== undefined && revealed.has(name)) out[id] = url;
  }
  return out;
}

/** The report as exported: the decisions card shows the one picked title, or none. */
export function withPick(r: WrappedReport, title: string | null): WrappedReport {
  return { ...r, cards: r.cards.map((c) => c.id !== 'decisions' ? c
    : { ...c, data: { ...c.data, picks: title === null ? [] : [{ title }] } }) };
}

let canNarrate = false;
/** Ask the CLI once what it can do. The narrated button needs ffmpeg and a voice: with no voice it made a silent video. A failed ask means no button. */
export async function loadCaps(): Promise<void> {
  try { const res = await fetch('./api/caps'); const caps = res.ok ? await res.json() as { ffmpeg?: boolean; voice?: boolean } : {}; canNarrate = caps.ffmpeg === true && caps.voice === true; }
  catch { canNarrate = false; }
}

export function openReview(r: WrappedReport, current = 0): Promise<ReviewResult | null> {
  const dlg = document.getElementById('review') as HTMLDialogElement;
  const list = dlg.querySelector('#review-names') as HTMLUListElement;
  const none = document.getElementById('review-none') as HTMLElement;
  const decisions = document.getElementById('review-decisions') as HTMLFieldSetElement;
  const revealed = new Set<string>();
  let pick: string | null = null;

  const listed = listedNames(r);
  const showAll = document.getElementById('review-all') as HTMLInputElement;
  (document.getElementById('review-all-row') as HTMLElement).hidden = listed.length < 2;
  showAll.checked = false;
  const sync = () => { showAll.checked = listed.length > 0 && revealed.size === listed.length; };
  list.replaceChildren(...listed.map((n) => {
    const li = document.createElement('li');
    const label = document.createElement('label');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.onchange = () => { box.checked ? revealed.add(n) : revealed.delete(n); sync(); };
    const text = document.createElement('span');
    text.textContent = n;
    label.append(box, ' ', text);
    li.append(label);
    return li;
  }));
  // One tick shows or hides every name; hidden stays the default each time the review opens.
  showAll.onchange = () => {
    for (const box of list.querySelectorAll<HTMLInputElement>('input[type=checkbox]')) box.checked = showAll.checked;
    revealed.clear();
    if (showAll.checked) for (const n of listed) revealed.add(n);
  };
  list.hidden = !listed.length;
  none.hidden = listed.length > 0;

  const titles = r.cards.some((c) => c.id === 'decisions') ? (r.decisionTitles ?? []) : [];
  decisions.hidden = !titles.length;
  decisions.replaceChildren();
  if (titles.length) {
    const legend = document.createElement('legend');
    legend.textContent = 'Pick a decision to show';
    const rows = [null, ...titles].map((t) => {
      const label = document.createElement('label');
      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'review-decision';
      radio.checked = t === null;
      radio.onchange = () => { if (radio.checked) pick = t; };
      const text = document.createElement('span');
      text.textContent = t ?? 'None';
      label.append(radio, ' ', text);
      return label;
    });
    decisions.append(legend, ...rows);
  }

  const musicInput = document.getElementById('review-music') as HTMLInputElement;
  musicInput.value = '';
  const result = (action: ReviewResult['action'], video = false, narrated = false): ReviewResult => {
    const x: ReviewResult = { names: nameMap(r, revealed), icons: iconsFor(r, revealed), report: withPick(r, pick), action };
    if (narrated) x.narrated = true;
    if (video) { x.video = true; const m = musicInput.files?.[0]; if (m) x.music = m; }
    return x;
  };

  // Test hook, not a public API: the card as it would be exported with the current review choices.
  if (location.hostname === '127.0.0.1') {
    (window as unknown as { __exportPreview: (id: string) => string }).__exportPreview = (id) => {
      const x = result('all');
      const index = x.report.cards.findIndex((c) => c.id === id);
      return index < 0 ? '' : renderCard(x.report.cards[index], x.names, r.year,
        { index, total: r.cards.length }, x.icons, r.scope).outerHTML;
    };
  }

  const all = document.getElementById('review-export-all') as HTMLButtonElement;
  const one = document.getElementById('review-export-card') as HTMLButtonElement;
  const video = document.getElementById('review-video') as HTMLButtonElement;
  const narrated = document.getElementById('review-narrated') as HTMLButtonElement;
  narrated.hidden = !canNarrate;
  (document.getElementById('review-sources') as HTMLElement).textContent = `Read for this report: ${sourcesLine(r)}.`;
  const cancel = document.getElementById('review-cancel') as HTMLButtonElement;
  one.textContent = `Export this card (${String(current + 1).padStart(2, '0')})`;
  dlg.showModal();
  return new Promise((done) => {
    let out: ReviewResult | null = null;
    // Escape and Cancel both land here, so a dismissed dialog always settles the promise.
    dlg.onclose = () => done(out);
    all.onclick = () => { out = result('all'); dlg.close(); };
    one.onclick = () => { out = result('card'); dlg.close(); };
    video.onclick = () => { out = result('all', true); dlg.close(); };
    narrated.onclick = () => { out = result('all', false, true); dlg.close(); };
    cancel.onclick = () => dlg.close();
  });
}
