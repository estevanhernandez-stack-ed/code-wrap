import type { Metrics } from './types.js';

export interface Archetype { name: string; tagline: string; score: (m: Metrics) => number; reason: (m: Metrics) => string; stat: (m: Metrics) => string }
const cap = (x: number) => Math.max(0, Math.min(1, x));
const pct = (x: number) => `${Math.round(x * 100)}%`;
const agentsWithHours = (m: Metrics) => Object.values(m.agentHours).filter((x) => !!x).length;
const totalH = (m: Metrics) => m.projects.reduce((a, p) => a + p.hours, 0) || 1;

export const ARCHETYPES: Archetype[] = [
  { name: 'Night Shift Architect', tagline: 'Everyone else logged off. You opened a new session.', score: (m) => cap(m.nightShare / 0.5), reason: (m) => `${pct(m.nightShare)} of your hours came between 9 PM and 4 AM`,
    stat: (m) => `${pct(m.nightShare)} from 9 PM to 4 AM` },
  { name: 'Release Machine', tagline: 'Ship it, tag it, do it again.', score: (m) => cap(m.tagsPerActiveMonth / 4), reason: (m) => `${Math.round(m.tagsPerActiveMonth * 10) / 10} releases a month`,
    stat: (m) => `${Math.round(m.tagsPerActiveMonth * 10) / 10} a month` },
  { name: 'Agent Juggler', tagline: 'More agents than hands. Somehow it worked.', score: (m) => {
      const h = Object.values(m.agentHours).filter((x): x is number => !!x);
      const sum = h.reduce((a, b) => a + b, 0);
      if (h.length < 2 || h.filter((x) => x / sum > 0.15).length < 2) return 0;
      const ent = -h.reduce((a, x) => a + (x / sum) * Math.log(x / sum), 0);
      return cap(ent / Math.log(h.length));
    }, reason: (m) => `${agentsWithHours(m)} agents, none of them in charge`,
    stat: (m) => `${agentsWithHours(m)} agents` },
  { name: 'Weekend Warrior', tagline: 'Saturday is just a Friday with better focus.', score: (m) => cap(m.weekendShare / 0.45), reason: (m) => `${pct(m.weekendShare)} of your hours on weekends`,
    stat: (m) => `${pct(m.weekendShare)} on weekends` },
  { name: 'Streak Keeper', tagline: 'You showed up. Then you showed up again.', score: (m) => (m.streak && m.streak.days >= 14 ? cap(m.streak.days / m.activeDays) : 0),
    reason: (m) => `${m.streak?.days} days without a break`, stat: (m) => `${m.streak?.days} days` },
  { name: 'Deep Diver', tagline: 'One project. All the way down.', score: (m) => { const s = (m.projects[0]?.hours ?? 0) / totalH(m); return s < 0.4 ? 0 : cap(s); },
    reason: (m) => `${pct((m.projects[0]?.hours ?? 0) / totalH(m))} of your hours in one project`,
    stat: (m) => `${pct((m.projects[0]?.hours ?? 0) / totalH(m))} in one project` },
  { name: 'Polymath', tagline: 'A dozen projects and an opinion on each.', score: (m) => cap(m.projects.filter((p) => p.hours >= 10).length / 12),
    reason: (m) => `${m.projects.filter((p) => p.hours >= 10).length} projects with real time in them`,
    stat: (m) => `${m.projects.filter((p) => p.hours >= 10).length} projects` },
  { name: 'Steady Hand', tagline: 'No sprints, no crashes. Just the work.', score: (m) => {
      const w = m.weeklyHours;
      if (w.length < 20) return 0;
      const mean = w.reduce((a, b) => a + b, 0) / w.length;
      if (!mean) return 0;
      const sd = Math.sqrt(w.reduce((a, x) => a + (x - mean) ** 2, 0) / w.length);
      return cap(1 - sd / mean);
    }, reason: () => 'the same pace, week after week', stat: () => 'steady weeks' },
];

export function pickArchetype(m: Metrics) {
  let best: { a: Archetype; s: number } | null = null;
  for (const a of ARCHETYPES) {
    const s = a.score(m);
    if (!best || s > best.s) best = { a, s };
  }
  if (!best || best.s < 0.35) return null;
  return { name: best.a.name, reason: best.a.reason(m), stat: best.a.stat(m), tagline: best.a.tagline };
}
