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
const homesOf = (dirs: string[]) => ({ claude: dirs.map((path, i) => ({ path, tag: undefined, label: `h${i}` })), codex: [], antigravity: null, gemini: null });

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

it('a repo tagged personal in config stays personal in every event, even when a work home touched it', async () => {
  const mine = makeRepo(join(home, 'code', 'my-flagship'), [{ at: '2026-03-01T10:00:00Z', email: 'me@example.com', files: { 'a.txt': lines(2) } }]);
  const job = makeRepo(join(home, 'code', 'employer-app'), [{ at: '2026-03-01T11:00:00Z', email: 'me@example.com', files: { 'b.txt': lines(4) } }]);
  const w1 = claudeHome('cfg-work', mine, 'sw1');
  const w2 = claudeHome('cfg-work2', job, 'sw2');
  const p = claudeHome('cfg-me', mine, 'sp1');
  const f = await collect({ year: 2026, tz: 'UTC', homes: homesOf([w1, w2, p]), extraReaders: [],
    cfg: base({ roots: [join(home, 'code')], homes: { [w1]: 'work', [w2]: 'work', [p]: 'personal' },
      tags: { folders: {}, repos: { 'my-flagship': 'personal' } } }) });
  expect(f.wall).toBe(true);
  const tagsOf = (session: string) => new Set(f.events.filter((e) => 'session' in e && e.session === session).map((e) => 'project' in e ? e.project.tag : ''));
  expect(tagsOf('sw1')).toEqual(new Set(['personal']));            // work home, personal repo: the config tag wins
  expect(tagsOf('sp1')).toEqual(new Set(['personal']));
  expect(tagsOf('sw2')).toEqual(new Set(['work']));                // untagged repo from a work home is still work
  const flagshipIds = new Set(f.events.filter((e) => 'session' in e && (e.session === 'sw1' || e.session === 'sp1')).map((e) => 'project' in e ? e.project.id : ''));
  expect(f.events.filter((e) => 'project' in e && flagshipIds.has(e.project.id)).every((e) => 'project' in e && e.project.tag === 'personal')).toBe(true); // git too
  expect(JSON.stringify(f)).not.toContain('employer-app');
});

it('a config tag never lifts an excluded project, and a work folder tag beats a personal home', async () => {
  const gone = makeRepo(join(home, 'code', 'secret'), [{ at: '2026-03-01T10:00:00Z', email: 'me@example.com', files: { 'a.txt': lines(2) } }]);
  const job = makeRepo(join(home, 'work', 'client'), [{ at: '2026-03-01T11:00:00Z', email: 'me@example.com', files: { 'b.txt': lines(4) } }]);
  const p1 = claudeHome('cfg-me', gone, 'sx');
  const p2 = claudeHome('cfg-me2', job, 'sy');
  const f = await collect({ year: 2026, tz: 'UTC', homes: homesOf([p1, p2]), extraReaders: [],
    cfg: base({ roots: [join(home, 'code'), join(home, 'work')], homes: { [p1]: 'personal', [p2]: 'personal' },
      tags: { folders: { [join(home, 'code', 'secret')]: 'excluded', [join(home, 'work')]: 'work' }, repos: { secret: 'personal' } } }) });
  expect(f.events.some((e) => 'session' in e && e.session === 'sx')).toBe(false);
  expect(JSON.stringify(f)).not.toContain('secret');
  const sy = f.events.filter((e) => 'session' in e && e.session === 'sy');
  expect(sy.length).toBeGreaterThan(0);
  expect(sy.every((e) => 'project' in e && e.project.tag === 'work')).toBe(true);
});

