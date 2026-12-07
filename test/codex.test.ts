import { it, expect } from 'vitest';
import { join } from 'node:path';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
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

it('no event key or session carries a path separator or the fixture directory', async () => {
  const { turns } = await run();
  const dir = join(import.meta.dirname, 'fixtures', 'codex');
  for (const t of turns) for (const v of [t.key, t.session]) {
    expect(v).not.toMatch(/[\\/]/);
    expect(v).not.toContain(dir);
  }
});

function tmpHome(lines: object[]) {
  const home = mkdtempSync(join(tmpdir(), 'cw-codex-'));
  const d = join(home, 'sessions', '2026', '10', '05');
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'rollout-t.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  return home;
}
const tc = (ts: string, total: [number, number, number], last: [number, number, number]) => ({ timestamp: ts, type: 'event_msg', payload: { type: 'token_count', info: {
  total_token_usage: { input_tokens: total[0], cached_input_tokens: total[1], output_tokens: total[2] },
  last_token_usage: { input_tokens: last[0], cached_input_tokens: last[1], output_tokens: last[2] } } } });

async function runHome(home: string, c = cfg) {
  const st: SourceStatus[] = [];
  const ev: Event[] = [];
  for await (const e of readCodex([home], 2026, 'UTC', new ProjectResolver(c), st)) ev.push(e);
  return { st, turns: ev.filter((e): e is Extract<Event, { kind: 'turn' }> => e.kind === 'turn') };
}

it('a drop in cached alone is a reset: last_token_usage is counted, nothing negative', async () => {
  const home = tmpHome([
    { timestamp: '2026-10-05T09:00:00Z', type: 'session_meta', payload: { id: 'r1', cwd: '/work/demo' } },
    tc('2026-10-05T09:01:00Z', [1000, 600, 200], [1000, 600, 200]),
    tc('2026-10-05T09:02:00Z', [1100, 500, 250], [100, 0, 50]),
  ]);
  const { turns } = await runHome(home);
  expect(turns.reduce((a, t) => a + (t.tokensIn ?? 0), 0)).toBe(400 + 100);
  expect(turns.reduce((a, t) => a + (t.tokensOut ?? 0), 0)).toBe(200 + 50);
});

it('excluded readings advance the baseline: only the personal delta is counted', async () => {
  const home = tmpHome([
    { timestamp: '2026-10-05T09:00:00Z', type: 'session_meta', payload: { id: 'r2', cwd: '/work/secret' } },
    tc('2026-10-05T09:01:00Z', [1000, 0, 200], [1000, 0, 200]),
    { timestamp: '2026-10-05T09:02:00Z', type: 'turn_context', payload: { cwd: '/work/demo', model: 'm' } },
    tc('2026-10-05T09:03:00Z', [1300, 0, 230], [300, 0, 30]),
  ]);
  const c = { ...cfg, tags: { folders: { '/work/secret': 'excluded' as const }, repos: {} } };
  const { turns } = await runHome(home, c);
  expect(turns).toHaveLength(1);
  expect(turns[0].tokensIn).toBe(300);
  expect(turns[0].tokensOut).toBe(30);
});

it('an unreadable sessions root reports failed with the error class only', async () => {
  const home = mkdtempSync(join(tmpdir(), 'cw-codex-'));
  const { st, turns } = await runHome(home);
  expect(turns).toHaveLength(0);
  expect(st[0].status).toBe('failed');
  expect(st[0].error).toBe('Error');
});
