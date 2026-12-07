import { it, expect } from 'vitest';
import { buildReport } from '../src/crunch/report.js';
import { computeMetrics } from '../src/crunch/metrics.js';
import type { Event, EventsFile } from '../src/types.js';

// Narration goes to ElevenLabs, an outside service. It must never carry a project name, a stand-in,
// a work name (even in a work report crunched with names unmasked) or a decision title.
const W = { id: 'w', name: 'secret-client-portal', tag: 'work' as const };
const P = { id: 'p', name: 'side-quest', tag: 'personal' as const };
const Q = { id: 'q', name: 'Project Amber Falcon', tag: 'personal' as const };
const t = (s: string, at: string, project: typeof W | typeof P | typeof Q): Event =>
  ({ kind: 'turn', agent: 'claude', session: s, at, project, prompt: true, tokensIn: 100, tokensOut: 10, model: 'm', key: s + at });
const evs: Event[] = [];
for (let d = 1; d <= 20; d++) {
  const day = String(d).padStart(2, '0');
  evs.push(t('w' + d, `2026-06-${day}T09:00:00Z`, W), t('w' + d, `2026-06-${day}T09:29:00Z`, W));
  evs.push(t('q' + d, `2026-06-${day}T13:00:00Z`, Q), t('q' + d, `2026-06-${day}T13:20:00Z`, Q));
  if (d < 4) evs.push(t('p' + d, `2026-06-${day}T20:00:00Z`, P), t('p' + d, `2026-06-${day}T20:10:00Z`, P));
}
const f: EventsFile = { version: 1, host: 'x', year: 2026, generatedAt: '2026-12-06T00:00:00Z', events: evs, excluded: [],
  sources: [{ name: 'claude:main', status: 'read', events: evs.length, badLines: 0, earliest: '2026-06-01T09:00:00.000Z' }] };

it('no card narration contains any project name, stand-in, work name or decision title', () => {
  const title = 'Retire the legacy ingest path';
  const m = { ...computeMetrics(f, 'UTC'), decisions: { count: 3, picks: [{ at: '2026-06-02', title }] } };
  const forbidden = [W.name, P.name, Q.name, ...m.projects.map((x) => x.project.name), title];
  const variants = [
    buildReport(m),
    buildReport(m, { scope: 'personal' }),
    buildReport(m, { scope: 'work', revealWork: new Set(['w']) }),   // a work report with work names unmasked
  ];
  expect(JSON.stringify(variants[2])).toContain(W.name);            // the reveal really happened
  for (const r of variants) {
    const lines = r.cards.map((c) => c.narration);
    expect(lines.some((l) => l.length > 0)).toBe(true);
    for (const n of [...forbidden, ...r.names, ...(r.standIns ?? [])]) {
      if (!n) continue;
      for (const line of lines) expect(line.toLowerCase(), `${n} in "${line}"`).not.toContain(n.toLowerCase());
    }
  }
});
