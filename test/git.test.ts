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

const ENV = (at: string, email = 'me@example.com', cat = at) => ({ ...process.env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: cat,
  GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_EMAIL: email, GIT_AUTHOR_NAME: 'T', GIT_COMMITTER_NAME: 'T' });
const g = async (cwd: string, args: string[], env = process.env) => {
  const { execFileSync } = await import('node:child_process');
  return execFileSync('git', args, { cwd, env, encoding: 'utf8' });
};
const run = async (repos: string[], emails = ['me@example.com']) => {
  const st: SourceStatus[] = []; const ev: Event[] = [];
  for await (const e of readGit(repos, emails, 2026, 'UTC', new ProjectResolver(cfg), st)) ev.push(e);
  return { st: st[0], ev };
};
type C = Extract<Event, { kind: 'commit' }>;
const commitsOf = (ev: Event[]) => ev.filter((e): e is C => e.kind === 'commit');

it('path exclusions: real source under bin/, src/build/, nested target/ stay counted', () => {
  for (const p of ['bin/cli.js', 'src/build/compile.ts', 'packages/x/target/lib.rs', 'src/db.lock', 'src/out/a.ts'])
    expect(isExcludedPath(p)).toBe(false);
  for (const p of ['build/x.js', 'out/a.js', 'target/debug/x', 'flake.lock', 'Podfile.lock', 'deno.lock', 'mix.lock', 'pubspec.lock', 'a/dist/x.js'])
    expect(isExcludedPath(p)).toBe(true);
});

it('author date in the year counts even when the committer date is after year end', async () => {
  const t = mkdtempSync(join(tmpdir(), 'cw-git-'));
  const repo = makeRepo(join(t, 'r'), [{ at: '2026-03-01T10:00:00Z', email: 'me@example.com', files: { 'a.ts': lines(2) } }]);
  const { writeFileSync } = await import('node:fs');
  writeFileSync(join(repo, 'b.ts'), lines(7));
  await g(repo, ['add', 'b.ts']);
  await g(repo, ['commit', '-q', '-m', 'late committer'], ENV('2026-12-31T20:00:00Z', 'me@example.com', '2027-02-01T10:00:00Z'));
  const { ev } = await run([repo]);
  expect(commitsOf(ev).map((c) => c.added).sort()).toEqual([2, 7]);
});

it('a clone with one extra commit yields each tag once, and the same repo twice is not double counted', async () => {
  const t = mkdtempSync(join(tmpdir(), 'cw-git-'));
  const a = makeRepo(join(t, 'a'), [{ at: '2026-03-01T10:00:00Z', email: 'me@example.com', files: { 'a.ts': lines(2) }, tag: 'v1' }]);
  const b = join(t, 'b');
  await g(t, ['clone', '-q', a, b]);
  const { writeFileSync } = await import('node:fs');
  writeFileSync(join(b, 'x.ts'), lines(3));
  await g(b, ['add', 'x.ts']);
  await g(b, ['commit', '-q', '-m', 'more'], ENV('2026-03-05T10:00:00Z'));
  const { ev } = await run([a, b, a]);
  expect(ev.filter((e) => e.kind === 'tag')).toHaveLength(1);
  expect(commitsOf(ev)).toHaveLength(2);
});

it('discoverRepos dedupes the same repo reached twice', () => {
  const t = mkdtempSync(join(tmpdir(), 'cw-git-'));
  makeRepo(join(t, 'code', 'r'), []);
  expect(discoverRepos([join(t, 'code'), join(t, 'code', 'r')])).toHaveLength(1);
});

it('a "Merge pull request #" merge commit yields one pr event', async () => {
  const t = mkdtempSync(join(tmpdir(), 'cw-git-'));
  const repo = makeRepo(join(t, 'r'), [{ at: '2026-03-01T10:00:00Z', email: 'me@example.com', files: { 'a.ts': lines(2) } }]);
  const { writeFileSync } = await import('node:fs');
  await g(repo, ['checkout', '-q', '-b', 'feat']);
  writeFileSync(join(repo, 'f.ts'), lines(4));
  await g(repo, ['add', 'f.ts']);
  await g(repo, ['commit', '-q', '-m', 'feature'], ENV('2026-03-02T10:00:00Z'));
  await g(repo, ['checkout', '-q', 'main']);
  writeFileSync(join(repo, 'm.ts'), lines(1));
  await g(repo, ['add', 'm.ts']);
  await g(repo, ['commit', '-q', '-m', 'main work'], ENV('2026-03-03T10:00:00Z'));
  await g(repo, ['merge', '--no-ff', '-q', '-m', 'Merge pull request #7 from x/feat', 'feat'], ENV('2026-03-04T10:00:00Z', 'other@example.com'));
  const { ev } = await run([repo]);
  expect(ev.filter((e) => e.kind === 'pr')).toHaveLength(1);
  expect(commitsOf(ev)).toHaveLength(3);
});

