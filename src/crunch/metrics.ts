import type { AgentId, Event, EventsFile } from '../types.js';
import type { Metrics, NamedProject } from './types.js';
import { maskTagName } from '../pseudonym.js';
import { segments, union, totalMs, minutesBy, localParts, type Segment } from './time.js';

const round1 = (h: number) => Math.round(h * 10) / 10;
const hoursOf = (s: Segment[]) => totalMs(union(s)) / 3_600_000;
const addDays = (day: string, n: number) => new Date(Date.parse(day + 'T00:00:00Z') + n * 86_400_000).toISOString().slice(0, 10);

export function computeMetrics(f: EventsFile, tz: string): Metrics {
  const ev = f.events;
  const segs = segments(ev, f.year, tz);
  const all = union(segs);
  const projectsById = new Map<string, NamedProject>();
  for (const e of ev) if ('project' in e) projectsById.set(e.project.id, e.project);

  const turns = ev.filter((e): e is Extract<Event, { kind: 'turn' }> => e.kind === 'turn');
  const edits = ev.filter((e): e is Extract<Event, { kind: 'edit' }> => e.kind === 'edit');
  const commits = ev.filter((e): e is Extract<Event, { kind: 'commit' }> => e.kind === 'commit');
  const day = (iso: string) => localParts(iso, tz).day;

  // Tokens
  const modelTokens: Record<string, number> = {};
  const tokensByMonth: Record<string, number> = {};
  const bySession = new Map<string, { tokens: number; day: string; agent: AgentId }>();
  let tokens = 0, tokensOut = 0;   // tokensOut is from transcripts only: a vault day's split of in and out cannot be checked
  for (const t of turns) {
    const n = (t.tokensIn ?? 0) + (t.tokensOut ?? 0);
    if (!n) continue;
    tokens += n;
    tokensOut += t.tokensOut ?? 0;
    const k = t.model ?? 'unknown';
    modelTokens[k] = (modelTokens[k] ?? 0) + n;
    const mo = localParts(t.at, tz).month;
    tokensByMonth[mo] = (tokensByMonth[mo] ?? 0) + n;
    const sk = `${t.agent}:${t.session}`;
    const s = bySession.get(sk) ?? { tokens: 0, day: day(t.at), agent: t.agent };
    s.tokens += n;
    bySession.set(sk, s);
  }
  const biggestSession = [...bySession.values()].sort((a, b) => b.tokens - a.tokens)[0] ?? null;

  // Days and streak
  const days = new Set<string>([...turns, ...edits, ...commits].map((e) => day(e.at)));
  const sorted = [...days].sort();
  let streak: Metrics['streak'] = null;
  for (let i = 0; i < sorted.length; ) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === addDays(sorted[j], 1)) j++;
    const len = j - i + 1;
    if (!streak || len > streak.days) streak = { days: len, start: sorted[i], end: sorted[j] };
    i = j + 1;
  }
  // Every active day in the months the streak card draws, so it can show active days outside the run too.
  if (streak) { const from = streak.start.slice(0, 7); const to = streak.end; streak.active = sorted.filter((d) => d.slice(0, 7) >= from && d <= to); }

  // Clock
  const byWH = minutesBy(all, tz, (p) => `${p.weekday}:${p.hour}`);
  const clock = Array.from({ length: 7 }, () => Array(24).fill(0) as number[]);
  let totalMin = 0, night = 0, weekend = 0;
  for (const [k, v] of byWH) {
    const [w, h] = k.split(':').map(Number);
    clock[w][h] += v; totalMin += v;
    if (h >= 21 || h < 4) night += v;
    if (w === 0 || w === 6) weekend += v;
  }
  const hourTotals = Array.from({ length: 24 }, (_, h) => clock.reduce((a, row) => a + row[h], 0));
  const peakHour = hourTotals.indexOf(Math.max(...hourTotals));

  // Busiest day
  const minByDay = minutesBy(all, tz, (p) => p.day);
  const commitsByDay = new Map<string, number>();
  for (const c of commits) commitsByDay.set(day(c.at), (commitsByDay.get(day(c.at)) ?? 0) + 1);
  const bestDay = [...minByDay.entries()].sort((a, b) => b[1] - a[1] || (commitsByDay.get(b[0]) ?? 0) - (commitsByDay.get(a[0]) ?? 0))[0];
  let busiestDay: Metrics['busiestDay'] = null;
  if (bestDay) {
    const perProject = new Map<string, number>();
    for (const s of segs) {
      const m = minutesBy([s], tz, (p) => p.day).get(bestDay[0]) ?? 0;
      if (m) perProject.set(s.projectId, (perProject.get(s.projectId) ?? 0) + m);
    }
    const top = [...perProject.entries()].sort((a, b) => b[1] - a[1])[0];
    busiestDay = { day: bestDay[0], hours: round1(bestDay[1] / 60), commits: commitsByDay.get(bestDay[0]) ?? 0,
      topProject: top ? projectsById.get(top[0]) ?? null : null };
  }

  // Splits
  const group = <K extends string>(key: (s: Segment) => K) => {
    const m = new Map<K, Segment[]>();
    for (const s of segs) { const k = key(s); m.set(k, [...(m.get(k) ?? []), s]); }
    return m;
  };
  const agentHours: Partial<Record<AgentId, number>> = {};
  for (const [a, s] of group((s) => s.agent)) agentHours[a] = round1(hoursOf(s));
  const projects = [...group((s) => s.projectId)].map(([id, s]) => ({ project: projectsById.get(id)!, hours: round1(hoursOf(s)) }))
    .sort((a, b) => b.hours - a.hours);

  // Takeover
  let takeover: Metrics['takeover'] = null;
  // Sessions that ran side by side count once, for the project and for the month: the share is of hours, not of sessions.
  const monthProject = new Map<string, Map<string, number>>();
  for (const [id, s] of group((x) => x.projectId)) for (const [mo, min] of minutesBy(union(s), tz, (p) => p.month))
    monthProject.set(mo, (monthProject.get(mo) ?? new Map<string, number>()).set(id, min));
  const monthTotal = minutesBy(all, tz, (p) => p.month);
  for (const [mo, mp] of monthProject) {
    const total = monthTotal.get(mo) ?? 0;
    if (total < 600) continue;
    const [id, min] = [...mp.entries()].sort((a, b) => b[1] - a[1])[0];
    if (!takeover || min / total > takeover.share) takeover = { project: projectsById.get(id)!, month: mo, share: min / total };
  }

  // Through: last active local day, or Dec 31 when the run is after the year (no clock reads, stays pure)
  const jan1 = `${f.year}-01-01`;
  const genMs = Date.parse(f.generatedAt);
  const through = !Number.isNaN(genMs) && localParts(genMs, tz).year > f.year ? `${f.year}-12-31` : (sorted[sorted.length - 1] ?? jan1);

  // Weekly
  const weeks = Math.floor((Date.parse(through) - Date.parse(jan1)) / (7 * 86_400_000)) + 1;
  const weeklyHours = Array(weeks).fill(0) as number[];
  for (const [d, min] of minByDay) {
    const w = Math.floor((Date.parse(d) - Date.parse(jan1)) / (7 * 86_400_000));
    if (w >= 0 && w < weeks) weeklyHours[w] += min / 60;
  }

  // Coverage
  const coverage: Metrics['coverage'] = [];
  for (const agent of ['claude', 'codex', 'antigravity', 'gemini', 'git'] as const) {
    const rows = f.sources.filter((s) => (agent === 'claude' ? s.name.startsWith('claude:') : s.name === agent) && s.earliest);
    if (!rows.length) continue;
    const since = rows.map((r) => r.earliest!).sort()[0];
    coverage.push({ agent, since: day(since) });
  }

  // Long memory: vault days strictly before each agent's earliest transcript day (coverage ignores the sanduhr row)
  const usage = ev.filter((e): e is Extract<Event, { kind: 'usage-day' }> => e.kind === 'usage-day');
  const firstTranscript = (a: AgentId) => coverage.find((c) => c.agent === a)?.since ?? '9999-12-31';
  const back = usage.filter((u) => u.day < firstTranscript(u.agent));
  let usageBackfill: Metrics['usageBackfill'] = null;
  if (back.length) {
    const perDay = new Map<string, number>();
    for (const u of back) {
      const t = u.tokensIn + u.tokensOut;
      perDay.set(u.day, (perDay.get(u.day) ?? 0) + t);
      tokens += t;
      tokensByMonth[u.day.slice(0, 7)] = (tokensByMonth[u.day.slice(0, 7)] ?? 0) + t;
      for (const [mdl, n] of Object.entries(u.byModel)) modelTokens[mdl] = (modelTokens[mdl] ?? 0) + n;
    }
    const [bd, bt] = [...perDay.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0];
    usageBackfill = { tokens: [...perDay.values()].reduce((a, b) => a + b, 0), since: [...perDay.keys()].sort()[0], biggestDay: { day: bd, tokens: bt } };
  }

  // Lines count once: not from a branch the default branch already has, squashed, and not from an import.
  const counted = commits.filter((c) => !c.excludedAsImport && c.onDefault !== false);
  const activeMonths = new Set([...days].map((d) => d.slice(0, 7))).size || 1;
  const decisionCount = ev.filter((e) => e.kind === 'decision').length;
  // One release in two clones can reach here under two project ids. Same name, same second: one release.
  const tagCount = new Set(ev.flatMap((e) => e.kind === 'tag' ? [`${maskTagName(e.name)}@${Date.parse(e.at)}`] : [])).size;
  return {
    year: f.year, through, tz,
    hours: round1(totalMs(all) / 3_600_000), activeDays: days.size,
    linesAdded: counted.reduce((a, c) => a + c.added, 0),
    linesDeleted: counted.reduce((a, c) => a + c.deleted, 0),
    importsExcluded: commits.filter((c) => c.excludedAsImport).length,
    agentLines: edits.reduce((a, e) => a + e.linesAdded, 0),
    agentLinesAgents: [...new Set(edits.map((e) => e.agent))],
    tokens, tokensOut, tokensByMonth, prompts: turns.filter((t) => t.prompt).length, biggestSession,
    commits: commits.length, prs: ev.filter((e) => e.kind === 'pr').length, tags: tagCount,
    clock, peakHour, nightShare: totalMin ? night / totalMin : 0, weekendShare: totalMin ? weekend / totalMin : 0,
    busiestDay, streak, agentHours, modelTokens, projects, takeover, weeklyHours,
    tagsPerActiveMonth: tagCount / activeMonths,
    usageBackfill, decisions: decisionCount ? { count: decisionCount, picks: [] } : null, coverage, sources: f.sources,
  };
}
