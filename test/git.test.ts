import { it, expect } from 'vitest';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { makeRepo, lines } from './helpers/gitrepo.js';
import { readGit, discoverRepos, isExcludedPath } from '../src/readers/git.js';
import { ProjectResolver } from '../src/project.js';
import type { Event, SourceStatus } from '../src/types.js';

const cfg = { roots: [], configDirs: [], emails: [], tags: { folders: {}, repos: {} } };

it('counts the user\'s lines with exclusions, flags imports, finds tags and squash PRs', async () => {
  const t = mkdtempSync(join(tmpdir(), 'cw-git-'));
  const repo = makeRepo(join(t, 'code', 'demo-app'), [
    { at: '2025-12-30T10:00:00Z', email: 'me@example.com', files: { 'old.ts': lines(50) } },
    { at: '2026-02-01T10:00:00Z', email: 'ME@example.com', files: { 'src/a.ts': lines(10), 'package-lock.json': lines(4000) } },
    { at: '2026-02-02T10:00:00Z', email: 'other@example.com', files: { 'src/b.ts': lines(99) } },
    { at: '2026-02-03T10:00:00Z', email: 'me@example.com', files: { 'dist/app.js': lines(300), 'gen/x.ts': lines(20), 'src/c.ts': lines(5) }, message: 'feat: c (#12)', tag: 'v1.0.0' },
    { at: '2026-02-04T10:00:00Z', email: 'me@example.com', files: { 'vendor/big.ts': lines(10), 'src/import.ts': lines(6000) } },
  ], 'gen/** linguist-generated\n');
  expect(discoverRepos([join(t, 'code')])).toHaveLength(1);
  const st: SourceStatus[] = [];
  const ev: Event[] = [];
  for await (const e of readGit([repo], ['me@example.com'], 2026, 'UTC', new ProjectResolver(cfg), st)) ev.push(e);
  const commits = ev.filter((e): e is Extract<Event, { kind: 'commit' }> => e.kind === 'commit');
  expect(commits).toHaveLength(3);
  const counted = commits.filter((c) => !c.excludedAsImport);
  // src/a.ts 10 + src/c.ts 5. Lockfile, dist/, gen/ (linguist-generated), other author, 2025 commit: not counted.
  expect(counted.reduce((a, c) => a + c.added, 0)).toBe(10 + 5);
  expect(commits.filter((c) => c.excludedAsImport)).toHaveLength(1);
  expect(ev.filter((e) => e.kind === 'pr')).toHaveLength(1);
  expect(ev.filter((e) => e.kind === 'tag')).toHaveLength(1);
  expect(st[0].status).toBe('read');
});

it('path exclusions', () => {
  for (const p of ['yarn.lock', 'a/pnpm-lock.yaml', 'Cargo.lock', 'node_modules/x.js', 'build/out.js', 'x.min.js', 'Foo.g.cs', 'vendor/a.go'])
    expect(isExcludedPath(p)).toBe(true);
  expect(isExcludedPath('src/lockfile-reader.ts')).toBe(false);
});

it('one broken repo does not hide the others; failed only when nothing readable', async () => {
  const t = mkdtempSync(join(tmpdir(), 'cw-git-'));
  const good = makeRepo(join(t, 'good'), [{ at: '2026-03-01T10:00:00Z', email: 'me@example.com', files: { 'a.ts': lines(3) } }]);
  const bad = join(t, 'bad'); mkdirSync(join(bad, '.git'), { recursive: true });
  const run = async (repos: string[]) => {
    const st: SourceStatus[] = []; const ev: Event[] = [];
    for await (const e of readGit(repos, ['me@example.com'], 2026, 'UTC', new ProjectResolver(cfg), st)) ev.push(e);
    return { st: st[0], ev };
  };
  const mixed = await run([bad, good]);
  expect(mixed.ev.filter((e) => e.kind === 'commit')).toHaveLength(1);
  expect(mixed.st.status).toBe('read');
  const onlyBad = await run([bad]);
  expect(onlyBad.st.status).toBe('failed');
  expect(onlyBad.st.error).toMatch(/^\w+$/);
});

it('parses an empty commit (no numstat) without throwing', async () => {
  const t = mkdtempSync(join(tmpdir(), 'cw-git-'));
  const repo = makeRepo(join(t, 'e'), [{ at: '2026-03-01T10:00:00Z', email: 'me@example.com', files: { 'a.ts': lines(3) } }]);
  const { execFileSync } = await import('node:child_process');
  const at = '2026-03-02T10:00:00Z';
  execFileSync('git', ['commit', '--allow-empty', '-q', '-m', 'empty'], { cwd: repo, env: { ...process.env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at, GIT_AUTHOR_EMAIL: 'me@example.com', GIT_COMMITTER_EMAIL: 'me@example.com', GIT_AUTHOR_NAME: 'T', GIT_COMMITTER_NAME: 'T' } });
  const st: SourceStatus[] = []; const ev: Event[] = [];
  for await (const e of readGit([repo], ['me@example.com'], 2026, 'UTC', new ProjectResolver(cfg), st)) ev.push(e);
  const c = ev.filter((e): e is Extract<Event, { kind: 'commit' }> => e.kind === 'commit');
  expect(c).toHaveLength(2);
  expect(c.some((x) => x.added === 0 && x.files === 0)).toBe(true);
});
