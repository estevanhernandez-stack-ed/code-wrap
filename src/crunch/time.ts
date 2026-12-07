import type { AgentId, Event } from '../types.js';

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', hourCycle: 'h23', weekday: 'short' });
    fmtCache.set(tz, f);
  }
  return f;
}
const WD: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export function localParts(iso: string | number, tz: string) {
  const parts = Object.fromEntries(fmt(tz).formatToParts(new Date(iso)).map((p) => [p.type, p.value]));
  const day = `${parts.year}-${parts.month}-${parts.day}`;
  return { day, hour: Number(parts.hour), weekday: WD[parts.weekday], month: day.slice(0, 7), year: Number(parts.year) };
}

export const inYear = (iso: string | number, year: number, tz: string) => localParts(iso, tz).year === year;

export const IDLE_MS = 30 * 60_000;
export const TAIL_MS = 60_000;
export interface Interval { start: number; end: number }
export interface Segment extends Interval { agent: AgentId; projectId: string }

function yearBounds(year: number, tz: string): Interval {
  // Find local midnight Jan 1 of year and year+1 by searching UTC hours around them (zones are within +-14h).
  const edge = (y: number) => {
    for (let h = -15; h <= 15; h++) {
      const t = Date.UTC(y, 0, 1, 0, 0) - h * 3600_000;
      const p = localParts(t, tz);
      const prev = localParts(t - 60_000, tz);
      if (p.year === y && p.day === `${y}-01-01` && p.hour === 0 && prev.year === y - 1) return t;
    }
    // Zones with a non-hour offset: walk minutes.
    for (let m = -15 * 60; m <= 15 * 60; m++) {
      const t = Date.UTC(y, 0, 1) - m * 60_000;
      if (localParts(t, tz).year === y && localParts(t - 60_000, tz).year === y - 1) return t;
    }
    return Date.UTC(y, 0, 1);
  };
  return { start: edge(year), end: edge(year + 1) };
}

export function segments(events: Event[], year: number, tz: string): Segment[] {
  const bySession = new Map<string, { t: number[]; agent: AgentId; projectId: string }>();
  for (const e of events) {
    if (e.kind !== 'turn' && e.kind !== 'edit') continue;
    const k = `${e.agent}:${e.session}:${e.project.id}`;
    let s = bySession.get(k);
    if (!s) bySession.set(k, (s = { t: [], agent: e.agent, projectId: e.project.id }));
    s.t.push(Date.parse(e.at));
  }
  const yb = yearBounds(year, tz);
  const out: Segment[] = [];
  for (const s of bySession.values()) {
    s.t.sort((a, b) => a - b);
    let start = s.t[0], last = s.t[0];
    const push = () => {
      const seg = { start: Math.max(start, yb.start), end: Math.min(last + TAIL_MS, yb.end), agent: s.agent, projectId: s.projectId };
      if (seg.end > seg.start) out.push(seg);
    };
    for (const t of s.t.slice(1)) {
      if (t - last > IDLE_MS) { push(); start = t; }
      last = t;
    }
    push();
  }
  return out;
}

export function union(segs: Interval[]): Interval[] {
  const s = [...segs].sort((a, b) => a.start - b.start);
  const out: Interval[] = [];
  for (const x of s) {
    const top = out[out.length - 1];
    if (top && x.start <= top.end) top.end = Math.max(top.end, x.end);
    else out.push({ start: x.start, end: x.end });
  }
  return out;
}

export const totalMs = (iv: Interval[]) => iv.reduce((a, x) => a + (x.end - x.start), 0);

export function minutesBy(iv: Interval[], tz: string, key: (p: ReturnType<typeof localParts>) => string): Map<string, number> {
  const m = new Map<string, number>();
  for (const x of iv) {
    for (let t = x.start; t < x.end; t += 60_000) {
      const k = key(localParts(t, tz));
      m.set(k, (m.get(k) ?? 0) + Math.min(1, (x.end - t) / 60_000));
    }
  }
  return m;
}
