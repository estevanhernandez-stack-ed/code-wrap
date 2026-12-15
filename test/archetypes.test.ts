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

it('every archetype has a figure: a short number and what it counts', () => {
  const m = { ...base(), nightShare: 0.6, tagsPerActiveMonth: 5.25, weekendShare: 0.5, weeklyHours: Array(30).fill(10),
    agentHours: { claude: 100, codex: 100 }, streak: { days: 20, start: '', end: '' } };
  expect(Object.fromEntries(ARCHETYPES.map((a) => [a.name, Object.values(a.figure(m)).join(' ')]))).toEqual({
    'Night Shift Architect': '60% 9 PM to 4 AM', 'Release Machine': '5.3 releases a month', 'Agent Juggler': '2 agents',
    'Weekend Warrior': '50% on weekends', 'Streak Keeper': '20 days without a break', 'Deep Diver': '30% in one project',
    'Polymath': '4 projects', 'Steady Hand': '10 h in a usual week' });
  expect(pickArchetype({ ...base(), tagsPerActiveMonth: 5 })?.figure).toEqual({ fig: '5', after: 'releases a month' });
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
  expect(a?.figure).toEqual({ fig: '2', after: 'agents' });
});

it('the 0.35 boundary: a best score of exactly 0.35 wins, just under gets nothing', () => {
  expect(pickArchetype({ ...base(), tagsPerActiveMonth: 1.4 })?.name).toBe('Release Machine');
  expect(pickArchetype({ ...base(), tagsPerActiveMonth: 1.39 })).toBeNull();
});

const score = (name: string, m: Metrics) => ARCHETYPES.find((a) => a.name === name)!.score(m);

it('a person with no habit is not a Weekend Warrior or a Night Shift Architect', () => {
  // Work spread evenly over the clock and the week puts 2/7 of it on weekends and 7/24 of it between 9 PM and 4 AM.
  const even = { ...base(), weekendShare: 2 / 7, nightShare: 7 / 24 };
  expect(score('Weekend Warrior', even)).toBe(0);
  expect(score('Night Shift Architect', even)).toBe(0);
  expect(pickArchetype(even)).toBeNull();
  // A real habit still wins, and an even calendar no longer buries a long streak.
  expect(pickArchetype({ ...base(), weekendShare: 0.45 })?.name).toBe('Weekend Warrior');
  expect(pickArchetype({ ...base(), nightShare: 0.45 })?.name).toBe('Night Shift Architect');
  expect(pickArchetype({ ...even, streak: { days: 100, start: '', end: '' }, activeDays: 250 })?.name).toBe('Streak Keeper');
});

it('a tie at the cap goes to whoever is further past it, not to the earlier name in the list', () => {
  const projects = (n: number) => Array.from({ length: n }, (_, i) => ({ project: { id: `p${i}`, name: `p${i}`, tag: 'personal' as const }, hours: 20 }));
  const a = { ...base(), tagsPerActiveMonth: 4.4, projects: projects(30) };    // 1.1 times the cap against 2.5 times
  const b = { ...base(), tagsPerActiveMonth: 80, projects: projects(28) };     // 20 times against 2.3 times
  for (const m of [a, b]) { expect(score('Release Machine', m)).toBe(1); expect(score('Polymath', m)).toBe(1); }
  expect(pickArchetype(a)?.name).toBe('Polymath');
  expect(pickArchetype(b)?.name).toBe('Release Machine');
});

it('Steady Hand measures from the first logged week, so late logs do not count as idle months', () => {
  const late = { ...base(), weeklyHours: [...Array(26).fill(0), ...Array(24).fill(10)] };
  expect(score('Steady Hand', late)).toBe(1);
  expect(pickArchetype(late)?.reason).toBe('The same pace, week after week');
  expect(score('Steady Hand', { ...base(), weeklyHours: [...Array(40).fill(0), ...Array(10).fill(10)] })).toBe(0);   // too few weeks to call
});

it('Agent Juggler never says nobody is in charge when somebody is, and skips agents barely used', () => {
  const r = (agentHours: Metrics['agentHours']) => ARCHETYPES.find((a) => a.name === 'Agent Juggler')!.reason({ ...base(), agentHours });
  expect(r({ claude: 50, codex: 50 })).toBe('2 agents, none of them in charge');
  expect(r({ claude: 84, codex: 16 })).toBe('2 agents in real rotation');
  expect(r({ claude: 80, codex: 20, gemini: 1, antigravity: 1 })).toBe('2 agents in real rotation');
});

it('Polymath promises no number it has not checked', () => {
  expect(ARCHETYPES.find((a) => a.name === 'Polymath')!.tagline).not.toMatch(/dozen/i);
});
