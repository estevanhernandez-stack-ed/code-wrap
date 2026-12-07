import { it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { readAntigravity } from '../src/readers/antigravity.js';
import { ProjectResolver } from '../src/project.js';
import type { Event, SourceStatus } from '../src/types.js';

const cfg = { roots: [], configDirs: [], emails: [], tags: { folders: {}, repos: {} } };
const hasSqlite = await import('node:sqlite').then(() => true, () => false);

function makeHome() {
  const home = mkdtempSync(join(tmpdir(), 'cw-agy-'));
  const logs = join(home, 'brain', 'conv-1', '.system_generated', 'logs');
  mkdirSync(logs, { recursive: true });
  writeFileSync(join(logs, 'transcript.jsonl'),
    '{"type":"USER_INPUT","created_at":"2026-11-02T20:00:00Z"}\n' +
    '{"type":"PLANNER_RESPONSE","status":"DONE","created_at":"2026-11-02T20:00:30Z","input_tokens":300,"output_tokens":40,"cache_read_tokens":5000}\n');
  writeFileSync(join(logs, 'transcript_full.jsonl'), '{"type":"PLANNER_RESPONSE","created_at":"2026-11-02T20:00:30Z","input_tokens":999,"output_tokens":999}\n');
  return home;
}

async function run(home: string) {
  const st: SourceStatus[] = [];
  const ev: Event[] = [];
  for await (const e of readAntigravity(home, 2026, 'UTC', new ProjectResolver(cfg), st)) ev.push(e);
  const turns = ev.filter((e): e is Extract<Event, { kind: 'turn' }> => e.kind === 'turn');
  return { st, turns };
}

it('reads prompts and tokens without a db (project unknown), ignores transcript_full', async () => {
  const { st, turns } = await run(makeHome());
  expect(turns.filter((t) => t.prompt)).toHaveLength(1);
  expect(turns.reduce((a, t) => a + (t.tokensIn ?? 0), 0)).toBe(300);
  expect(turns.reduce((a, t) => a + (t.tokensOut ?? 0), 0)).toBe(40);
  expect(turns[0].project.name).toBe('unknown');
  expect(turns.find((t) => !t.prompt)?.model).toBe('antigravity');
  expect(st[0]).toMatchObject({ name: 'antigravity', status: 'read' });
});

it.skipIf(!hasSqlite)('maps the project from the summaries db', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const home = makeHome();
  const proj = join(home, 'proj-x');
  mkdirSync(proj);
  const db = new DatabaseSync(join(home, 'conversation_summaries.db'));
  db.exec('CREATE TABLE conversation_summaries (conversation_id TEXT, workspace_uris TEXT)');
  db.prepare('INSERT INTO conversation_summaries VALUES (?, ?)').run('conv-1', JSON.stringify([pathToFileURL(proj).href]));
  db.close();
  const { turns } = await run(home);
  expect(turns[0].project.name).toBe('proj-x');
});
