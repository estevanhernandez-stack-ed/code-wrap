import { it, expect } from 'vitest';
import { join } from 'node:path';
import { readCodex } from '../src/readers/codex.js';
import { ProjectResolver } from '../src/project.js';
import type { Event, SourceStatus } from '../src/types.js';

const cfg = { roots: [], configDirs: [], emails: [], tags: { folders: {}, repos: {} } };

async function run() {
  const st: SourceStatus[] = [];
  const ev: Event[] = [];
  for await (const e of readCodex([join(import.meta.dirname, 'fixtures', 'codex')], 2026, 'UTC', new ProjectResolver(cfg), st)) ev.push(e);
  const turns = ev.filter((e): e is Extract<Event, { kind: 'turn' }> => e.kind === 'turn');
  return { st, turns };
}

it('counts token deltas, ignores repeats, handles a reset, finds prompts and model', async () => {
  const { st, turns } = await run();
  // root a (c1) + child (c2, parent c1) + empty-parent root (c3): 2 prompts, child task_started not counted
  expect(turns.filter((t) => t.prompt)).toHaveLength(2);
  // a: 400 + 400 + 10; child: 100; c3: 7
  expect(turns.reduce((a, t) => a + (t.tokensIn ?? 0), 0)).toBe(400 + 400 + 10 + 100 + 7);
  expect(turns.reduce((a, t) => a + (t.tokensOut ?? 0), 0)).toBe(200 + 60 + 5 + 10 + 3);
  expect(turns.find((t) => !t.prompt)?.model).toBe('codex-test');
  expect(st[0]).toMatchObject({ name: 'codex', status: 'read' });
});

it('child rollouts count tokens but not prompts, and join the parent session', async () => {
  const { turns } = await run();
  const child = turns.filter((t) => t.key.includes('rollout-child'));
  expect(child.length).toBeGreaterThan(0);
  expect(child.every((t) => t.session === 'c1' && !t.prompt)).toBe(true);
});

it('an empty parent_thread_id is not a parent: root session, prompt counted', async () => {
  const { turns } = await run();
  const c3 = turns.filter((t) => t.key.includes('rollout-empty-parent'));
  expect(c3.every((t) => t.session === 'c3')).toBe(true);
  expect(c3.filter((t) => t.prompt)).toHaveLength(1);
});