it('filter=lfs paths are not counted; IMPORT_CAP boundary', async () => {
  const t = mkdtempSync(join(tmpdir(), 'cw-git-'));
  const repo = makeRepo(join(t, 'r'), [
    { at: '2026-03-01T10:00:00Z', email: 'me@example.com', files: { 'big.bin2': lines(40), 'src/k.ts': lines(3) } },
    { at: '2026-03-02T10:00:00Z', email: 'me@example.com', files: { 'src/cap.ts': lines(5000) } },
    { at: '2026-03-03T10:00:00Z', email: 'me@example.com', files: { 'src/cap2.ts': lines(5001) } },
  ], '*.bin2 filter=lfs diff=lfs merge=lfs -text\n');
  const c = commitsOf((await run([repo])).ev).sort((a, b) => a.at.localeCompare(b.at));
  // first commit: src/k.ts 3 + .gitattributes 1; the 40-line lfs file is excluded
  expect(c.map((x) => x.added)).toEqual([4, 5000, 5001]);
  expect(c.map((x) => x.excludedAsImport)).toEqual([false, false, true]);
});

// A repo you share: what teammates released and merged is theirs.
it('a teammate\'s tags and merges are not yours; your own are, whoever pressed merge', async () => {
  const t = mkdtempSync(join(tmpdir(), 'cw-git-'));
  const mate = 'mate@example.com';
  const repo = makeRepo(join(t, 'r'), [
    { at: '2026-03-01T10:00:00Z', email: mate, files: { 'a.ts': lines(2) }, tag: 'v1.0.0' },
    { at: '2026-03-02T10:00:00Z', email: 'me@example.com', files: { 'b.ts': lines(2) }, tag: 'v1.1.0' },
  ]);
  const { writeFileSync } = await import('node:fs');
  const branch = async (name: string, author: string, merger: string, day: string) => {
    await g(repo, ['checkout', '-q', '-b', name]);
    writeFileSync(join(repo, `${name}.ts`), lines(1));
    await g(repo, ['add', '-A']);
    await g(repo, ['commit', '-q', '-m', name], ENV(`2026-03-${day}T10:00:00Z`, author));
    await g(repo, ['checkout', '-q', 'main']);
    await g(repo, ['merge', '--no-ff', '-q', '-m', `Merge pull request #${day} from x/${name}`, name], ENV(`2026-03-${day}T11:00:00Z`, merger));
  };
  await branch('theirs', mate, mate, '10');                 // not mine
  await branch('mine', 'me@example.com', mate, '11');       // my branch, merged for me
  await branch('reviewed', mate, 'me@example.com', '12');   // I merged it
  const { ev } = await run([repo]);
  expect(ev.filter((e) => e.kind === 'pr')).toHaveLength(2);
  expect(ev.filter((e) => e.kind === 'tag').map((e) => (e as Extract<Event, { kind: 'tag' }>).name)).toEqual(['v1.1.0']);
});

