import { it, expect } from 'vitest';
import { computeMetrics } from '../src/crunch/metrics.js';
import type { Event, EventsFile } from '../src/types.js';

const A = { id: 'a', name: 'alpha', tag: 'personal' as const };
const B = { id: 'b', name: 'beta', tag: 'personal' as const };
const t = (agent: 'claude' | 'codex', s: string, at: string, project = A, tokens = 0, model = 'm1', prompt = false): Event =>
  ({ kind: 'turn', agent, session: s, at, project, prompt, model, tokensIn: tokens, tokensOut: 0, key: s + at });
const commit = (sha: string, at: string, added: number, imp = false): Event =>
  ({ kind: 'commit', sha, at, project: A, added, deleted: 1, excludedAsImport: imp, files: 1 });

const events: Event[] = [
  // Sat 2026-03-07 22:00-23:00 claude on alpha (night + weekend), 1000 tokens
  t('claude', 's1', '2026-03-07T22:00:00Z', A, 1000, 'm1', true), t('claude', 's1', '2026-03-07T22:30:00Z'), t('claude', 's1', '2026-03-07T22:59:00Z'),
  // Sun 2026-03-08 10:00-10:20 codex on beta, 500 tokens
  t('codex', 's2', '2026-03-08T10:00:00Z', B, 500, 'm2'), t('codex', 's2', '2026-03-08T10:19:00Z', B),
  // Mon 2026-03-09 commit
  commit('c1', '2026-03-09T12:00:00Z', 40), commit('c2', '2026-03-09T13:00:00Z', 9000, true),
  { kind: 'edit', agent: 'claude', session: 's1', at: '2026-03-07T22:10:00Z', project: A, linesAdded: 30, linesDeleted: 0, key: 'e1' },
  { kind: 'tag', name: 'v1', at: '2026-03-09T13:00:00Z', project: A },
];
const f: EventsFile = { version: 1, host: 'x', year: 2026, generatedAt: '2026-12-06T00:00:00Z', events, excluded: [],
  sources: [{ name: 'claude:main', status: 'read', events: 4, badLines: 0, earliest: '2026-03-07T22:00:00.000Z' },
            { name: 'codex', status: 'read', events: 2, badLines: 0, earliest: '2026-03-08T10:00:00.000Z' },
            { name: 'git', status: 'read', events: 3, badLines: 0, earliest: '2026-03-09T12:00:00.000Z' }] };

it('lists active days outside the streak in its months, and none after it', () => {
  const t = (at: string) => ({ kind: 'commit' as const, sha: at, at, project: { id: 'p', name: 'p', tag: 'personal' as const }, added: 1, deleted: 0, excludedAsImport: false, files: 1 });
  const g = { ...f, events: ['2026-02-27', '2026-03-02', '2026-03-05', '2026-03-06', '2026-03-07', '2026-03-20'].map((d) => t(`${d}T12:00:00.000Z`)) };
  const m = computeMetrics(g, 'UTC');
  expect(m.streak).toEqual({ days: 3, start: '2026-03-05', end: '2026-03-07', active: ['2026-03-02', '2026-03-05', '2026-03-06', '2026-03-07'] });
});

it('computes the headline numbers', () => {
  const m = computeMetrics(f, 'UTC');
  expect(m.hours).toBe(1.3);                     // 60 min + 20 min = 80 min = 1.33 h
  expect(m.linesAdded).toBe(40);
  expect(m.importsExcluded).toBe(1);
  expect(m.agentLines).toBe(30);
  expect(m.tokens).toBe(1500);
  expect(m.prompts).toBe(1);
  expect(m.commits).toBe(2);
  expect(m.tags).toBe(1);
  expect(m.streak).toEqual({ days: 3, start: '2026-03-07', end: '2026-03-09', active: ['2026-03-07', '2026-03-08', '2026-03-09'] });
  expect(m.busiestDay?.day).toBe('2026-03-07');
  expect(m.busiestDay?.topProject?.name).toBe('alpha');
  expect(m.peakHour).toBe(22);
  expect(m.weekendShare).toBe(1);
  expect(m.nightShare).toBeCloseTo(60 / 80);
  expect(m.agentHours.claude).toBe(1);
  expect(m.modelTokens).toEqual({ m1: 1000, m2: 500 });
  expect(m.projects.map((p) => p.project.name)).toEqual(['alpha', 'beta']);
  expect(m.coverage).toEqual([{ agent: 'claude', since: '2026-03-07' }, { agent: 'codex', since: '2026-03-08' }, { agent: 'git', since: '2026-03-09' }]);
});

