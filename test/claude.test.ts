import { it, expect } from 'vitest';
import { join } from 'node:path';
import { readClaude } from '../src/readers/claude.js';
import { ProjectResolver } from '../src/project.js';
import type { Event, SourceStatus } from '../src/types.js';

const dir = join(import.meta.dirname, 'fixtures', 'claude');
const cfg = { roots: [], configDirs: [], emails: [], tags: { folders: {}, repos: {} } };

it('reads turns, prompts, deduped tokens, edits and nested subagents', async () => {
  const statuses: SourceStatus[] = [];
  const ev: Event[] = [];
  for await (const e of readClaude([{ path: dir, tag: 'personal', label: 'main' }], 2026, 'UTC', new ProjectResolver(cfg), statuses)) ev.push(e);
  const turns = ev.filter((e) => e.kind === 'turn');
  const prompts = turns.filter((t) => t.kind === 'turn' && t.prompt);
  expect(prompts).toHaveLength(1); // sidechain user line is not a prompt
  const tokIn = turns.reduce((a, t) => a + (t.kind === 'turn' ? t.tokensIn ?? 0 : 0), 0);
  const tokOut = turns.reduce((a, t) => a + (t.kind === 'turn' ? t.tokensOut ?? 0 : 0), 0);
  expect(tokIn).toBe(100 + 10 + 5 + 7);     // m1 once (fresh + cache write, no cache read), m2, m9
  expect(tokOut).toBe(50 + 5 + 3);
  const edits = ev.filter((e) => e.kind === 'edit');
  expect(edits.reduce((a, e) => a + (e.kind === 'edit' ? e.linesAdded : 0), 0)).toBe(4 + 2 + 3 + 2); // Edit tu1 once (not per line), Write tu3 on a later line, Write b.ts, MultiEdit
  expect(edits.reduce((a, e) => a + (e.kind === 'edit' ? e.linesDeleted : 0), 0)).toBe(2 + 1); // Edit tu1 deletes 2, MultiEdit deletes 1
  expect(ev.some((e) => 'at' in e && e.at.startsWith('2025'))).toBe(false);
  expect(statuses[0]).toMatchObject({ name: 'claude:main', status: 'read', badLines: 1, earliest: '2026-05-04T14:00:00.000Z' });
});

it('an excluded config folder yields no events and reports excluded', async () => {
  const statuses: SourceStatus[] = [];
  const ev = [];
  for await (const e of readClaude([{ path: dir, tag: 'excluded', label: 'work' }], 2026, 'UTC', new ProjectResolver(cfg), statuses)) ev.push(e);
  expect(ev).toHaveLength(0);
  expect(statuses[0].status).toBe('excluded');
});
