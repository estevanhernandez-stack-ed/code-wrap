import { it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { loadConfig, homeTagFor, type Config } from '../src/config.js';
import { collect } from '../src/collect.js';
import { mergeEvents } from '../src/merge.js';
import { main } from '../src/cli.js';
import { makeRepo, lines } from './helpers/gitrepo.js';

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'cw-wall-'));
  vi.stubEnv('HOME', home); vi.stubEnv('USERPROFILE', home); vi.stubEnv('LOCALAPPDATA', join(home, 'local'));
  vi.stubEnv('CLAUDE_CONFIG_DIR', ''); vi.stubEnv('CODEX_HOME', '');
});
afterEach(() => { vi.unstubAllEnvs(); });

const cfgFile = (obj: unknown) => {
  const p = join(home, 'config.json');
  writeFileSync(p, JSON.stringify(obj));
  return p;
};
const base = (over: Partial<Config> = {}): Config =>
  ({ roots: [], configDirs: [], emails: ['me@example.com'], tags: { folders: {}, repos: {} }, ...over });

// An invented Claude config home with one session in the given working folder.
function claudeHome(name: string, cwd: string, session: string): string {
  const dir = join(home, name);
  mkdirSync(join(dir, 'projects', 'p'), { recursive: true });
  const line = (o: object) => JSON.stringify({ sessionId: session, cwd, ...o });
  writeFileSync(join(dir, 'projects', 'p', `${session}.jsonl`), [
    line({ type: 'user', timestamp: '2026-03-02T10:00:00.000Z', message: { content: 'hello there' } }),
    line({ type: 'assistant', timestamp: '2026-03-02T10:01:00.000Z',
      message: { id: 'm-' + session, model: 'model-x', usage: { input_tokens: 5, output_tokens: 7 }, content: [] } }),
  ].join('\n') + '\n');
  return dir;
}
const homesOf = (dirs: string[]) => ({ claude: dirs.map((path, i) => ({ path, tag: undefined, label: `h${i}` })), codex: [], antigravity: null });

it('config homes: valid tags kept, an invalid value dropped, a non-object ignored', () => {
  const ok = loadConfig(cfgFile({ homes: { '/a/work': 'work', '/a/me': 'personal', '/a/x': 'excluded', '/a/bad': 'boss', '/a/n': 3 } }));
  expect(ok.homes).toEqual({ '/a/work': 'work', '/a/me': 'personal', '/a/x': 'excluded' });
  expect(loadConfig(cfgFile({ homes: 'work' })).homes).toBeUndefined();
  expect(loadConfig(cfgFile({ homes: ['work'] })).homes).toBeUndefined();
  expect(loadConfig(cfgFile({})).homes).toBeUndefined();
  expect(loadConfig(cfgFile({ keepWorkNames: true })).keepWorkNames).toBe(true);
  expect(loadConfig(cfgFile({ keepWorkNames: 'yes' })).keepWorkNames).toBeUndefined();
});

it('homeTagFor matches a key by the shared path rule: case, slashes, trailing slash', () => {
  const dir = join(home, 'Work-Home');
  const c = base({ homes: { [dir.toUpperCase().split('\\').join('/') + '/']: 'work' } });
  expect(homeTagFor(c, dir)).toBe('work');
  expect(homeTagFor(c, join(home, 'other'))).toBeUndefined();
  expect(homeTagFor(base(), dir)).toBeUndefined();
});

it('a project touched from a work home and a personal home is work in every event; wall true when both tagged', async () => {
  const shared = makeRepo(join(home, 'code', 'shared-app'), [{ at: '2026-03-01T10:00:00Z', email: 'me@example.com', files: { 'a.txt': lines(2) } }]);
  const mine = makeRepo(join(home, 'code', 'mine-only'), [{ at: '2026-03-01T10:00:00Z', email: 'me@example.com', files: { 'a.txt': lines(3) } }]);
  const w = claudeHome('cfg-work', shared, 'sw');
  const p1 = claudeHome('cfg-me', shared, 'sp');
  const p2 = claudeHome('cfg-me2', mine, 'sq');
  const f = await collect({ year: 2026, tz: 'UTC', homes: homesOf([w, p1, p2]), extraReaders: [],
    cfg: base({ roots: [join(home, 'code')], homes: { [w]: 'work', [p1]: 'personal', [p2]: 'personal' } }) });
  expect(f.wall).toBe(true);
  // every event of the shared project, session or git, is work and scrubbed
  const workEvents = f.events.filter((e) => 'project' in e && e.project.tag === 'work');
  expect(workEvents.length).toBeGreaterThanOrEqual(4);            // two sessions x2 turns, plus its commit
  expect(new Set(workEvents.map((e) => 'project' in e ? e.project.id : '')).size).toBe(1);
  expect(workEvents.every((e) => 'project' in e && e.project.name === 'a work project')).toBe(true);
  expect(JSON.stringify(f)).not.toContain('shared-app');
  expect(JSON.stringify(f)).not.toContain('mine-only');           // personal names are masked in the file
  const personal = f.events.filter((e) => 'project' in e && e.project.tag === 'personal');
  expect(personal.length).toBeGreaterThan(0);
});

it('wall is false when a discovered home is untagged, and when no home is work', async () => {
  const a = claudeHome('cfg-a', join(home, 'x'), 's1');
  const b = claudeHome('cfg-b', join(home, 'y'), 's2');
  const run = (homes: Config['homes']) => collect({ year: 2026, tz: 'UTC', homes: homesOf([a, b]), extraReaders: [], cfg: base({ homes }) });
  expect((await run({ [a]: 'work', [b]: 'personal' })).wall).toBe(true);
  expect((await run({ [a]: 'work' })).wall).toBe(false);                   // b untagged
  expect((await run({ [a]: 'personal', [b]: 'personal' })).wall).toBe(false);  // none is work
  expect((await run(undefined)).wall).toBe(false);
});