it('through is the last active day, or Dec 31 once the run is after the year', () => {
  const during = computeMetrics(f, 'UTC');
  expect(during.through).toBe('2026-03-09');
  expect(during.weeklyHours.length).toBe(10);

  const after = computeMetrics({ ...f, generatedAt: '2027-01-05T00:00:00Z' }, 'UTC');
  expect(after.through).toBe('2026-12-31');
  expect(after.weeklyHours.length).toBe(53);
  expect(after.weeklyHours.slice(10).every((h) => h === 0)).toBe(true);
});

it('an empty or unparseable generatedAt counts as not after the year', () => {
  for (const g of ['', 'garbage']) {
    const m = computeMetrics({ ...f, generatedAt: g }, 'UTC');
    expect(m.through).toBe('2026-03-09');
  }
});

it('one release seen under two project ids counts once; the same name at another time is another release', () => {
  const tag = (name: string, at: string, project: typeof A): Event => ({ kind: 'tag', name, at, project });
  const m = computeMetrics({ ...f, events: [...events.filter((e) => e.kind !== 'tag'),
    tag('v1', '2026-03-09T13:00:00.000Z', A), tag('v1', '2026-03-09T13:00:00.000Z', B),   // two clones, two ids, one tag
    tag('v1', '2026-03-10T13:00:00.000Z', B)] }, 'UTC');
  expect(m.tags).toBe(2);
  expect(m.tagsPerActiveMonth).toBe(2);
});

it('the takeover share is of hours: sessions side by side count once', () => {
  const run = (s: string, from: number, to: number, project: typeof A) => Array.from({ length: (to - from) * 4 + 1 }, (_, i) =>
    t('claude', s, new Date(Date.UTC(2026, 6, 1, from, i * 15)).toISOString(), project));
  // alpha 0 to 12; beta has two sessions over the same 0 to 8. By summed sessions beta would lead with 16 of 28 hours.
  const m = computeMetrics({ ...f, events: [...run('x', 0, 12, A), ...run('y', 0, 8, B), ...run('z', 0, 8, B)] }, 'UTC');
  expect(m.takeover?.project.name).toBe('alpha');
  expect(m.takeover?.share).toBeCloseTo(1, 2);
});

it('tokens out come from transcripts only; a vault day adds to the total', () => {
  const v: Event = { kind: 'usage-day', agent: 'claude', day: '2026-01-02', tokensIn: 10, tokensOut: 500, byModel: {}, vault: 'v' };
  const base = computeMetrics(f, 'UTC'), m = computeMetrics({ ...f, events: [...f.events, v] }, 'UTC');
  expect(m.tokens - base.tokens).toBe(510);
  expect(m.tokensOut).toBe(base.tokensOut);
});

it('lines off the default branch are not counted again; commits are; unknown counts', () => {
  const c = (sha: string, onDefault?: boolean): Event => ({ ...(commit(sha, '2026-03-09T12:00:00Z', 10) as Extract<Event, { kind: 'commit' }>), onDefault });
  const m = computeMetrics({ ...f, events: [c('a', true), c('b', false), c('c')] }, 'UTC');
  expect(m.linesAdded).toBe(20);
  expect(m.commits).toBe(3);
});
