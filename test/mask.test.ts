import { it, expect } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { collect } from '../src/collect.js';
import { mergeEvents } from '../src/merge.js';
import { pseudonym } from '../src/pseudonym.js';
import { readNameMap } from '../src/names.js';
import { ProjectResolver } from '../src/project.js';
import { makeRepo, lines } from './helpers/gitrepo.js';
import type { Config } from '../src/config.js';
import type { Event } from '../src/types.js';

const cfg = (roots: string[], over: Partial<Config> = {}): Config =>
  ({ roots, configDirs: [], emails: ['me@example.com'], tags: { folders: {}, repos: {} }, ...over });
const empty = { claude: [], codex: [], antigravity: null, gemini: null };
const commitOf = (dir: string) => [{ at: '2026-03-01T10:00:00Z', email: 'me@example.com', files: { 'a.txt': lines(2) + dir }, tag: `${dir}-1.0` }];
const projectOf = (evs: Event[]) => { const e = evs.find((x) => 'project' in x); if (!e || !('project' in e)) throw new Error('none'); return e.project; };

it('pseudonym is deterministic, ASCII, shaped and distinct', () => {
  expect(pseudonym('abc123def456')).toBe(pseudonym('abc123def456'));
  expect(pseudonym('abc123def456')).toMatch(/^Project [A-Z][a-z]+ [A-Z][a-z]+$/);
  expect(pseudonym('abc123def456')).not.toBe(pseudonym('000000000001'));
});

it('collect masks names and tag names, and keeps real names in the local map only', async () => {
  const t = mkdtempSync(join(tmpdir(), 'cw-mask-'));
  makeRepo(join(t, 'secret-client'), commitOf('secret-client'));
  const namesPath = join(t, 'home', 'names.json');
  const f = await collect({ year: 2026, tz: 'UTC', homes: empty, extraReaders: [], cfg: cfg([t]), namesPath });
  expect(JSON.stringify(f)).not.toContain('secret-client');
  const p = projectOf(f.events);
  expect(p.name).toBe(pseudonym(p.id));
  expect(readNameMap(namesPath)).toEqual({ [p.id]: 'secret-client' });
  expect(readFileSync(namesPath, 'utf8')).toContain('secret-client');
});

it('keepNames keeps personal names; work stays scrubbed with hashed tags', async () => {
  const t = mkdtempSync(join(tmpdir(), 'cw-keep-'));
  makeRepo(join(t, 'mine-app'), commitOf('mine-app'));
  makeRepo(join(t, 'acme-portal'), commitOf('acme-portal'));
  const f = await collect({ year: 2026, tz: 'UTC', homes: empty, extraReaders: [], namesPath: null, keepNames: true,
    cfg: cfg([t], { tags: { folders: {}, repos: { 'acme-portal': 'work' } } }) });
  const json = JSON.stringify(f);
  expect(json).toContain('mine-app');
  expect(json).not.toContain('acme-portal');
  expect(f.events.some((e) => 'project' in e && e.project.tag === 'work' && e.project.name === 'a work project')).toBe(true);
  expect(f.events.some((e) => e.kind === 'tag' && e.project.tag === 'work' && /^tag-[0-9a-f]{12}$/.test(e.name))).toBe(true);
});

it('maskNames false in config turns masking off for personal projects', async () => {
  const t = mkdtempSync(join(tmpdir(), 'cw-cfg-'));
  makeRepo(join(t, 'mine-app'), commitOf('mine-app'));
  const f = await collect({ year: 2026, tz: 'UTC', homes: empty, extraReaders: [], namesPath: null, cfg: cfg([t], { maskNames: false }) });
  expect(JSON.stringify(f)).toContain('mine-app');
});

it('work surface: untagged repos are work, an explicit personal tag wins, names.json skips work', async () => {
  const t = mkdtempSync(join(tmpdir(), 'cw-surface-'));
  makeRepo(join(t, 'untagged-repo'), commitOf('untagged-repo'));
  const namesPath = join(t, 'names.json');
  const f = await collect({ year: 2026, tz: 'UTC', homes: empty, extraReaders: [], namesPath, cfg: cfg([t], { defaultTag: 'work' }) });
  const p = projectOf(f.events);
  expect(p.tag).toBe('work');
  expect(p.name).toBe('a work project');
  expect(JSON.stringify(f)).not.toContain('untagged-repo');
  expect(readNameMap(namesPath)).toEqual({});

  const g = await collect({ year: 2026, tz: 'UTC', homes: empty, extraReaders: [], namesPath: null,
    cfg: cfg([t], { defaultTag: 'work', tags: { folders: {}, repos: { 'untagged-repo': 'personal' } } }) });
  expect(projectOf(g.events).tag).toBe('personal');
});

