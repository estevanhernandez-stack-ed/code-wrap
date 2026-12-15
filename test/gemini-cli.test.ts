import { it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readGeminiCli } from '../src/readers/gemini-cli.js';
import { ProjectResolver } from '../src/project.js';
import type { Event, SourceStatus, Tag } from '../src/types.js';

const cfg = { roots: [], configDirs: [], emails: [], tags: { folders: {}, repos: {} } };
type Turn = Extract<Event, { kind: 'turn' }>;

const user = (ts: string, content = 'hello') => ({ id: `u-${ts}`, timestamp: ts, type: 'user', content });
const gem = (ts: string) => ({ id: `g-${ts}`, timestamp: ts, type: 'gemini', content: 'ok', model: 'gemini-2.5-pro',
  tokens: { input: 100, output: 20, cached: 50, thoughts: 5, tool: 0, total: 125 } });

function tmp(): string { return mkdtempSync(join(tmpdir(), 'cw-gem-')); }
function folder(t: string, name: string, root?: string): string {
  const d = join(t, name);
  mkdirSync(join(d, 'chats'), { recursive: true });
  if (root) writeFileSync(join(d, '.project_root'), root);
  return d;
}

async function run(t: string, tag?: Tag, roots: string[] = []) {
  const st: SourceStatus[] = [];
  const ev: Event[] = [];
  for await (const e of readGeminiCli(t, 2026, 'UTC', new ProjectResolver(cfg), st, tag, roots)) ev.push(e);
  return { st, ev: ev as Turn[] };
}

it('reads prompts, replies and tokens from a .json chat', async () => {
  const t = tmp();
  const d = folder(t, 'demo', '/code/demo');
  writeFileSync(join(d, 'chats', 'session-2026-03-30T16-45-aaaa.json'), JSON.stringify({ sessionId: 's1', projectHash: 'x',
    startTime: '2026-03-30T16:45:00Z', lastUpdated: '2026-03-30T16:50:00Z',
    messages: [user('2026-03-30T16:45:00Z', 'secret'), gem('2026-03-30T16:45:30Z'), { id: 'i', timestamp: '2026-03-30T16:46:00Z', type: 'info', content: 'x' }] }));
  const { st, ev } = await run(t);
  expect(ev.map((e) => e.prompt)).toEqual([true, false]);
  expect(ev[1]).toMatchObject({ agent: 'gemini', model: 'gemini-2.5-pro', tokensIn: 50, tokensOut: 25, session: 's1' });   // 100 in, 50 of them cached
  expect(ev[0].project.name).toBe('demo');
  expect(JSON.stringify(ev)).not.toContain('secret');
  expect(st[0]).toMatchObject({ name: 'gemini', status: 'read', events: 2, earliest: '2026-03-30T16:45:00.000Z' });
});

it('reads the last $set snapshot of a .jsonl chat and skips a2a-server sessions', async () => {
  const t = tmp();
  const d = folder(t, 'demo', '/code/demo');
  const head = (sid: string) => JSON.stringify({ sessionId: sid, projectHash: 'x', startTime: '2026-06-01T10:00:00Z', lastUpdated: 'x', kind: 'main' });
  writeFileSync(join(d, 'chats', 'session-2026-06-01T10-00-real.jsonl'), [head('s2'),
    JSON.stringify({ $set: { messages: [user('2026-06-01T10:00:00Z')], lastUpdated: 'x' } }),
    JSON.stringify({ $set: { messages: [user('2026-06-01T10:00:00Z'), gem('2026-06-01T10:00:10Z'), user('2026-06-01T10:01:00Z')], lastUpdated: 'x' } }),
  ].join('\n'));
  writeFileSync(join(d, 'chats', 'session-2026-06-01T10-00-a2a-serv.jsonl'), [head('a2a-server'),
    JSON.stringify({ $set: { messages: [user('2026-06-01T10:00:00Z', 'ping')], lastUpdated: 'x' } })].join('\n'));
  const { ev } = await run(t);
  expect(ev.map((e) => `${e.session}:${e.prompt}`)).toEqual(['s2:true', 's2:false', 's2:true']);
});

it('fills prompts from logs.json without double-counting ones a chat already gave', async () => {
  const t = tmp();
  const d = folder(t, 'demo', '/code/demo');
  writeFileSync(join(d, 'chats', 'session-2026-01-05T09-00-bbbb.json'), JSON.stringify({ sessionId: 's3', messages: [user('2026-01-05T09:00:00.123Z')] }));
  writeFileSync(join(d, 'logs.json'), JSON.stringify([
    { sessionId: 's3', messageId: 0, type: 'user', message: 'x', timestamp: '2026-01-05T09:00:00.456Z' },
    { sessionId: 'gone', messageId: 0, type: 'user', message: 'y', timestamp: '2026-02-01T09:00:00Z' },
    { sessionId: 'a2a-server', messageId: 0, type: 'user', message: 'z', timestamp: '2026-02-02T09:00:00Z' },
    { sessionId: 'old', messageId: 0, type: 'user', message: 'w', timestamp: '2025-08-19T14:52:15Z' },
  ]));
  const { ev } = await run(t);
  expect(ev.map((e) => e.session)).toEqual(['s3', 'gone']);
});

it('names a hash folder by a known repo root, and leaves an unmatched one unknown', async () => {
  const t = tmp();
  const root = join(t, 'repos', 'hashed-app');
  const hash = createHash('sha256').update(root).digest('hex');
  for (const name of [hash, 'f'.repeat(64)]) {
    const d = folder(t, name);
    writeFileSync(join(d, 'chats', 'session-2026-02-01T09-00-cccc.json'), JSON.stringify({ sessionId: name.slice(0, 4), messages: [user('2026-02-01T09:00:00Z')] }));
  }
  const { ev } = await run(t, undefined, [root]);
  expect(ev.map((e) => e.project.name).sort()).toEqual(['hashed-app', 'unknown']);
});

it('reads nothing from an excluded home and reports a missing one as not-found', async () => {
  const t = tmp();
  const d = folder(t, 'demo', '/code/demo');
  writeFileSync(join(d, 'chats', 'session-2026-03-01T09-00-dddd.json'), JSON.stringify({ sessionId: 's', messages: [user('2026-03-01T09:00:00Z')] }));
  expect((await run(t, 'excluded')).ev).toHaveLength(0);
  const st: SourceStatus[] = [];
  for await (const _ of readGeminiCli(undefined, 2026, 'UTC', new ProjectResolver(cfg), st)) { /* none */ }
  expect(st[0].status).toBe('not-found');
});
