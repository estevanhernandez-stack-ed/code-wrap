import { it, expect } from 'vitest';
import { buildReport, scrub } from '../src/crunch/report.js';
import { computeMetrics } from '../src/crunch/metrics.js';
import type { Event, EventsFile } from '../src/types.js';

const W = { id: 'w', name: 'secret-client-portal', tag: 'work' as const };
const P = { id: 'p', name: 'side-quest', tag: 'personal' as const };
const t = (s: string, at: string, project: typeof W | typeof P): Event =>
  ({ kind: 'turn', agent: 'claude', session: s, at, project, prompt: true, tokensIn: 100, tokensOut: 10, model: 'm', key: s + at });
const evs: Event[] = [];
for (let d = 1; d <= 20; d++) {
  const day = String(d).padStart(2, '0');
  evs.push(t('w' + d, `2026-06-${day}T09:00:00Z`, W), t('w' + d, `2026-06-${day}T09:29:00Z`, W));
  if (d < 4) evs.push(t('p' + d, `2026-06-${day}T20:00:00Z`, P), t('p' + d, `2026-06-${day}T20:10:00Z`, P));
}
const f: EventsFile = { version: 1, host: 'x', year: 2026, generatedAt: '2026-12-06T00:00:00Z', events: evs, excluded: [],
  sources: [{ name: 'claude:main', status: 'read', events: evs.length, badLines: 0, earliest: '2026-06-01T09:00:00.000Z' }] };

it('a work project name never appears anywhere in the report', () => {
  const r = buildReport(computeMetrics(f, 'UTC'));
  expect(JSON.stringify(r)).not.toContain('secret-client-portal');
  expect(JSON.stringify(r)).toContain('a work project');
  expect(r.names).toEqual(['side-quest']);
});

it('skips cards without data and states coverage', () => {
  const r = buildReport(computeMetrics(f, 'UTC'));
  const ids = r.cards.map((c) => c.id);
  expect(ids).not.toContain('ships');      // no commits
  expect(ids).not.toContain('memory');
  expect(ids).not.toContain('decisions');
  expect(ids[0]).toBe('year');
  expect(ids[ids.length - 1]).toBe('share');
  expect(r.cards.find((c) => c.id === 'year')?.coverage).toBe('Claude Code since Jun 1');
  for (const c of r.cards) expect(c.narration).not.toContain('side-quest');
});

it('busiest narration uses the whole day hours and never names a project', () => {
  const r = buildReport(computeMetrics(f, 'UTC'));
  const b = r.cards.find((c) => c.id === 'busiest');
  expect(b?.narration).toMatch(/^Your biggest day was \w+ \d+: [\d.]+ hours? with an agent running\.$/);
  expect(b?.narration).not.toContain('top project');
});

it('scrub hides a work project in every slot and keeps ids', () => {
  const m = computeMetrics(f, 'UTC');
  const w = { id: 'w', name: 'secret-client-portal', tag: 'work' as const };
  const s = scrub({ ...m, projects: [{ project: w, hours: 1 }],
    busiestDay: { day: '2026-06-01', hours: 1, commits: 0, topProject: w }, takeover: { project: w, month: '2026-06', share: 1 } });
  expect(JSON.stringify(s)).not.toContain('secret-client-portal');
  expect(s.projects[0].project).toEqual({ id: 'w', name: 'a work project', tag: 'work' });
  expect(s.busiestDay?.topProject?.id).toBe('w');
  expect(s.takeover?.project.id).toBe('w');
});

it('narration is singular for one model and counts the top projects', () => {
  const r = buildReport(computeMetrics(f, 'UTC'));
  expect(r.cards.find((c) => c.id === 'models')?.narration).toBe('1 model carried the year.');
  expect(r.cards.find((c) => c.id === 'projects')?.narration).toBe('2 projects. Here are your top 2.');
});

it('the archetype card carries its tagline, hour profile and night share', () => {
  const m = { ...computeMetrics(f, 'UTC'), nightShare: 0.6 };
  const a = buildReport(m).cards.find((c) => c.id === 'archetype')!;
  expect(a.data.name).toBe('Night Shift Architect');
  expect(a.data.tagline).toBe('Everyone else logged off. You opened a new session.');
  expect(a.data.nightShare).toBe(0.6);
  expect(a.coverage).toBe('Claude Code since Jun 1');   // agent-derived: states its window
  const hourly = a.data.hourly as number[];
  expect(hourly).toHaveLength(24);
  expect(hourly.reduce((x, y) => x + y, 0)).toBeCloseTo(m.clock.flat().reduce((x, y) => x + y, 0));
  expect(hourly[9]).toBeGreaterThan(0);
});

it('the archetype narration says "an" where English does', () => {
  const m = computeMetrics(f, 'UTC');
  const say = (over: object) => buildReport({ ...m, nightShare: 0, weekendShare: 0, projects: [], ...over }).cards.find((c) => c.id === 'archetype')?.narration;
  expect(say({ agentHours: { claude: 50, codex: 50 } })).toBe('You are an Agent Juggler.');
  expect(say({ tagsPerActiveMonth: 9 })).toBe('You are a Release Machine.');
});

it('a small year is told what happened, in the singular, and never what did not', () => {
  const git: EventsFile = { ...f, sources: [], events: [{ kind: 'commit', sha: 'a', at: '2026-06-01T09:00:00Z', project: P, added: 12, deleted: 0, excludedAsImport: false, files: 1 }] };
  const r = buildReport(computeMetrics(git, 'UTC'));
  expect(r.cards.find((c) => c.id === 'year')?.narration).toBe('12 lines in 1 commit, over 1 day with code.');
  expect(r.cards.find((c) => c.id === 'ships')?.narration).toBe('1 commit.');
});

it('a streak card starts at three days', () => {
  const m = computeMetrics(f, 'UTC');
  const ids = (days: number) => buildReport({ ...m, streak: { days, start: '2026-06-01', end: '2026-06-03' } }).cards.map((c) => c.id);
  expect(ids(2)).not.toContain('streak');
  expect(ids(3)).toContain('streak');
});

it('decisions get their own card only with titles to show; otherwise they join the ships card', () => {
  const m = { ...computeMetrics(f, 'UTC'), commits: 5, decisions: { count: 87, picks: [] } };
  const folded = buildReport(m), own = buildReport(m, { hasDecisionTitles: true });
  expect(folded.cards.map((c) => c.id)).not.toContain('decisions');
  expect(folded.cards.find((c) => c.id === 'ships')?.data.decisions).toBe(87);
  expect(own.cards.map((c) => c.id)).toContain('decisions');
  expect(own.cards.find((c) => c.id === 'ships')?.data.decisions).toBeUndefined();
  expect(buildReport({ ...m, commits: 0 }).cards.map((c) => c.id)).toContain('decisions');   // nowhere to fold into
});

it('novels come from what the agents wrote, not from prompts and cache', () => {
  const t2 = buildReport({ ...computeMetrics(f, 'UTC'), tokens: 900_000_000, tokensOut: 1_200_000 }).cards.find((c) => c.id === 'tokens')!;
  expect(t2.data.novels).toBe(10);
});

it('a source and its coverage line name the same local day', () => {
  const late = { ...f, sources: [{ ...f.sources[0], earliest: '2026-11-05T03:00:00.000Z' }] };   // still Nov 4 in Chicago
  expect(buildReport(computeMetrics(late, 'America/Chicago')).sources[0].since).toBe('2026-11-04');
});