it('resolver counts projects that fell back to the default tag', () => {
  const t = mkdtempSync(join(tmpdir(), 'cw-count-'));
  const a = makeRepo(join(t, 'a-repo'), commitOf('a-repo'));
  const b = makeRepo(join(t, 'b-repo'), commitOf('b-repo'));
  const r = new ProjectResolver(cfg([], { tags: { folders: {}, repos: { 'b-repo': 'personal' } } }));
  r.resolve(a, undefined); r.resolve(b, undefined);
  expect(r.defaultedCount()).toBe(1);
});

it('merge keeps a masked name masked when another file has the real one', async () => {
  const t = mkdtempSync(join(tmpdir(), 'cw-mm-'));
  makeRepo(join(t, 'secret-client'), commitOf('secret-client'));
  const base = { year: 2026, tz: 'UTC', homes: empty, extraReaders: [], namesPath: null, cfg: cfg([t]) };
  const real = await collect({ ...base, keepNames: true, host: 'a' });
  const masked = await collect({ ...base, host: 'b' });
  for (const order of [[real, masked], [masked, real]]) {
    const m = mergeEvents(order);
    const p = projectOf(m.events);
    expect(p.name).toBe(pseudonym(p.id));
    expect(JSON.stringify(m)).not.toContain('secret-client');
  }
});

it('onStats fires with the count of untagged projects and their default', async () => {
  const t = mkdtempSync(join(tmpdir(), 'cw-stats-'));
  makeRepo(join(t, 'one-repo'), commitOf('one-repo'));
  makeRepo(join(t, 'two-repo'), commitOf('two-repo'));
  makeRepo(join(t, 'three-repo'), commitOf('three-repo'));
  let got: { defaulted: number; defaultTag: string } | undefined;
  await collect({ year: 2026, tz: 'UTC', homes: empty, extraReaders: [], namesPath: null, onStats: (s) => { got = s; },
    cfg: cfg([t], { defaultTag: 'work', tags: { folders: {}, repos: { 'three-repo': 'personal' } } }) });
  expect(got).toEqual({ defaulted: 2, defaultTag: 'work' });
});

it('a project tagged by one source and defaulted by another is not counted as untagged', () => {
  const t = mkdtempSync(join(tmpdir(), 'cw-mixed-'));
  const a = makeRepo(join(t, 'a-repo'), commitOf('a-repo'));
  const r = new ProjectResolver(cfg([]));
  r.resolve(a, undefined);
  r.resolve(a, 'personal');
  expect(r.defaultedCount()).toBe(0);
  const r2 = new ProjectResolver(cfg([]));
  r2.resolve(a, 'personal');
  r2.resolve(a, undefined);
  expect(r2.defaultedCount()).toBe(0);
});

it('a project re-tagged work is removed from names.json', async () => {
  const t = mkdtempSync(join(tmpdir(), 'cw-retag-'));
  makeRepo(join(t, 'late-work'), commitOf('late-work'));
  const namesPath = join(t, 'names.json');
  const first = await collect({ year: 2026, tz: 'UTC', homes: empty, extraReaders: [], namesPath, cfg: cfg([t]) });
  const id = projectOf(first.events).id;
  expect(readNameMap(namesPath)[id]).toBe('late-work');
  await collect({ year: 2026, tz: 'UTC', homes: empty, extraReaders: [], namesPath,
    cfg: cfg([t], { tags: { folders: {}, repos: { 'late-work': 'work' } } }) });
  expect(readNameMap(namesPath)).toEqual({});
  await collect({ year: 2026, tz: 'UTC', homes: empty, extraReaders: [], namesPath, cfg: cfg([t]) });
  await collect({ year: 2026, tz: 'UTC', homes: empty, extraReaders: [], namesPath,
    cfg: cfg([t], { tags: { folders: {}, repos: { 'late-work': 'excluded' } } }) });
  expect(readNameMap(namesPath)).toEqual({});
});

it('names the untagged projects for the owner, and only those', async () => {
  const t = mkdtempSync(join(tmpdir(), 'cw-untagged-'));
  for (const n of ['one-repo', 'two-repo', 'three-repo']) makeRepo(join(t, n), commitOf(n));
  let got: string[] = [];
  const f = await collect({ year: 2026, tz: 'UTC', homes: empty, extraReaders: [], namesPath: null, onUntagged: (n) => { got = n; },
    cfg: cfg([t], { tags: { folders: {}, repos: { 'three-repo': 'work' } } }) });
  expect(got).toEqual(['one-repo', 'two-repo']);
  expect(JSON.stringify(f)).not.toContain('one-repo');
});