it('a home that does not exist is not discovered and does not break the wall', async () => {
  const a = claudeHome('cfg-a', join(home, 'x'), 's1');
  const ghost = join(home, 'cfg-ghost');   // never created
  const f = await collect({ year: 2026, tz: 'UTC', homes: homesOf([a]), extraReaders: [],
    cfg: base({ homes: { [a]: 'personal', [ghost]: 'work' } }) });
  expect(f.wall).toBe(true);
});

it('discovered homes come from the real readers: CLAUDE_CONFIG_DIR and CODEX_HOME', async () => {
  const cl = claudeHome('claude-work', join(home, 'x'), 's1');
  const cx = join(home, 'codex-me'); mkdirSync(join(cx, 'sessions'), { recursive: true });
  vi.stubEnv('CLAUDE_CONFIG_DIR', cl); vi.stubEnv('CODEX_HOME', cx);
  const run = (homes: Config['homes']) => collect({ year: 2026, tz: 'UTC', homes: { antigravity: null }, extraReaders: [], cfg: base({ homes }) });
  expect((await run({ [cl]: 'work', [cx]: 'personal' })).wall).toBe(true);
  expect((await run({ [cl]: 'work' })).wall).toBe(false);    // the Codex home is untagged
});

it('a work home tags a Codex session project work', async () => {
  const repo = makeRepo(join(home, 'code', 'cx-app'), [{ at: '2026-03-01T10:00:00Z', email: 'me@example.com', files: { 'a.txt': lines(2) } }]);
  const cx = join(home, 'codex-work');
  mkdirSync(join(cx, 'sessions', '2026'), { recursive: true });
  const l = (o: object) => JSON.stringify(o);
  writeFileSync(join(cx, 'sessions', '2026', 'rollout-abc.jsonl'), [
    l({ type: 'session_meta', payload: { id: 'abc', cwd: repo } }),
    l({ type: 'event_msg', timestamp: '2026-03-02T10:00:00.000Z', payload: { type: 'user_message' } }),
  ].join('\n') + '\n');
  const f = await collect({ year: 2026, tz: 'UTC', homes: { claude: [], codex: [cx], antigravity: null }, extraReaders: [],
    cfg: base({ homes: { [cx]: 'work' } }) });
  const turn = f.events.find((e) => e.kind === 'turn');
  expect(turn && 'project' in turn && turn.project.tag).toBe('work');
});

it('mergeEvents: the wall is proper only when every input says so; a missing field reads as false', () => {
  const file = (wall?: boolean) => ({ version: 1 as const, host: 'h' + String(wall), year: 2026, generatedAt: '', sources: [], events: [], excluded: [], ...(wall === undefined ? {} : { wall }) });
  expect(mergeEvents([file(true), file(true)]).wall).toBe(true);
  expect(mergeEvents([file(true), file(false)]).wall).toBe(false);
  expect(mergeEvents([file(true), file(undefined)]).wall).toBe(false);
});

it('sources prints the wall status, naming an untagged home by its last segment only', async () => {
  const cl = claudeHome('claude-untagged-home', join(home, 'x'), 's1');
  vi.stubEnv('CLAUDE_CONFIG_DIR', cl);
  mkdirSync(join(home, '.coding-wrapped'), { recursive: true });
  writeFileSync(join(home, '.coding-wrapped', 'config.json'), JSON.stringify({ emails: ['me@example.com'], homes: { [join(home, 'elsewhere')]: 'work' } }));
  const out: string[] = [];
  expect(await main(['sources', '--year', '2026'], (s) => out.push(s))).toBe(0);
  const text = out.join('\n');
  const line = out.find((l) => l.startsWith('Tenant wall'))!;
  expect(line).toContain('not set');
  expect(line).toContain('claude-untagged-home');
  expect(line).toContain('"homes"');
  expect(text).not.toContain(home);                       // no full path anywhere in the output
  expect(text).not.toContain(tmpdir());
  out.length = 0;
  writeFileSync(join(home, '.coding-wrapped', 'config.json'), JSON.stringify({ emails: ['me@example.com'], homes: { [cl]: 'work' } }));
  await main(['sources', '--year', '2026'], (s) => out.push(s));
  expect(out.find((l) => l.startsWith('Tenant wall'))).toContain('proper');
});

it('collect never writes a work names map unless asked, and sources writes nothing', async () => {
  const repo = makeRepo(join(home, 'code', 'acme-widget'), [{ at: '2026-03-01T10:00:00Z', email: 'me@example.com', files: { 'a.txt': lines(2) } }]);
  mkdirSync(join(home, '.coding-wrapped'), { recursive: true });
  writeFileSync(join(home, '.coding-wrapped', 'config.json'), JSON.stringify({ emails: ['me@example.com'], roots: [join(home, 'code')],
    tags: { folders: {}, repos: { 'acme-widget': 'work' } } }));
  const out: string[] = [];
  await main(['collect', '--year', '2026', '--out', join(home, 'e.json')], (s) => out.push(s));
  expect(existsSync(join(home, '.coding-wrapped', 'work-names.json'))).toBe(false);
  await main(['sources', '--year', '2026', '--keep-work-names'], (s) => out.push(s));
  expect(existsSync(join(home, '.coding-wrapped', 'work-names.json'))).toBe(false);
  expect(out.join('\n')).toContain('Work names kept on this machine');
  expect(readFileSync(join(home, 'e.json'), 'utf8')).not.toContain('acme-widget');
  void repo;
});
