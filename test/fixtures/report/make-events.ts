// Deterministic invented fixture year. Run: npx tsx test/fixtures/report/make-events.ts
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Event, EventsFile } from '../../../src/types.js';

let seed = 42;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
const projects = ['lighthouse', 'paper-boat', 'tiny-forge', 'night-owl-cli', 'glasswing'].map((n, i) => ({ id: `p${i}`, name: n, tag: 'personal' as const }));
const work = { id: 'w0', name: 'acme-internal', tag: 'work' as const };
const events: Event[] = [];
for (let d = 0; d < 330; d++) {
  if (rnd() < 0.25) continue;
  const date = new Date(Date.UTC(2026, 0, 1) + d * 86_400_000);
  const proj = rnd() < 0.2 ? work : projects[Math.floor(rnd() ** 2 * projects.length)];
  const agent = rnd() < 0.7 ? 'claude' : rnd() < 0.7 ? 'codex' : 'antigravity';
  const startH = rnd() < 0.4 ? 21 + Math.floor(rnd() * 3) : 9 + Math.floor(rnd() * 8);
  const session = `s${d}`;
  const turns = 4 + Math.floor(rnd() * 30);
  for (let i = 0; i < turns; i++) {
    const at = new Date(date.getTime() + startH * 3_600_000 + i * (2 + rnd() * 6) * 60_000).toISOString();
    events.push({ kind: 'turn', agent, session, at, project: proj, prompt: i % 3 === 0, key: `${session}:${i}`,
      model: agent === 'claude' ? (rnd() < 0.6 ? 'claude-opus-5-5' : 'claude-sonnet-5-5') : agent === 'codex' ? 'gpt-6.1-sol' : 'antigravity',
      tokensIn: Math.floor(rnd() * 40_000), tokensOut: Math.floor(rnd() * 6_000) });
    if (agent === 'claude' && rnd() < 0.3)
      events.push({ kind: 'edit', agent, session, at, project: proj, linesAdded: Math.floor(rnd() * 60), linesDeleted: Math.floor(rnd() * 20), key: `${session}:e${i}` });
  }
  if (rnd() < 0.6) events.push({ kind: 'commit', sha: `c${d}`, at: new Date(date.getTime() + 20 * 3_600_000).toISOString(), project: proj,
    added: Math.floor(rnd() * 400), deleted: Math.floor(rnd() * 120), excludedAsImport: false, files: 3 });
  if (rnd() < 0.05) events.push({ kind: 'tag', name: `v0.${d}`, at: date.toISOString(), project: proj });
}
const file: EventsFile = { version: 1, host: 'fixture', year: 2026, generatedAt: '2026-12-06T00:00:00.000Z', events, excluded: [],
  sources: [{ name: 'claude:main', status: 'read', events: 1, badLines: 0, earliest: '2026-01-02T09:00:00.000Z' },
            { name: 'codex', status: 'read', events: 1, badLines: 0, earliest: '2026-03-01T09:00:00.000Z' },
            { name: 'git', status: 'read', events: 1, badLines: 0, earliest: '2026-01-02T20:00:00.000Z' }] };
writeFileSync(join(import.meta.dirname, 'events-2026.json'), JSON.stringify(file));