it('a lightweight tag, or one a release bot made, belongs to the author of the tagged commit', async () => {
  const t = mkdtempSync(join(tmpdir(), 'cw-git-'));
  const repo = makeRepo(join(t, 'r'), [{ at: '2026-03-01T10:00:00Z', email: 'mate@example.com', files: { 'a.ts': lines(2) } }]);
  const bot = ENV('2026-03-05T10:00:00Z', '41898282+github-actions[bot]@users.noreply.github.com');
  await g(repo, ['tag', 'theirs-light']);
  await g(repo, ['tag', '-a', 'theirs-bot', '-m', 'r'], bot);
  const { writeFileSync } = await import('node:fs');
  writeFileSync(join(repo, 'b.ts'), lines(3));
  await g(repo, ['add', '-A']);
  await g(repo, ['commit', '-q', '-m', 'mine'], ENV('2026-03-04T10:00:00Z'));
  await g(repo, ['tag', 'mine-light']);
  await g(repo, ['tag', '-a', 'mine-bot', '-m', 'r'], bot);
  await g(repo, ['tag', '-a', 'mate-on-my-commit', '-m', 'r'], ENV('2026-03-06T10:00:00Z', 'mate@example.com'));
  // Release automation that writes the version commit itself: the person whose work it released owns the tag.
  await g(repo, ['commit', '--allow-empty', '-q', '-m', 'chore: release 2.0'], bot);
  await g(repo, ['tag', 'mine-bot-commit']);
  const { ev } = await run([repo]);
  expect(ev.filter((e) => e.kind === 'tag').map((e) => (e as Extract<Event, { kind: 'tag' }>).name).sort()).toEqual(['mine-bot', 'mine-bot-commit', 'mine-light']);
});

it('a squashed branch left behind does not count its lines twice; work nobody merged still counts', async () => {
  const t = mkdtempSync(join(tmpdir(), 'cw-git-'));
  const repo = makeRepo(join(t, 'r'), [{ at: '2026-03-01T10:00:00Z', email: 'me@example.com', files: { 'a.ts': lines(2) } }]);
  const { writeFileSync } = await import('node:fs');
  await g(repo, ['checkout', '-q', '-b', 'feat']);
  writeFileSync(join(repo, 'f.ts'), lines(40));
  await g(repo, ['add', '-A']);
  await g(repo, ['commit', '-q', '-m', 'work'], ENV('2026-03-02T10:00:00Z'));
  expect(commitsOf((await run([repo])).ev).map((c) => [c.added, c.onDefault]).sort()).toEqual([[2, true], [40, false]]);
  await g(repo, ['checkout', '-q', 'main']);
  await g(repo, ['merge', '--squash', '-q', 'feat']);
  await g(repo, ['commit', '-q', '-m', 'feat (#3)'], ENV('2026-03-03T10:00:00Z'));
  const c = commitsOf((await run([repo])).ev);
  expect(c).toHaveLength(3);
  expect(c.filter((x) => x.onDefault).reduce((a, x) => a + x.added, 0)).toBe(42);
  // A repo whose default branch holds nothing of the user's: there is nothing to count twice.
  const other = makeRepo(join(t, 'o'), [{ at: '2026-03-01T10:00:00Z', email: 'mate@example.com', files: { 'a.ts': lines(2) } }]);
  await g(other, ['checkout', '-q', '-b', 'mine']);
  writeFileSync(join(other, 'm.ts'), lines(7));
  await g(other, ['add', '-A']);
  await g(other, ['commit', '-q', '-m', 'mine'], ENV('2026-03-02T10:00:00Z'));
  expect(commitsOf((await run([other])).ev).map((x) => [x.added, x.onDefault])).toEqual([[7, true]]);
});

it('reading a partial clone fetches nothing: its commits count, with no lines', async () => {
  const t = mkdtempSync(join(tmpdir(), 'cw-git-'));
  const src = makeRepo(join(t, 'src'), [
    { at: '2026-03-01T10:00:00Z', email: 'me@example.com', files: { 'a.ts': lines(2) } },
    { at: '2026-03-02T10:00:00Z', email: 'me@example.com', files: { 'a.ts': lines(9) } }]);
  await g(src, ['config', 'uploadpack.allowFilter', 'true']);
  const { pathToFileURL } = await import('node:url');
  const part = join(t, 'part');
  await g(t, ['clone', '-q', '--filter=blob:none', '--no-checkout', pathToFileURL(src).href, part]);
  const missing = async () => (await g(part, ['rev-list', '--objects', '--all', '--missing=print'], { ...process.env, GIT_NO_LAZY_FETCH: '1' })).split('\n').filter((l) => l.startsWith('?')).length;
  const before = await missing();
  expect(before).toBeGreaterThan(0);
  const { ev, st } = await run([part]);
  expect(await missing()).toBe(before);
  expect(st.status).toBe('read');
  expect(commitsOf(ev)).toHaveLength(2);
});
