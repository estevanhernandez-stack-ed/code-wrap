import { it, expect } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { loadConfig, strongest, folderTagFor, repoTagFor, type Config } from '../src/config.js';
import { makeRepo } from './helpers/gitrepo.js';
import { ProjectResolver } from '../src/project.js';

const cfg = (tags: Config['tags']): Config => ({ roots: [], configDirs: [], emails: [], tags });
const root = join(tmpdir(), 'cwtest');
const base = join(root, 'Projects');
const client = join(base, 'client');

it('strongest follows excluded > work > personal', () => {
  expect(strongest()).toBe('personal');
  expect(strongest('personal', 'work')).toBe('work');
  expect(strongest('work', 'excluded', 'personal')).toBe('excluded');
});

it('nested folders resolve to the stronger tag in either config order', () => {
  const a = cfg({ folders: { [base]: 'personal', [client]: 'work' }, repos: {} });
  const b = cfg({ folders: { [client]: 'work', [base]: 'personal' }, repos: {} });
  const cwd = join(client, 'app', 'src');
  expect(folderTagFor(a, cwd)).toBe('work');
  expect(folderTagFor(b, cwd)).toBe('work');
  expect(folderTagFor(a, join(base, 'mine'))).toBe('personal');
});

it('a sibling sharing a prefix is not tagged; the folder itself is', () => {
  const c = cfg({ folders: { [join(root, 'work')]: 'work' }, repos: {} });
  expect(folderTagFor(c, join(root, 'workshop-personal'))).toBeUndefined();
  expect(folderTagFor(c, join(root, 'work'))).toBe('work');
  expect(folderTagFor(c, join(root, 'work', 'x'))).toBe('work');
});

it('repo tag keyed by a path with different case and slashes matches', () => {
  const r = join(root, 'Repo-One');
  const key = r.toUpperCase().split(sep).join('/');
  const c = cfg({ folders: {}, repos: { [key]: 'work', 'other': 'excluded' } });
  expect(repoTagFor(c, 'repo-one', r)).toBe('work');
  expect(repoTagFor(cfg({ folders: {}, repos: { [r.toUpperCase()]: 'work' } }), 'repo-one', r)).toBe('work');
  expect(repoTagFor(c, 'other', undefined)).toBe('excluded');
  expect(repoTagFor(c, 'nope', r.replace('Repo-One', 'zzz'))).toBeUndefined();
});

it('resolver applies folder and repo-path tags end to end', () => {
  const t = mkdtempSync(join(tmpdir(), 'cw-'));
  const repo = makeRepo(join(t, 'client', 'site'), [{ at: '2026-03-01T10:00:00Z', email: 'me@example.com', files: { 'a.txt': 'x\n' } }]);
  const byFolder = new ProjectResolver(cfg({ folders: { [t]: 'personal', [join(t, 'client')]: 'work' }, repos: {} }));
  expect(byFolder.resolve(repo, 'personal').tag).toBe('work');
  const byPath = new ProjectResolver(cfg({ folders: {}, repos: { [repo.toUpperCase()]: 'excluded' } }));
  expect(byPath.resolve(repo, 'personal').tag).toBe('excluded');
});

it('loadConfig: defaults when missing, lowercased emails when present', () => {
  const t = mkdtempSync(join(tmpdir(), 'cw-'));
  expect(loadConfig(join(t, 'none.json'))).toEqual({ roots: [], configDirs: [], emails: [], tags: { folders: {}, repos: {} } });
  const f = join(t, 'c.json');
  writeFileSync(f, JSON.stringify({ emails: ['Me@Example.COM'] }));
  expect(loadConfig(f).emails).toEqual(['me@example.com']);
});

it('repo-name keys match the name case-insensitively; path keys are unaffected', () => {
  const c = cfg({ folders: {}, repos: { 'client-app': 'work' } });
  expect(repoTagFor(c, 'Client-App', undefined)).toBe('work');
  expect(repoTagFor(c, 'CLIENT-APP', join(root, 'x'))).toBe('work');
  expect(repoTagFor(c, 'client-app-2', undefined)).toBeUndefined();
  const pk = cfg({ folders: {}, repos: { [join(root, 'Repo-One')]: 'work' } });
  expect(repoTagFor(pk, 'repo-one', join(root, 'elsewhere'))).toBeUndefined();
  expect(repoTagFor(pk, 'x', join(root, 'repo-one'))).toBe('work');
});
