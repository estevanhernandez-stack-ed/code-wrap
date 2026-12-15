import { it, expect, describe, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { loadConfig, strongest, folderTagFor, repoTagFor, ConfigError, type Config } from '../src/config.js';
import { makeRepo } from './helpers/gitrepo.js';
import { ProjectResolver } from '../src/project.js';
import { collect } from '../src/collect.js';
import { main } from '../src/cli.js';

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

// I-3: `~` expands to the home folder, and a relative path resolves against the config file's own folder.
describe('config paths: ~ and relative keys', () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'cw-tilde-'));
    vi.stubEnv('HOME', home); vi.stubEnv('USERPROFILE', home); vi.stubEnv('LOCALAPPDATA', join(home, 'local'));
    vi.stubEnv('CLAUDE_CONFIG_DIR', ''); vi.stubEnv('CODEX_HOME', '');
    mkdirSync(join(home, '.code-wrap'));
  });
  afterEach(() => { vi.unstubAllEnvs(); });
  const writeCfg = (o: object) => { const p = join(home, '.code-wrap', 'config.json'); writeFileSync(p, JSON.stringify(o)); return p; };

  it('"~/work/client": "work" tags a repo under it as work', () => {
    const repo = makeRepo(join(home, 'work', 'client', 'site'), [{ at: '2026-03-01T10:00:00Z', email: 'me@example.com', files: { 'a.txt': 'x\n' } }]);
    const c = loadConfig(writeCfg({ tags: { folders: { '~/work/client': 'work' }, repos: { '~\\work\\client\\site': 'work' } } }));
    expect(new ProjectResolver(c).resolve(repo, 'personal').tag).toBe('work');
    expect(folderTagFor(c, repo)).toBe('work');
    expect(repoTagFor(c, 'site', repo)).toBe('work');
    expect(c.relativeKeys).toBeUndefined();
  });

  it('expands ~ in roots, configDirs, decisionsFile and a bare ~', () => {
    const c = loadConfig(writeCfg({ roots: ['~/code', '~'], configDirs: ['~/.claude-two'], decisionsFile: '~/d.json' }));
    expect(c.roots).toEqual([join(home, 'code'), home]);
    expect(c.configDirs).toEqual([join(home, '.claude-two')]);
    expect(c.decisionsFile).toBe(join(home, 'd.json'));
  });

  it('homes with a ~ key walls', async () => {
    const d = join(home, '.claude-work');
    mkdirSync(join(d, 'projects'), { recursive: true });
    const c = loadConfig(writeCfg({ emails: ['me@example.com'], homes: { '~/.claude-work': 'work' } }));
    const f = await collect({ year: 2026, tz: 'UTC', cfg: c, extraReaders: [],
      homes: { claude: [{ path: d, tag: undefined, label: 'w' }], codex: [], antigravity: null, gemini: null } });
    expect(f.wall).toBe(true);
  });

  it('a relative key resolves against the config folder, and sources warns naming the key as written', async () => {
    const c = loadConfig(writeCfg({ emails: ['me@example.com'], tags: { folders: { 'clients/acme-like': 'work' }, repos: {} } }));
    expect(folderTagFor(c, join(home, '.code-wrap', 'clients', 'acme-like', 'x'))).toBe('work');
    expect(folderTagFor(c, join(process.cwd(), 'clients', 'acme-like', 'x'))).toBeUndefined();
    expect(c.relativeKeys).toEqual(['clients/acme-like']);
    const out: string[] = [];
    expect(await main(['sources', '--year', '2026', '--no-icons'], (s) => out.push(s))).toBe(0);
    const warn = out.filter((l) => l.includes('clients/acme-like'));
    expect(warn).toHaveLength(1);
    expect(warn[0]).toMatch(/relative/);
  });
});

it('keeps using ~/.coding-wrapped from before the rename until a ~/.code-wrap exists', async () => {
  const { mkdtempSync, mkdirSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const h = mkdtempSync(join(tmpdir(), 'cw-home-'));
  const was = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  process.env.HOME = h; process.env.USERPROFILE = h;
  try {
    const { dataHome } = await import('../src/config.js');
    expect(dataHome()).toBe(join(h, '.code-wrap'));             // a new machine
    mkdirSync(join(h, '.coding-wrapped'));
    expect(dataHome()).toBe(join(h, '.coding-wrapped'));        // set up before the rename
    mkdirSync(join(h, '.code-wrap'));
    expect(dataHome()).toBe(join(h, '.code-wrap'));             // the new folder wins once it exists
  } finally { process.env.HOME = was.HOME; process.env.USERPROFILE = was.USERPROFILE; }
});

// A tag that is not a tag must stop the run: read as "no tag", it would leave an employer repo personal.
describe('tag values', () => {
  const load = (o: object) => { const f = join(mkdtempSync(join(tmpdir(), 'cw-')), 'c.json'); writeFileSync(f, JSON.stringify(o)); return loadConfig(f); };

  it('case and stray spaces do not change what a tag means', () => {
    const c = load({ tags: { folders: { '/w/client': 'Work' }, repos: { site: ' EXCLUDED ' } }, homes: { '/h/.claude': 'Personal' }, defaultTag: 'WORK' });
    expect(Object.values(c.tags.folders)).toEqual(['work']);
    expect(c.tags.repos.site).toBe('excluded');
    expect(Object.values(c.homes!)).toEqual(['personal']);
    expect(c.defaultTag).toBe('work');
  });

  it.each([
    ['tags.folders', { tags: { folders: { '/w/client': 'wrok' } } }, '"/w/client"'],
    ['tags.repos', { tags: { repos: { site: 'employer' } } }, '"site"'],
    ['homes', { homes: { '/h/.claude-work': 'exclude' } }, '"/h/.claude-work"'],
    ['homes', { homes: { '/h/.claude-work': true } }, '"/h/.claude-work"'],
    ['defaultTag', { defaultTag: 'excluded' }, 'defaultTag'],
    ['tags.repos', { tags: { repos: ['site'] } }, 'tags.repos'],
  ])('an unknown value in %s stops with a message that names it', (where, raw, key) => {
    expect(() => load(raw)).toThrow(ConfigError);
    expect(() => load(raw)).toThrow(where);
    expect(() => load(raw)).toThrow(key);
  });
});
