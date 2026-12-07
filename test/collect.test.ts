import { it, expect } from 'vitest';
import { mkdtempSync, cpSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { collect } from '../src/collect.js';
import { mergeEvents } from '../src/merge.js';
import { makeRepo, lines } from './helpers/gitrepo.js';
import type { Config } from '../src/config.js';

const cfg = (roots: string[], over: Partial<Config> = {}): Config =>
  ({ roots, configDirs: [], emails: ['me@example.com'], tags: { folders: {}, repos: {} }, ...over });
const empty = { claude: [], codex: [], antigravity: null };

it('runs every reader and never touches the real home folders', async () => {
  const fx = join(import.meta.dirname, 'fixtures');
  const f = await collect({
    year: 2026, tz: 'UTC',
    cfg: { roots: [], configDirs: [], emails: ['me@example.com'], tags: { folders: {}, repos: {} } },
    homes: { claude: [{ path: join(fx, 'claude'), tag: 'personal', label: 'main' }], codex: [join(fx, 'codex')], antigravity: null },
    extraReaders: [],
  });
  expect(f.version).toBe(1);
  expect(f.sources.map((s) => s.name)).toEqual(['claude:main', 'codex', 'antigravity', 'git']);
  expect(f.events.some((e) => e.kind === 'turn' && e.agent === 'claude')).toBe(true);
  expect(f.events.some((e) => e.kind === 'turn' && e.agent === 'codex')).toBe(true);
  expect(f.excluded).toEqual([]);
});

it('three surfaces: one repo at three folder names merges to the original alone', async () => {
  const t = mkdtempSync(join(tmpdir(), 'cw-surf-'));
  const orig = makeRepo(join(t, 'one', 'demo-app'), [
    { at: '2026-03-01T10:00:00Z', email: 'me@example.com', files: { 'a.txt': lines(3) }, tag: 'v1' },
    { at: '2026-03-02T10:00:00Z', email: 'me@example.com', files: { 'b.txt': lines(4) }, message: 'more (#7)' },
  ]);
  cpSync(orig, join(t, 'two', 'renamed-clone'), { recursive: true });
  cpSync(orig, join(t, 'three', 'third'), { recursive: true });
  const run = (dir: string, host: string) => collect({ year: 2026, tz: 'UTC', cfg: cfg([dir]), homes: empty, extraReaders: [], host });
  const alone = await run(join(t, 'one'), 'solo');
  const files = [await run(join(t, 'one'), 'a'), await run(join(t, 'two'), 'b'), await run(join(t, 'three'), 'c')];
  const merged = mergeEvents(files);
  const sig = (evs: typeof merged.events) => evs.map((e) => JSON.stringify(e)).sort();
  expect(alone.events.length).toBeGreaterThanOrEqual(4);
  expect(sig(merged.events)).toEqual(sig(alone.events));
  expect(new Set(merged.events.map((e) => ('project' in e ? e.project.id : ''))).size).toBe(1);
});

it('scrubs work project names at collect and carries excluded ids', async () => {
  const t = mkdtempSync(join(tmpdir(), 'cw-work-'));
  makeRepo(join(t, 'acme-secret-repo'), [{ at: '2026-03-01T10:00:00Z', email: 'me@example.com', files: { 'a.txt': lines(2) }, tag: 'v9' }]);
  makeRepo(join(t, 'hidden-repo'), [{ at: '2026-03-01T10:00:00Z', email: 'me@example.com', files: { 'a.txt': lines(5) } }]);
  const f = await collect({ year: 2026, tz: 'UTC', homes: empty, extraReaders: [],
    cfg: cfg([t], { tags: { folders: {}, repos: { 'acme-secret-repo': 'work', 'hidden-repo': 'excluded' } } }) });
  const json = JSON.stringify(f);
  expect(json).not.toContain('acme-secret-repo');
  expect(json).not.toContain('hidden-repo');
  expect(f.events.length).toBeGreaterThan(0);
  expect(f.events.every((e) => !('project' in e) || (e.project.tag === 'work' && e.project.name === 'a work project'))).toBe(true);
  expect(f.excluded).toHaveLength(1);
  expect(f.excluded[0]).toMatch(/^[0-9a-f]{12}$/);
});

it('hashes work-tagged git tag names at collect', async () => {
  const t = mkdtempSync(join(tmpdir(), 'cw-wtag-'));
  makeRepo(join(t, 'portal'), [{ at: '2026-03-01T10:00:00Z', email: 'me@example.com', files: { 'a.txt': lines(2) }, tag: 'acme-portal-2.1' }]);
  const f = await collect({ year: 2026, tz: 'UTC', homes: empty, extraReaders: [],
    cfg: cfg([t], { tags: { folders: {}, repos: { portal: 'work' } } }) });
  expect(JSON.stringify(f)).not.toContain('acme-portal');
  expect(f.events.some((e) => e.kind === 'tag' && /^tag-[0-9a-f]{12}$/.test(e.name))).toBe(true);
});

it('host label is lowercased and reduced to [a-z0-9-]', async () => {
  const f = await collect({ year: 2026, tz: 'UTC', cfg: cfg([]), homes: empty, extraReaders: [], host: "Este's  MacBook_Pro" });
  expect(f.host).toBe('este-s-macbook-pro');
});
