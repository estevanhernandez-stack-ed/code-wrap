import { it, expect, vi } from 'vitest';
import { join } from 'node:path';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

// Portable stand-in for a locked file: the mocked reader throws for any path containing "locked".
vi.mock('../src/readers/jsonl.js', async (orig) => {
  const real = await orig<typeof import('../src/readers/jsonl.js')>();
  return { ...real, readJsonl: async function* (path: string, counter: { bad: number }) {
    if (path.includes('locked')) throw new TypeError('EBUSY');
    yield* real.readJsonl(path, counter);
  } };
});
import { readClaude } from '../src/readers/claude.js';
import { ProjectResolver } from '../src/project.js';
import type { Event, SourceStatus } from '../src/types.js';

const cfg = { roots: [], configDirs: [], emails: [], tags: { folders: {}, repos: {} } };
const fixture = join(import.meta.dirname, 'fixtures', 'claude', 'projects', 'demo', 'sess-1.jsonl');

async function run(files: string[]) {
  const root = mkdtempSync(join(tmpdir(), 'cw-claude-'));
  mkdirSync(join(root, 'projects', 'p'), { recursive: true });
  for (const f of files) {
    if (f.startsWith('good')) copyFileSync(fixture, join(root, 'projects', 'p', f));
    else writeFileSync(join(root, 'projects', 'p', f), '{}\n');
  }
  const statuses: SourceStatus[] = [];
  const ev: Event[] = [];
  for await (const e of readClaude([{ path: root, tag: 'personal', label: 'x' }], 2026, 'UTC', new ProjectResolver(cfg), statuses)) ev.push(e);
  rmSync(root, { recursive: true, force: true });
  return { ev, status: statuses[0] };
}

it('one unreadable file does not abort the folder', async () => {
  const { ev, status } = await run(['locked.jsonl', 'good.jsonl']);
  expect(ev.length).toBeGreaterThan(0);
  expect(status.status).toBe('read');
});

it('a folder where no file can be read reports failed with the class name only', async () => {
  const { ev, status } = await run(['locked.jsonl']);
  expect(ev).toHaveLength(0);
  expect(status).toMatchObject({ status: 'failed', error: 'TypeError' });
});
