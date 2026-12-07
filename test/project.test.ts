import { it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, cpSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { makeRepo, lines } from './helpers/gitrepo.js';
import { ProjectResolver } from '../src/project.js';
import type { Config } from '../src/config.js';

const cfg = (over: Partial<Config> = {}): Config =>
  ({ roots: [], configDirs: [], emails: [], tags: { folders: {}, repos: {} }, ...over });

it('one repo at two paths is one project; subfolders resolve to the repo', () => {
  const t = mkdtempSync(join(tmpdir(), 'cw-'));
  const a = makeRepo(join(t, 'one', 'demo-app'), [{ at: '2026-03-01T10:00:00Z', email: 'me@example.com', files: { 'a.txt': lines(3) } }]);
  mkdirSync(join(a, 'src'));
  const b = join(t, 'two', 'demo-app');
  cpSync(a, b, { recursive: true });
  const r = new ProjectResolver(cfg());
  const pa = r.resolve(join(a, 'src'), 'personal');
  const pb = r.resolve(b, 'personal');
  expect(pa.id).toBe(pb.id);
  expect(pa.name).toBe('demo-app');
});

it('tags: repo tag and source tag combine by precedence', () => {
  const t = mkdtempSync(join(tmpdir(), 'cw-'));
  const a = makeRepo(join(t, 'client-site'), [{ at: '2026-03-01T10:00:00Z', email: 'me@example.com', files: { 'a.txt': 'x\n' } }]);
  const r = new ProjectResolver(cfg({ tags: { folders: {}, repos: { 'client-site': 'work' } } }));
  expect(r.resolve(a, 'personal').tag).toBe('work');
  expect(r.resolve(a, 'excluded').tag).toBe('excluded');
});

it('a folder that is not a repo gets a stable path id', () => {
  const t = mkdtempSync(join(tmpdir(), 'cw-'));
  const r = new ProjectResolver(cfg());
  expect(r.resolve(join(t, 'scratch'), 'personal')).toMatchObject({ name: 'scratch', tag: 'personal' });
  expect(r.resolve(undefined, 'personal')).toMatchObject({ name: 'unknown' });
});

it('a non-repo folder gets the same id on Windows and POSIX paths, case-insensitively', () => {
  const r = new ProjectResolver(cfg());
  const w = r.resolve('C:\\Users\\a\\Projects\\Demo', 'personal');
  const x = r.resolve('/Users/b/Projects/demo', 'personal');
  expect(w.id).toBe(x.id);
  expect(w.name).toBe('Demo');
});

it('records excluded ids, never the unknown id', () => {
  const t = mkdtempSync(join(tmpdir(), 'cw-'));
  const r = new ProjectResolver(cfg());
  const a = r.resolve(join(t, 'scratch'), 'excluded');
  r.resolve(undefined, 'excluded');
  expect(r.excludedIds()).toEqual([a.id]);
});
