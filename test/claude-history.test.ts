import { it, expect } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readClaudeHistory, type TranscriptCover } from '../src/readers/claude-history.js';
import { ProjectResolver } from '../src/project.js';
import type { ClaudeDir } from '../src/readers/claude.js';
import type { Event, SourceStatus } from '../src/types.js';

const cfg = { roots: [], configDirs: [], emails: [], tags: { folders: {}, repos: {} } };
const ms = (iso: string) => Date.parse(iso);
const line = (iso: string, sessionId: string, display = 'do the thing', project = '/work/demo') =>
  JSON.stringify({ display, pastedContents: {}, timestamp: ms(iso), project, sessionId });

function home(lines: string[]): string {
  const h = mkdtempSync(join(tmpdir(), 'cw-hist-'));
  writeFileSync(join(h, 'history.jsonl'), lines.join('\n') + '\n');
  return h;
}

async function run(dirs: ClaudeDir[], cover: TranscriptCover = { sessions: new Set(), from: new Map() }) {
  const st: SourceStatus[] = [];
  const ev: Event[] = [];
  for await (const e of readClaudeHistory(dirs, 2026, 'UTC', new ProjectResolver(cfg), st, cover)) ev.push(e);
  return { st, ev: ev as Extract<Event, { kind: 'turn' }>[] };
}

it('yields one prompt-only turn per history line, with no prompt text in the event', async () => {
  const h = home([line('2026-03-07T10:00:00Z', 's1', 'secret plan'), line('2026-03-07T10:05:00Z', 's1')]);
  const { st, ev } = await run([{ path: h, tag: 'personal', label: 'main' }]);
  expect(ev).toHaveLength(2);
  expect(ev.every((e) => e.prompt && e.agent === 'claude' && e.tokensIn === undefined)).toBe(true);
  expect(JSON.stringify(ev)).not.toContain('secret plan');
  expect(st[0]).toMatchObject({ name: 'claude-history:main', status: 'read', events: 2, earliest: '2026-03-07T10:00:00.000Z' });
});

it('skips sessions and times the transcripts already cover', async () => {
  const h = home([line('2026-03-07T10:00:00Z', 'old'), line('2026-03-08T10:00:00Z', 'kept-session'),
    line('2026-08-01T10:00:00Z', 'after')]);
  const { ev } = await run([{ path: h, tag: 'personal', label: 'main' }],
    { sessions: new Set(['old']), from: new Map([[h, '2026-07-27T00:00:00.000Z']]) });
  expect(ev.map((e) => e.session)).toEqual(['kept-session']);
});

it('yields a prompt shared by two homes once, skips empty prompts and other years', async () => {
  const shared = [line('2026-04-01T10:00:00Z', 's1'), line('2026-04-01T11:00:00Z', 's1', '  '), line('2025-12-31T10:00:00Z', 's0')];
  const a = home(shared);
  const b = home([...shared, line('2026-07-10T10:00:00Z', 's2')]);
  const { st, ev } = await run([{ path: a, tag: 'personal', label: 'a' }, { path: b, tag: 'personal', label: 'b' }]);
  expect(ev.map((e) => e.session)).toEqual(['s1', 's2']);
  expect(st.map((s) => s.events)).toEqual([1, 1]);
});

it('does not read an excluded home and reports a missing file as not-found', async () => {
  const h = home([line('2026-03-07T10:00:00Z', 's1')]);
  const empty = mkdtempSync(join(tmpdir(), 'cw-hist-none-'));
  const { st, ev } = await run([{ path: h, tag: 'excluded', label: 'w' }, { path: empty, tag: 'personal', label: 'p' }]);
  expect(ev).toHaveLength(0);
  expect(st.map((s) => s.status)).toEqual(['excluded', 'not-found']);
});
