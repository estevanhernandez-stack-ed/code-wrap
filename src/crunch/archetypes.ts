import type { Metrics } from './types.js';

export interface Archetype { name: string; tagline: string;
  score: (m: Metrics) => number;   // 0 to 1
  past?: (m: Metrics) => number;   // the same measure uncapped, so two archetypes that both reach 1 can still be told apart
  reason: (m: Metrics) => string;
  figure: (m: Metrics) => { fig: string; after: string } }   // the card's big number, the one that earned the name
const cap = (x: number) => Math.max(0, Math.min(1, x));
const pct = (x: number) => `${Math.round(x * 100)}%`;
/** Shares of the agents in real rotation: more than 15% of agent hours each, largest first. */
const rotation = (m: Metrics) => {
  const h = Object.values(m.agentHours).filter((x): x is number => !!x);
  const sum = h.reduce((a, b) => a + b, 0);
  return h.map((x) => x / sum).filter((s) => s > 0.15).sort((a, b) => b - a);
};
/** How far a share of the hours runs past what working evenly round the clock would give. 60% is a full score. */
const beyond = (share: number, even: number) => (share - even) / (0.6 - even);
const night = (m: Metrics) => beyond(m.nightShare, 7 / 24);      // 9 PM to 4 AM is 7 of 24 hours
const weekend = (m: Metrics) => beyond(m.weekendShare, 2 / 7);
const releases = (m: Metrics) => m.tagsPerActiveMonth / 4;
const breadth = (m: Metrics) => m.projects.filter((p) => p.hours >= 10).length / 12;
/** Weekly hours from the first logged week: logs that start in June say nothing about the spring. */
const logged = (m: Metrics) => { const first = m.weeklyHours.findIndex((x) => x > 0); return first < 0 ? [] : m.weeklyHours.slice(first); };
const totalH = (m: Metrics) => m.projects.reduce((a, p) => a + p.hours, 0) || 1;

export const ARCHETYPES: Archetype[] = [
  { name: 'Night Shift Architect', tagline: 'Everyone else logged off. You opened a new session.', score: (m) => cap(night(m)), past: night, reason: (m) => `${pct(m.nightShare)} of your hours came between 9 PM and 4 AM`,
    figure: (m) => ({ fig: pct(m.nightShare), after: '9 PM to 4 AM' }) },
  { name: 'Release Machine', tagline: 'Ship it, tag it, do it again.', score: (m) => cap(releases(m)), past: releases, reason: (m) => `${Math.round(m.tagsPerActiveMonth * 10) / 10} releases a month`,
    figure: (m) => ({ fig: `${Math.round(m.tagsPerActiveMonth * 10) / 10}`, after: 'releases a month' }) },
  { name: 'Agent Juggler', tagline: 'More agents than hands. Somehow it worked.', score: (m) => {
      const h = Object.values(m.agentHours).filter((x): x is number => !!x);
      const sum = h.reduce((a, b) => a + b, 0);
      if (rotation(m).length < 2) return 0;
      const ent = -h.reduce((a, x) => a + (x / sum) * Math.log(x / sum), 0);
      return cap(ent / Math.log(h.length));
    }, reason: (m) => `${rotation(m).length} agents${(rotation(m)[0] ?? 0) > 0.5 ? ' in real rotation' : ', none of them in charge'}`,
    figure: (m) => ({ fig: `${rotation(m).length}`, after: 'agents' }) },
  { name: 'Weekend Warrior', tagline: 'Saturday is just a Friday with better focus.', score: (m) => cap(weekend(m)), past: weekend, reason: (m) => `${pct(m.weekendShare)} of your hours on weekends`,
    figure: (m) => ({ fig: pct(m.weekendShare), after: 'on weekends' }) },
  { name: 'Streak Keeper', tagline: 'You showed up. Then you showed up again.', score: (m) => (m.streak && m.streak.days >= 14 ? cap(m.streak.days / m.activeDays) : 0),
    reason: (m) => `${m.streak?.days} days without a break`, figure: (m) => ({ fig: `${m.streak?.days}`, after: 'days without a break' }) },
  { name: 'Deep Diver', tagline: 'One project. All the way down.', score: (m) => { const s = (m.projects[0]?.hours ?? 0) / totalH(m); return s < 0.4 ? 0 : cap(s); },
    reason: (m) => `${pct((m.projects[0]?.hours ?? 0) / totalH(m))} of your hours in one project`,
    figure: (m) => ({ fig: pct((m.projects[0]?.hours ?? 0) / totalH(m)), after: 'in one project' }) },
  { name: 'Polymath', tagline: 'Many projects, and an opinion on each.', score: (m) => cap(breadth(m)), past: breadth,
    reason: (m) => `${m.projects.filter((p) => p.hours >= 10).length} projects with real time in them`,
    figure: (m) => ({ fig: `${m.projects.filter((p) => p.hours >= 10).length}`, after: 'projects' }) },
  { name: 'Steady Hand', tagline: 'No sprints, no crashes. Just the work.', score: (m) => {
      const w = logged(m);
      if (w.length < 20) return 0;
      const mean = w.reduce((a, b) => a + b, 0) / w.length;
      if (!mean) return 0;
      const sd = Math.sqrt(w.reduce((a, x) => a + (x - mean) ** 2, 0) / w.length);
      return cap(1 - sd / mean);
    }, reason: () => 'The same pace, week after week', figure: (m) => ({ fig: `${Math.round(logged(m).reduce((a, b) => a + b, 0) / (logged(m).length || 1))} h`, after: 'in a usual week' }) },
];

/** "a" or "an" for an archetype's name. */
export const article = (name: string) => /^[aeiou]/i.test(name) ? 'an' : 'a';

export function pickArchetype(m: Metrics) {
  let best: { a: Archetype; s: number; past: number } | null = null;
  for (const a of ARCHETYPES) {
    const s = a.score(m);
    const past = a.past?.(m) ?? s;
    if (!best || s > best.s || (s === best.s && past > best.past)) best = { a, s, past };
  }
  if (!best || best.s < 0.35) return null;
  return { name: best.a.name, reason: best.a.reason(m), figure: best.a.figure(m), tagline: best.a.tagline };
}