it('wall is false when a discovered home is untagged; personal-only homes are walled', async () => {
  const a = claudeHome('cfg-a', join(home, 'x'), 's1');
  const b = claudeHome('cfg-b', join(home, 'y'), 's2');
  const run = (homes: Config['homes']) => collect({ year: 2026, tz: 'UTC', homes: homesOf([a, b]), extraReaders: [], cfg: base({ homes }) });
  expect((await run({ [a]: 'work', [b]: 'personal' })).wall).toBe(true);
  expect((await run({ [a]: 'work' })).wall).toBe(false);                   // b untagged
  expect((await run({ [a]: 'personal', [b]: 'personal' })).wall).toBe(true);   // no work home needed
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
  const run = (homes: Config['homes']) => collect({ year: 2026, tz: 'UTC', homes: { antigravity: null, gemini: null }, extraReaders: [], cfg: base({ homes }) });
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
  const f = await collect({ year: 2026, tz: 'UTC', homes: { claude: [], codex: [cx], antigravity: null, gemini: null }, extraReaders: [],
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

it('zero discovered homes is not walled, even with a work key in homes', async () => {
  const f = await collect({ year: 2026, tz: 'UTC', homes: homesOf([]), extraReaders: [], cfg: base({ homes: { [join(home, 'ghost')]: 'work' } }) });
  expect(f.wall).toBe(false);
});

it('an excluded Codex home is not read, adds nothing to excluded, and reports excluded', async () => {
  const repo = makeRepo(join(home, 'code', 'cx-app'), [{ at: '2026-03-01T10:00:00Z', email: 'me@example.com', files: { 'a.txt': lines(2) } }]);
  const cx = join(home, 'codex-x');
  mkdirSync(join(cx, 'sessions'), { recursive: true });
  const l = (o: object) => JSON.stringify(o);
  writeFileSync(join(cx, 'sessions', 'rollout-abc.jsonl'), [
    l({ type: 'session_meta', payload: { id: 'abc', cwd: repo } }),
    l({ type: 'event_msg', timestamp: '2026-03-02T10:00:00.000Z', payload: { type: 'user_message' } }),
  ].join('\n') + '\n');
  const f = await collect({ year: 2026, tz: 'UTC', homes: { claude: [], codex: [cx], antigravity: null, gemini: null }, extraReaders: [],
    cfg: base({ homes: { [cx]: 'excluded' } }) });
  expect(f.events.filter((e) => e.kind === 'turn')).toHaveLength(0);
  expect(f.excluded).toEqual([]);
  expect(f.sources.find((s) => s.name === 'codex')?.status).toBe('excluded');
  expect(f.wall).toBe(true);
});

it('a folder-excluded repo loses every event from every reader, and its names and icons entries', async () => {
  const repo = makeRepo(join(home, 'code', 'secret-app'), [{ at: '2026-03-01T10:00:00Z', email: 'me@example.com', files: { 'a.txt': lines(2) } }]);
  makeRepo(join(home, 'code', 'plain-app'), [{ at: '2026-03-01T10:00:00Z', email: 'me@example.com', files: { 'a.txt': lines(3) } }]);
  const c = claudeHome('cfg-me', repo, 'sx');
  const names = join(home, 'names.json'), icons = join(home, 'icons.json');
  // an earlier run, before the exclusion, left entries for this repo
  const cfgOk = base({ roots: [join(home, 'code')], homes: { [c]: 'personal' } });
  const first = await collect({ year: 2026, tz: 'UTC', homes: homesOf([c]), extraReaders: [], cfg: cfgOk, namesPath: names, iconsPath: icons });
  const sid = (first.events.find((e) => 'project' in e && e.kind === 'commit') as any).project.id as string;
  writeFileSync(names, JSON.stringify({ [sid]: 'secret-app' }));
  writeFileSync(icons, JSON.stringify({ [sid]: { path: join(repo, 'icon.png'), root: repo } }));
  const f = await collect({ year: 2026, tz: 'UTC', homes: homesOf([c]), extraReaders: [], namesPath: names, iconsPath: icons,
    cfg: { ...cfgOk, tags: { folders: { [repo]: 'excluded' }, repos: {} } } });
  expect(f.events.some((e) => 'project' in e && e.project.id === sid)).toBe(false);
  expect(f.excluded).toContain(sid);
  expect(JSON.parse(readFileSync(names, 'utf8'))[sid]).toBeUndefined();
  expect(JSON.parse(readFileSync(icons, 'utf8'))[sid]).toBeUndefined();
  expect(JSON.stringify(f)).not.toContain('secret-app');
  expect(f.events.some((e) => 'project' in e)).toBe(true);   // the other repo is still there
});

it('run --scope work with no wall exits 2 before writing anything', async () => {
  const a = claudeHome('.claude', join(home, 'x'), 's1');
  void a;
  mkdirSync(join(home, '.coding-wrapped'), { recursive: true });
  writeFileSync(join(home, '.coding-wrapped', 'config.json'), JSON.stringify({ emails: ['me@example.com'] }));
  const out: string[] = [];
  expect(await main(['run', '--scope', 'work', '--year', '2026', '--no-browser'], (s) => out.push(s))).toBe(2);
  expect(out).toEqual(['A split report needs a tenant wall: tag every agent home as work or personal in config `homes`. Run `coding-wrapped sources` to see which are untagged.']);
  expect(existsSync(join(home, '.coding-wrapped', '2026'))).toBe(false);
});

it('collect drops an event whose id is excluded by another reader, even if the event itself says personal', async () => {
  const repo = makeRepo(join(home, 'code', 'leaky-app'), [{ at: '2026-03-01T10:00:00Z', email: 'me@example.com', files: { 'a.txt': lines(2) } }]);
  const names = join(home, 'names.json');
  let id = '';
  const f = await collect({ year: 2026, tz: 'UTC', homes: homesOf([]), namesPath: names, cfg: base(),
    extraReaders: [async function* ({ projects }) {
      id = projects.resolve(repo, 'excluded').id;   // marks the id excluded
      yield { kind: 'turn', agent: 'claude', session: 's', at: '2026-03-02T10:00:00.000Z', prompt: true, key: 'k1',
        project: { id, tag: 'personal', name: 'leaky-app' } };
    }] });
  expect(id).toMatch(/^[0-9a-f]{12}$/);
  expect(f.events.some((e) => 'project' in e && e.project.id === id)).toBe(false);
  expect(f.excluded).toContain(id);
  expect(JSON.stringify(f.events)).not.toContain('leaky-app');
  expect(existsSync(names) ? readFileSync(names, 'utf8') : '').not.toContain('leaky-app');
});
