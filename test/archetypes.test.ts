import { it, expect } from 'vitest';
import { pickArchetype, ARCHETYPES } from '../src/crunch/archetypes.js';
import type { Metrics } from '../src/crunch/types.js';

const base = (): Metrics => ({
  year: 2026, through: '2026-12-31', tz: 'UTC', hours: 300, activeDays: 150, linesAdded: 1, linesDeleted: 0, importsExcluded: 0,
  agentLines: 0, agentLinesAgents: [], tokens: 1, tokensByMonth: {}, prompts: 1, biggestSession: null, commits: 1, prs: 0, tags: 0,
  clock: [], peakHour: 14, nightShare: 0.05, weekendShare: 0.1, busiestDay: null, streak: { days: 5, start: '', end: '' },
  agentHours: { claude: 300 }, modelTokens: {}, weeklyHours: Array(10).fill(1).map((_, i) => (i % 2 ? 30 : 2)),
  projects: [{ project: { id: 'a', name: 'a', tag: 'personal' }, hours: 90 }, { project: { id: 'b', name: 'b', tag: 'personal' }, hours: 80 },
    { project: { id: 'c', name: 'c', tag: 'personal' }, hours: 70 }, { project: { id: 'd', name: 'd', tag: 'personal' }, hours: 60 }],
  takeover: null, tagsPerActiveMonth: 0, usageBackfill: null, decisions: null, coverage: [], sources: [],
});

const cases: [string, Partial<Metrics>][] = [
  ['Night Shift Architect', { nightShare: 0.6 }],
  ['Release Machine', { tagsPerActiveMonth: 5 }],
  ['Agent Juggler', { agentHours: { claude: 100, codex: 100, antigravity: 100 } }],
  ['Weekend Warrior', { weekendShare: 0.5 }],
  ['Streak Keeper', { streak: { days: 140, start: '', end: '' } }],
  ['Deep Diver', { projects: [{ project: { id: 'a', name: 'a', tag: 'personal' }, hours: 280 }, { project: { id: 'b', name: 'b', tag: 'personal' }, hours: 20 }] }],
  ['Polymath', { projects: Array.from({ length: 13 }, (_, i) => ({ project: { id: `p${i}`, name: `p${i}`, tag: 'personal' as const }, hours: 23 })) }],
  ['Steady Hand', { weeklyHours: Array(30).fill(10) }],
];

for (const [name, over] of cases) it(`picks ${name}`, () => {
  const a = pickArchetype({ ...base(), ...over });
  expect(a?.name).toBe(name);
  expect(a?.tagline.trim().length).toBeGreaterThan(0);
});

it('every archetype carries its own tagline', () => {
  const lines = ARCHETYPES.map((a) => a.tagline);
  expect(lines.every((t) => t.trim().length > 0)).toBe(true);
  expect(new Set(lines).size).toBe(ARCHETYPES.length);
  expect(pickArchetype({ ...base(), nightShare: 0.6 })?.tagline).toBe('Everyone else logged off. You opened a new session.');
});

it('a thin year gets no archetype', () => {
  expect(pickArchetype(base())).toBeNull();
});

it('every archetype has a stat shorter than its reason, never equal to it', () => {
  const m = { ...base(), nightShare: 0.6, tagsPerActiveMonth: 5, weekendShare: 0.5, weeklyHours: Array(30).fill(10),
    agentHours: { claude: 100, codex: 100 }, streak: { days: 20, start: '', end: '' } };
  for (const a of ARCHETYPES) {
    expect(a.stat(m).length, a.name).toBeGreaterThan(0);
    expect(a.stat(m), a.name).not.toBe(a.reason(m));
    expect(a.stat(m).length, a.name).toBeLessThanOrEqual(a.reason(m).length);
  }
  expect(pickArchetype({ ...base(), nightShare: 0.6 })?.stat).toBe('60% from 9 PM to 4 AM');
});

it('the night reason names the window the rule counts, 9 PM to 4 AM', () => {
  const a = pickArchetype({ ...base(), nightShare: 0.6 });
  expect(a?.reason).toBe('60% of your hours came between 9 PM and 4 AM');
  expect(a?.reason).not.toContain('after 9 PM');
});

it('Agent Juggler counts only agents with hours', () => {
  const a = pickArchetype({ ...base(), agentHours: { claude: 100, codex: 100, antigravity: 0 } });
  expect(a?.name).toBe('Agent Juggler');
  expect(a?.reason).toBe('2 agents, none of them in charge');
  expect(a?.stat).toBe('2 agents');
});

it('the 0.35 boundary: a best score of exactly 0.35 wins, just under gets nothing', () => {
  expect(pickArchetype({ ...base(), nightShare: 0.175 })?.name).toBe('Night Shift Architect');
  expect(pickArchetype({ ...base(), nightShare: 0.17 })).toBeNull();
});
