// Card renderers. Structure and text only: the look (dark or light) comes from style.css and the
// theme on <html data-theme>. A card is a pure function of its data, so export can re-render it.
import type { Card, WrappedReport } from '../src/crunch/types.js';
import { article } from '../src/crunch/archetypes.js';

export type NameMap = (name: string) => string;
export interface CardPos { index: number; total: number }

const AGENT: Record<string, string> = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity', gemini: 'Gemini CLI' };
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'];

const n = (x: number) => x.toLocaleString('en-US');
const one = (x: number) => x.toFixed(1).replace(/\.0$/, '');
const big = (x: number) => x >= 1e9 ? `${one(x / 1e9)}B` : x >= 1e6 ? `${one(x / 1e6)}M` : x >= 1e4 ? `${Math.round(x / 1e3)}k` : n(x);
// Date-only strings are formatted at noon UTC in UTC, so no zone can shift the day.
const asDate = (d: string) => new Date(d + 'T12:00:00Z');
const day = (d: string) => asDate(d).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' });
const shortDay = (d: string) => asDate(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const monthName = (ym: string) => new Date(ym + '-15T12:00:00Z').toLocaleDateString('en-US', { month: 'long', timeZone: 'UTC' });
const hour = (h: number) => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`;
const pct = (x: number) => `${Math.round(x * 100)}%`;
export const esc = (s: string) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const two = (i: number) => String(i).padStart(2, '0');
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

// Rough advance widths (em) for the display face, to size a hero so it fits the card width.
const charEm = (c: string) => /[0-9]/.test(c) ? 0.58 : /[.,:;'!|il]/.test(c) ? 0.28 : c === ' ' ? 0.25 : /[-]/.test(c) ? 0.38
  : /[MW%@]/.test(c) ? 0.86 : /[A-Z]/.test(c) ? 0.66 : /[mw]/.test(c) ? 0.8 : 0.53;
const fit = (text: string, max: number, width = 880) => {
  const em = [...text].reduce((a, c) => a + charEm(c), 0) || 1;
  return Math.max(72, Math.min(max, Math.floor(width / em)));
};

/** Title with its last word as the accent keyword: "Your year." -> Your <kw>year.</kw> */
const title = (text: string) => {
  const i = text.lastIndexOf(' ');
  return `<h1 class="title">${esc(text.slice(0, i + 1))}<span class="kw">${esc(text.slice(i + 1))}</span></h1>`;
};

/** 24-spoke radial dial (viewBox centered on 0,0). hot(h) marks the spokes in the accent. */
function dial(hourly: number[], hot: (h: number) => boolean): string {
  const max = Math.max(1, ...hourly);
  const r0 = 250, r1 = 340;
  const spokes = hourly.map((v, i) => {
    const a = (i / 24) * Math.PI * 2 - Math.PI / 2;
    const len = 18 + (v / max) * (r1 - r0 - 18);
    const [c, s] = [Math.cos(a), Math.sin(a)];
    return `<line class="spoke${hot(i) ? ' hot' : ''}" x1="${(c * r0).toFixed(1)}" y1="${(s * r0).toFixed(1)}" x2="${(c * (r0 + len)).toFixed(1)}" y2="${(s * (r0 + len)).toFixed(1)}"/>`;
  }).join('');
  const lab = (t: string, i: number, rr: number) => {
    const a = (i / 24) * Math.PI * 2 - Math.PI / 2;
    return `<text class="hourlab" x="${(Math.cos(a) * rr).toFixed(1)}" y="${(Math.sin(a) * rr + 10).toFixed(1)}" text-anchor="middle">${t}</text>`;
  };
  const labels = lab('MIDNIGHT', 0, r0 - 46) + lab('NOON', 12, r0 - 46);
  return `<svg class="dial-svg" viewBox="-350 -350 700 700" aria-hidden="true"><circle class="ring" r="${r0 - 14}"/>${spokes}${labels}</svg>`;
}

// SVG ids are document-wide: give each rendered gradient its own so several cards can share one page (review, export).
let gradientSeq = 0;

const hourlyOf = (clock: number[][]) => Array.from({ length: 24 }, (_, h) => sum(clock.map((row) => row?.[h] ?? 0)));

type D = Record<string, any>;
export type ProjectIcons = Record<string, string>;
type Body = (d: D, names: NameMap, year: number, icons: ProjectIcons) => string;

const STAND_IN = /^Project ([A-Z][a-z]+) [A-Z][a-z]+$/;   // a crunch-time mask, e.g. "Project Amber Falcon"
const ALIAS = /^Project ([A-Z]\d*)$/;                      // a review-time alias, e.g. "Project A"
/** True for a name the crunch already masked; the review neither lists nor aliases it. */
export const isStandIn = (name: string) => STAND_IN.test(name.trim());

/** The icon slot beside a project name; same box on every row so names line up.
 *  A real icon (data URL, only present for a personal project shown by its real name) is an <img>, never inline
 *  markup. Work projects get a neutral glyph; everything else a monogram of the displayed name. */
const ICON_URL = /^data:image\/(?:png|svg\+xml|x-icon);base64,[A-Za-z0-9+/=]+$/;
export function projectMark(p: { id: string; name: string; tag?: string }, names: NameMap, icons: ProjectIcons | undefined, size = ''): string {
  const cls = `pmark${size ? ` ${size}` : ''}`;
  if (p.tag === 'work') return `<span class="${cls} work" aria-hidden="true"></span>`;
  const url = icons?.[p.id];
  if (url && ICON_URL.test(url)) return `<img class="${cls} real" src="${esc(url)}" alt="">`;
  const shown = names(p.name).trim();
  // Every stand-in starts with "Project"; the adjective (or the review alias letter) is what tells rows apart.
  const m = STAND_IN.exec(shown) ?? ALIAS.exec(shown);
  const letter = ([...(m ? m[1] : shown)][0] ?? '?').toUpperCase();
  return `<span class="${cls} mono" aria-hidden="true">${esc(letter)}</span>`;
}

const BODY: Record<Card['id'], Body> = {
  year: (d, _names, year) => {
    const stat = (i: number, num: string, tag: string, unit: string, sub: string) => `<div class="stat s${i}">
      <span class="idx">${two(i)}</span>
      <div class="stat-body"><div class="row"><span class="num">${num}</span><span class="tag">${tag}</span></div>
      <div class="unit">${unit}</div><div class="sub">${sub}</div></div></div>`;
    // A year with no agent logs (git only) leads with what it has instead of two zeros.
    if (!d.hours && !d.tokens) return `${title('Your year.')}<section class="stats">
      ${stat(1, big(d.linesAdded), 'LINES', 'lines committed', `<b>${big(d.linesDeleted)}</b> deleted`)}
      ${stat(2, n(d.commits ?? 0), 'GIT', 'commits', 'in your repos')}
      ${stat(3, n(d.activeDays ?? 0), 'DAYS', 'days with code', `of ${year === new Date().getFullYear() ? 'this' : 'the'} year`)}
      </section>`;
    return `${title('Your year.')}<section class="stats">
      ${stat(1, n(Math.round(d.hours)), 'HRS', 'hours an agent was running', d.activeDays ? `across <b>${n(d.activeDays)}</b> active ${d.activeDays === 1 ? 'day' : 'days'}` : '')}
      ${stat(2, big(d.linesAdded), 'LINES', 'lines committed', `<b>${big(d.linesDeleted)}</b> deleted`)}
      ${stat(3, big(d.tokens), 'TOK', 'tokens', `<b>${n(d.prompts)}</b> prompts`)}
      </section>${d.importsExcluded ? `<p class="fine">Lines from ${n(d.importsExcluded)} import-sized ${d.importsExcluded === 1 ? 'commit' : 'commits'} not counted.</p>` : ''}`;
  },

  ships: (d) => {
    // Only what happened: a small year is not told what it did not do.
    const rows = ([[d.prs, 'pull request merged', 'pull requests merged'], [d.tags, 'release tagged', 'releases tagged'],
      [d.decisions, 'decision logged', 'decisions logged']] as [number | undefined, string, string][]).filter(([x]) => (x ?? 0) > 0);
    return `${title('You shipped.')}
    <div class="hero-block"><b class="hero" style="--fs:${fit(n(d.commits), 300)}px">${n(d.commits)}</b><div class="unit">${d.commits === 1 ? 'commit' : 'commits'}</div></div>
    ${rows.length ? `<ul class="ledger">${rows.map(([x, a, b]) => `<li><b>${n(x!)}</b><span>${x === 1 ? a : b}</span></li>`).join('')}</ul>` : ''}`;
  },

  clock: (d) => {
    const hourly = hourlyOf(d.clock as number[][]);
    const byDay = (d.clock as number[][]).map((row) => sum(row ?? []));
    const wd = byDay.indexOf(Math.max(...byDay));
    const max = Math.max(1, ...hourly);
    const bars = hourly.map((v, h) => `<i class="${h === d.peakHour ? 'peak' : ''}" style="--v:${(v / max).toFixed(3)}">${h === d.peakHour ? `<em>${hour(h)}</em>` : ''}</i>`).join('');
    return `${title('Your clock.')}
      <div class="dial only-dark">${dial(hourly, (h) => h === d.peakHour)}
        <div class="center"><div class="center-big" style="--fs:${fit(hour(d.peakHour), 176, 430)}px">${hour(d.peakHour).replace(' ', '&nbsp;')}</div><div class="center-label">peak hour</div></div></div>
      <div class="hourbars only-light"><div class="bars24">${bars}</div>
        <div class="axis"><span>12 AM</span><span>6 AM</span><span>12 PM</span><span>6 PM</span></div></div>
      <p class="lede">Most dangerous at <b>${hour(d.peakHour)}</b>.${wd >= 0 && byDay[wd] > 0 ? ` Busiest on <b>${WEEKDAYS[wd]}</b>.` : ''}</p>`;
  },

  busiest: (d, names, _year, icons) => {
    const dt = asDate(d.day);
    const start = Date.UTC(dt.getUTCFullYear(), 0, 1);
    const week = Math.min(52, Math.floor((dt.getTime() - start) / (7 * 86_400_000)));
    const strip = Array.from({ length: 53 }, (_, i) => `<i class="${i === week ? 'on' : ''}"></i>`).join('');
    const wk = dt.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
    return `${title('Your biggest day.')}
      <b class="hero only-dark" style="--fs:${fit(shortDay(d.day), 300)}px">${shortDay(d.day)}</b>
      <div class="cal slab only-light"><div class="cal-top">${MONTHS[dt.getUTCMonth()].toUpperCase()}</div>
        <div class="cal-day">${dt.getUTCDate()}</div><div class="cal-wk">${wk}</div></div>
      <ul class="facts"><li><b>${d.hours}</b> agent ${d.hours === 1 ? 'hour' : 'hours'}</li>${d.commits ? `<li><b>${n(d.commits)}</b> ${d.commits === 1 ? 'commit' : 'commits'}</li>` : ''}</ul>
      <p class="lede">${day(d.day)}${d.topProject ? `, mostly on ${projectMark(d.topProject, names, icons, 'pm-s')}<b>${esc(names(d.topProject.name))}</b>` : ''}.</p>
      <div class="weeks only-dark" aria-hidden="true">${strip}</div>`;
  },

  streak: (d) => {
    const s = asDate(d.start), e = asDate(d.end);
    const months: { y: number; m: number }[] = [];
    for (let y = s.getUTCFullYear(), m = s.getUTCMonth(); y < e.getUTCFullYear() || (y === e.getUTCFullYear() && m <= e.getUTCMonth()); m = (m + 1) % 12, y += m === 0 ? 1 : 0)
      months.push({ y, m });
    const shown = months.slice(-12);
    // Bright: the streak. Soft: an active day outside it. Dark: a day with nothing. Older reports lack the list.
    const active = new Set((d.active ?? []) as string[]);
    const cols = shown.length <= 2 ? shown.length : shown.length <= 6 ? 3 : 4;
    const grid = shown.map(({ y, m }) => {
      const lead = new Date(Date.UTC(y, m, 1)).getUTCDay();
      const dim = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
      const cells = Array.from({ length: lead }, () => '<i class="pad"></i>').join('') + Array.from({ length: dim }, (_, i) => {
        const iso = `${y}-${two(m + 1)}-${two(i + 1)}`;
        return `<i class="${iso >= d.start && iso <= d.end ? 'on' : active.has(iso) ? 'act' : ''}"></i>`;
      }).join('');
      return `<div class="month"><span class="month-name">${MONTHS[m].slice(0, 3).toUpperCase()}</span><div class="days">${cells}</div></div>`;
    }).join('');
    return `${title('Longest streak.')}
      <div class="hero-block"><b class="hero" style="--fs:${fit(String(d.days), 300)}px">${n(d.days)}</b><div class="unit">days in a row</div></div>
      <div class="months" style="--cols:${cols}" aria-hidden="true">${grid}</div>
      <p class="lede">${day(d.start)} to ${day(d.end)}.</p>`;
  },

  agents: (d) => {
    const rows = Object.entries(d.hours as Record<string, number>);
    const tot = sum(rows.map(([, h]) => h)) || 1;
    const top = (d.hours as Record<string, number>)[d.top] ?? 0;
    return `${title('Your agents.')}
      <div class="hero-block"><b class="hero" style="--fs:${fit(pct(top / tot), 300)}px">${pct(top / tot)}</b>
        <div class="unit">of your hours with ${esc(AGENT[d.top] ?? d.top)}</div></div>
      <ul class="bars">${rows.map(([a, h], i) => `<li class="c${i % 3}" style="--w:${(h / tot).toFixed(4)}">
        <div class="bar-head"><span class="bar-name">${esc(AGENT[a] ?? a)}</span><span class="bar-val">${n(Math.round(h))} h · ${pct(h / tot)}</span></div>
        <div class="track"><i></i></div></li>`).join('')}</ul>`;
  },

  models: (d) => {
    const all = Object.entries(d.tokens as Record<string, number>);
    const tot = sum(all.map(([, t]) => t)) || 1;
    const rows = all.length > 6 ? [...all.slice(0, 5), ['Other', sum(all.slice(5).map(([, t]) => t))] as [string, number]] : all;
    let acc = 0;
    const stops = rows.map(([, t], i) => { const a = acc; acc += t / tot; return `var(--m${i}) ${(a * 100).toFixed(2)}% ${(acc * 100).toFixed(2)}%`; }).join(', ');
    return `${title('Model mix.')}
      <div class="hero-block"><b class="hero" style="--fs:${fit(String(d.count ?? all.length), 300)}px">${d.count ?? all.length}</b>
        <div class="unit">${(d.count ?? all.length) === 1 ? 'model' : 'models'} carried the year</div></div>
      <div class="stackbar only-dark">${rows.map(([, t], i) => `<i style="--w:${(t / tot).toFixed(4)};background:var(--m${i})"></i>`).join('')}</div>
      <div class="model-chart"><div class="donut only-light" style="background:conic-gradient(${stops})"></div>
      <ol class="legend">${rows.map(([m, t], i) => `<li><i class="chip" style="background:var(--m${i})"></i><span class="legend-name">${esc(m)}</span><b>${pct(t / tot)}</b></li>`).join('')}</ol></div>`;
  },

  tokens: (d, _names, year) => {
    const vals = Array.from({ length: 12 }, (_, i) => Number((d.byMonth ?? {})[`${year}-${two(i + 1)}`] ?? 0));
    const max = Math.max(1, ...vals);
    const peak = vals.indexOf(Math.max(...vals));
    // Months after the last one with tokens are the rest of a year in progress: leave them off the line.
    const last = Math.max(0, vals.reduce((a, v, i) => (v > 0 ? i : a), 0));
    const W = 888, H = 300;
    const pts = vals.slice(0, last + 1).map((v, i) => [(i / 11) * W, H - (v / max) * (H - 30)] as const);
    const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
    const gid = `spark-fill-${++gradientSeq}`;
    const novels = d.novels >= 10 ? n(Math.round(d.novels)) : String(d.novels);
    return `${title('Token burn.')}
      <div class="hero-block"><b class="hero" style="--fs:${fit(big(d.tokens), 300)}px">${big(d.tokens)}</b><div class="unit">tokens</div></div>
      ${d.novels >= 0.1 ? `<p class="lede">The output alone would fill about <b>${novels}</b> ${d.novels === 1 ? 'novel' : 'novels'}.</p>` : ''}
      <div class="spark only-dark"><svg viewBox="0 -20 ${W} ${H + 20}" preserveAspectRatio="none" aria-hidden="true">
        <defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="currentColor" stop-opacity=".45"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs>
        <path class="area" d="${line} L${pts[pts.length - 1][0].toFixed(1)},${H} L0,${H} Z" fill="url(#${gid})"/><path class="line" d="${line}"/>
        <circle class="dot" cx="${pts[peak][0].toFixed(1)}" cy="${pts[peak][1].toFixed(1)}" r="12"/></svg></div>
      <div class="skyline only-light" aria-hidden="true">${vals.map((v, i) => `<i class="${i === peak ? 'peak' : i > last ? 'after' : ''}" style="--v:${(v / max).toFixed(3)}"></i>`).join('')}</div>
      <div class="months-axis"><span>JAN</span><span>Peak: ${MONTHS[peak]}</span><span>DEC</span></div>
      ${d.biggestSession ? `<p class="fine">Biggest session: <b>${big(d.biggestSession.tokens)}</b> tokens on ${day(d.biggestSession.day)}.</p>` : ''}
      ${d.backfill ? `<p class="fine">Sanduhr kept the receipts for <b>${big(d.backfill.tokens)}</b> of them, back to ${day(d.backfill.since)}.</p>` : ''}`;
  },

  // Only in reports from before 0.2.0; the same facts are now a line on the tokens card.
  memory: (d) => `${title('The long memory.')}
    <div class="hero-block"><b class="hero" style="--fs:${fit(big(d.tokens), 300)}px">${big(d.tokens)}</b><div class="unit">tokens your transcripts forgot</div></div>
    <p class="lede">Sanduhr kept the receipts back to <b>${day(d.since)}</b>.</p>
    ${d.biggestDay ? `<p class="fine">Biggest day: <b>${big(d.biggestDay.tokens)}</b> tokens on ${day(d.biggestDay.day)}.</p>` : ''}`,

  projects: (d, names, _year, icons) => {
    const top = d.top as { project: { id: string; name: string; tag?: string }; hours: number }[];
    const max = Math.max(1, ...top.map((p) => p.hours));
    return `${title('Top projects.')}<ol class="top">${top.map((p, i) => `<li style="--w:${(p.hours / max).toFixed(4)}">
      <span class="rank">${two(i + 1)}</span>${projectMark(p.project, names, icons)}<span class="pname">${esc(names(p.project.name))}</span><b>${n(Math.round(p.hours))} h</b></li>`).join('')}</ol>`;
  },

  takeover: (d, names, _year, icons) => {
    const name = names(d.project.name);
    return `${title('The project that took over.')}
      <div class="name-row">${projectMark(d.project, names, icons, 'pm-l')}<b class="hero hero-name" style="--fs:${fit(name, 200, 690)}px">${esc(name)}</b></div>
      <div class="share-meter" style="--share:${Number(d.share).toFixed(4)}">
        <div class="pie only-light" aria-hidden="true"></div>
        <div class="share-text"><div class="share-big">${pct(d.share)}</div><div class="share-label">of your ${monthName(d.month)} agent hours</div></div>
        <div class="share-bar only-dark" aria-hidden="true"><i></i></div>
      </div>`;
  },

  decisions: (d) => {
    const picks = ((d.picks ?? []) as { title: string }[]).slice(0, 3);
    return `${title('Decisions made.')}
      <div class="hero-block"><b class="hero" style="--fs:${fit(n(d.count), 300)}px">${n(d.count)}</b><div class="unit">${d.count === 1 ? 'decision' : 'decisions'} logged</div></div>
      ${picks.length ? `<ol class="picks">${picks.map((p, i) => `<li><span class="rank">${two(i + 1)}</span><q>${esc(p.title)}</q></li>`).join('')}</ol>` : ''}`;
  },

  reach: (d, names) => {
    const apps = (d.apps ?? []) as { name: string; installs: number }[];
    const markets = (d.topMarkets ?? []) as { market: string; installs: number }[];
    const sites = (d.sites ?? []) as { name: string; clicks: number }[];
    let country = (c: string) => c;
    try { const dn = new Intl.DisplayNames(['en'], { type: 'region' }); country = (c) => dn.of(c) ?? c; } catch { /* codes stay */ }
    const heroN = d.installs > 0 ? d.installs : d.clicks > 0 ? d.clicks : d.impressions;
    const unit = d.installs > 0 ? (d.installs === 1 ? 'Store install' : 'Store installs') : d.clicks > 0 ? 'clicks from search' : 'search impressions';
    const max = Math.max(1, ...apps.map((a) => a.installs));
    return `${title('Out in the world.')}
      <div class="hero-block"><b class="hero" style="--fs:${fit(big(heroN), 300)}px">${big(heroN)}</b><div class="unit">${unit}</div></div>
      ${d.installs > 0 && d.countries > 1 ? `<p class="lede">Across <b>${n(d.countries)}</b> countries${markets.length ? `, led by ${markets.map((m) => esc(country(m.market))).join(', ')}` : ''}.</p>` : ''}
      ${apps.length > 1 ? `<ol class="top no-mark">${apps.map((a, i) => `<li style="--w:${(a.installs / max).toFixed(4)}">
        <span class="rank">${two(i + 1)}</span><span class="pname">${esc(names(a.name))}</span><b>${n(a.installs)}</b></li>`).join('')}</ol>` : ''}
      ${d.installs > 0 && (d.clicks > 0 || d.impressions > 0) ? `<p class="fine">Search: <b>${big(d.clicks)}</b> clicks from <b>${big(d.impressions)}</b> impressions${sites.length === 1 ? ` on ${esc(names(sites[0].name))}` : d.siteCount > 1 ? ` across ${n(d.siteCount)} sites` : ''}.</p>` : ''}`;
  },

  archetype: (d) => {
    const hourly = (d.hourly as number[] | undefined) ?? Array(24).fill(0);
    const peak = hourly.indexOf(Math.max(...hourly));
    const f = archetypeFigure(d as Parameters<typeof archetypeFigure>[0]);
    const peaked = f?.after === 'peak hour';
    const night = f?.night === true;
    const words = String(d.name).split(' ');
    const name = words.map((w, i) => `<span class="w${i === words.length - 1 ? ' kw' : ''}">${esc(w)}${i === words.length - 1 ? '.' : ''}</span>`).join(' ');
    return `<p class="kicker"><span>You are ${article(String(d.name))}</span></p>
      <h1 class="arch">${name}</h1>
      <div class="dial only-dark">${dial(hourly, night ? (h) => h >= 21 || h < 4 : peaked ? (h) => h === peak : () => false)}
        ${f ? `<div class="center"><div class="center-big" style="--fs:${fit(f.fig, 176, 430)}px">${esc(f.fig).replace(' ', '&nbsp;')}</div><div class="center-label">${esc(f.after)}</div></div>` : ''}</div>
      ${f ? `<div class="meter slab only-light${night ? '' : ' no-pie'}" style="--share:${Number(d.nightShare ?? 0).toFixed(4)}">
        ${night ? '<div class="pie" aria-hidden="true"></div>' : ''}
        <div><div class="pct" style="--fs:${fit(f.fig, 176, night ? 400 : 700)}px">${esc(f.fig).replace(' ', '&nbsp;')}</div><div class="after">${night ? 'of your hours<br>came 9 PM to 4 AM' : peaked ? 'your peak hour' : esc(f.after)}</div></div></div>` : ''}
      <p class="reason">${f && `${f.fig} ${f.after}` === d.reason ? '' : `<b>${esc(d.reason)}.</b> `}<span class="tagline">${esc(d.tagline ?? '')}</span></p>`;
  },

  share: (d, _names, year) => `<h1 class="title">My <span class="kw">${year}</span><br>in code.</h1>
    <div class="recap slab">
      ${!d.hours && !d.tokens
        ? `<div><b>${n(d.commits ?? 0)}</b><span>commits</span></div>
      <div><b>${big(d.linesAdded)}</b><span>lines</span></div>
      <div><b>${n(d.activeDays ?? 0)}</b><span>days with code</span></div>`
        : `<div><b>${n(Math.round(d.hours))}</b><span>agent hours</span></div>
      <div><b>${big(d.linesAdded)}</b><span>lines</span></div>
      <div><b>${big(d.tokens)}</b><span>tokens</span></div>`}
      ${d.streak > 2 || (!d.hours && !d.tokens) ? `<div><b>${n(d.streak)}</b><span>day streak</span></div>` : `<div><b>${n(d.activeDays ?? 0)}</b><span>active days</span></div>`}
    </div>
    ${d.archetype ? `<p class="badge"><span>${esc(d.archetype)}</span></p>` : ''}
    ${d.topAgent ? `<p class="lede">Mostly with <b>${esc(AGENT[d.topAgent] ?? d.topAgent)}</b>.</p>` : ''}`,
};

const DOT = ' · ';

// Friendly names for reader ids; a Claude Code source is "claude:<dir label>", one per config folder.
const SOURCE: Record<string, string> = { claude: 'Claude Code', 'claude-history': 'Claude Code prompt history', codex: 'Codex', antigravity: 'Antigravity', gemini: 'Gemini CLI',
  git: 'git', sanduhr: 'Sanduhr vault', decisions: 'decision log' };
const STATUS: Record<string, string> = { 'not-found': 'not found', failed: 'could not be read', excluded: 'excluded' };
const sourceName = (id: string) => SOURCE[id.split(':')[0]] ?? id;
const fmtSince = (d: string) => new Date(d.slice(0, 10) + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

/** "Claude Code since Jan 2, Codex since Mar 1, git since Jan 2", dot-separated. Several folders of one agent merge into one item. */
/** The archetype card's big figure: the number that earned the name. A report from before 0.2.0 has none, so it keeps
 *  the peak hour; with no hours at all there is no peak, and the card hides the figure rather than show 12 AM. */
export function archetypeFigure(d: { name: string; hourly?: number[]; nightShare?: number; figure?: { fig: string; after: string } }): { fig: string; after: string; night: boolean } | null {
  if (d.name === 'Night Shift Architect') return { fig: pct(d.nightShare ?? 0), after: '9 PM to 4 AM', night: true };
  if (d.figure) return { ...d.figure, night: false };
  const hourly = d.hourly ?? [];
  const max = Math.max(0, ...hourly);
  if (!(max > 0)) return null;
  return { fig: hour(hourly.indexOf(max)), after: 'peak hour', night: false };
}

export function sourcesLine(r: Pick<WrappedReport, 'sources'>): string {
  const by = new Map<string, { read: boolean; since?: string; status: string }>();
  for (const s of r.sources) {
    const name = sourceName(s.name);
    const cur = by.get(name);
    const read = s.status === 'read';
    if (!cur) { by.set(name, { read, since: read ? s.since : undefined, status: s.status }); continue; }
    if (read && (!cur.read || (s.since && (!cur.since || s.since < cur.since)))) by.set(name, { read, since: s.since ?? cur.since, status: s.status });
  }
  // A source that was not there says nothing about the year, so only read, failed and excluded sources are listed.
  return [...by].filter(([, v]) => v.read || v.status !== 'not-found').map(([name, v]) => v.read ? (v.since ? `${name} since ${fmtSince(v.since)}` : name) : `${name}: ${STATUS[v.status] ?? v.status}`).join(DOT);
}

// A dot-separated list where each item stays on one line: a wrap lands between items, never inside a date,
// and the separator leads the next item, so no line ends in a dot.
const segments = (line: string) => line.split(DOT).map((x, i) => `<span class="seg">${i ? '· ' : ''}${esc(x)}</span>`).join(' ');

const SCOPE_LABEL: Record<string, string> = { personal: 'Personal', work: 'Work' };

/**
 * Scales a card's body down when its content is taller than the space above the footer, so a full card (a long
 * coverage line, a streak across five months) never runs into the footer. Call it once the card is in the
 * document and fonts are loaded. The body is laid out wider by the same factor, so it still fills the width.
 */
export function fitCard(el: HTMLElement): void {
  const body = el.querySelector<HTMLElement>('.body');
  if (!body) return;
  body.classList.remove('squeezed');
  body.style.removeProperty('--squeeze');
  const have = body.clientHeight, need = body.scrollHeight;
  if (!have || need <= have + 1) return;
  // Aim a little short of the footer, so the last line does not sit on its rule.
  body.style.setProperty('--squeeze', Math.max(0.7, (have - 24) / need).toFixed(4));
  body.classList.add('squeezed');
}

/** One 1080x1920 card. pos drives the story progress bar and the NN / NT counter. scope labels the year card of a split report. */
export function renderCard(card: Card, names: NameMap, year: number, pos?: CardPos, icons: ProjectIcons = {}, scope?: string): HTMLElement {
  const el = document.createElement('section');
  const night = card.id === 'archetype' && card.data.name === 'Night Shift Architect';
  el.className = `card act-${card.act} card-${card.id}${night ? ' is-night' : ''}`;
  el.dataset.card = card.id;
  el.setAttribute('aria-label', pos ? `Card ${pos.index + 1} of ${pos.total}` : `Card: ${card.id}`);
  const progress = pos
    ? `<div class="progress" aria-hidden="true">${Array.from({ length: pos.total }, (_, i) => `<i${i <= pos.index ? ' class="on"' : ''}></i>`).join('')}</div>` : '';
  // The crescent is the Night Shift signature in the light look; other archetypes keep a clear field.
  el.innerHTML = `${progress}${night ? '<div class="moon only-light" aria-hidden="true"></div>' : ''}
    <header class="masthead"><span class="label">Code-Wrap${card.id === 'year' && scope && SCOPE_LABEL[scope] ? `<span class="scope">${SCOPE_LABEL[scope]}</span>` : ''}</span><span class="label year">${year}</span></header>
    <div class="body">${BODY[card.id](card.data as D, names, year, icons)}</div>
    <footer class="foot">
      ${card.coverage ? `<p class="coverage">${segments(card.coverage)}</p>` : ''}
      ${card.id === 'share' ? `<p class="way-in"><span>Get yours</span><b>npx @626labs/code-wrap</b></p>` : ''}
      <div class="sig"><span>626 Labs</span><span>${pos ? `${two(pos.index + 1)} / ${two(pos.total)}` : ''}</span></div>
    </footer>`;
  return el;
}
