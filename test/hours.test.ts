import { it, expect } from 'vitest';
import { segments, union, totalMs, minutesBy } from '../src/crunch/time.js';
import type { Event } from '../src/types.js';

const p = { id: 'p', name: 'demo', tag: 'personal' as const };
const turn = (agent: 'claude' | 'codex', session: string, at: string): Event =>
  ({ kind: 'turn', agent, session, at, project: p, prompt: false, key: `${session}${at}` });
const H = 3600_000, M = 60_000;

it('cuts idle gaps over 30 minutes and adds a minute per segment', () => {
  const s = segments([turn('claude', 'a', '2026-04-01T10:00:00Z'), turn('claude', 'a', '2026-04-01T10:29:00Z'),
    turn('claude', 'a', '2026-04-01T11:30:00Z')], 2026, 'UTC');
  expect(s).toHaveLength(2);
  expect(totalMs(union(s))).toBe(30 * M + 1 * M);
});

it('two agents at the same time count once', () => {
  const s = segments([turn('claude', 'a', '2026-04-01T10:00:00Z'), turn('claude', 'a', '2026-04-01T10:20:00Z'),
    turn('codex', 'b', '2026-04-01T10:10:00Z'), turn('codex', 'b', '2026-04-01T10:30:00Z')], 2026, 'UTC');
  expect(totalMs(union(s))).toBe(31 * M);
});

it('a session across New Year is clipped to the year, minutes land on the right local day', () => {
  const s = segments([turn('claude', 'a', '2026-12-31T23:40:00Z'), turn('claude', 'a', '2027-01-01T00:10:00Z')], 2026, 'UTC');
  expect(totalMs(union(s))).toBe(20 * M);
  const byDay = minutesBy(union(s), 'UTC', (x) => x.day);
  expect(byDay.get('2026-12-31')).toBe(20);
  expect(byDay.has('2027-01-01')).toBe(false);
});

it('the local-year boundary holds in a non-UTC zone', () => {
  const s = segments([turn('claude', 'a', '2027-01-01T05:40:00Z'), turn('claude', 'a', '2027-01-01T06:10:00Z')], 2026, 'America/Chicago');
  expect(totalMs(union(s))).toBe(20 * M);
  const byDay = minutesBy(union(s), 'America/Chicago', (x) => x.day);
  expect(byDay.get('2026-12-31')).toBe(20);
  expect(byDay.has('2027-01-01')).toBe(false);
});

it('union merges touching intervals', () => {
  expect(union([{ start: 0, end: H }, { start: H, end: 2 * H }, { start: 5 * H, end: 6 * H }])).toEqual([{ start: 0, end: 2 * H }, { start: 5 * H, end: 6 * H }]);
});
