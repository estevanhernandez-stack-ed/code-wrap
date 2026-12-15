import { it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { crunchFile, main, reportName, WALL_MESSAGE } from '../src/cli.js';
import { collect } from '../src/collect.js';
import { makeRepo, lines } from './helpers/gitrepo.js';
import type { Config } from '../src/config.js';
import type { EventsFile } from '../src/types.js';

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'cw-scope-'));
  vi.stubEnv('HOME', home); vi.stubEnv('USERPROFILE', home); vi.stubEnv('LOCALAPPDATA', join(home, 'local'));
  vi.stubEnv('CLAUDE_CONFIG_DIR', ''); vi.stubEnv('CODEX_HOME', '');
});
afterEach(() => { vi.unstubAllEnvs(); });

const fixture = join(import.meta.dirname, 'fixtures', 'report', 'events-2026.json');
const fx = (): EventsFile => JSON.parse(readFileSync(fixture, 'utf8')) as EventsFile;
const write = (name: string, f: unknown) => { const p = join(home, name); writeFileSync(p, JSON.stringify(f)); return p; };
const read = (p: string) => JSON.parse(readFileSync(p, 'utf8')) as Record<string, any>;
const crunch = (inputs: string | string[], o: Parameters<typeof crunchFile>[1]) =>
  read(crunchFile(inputs, { tz: 'UTC', namesPaths: null, workNamesPaths: null, ...o }));

const walled = (): EventsFile => ({ ...fx(), wall: true });
const isWork = (e: any) => 'project' in e && e.project.tag === 'work';
const onlyPersonal = (f: EventsFile): EventsFile => ({ ...f, events: f.events.filter((e) => !isWork(e)) });
const onlyWork = (f: EventsFile): EventsFile => ({ ...f, events: f.events.filter(isWork) });

it('--scope all is the same card data as before this task, apart from the scope field', () => {
  // The hash is of the crunch of the fixture, with generatedAt and scope removed. Re-pinned in Task 19a for the archetype
  // reason and stat text (9 PM to 4 AM window, short stat); no card number moved. Re-pinned when the streak card
  // gained its active-day list (streak.active); without that field the hash is the old b7aade11... Re-pinned again
  // when the year and share cards gained commits and activeDays (for git-only years); without them it is c7b545e8...
  // Re-pinned for 0.2.0: compared field by field with 0.1.1, only wording, novels, model grouping, the dropped agent share and
  // the archetype figure moved.
  const r = crunch(fixture, { out: join(home, 'all.json') });
  expect(r.scope).toBe('all');
  const { generatedAt: _g, scope: _s, ...rest } = r;
  expect(createHash('sha256').update(JSON.stringify(rest)).digest('hex'))
    .toBe('277db7161a038f86166a29f693c78217e21c3e0f5dbfeb7f3d2fa3450ccd4c8e');
  // an explicit all on a walled file is the same thing
  const w = crunch(write('w.json', walled()), { out: join(home, 'all2.json'), scope: 'all' });
  const { generatedAt: _g2, scope: _s2, ...rest2 } = w;
  expect(JSON.stringify(rest2)).toBe(JSON.stringify(rest));
});

it('--scope personal leaves no work project, no WORK_NAME and no work-only hours', () => {
  const full = walled();
  const all = crunch(write('a.json', full), { out: join(home, 'a-out.json') });
  const r = crunch(write('b.json', full), { out: join(home, 'p.json'), scope: 'personal' });
  const text = JSON.stringify(r);
  expect(r.scope).toBe('personal');
  expect(text).not.toContain('a work project');
  expect(text).not.toContain('acme-internal');
  expect(text).not.toContain('"work"');
  // identical to crunching a file that never had work events: nothing bleeds in
  const clean = crunch(write('c.json', onlyPersonal(full)), { out: join(home, 'c-out.json') });
  expect(r.cards.map((c: any) => [c.id, c.data])).toEqual(clean.cards.map((c: any) => [c.id, c.data]));
  const hours = (x: any) => x.cards.find((c: any) => c.id === 'year').data.hours;
  expect(hours(r)).toBeLessThan(hours(all));
  expect(r.names.length).toBeGreaterThan(0);
});

it('--scope work shows only work, still scrubbed, with no personal name anywhere', () => {
  const full = walled();
  const r = crunch(write('b.json', full), { out: join(home, 'w.json'), scope: 'work' });
  const text = JSON.stringify(r);
  expect(r.scope).toBe('work');
  for (const n of ['lighthouse', 'paper-boat', 'tiny-forge', 'night-owl-cli', 'glasswing', 'acme-internal']) expect(text).not.toContain(n);
  const projects = r.cards.find((c: any) => c.id === 'projects').data.top;
  expect(projects).toHaveLength(1);
  expect(projects[0].project).toMatchObject({ name: 'a work project', tag: 'work' });
  expect(r.names).toEqual([]);
  const clean = crunch(write('c.json', onlyWork(full)), { out: join(home, 'c-out.json') });
  expect(r.cards.map((c: any) => [c.id, c.data])).toEqual(clean.cards.map((c: any) => [c.id, c.data]));
});

it('coverage in a split report comes from the kept events only', () => {
  const f = walled();
  f.events = f.events.filter((e) => !(e.kind === 'turn' && e.agent === 'codex' && !isWork(e)));   // codex only ever worked on work
  const work = crunch(write('a.json', f), { out: join(home, 'w.json'), scope: 'work' });
  const personal = crunch(write('b.json', f), { out: join(home, 'p.json'), scope: 'personal' });
  expect(work.sources.map((s: any) => s.name)).toContain('codex');
  expect(personal.sources.map((s: any) => s.name)).not.toContain('codex');
  expect(JSON.stringify(personal.cards)).not.toContain('Codex');
});

it('vault days carry no tenant and stay out of both split reports', () => {
  const f = walled();
  f.events.push({ kind: 'usage-day', agent: 'claude', day: '2026-01-01', tokensIn: 999_999, tokensOut: 1, byModel: { m: 1 }, vault: 'v' });
  const p = write('v.json', f);
  expect(crunch(p, { out: join(home, 'a.json') }).cards.find((c: any) => c.id === 'tokens').data.backfill.tokens).toBe(1_000_000);
  for (const scope of ['personal', 'work'] as const)
    expect(crunch(p, { out: join(home, `${scope}.json`), scope }).cards.find((c: any) => c.id === 'tokens')?.data.backfill ?? null).toBeNull();
});

it('a split with no wall exits 2 with the message and writes nothing', async () => {
  const p = write('nowall.json', fx());
  const out = join(home, 'wrapped-2026-work.json');
  for (const scope of ['personal', 'work']) {
    const lines_: string[] = [];
    expect(await main(['crunch', p, '--scope', scope, '--out', out, '--tz', 'UTC'], (s) => lines_.push(s))).toBe(2);
    expect(lines_).toEqual([WALL_MESSAGE]);
    expect(existsSync(out)).toBe(false);
  }
  expect(WALL_MESSAGE).toBe('A split report needs a tenant wall: tag every agent home as work or personal in config `homes`. Run `code-wrap sources` to see which are untagged.');
  expect(() => crunchFile(p, { scope: 'work', out })).toThrow(/tenant wall/);
});

it('merged inputs with one wall-less file exit 2; all walled merge and split', async () => {
  const dir = join(home, 'evs');
  mkdirSync(dir);
  const a = walled(); a.host = 'a';
  const b = { ...walled(), host: 'b', events: [] as EventsFile['events'] };
  writeFileSync(join(dir, 'events-a-2026.json'), JSON.stringify(a));
  const bp = join(dir, 'events-b-2026.json');
  writeFileSync(bp, JSON.stringify({ ...b, wall: undefined }));
  const out = join(home, 'm.json');
  const msgs: string[] = [];
  expect(await main(['crunch', dir, '--scope', 'personal', '--out', out, '--tz', 'UTC'], (s) => msgs.push(s))).toBe(2);
  expect(existsSync(out)).toBe(false);
  writeFileSync(bp, JSON.stringify(b));
  expect(await main(['crunch', dir, '--scope', 'personal', '--out', out, '--tz', 'UTC'], (s) => msgs.push(s))).toBe(0);
  expect(read(out).scope).toBe('personal');
});

it('output file names: all keeps wrapped-<year>.json, splits add the scope; --out wins', async () => {
  expect(reportName(2026, 'all')).toBe('wrapped-2026.json');
  expect(reportName(2026, 'personal')).toBe('wrapped-2026-personal.json');
  expect(reportName(2026, 'work')).toBe('wrapped-2026-work.json');
  const p = write('w.json', walled());
  const cwd = process.cwd();
  const dir = mkdtempSync(join(tmpdir(), 'cw-cwd-'));
  process.chdir(dir);
  try {
    await main(['crunch', p, '--scope', 'work', '--tz', 'UTC'], () => {});
    await main(['crunch', p, '--scope', 'personal', '--tz', 'UTC'], () => {});
    await main(['crunch', p, '--tz', 'UTC'], () => {});
    expect(readdirSync(dir).sort()).toEqual(['wrapped-2026-personal.json', 'wrapped-2026-work.json', 'wrapped-2026.json']);
  } finally { process.chdir(cwd); }
  const lines_: string[] = [];
  expect(await main(['crunch', p, '--scope', 'bogus', '--out', join(home, 'x.json')], (s) => lines_.push(s))).toBe(2);
  expect(lines_).toEqual(['--scope must be all, personal or work.']);
});

it('an older report without scope is read as all by the page contract (crunch always writes it)', () => {
  expect(crunch(fixture, { out: join(home, 'x.json') }).scope).toBe('all');
});

// ---- work names ----

const REAL = 'zephyr-billing';
const cfg = (over: Partial<Config> = {}): Config =>
  ({ roots: [join(home, 'code')], configDirs: [], emails: ['me@example.com'], tags: { folders: {}, repos: { [REAL]: 'work' } }, ...over });
const empty = { claude: [], codex: [], antigravity: null, gemini: null };
const mkWorkRepo = () => makeRepo(join(home, 'code', REAL), [{ at: '2026-03-01T10:00:00Z', email: 'me@example.com', files: { 'a.txt': lines(2) } }]);

it('work names: no opt-in means no work-names.json; the opt-in writes it; the events file never holds the name', async () => {
  mkWorkRepo();
  const path = join(home, 'work-names.json');
  const off = await collect({ year: 2026, tz: 'UTC', homes: empty, extraReaders: [], cfg: cfg(), workNamesPath: path });
  expect(existsSync(path)).toBe(false);
  const on = await collect({ year: 2026, tz: 'UTC', homes: empty, extraReaders: [], cfg: cfg(), workNamesPath: path, keepWorkNames: true });
  const map = read(path);
  expect(Object.values(map)).toEqual([REAL]);
  expect(JSON.stringify(on)).not.toContain(REAL);
  expect(JSON.stringify(off)).not.toContain(REAL);
  // the config key does the same as the flag
  writeFileSync(path, '{}');
  await collect({ year: 2026, tz: 'UTC', homes: empty, extraReaders: [], cfg: cfg({ keepWorkNames: true }), workNamesPath: path });
  expect(Object.values(read(path))).toEqual([REAL]);
  // turning it off cleans up the ids the run sees
  await collect({ year: 2026, tz: 'UTC', homes: empty, extraReaders: [], cfg: cfg(), workNamesPath: path });
  expect(read(path)).toEqual({});
});

it('work names: an excluded id is always removed, even with the opt-in', async () => {
  makeRepo(join(home, 'code', 'quiet-repo'), [{ at: '2026-03-01T10:00:00Z', email: 'me@example.com', files: { 'a.txt': lines(2) } }]);
  const path = join(home, 'work-names.json');
  const first = await collect({ year: 2026, tz: 'UTC', homes: empty, extraReaders: [], workNamesPath: path, keepWorkNames: true,
    cfg: cfg({ tags: { folders: {}, repos: { 'quiet-repo': 'work' } } }) });
  const id = (first.events[0] as any).project.id as string;
  expect(read(path)[id]).toBe('quiet-repo');
  await collect({ year: 2026, tz: 'UTC', homes: empty, extraReaders: [], workNamesPath: path, keepWorkNames: true,
    cfg: cfg({ tags: { folders: {}, repos: { 'quiet-repo': 'excluded' } } }) });
  expect(read(path)[id]).toBeUndefined();
});

// An events file as collect writes it: one work project (scrubbed) and one personal one, wall proper.
const pair = (): EventsFile => {
  const w = { id: 'wk1', name: 'a work project', tag: 'work' as const };
  const p = { id: 'pe1', name: 'Project Amber Falcon', tag: 'personal' as const };
  const turn = (project: typeof w | typeof p, s: string, hh: string) => ({ kind: 'turn' as const, agent: 'claude' as const, session: s,
    at: `2026-04-01T${hh}:00.000Z`, project, prompt: true, tokensIn: 5, tokensOut: 5, key: s + hh });
  return { version: 1, host: 'h', year: 2026, generatedAt: '', sources: [], excluded: [], wall: true,
    events: [turn(w, 'a', '09:00'), turn(w, 'a', '09:20'), turn(p, 'b', '14:00'), turn(p, 'b', '14:20')] };
};

it('work names unmask only in a --scope work report; all and personal never show them', () => {
  const ev = write('pair.json', pair());
  const names = write('wn.json', { wk1: REAL });
  const work = crunchFile(ev, { tz: 'UTC', namesPaths: null, workNamesPaths: [names], scope: 'work', out: join(home, 'w.json') });
  const wr = read(work);
  expect(wr.names).toEqual([REAL]);
  expect(wr.standIns).toEqual([]);
  const row = wr.cards.find((c: any) => c.id === 'projects').data.top[0].project;
  expect(row).toMatchObject({ id: 'wk1', name: REAL, tag: 'work' });   // still tagged work: the page draws the work glyph
  expect(wr.projectIcons).toEqual({});
  // guard: the real work name is nowhere in the other two
  for (const scope of ['all', 'personal'] as const) {
    const out = crunchFile(ev, { tz: 'UTC', namesPaths: null, workNamesPaths: [names], scope, out: join(home, `${scope}.json`) });
    expect(readFileSync(out, 'utf8')).not.toContain(REAL);
  }
  // a work row with no entry in the map shows WORK_NAME even in a work report
  const none = crunchFile(ev, { tz: 'UTC', namesPaths: null, workNamesPaths: [write('empty.json', {})], scope: 'work', out: join(home, 'n.json') });
  expect(read(none).names).toEqual([]);
  expect(readFileSync(none, 'utf8')).not.toContain(REAL);
  expect(readFileSync(none, 'utf8')).toContain('a work project');
});

it('work names come from this machine by default, and --work-names carries a file by hand', async () => {
  const ev = write('pair.json', pair());
  mkdirSync(join(home, '.code-wrap'), { recursive: true });
  const out = join(home, 'w.json');
  await main(['crunch', ev, '--scope', 'work', '--out', out, '--tz', 'UTC'], () => {});
  expect(readFileSync(out, 'utf8')).not.toContain(REAL);
  writeFileSync(join(home, '.code-wrap', 'work-names.json'), JSON.stringify({ wk1: REAL }));
  await main(['crunch', ev, '--scope', 'work', '--out', out, '--tz', 'UTC'], () => {});
  expect(read(out).names).toEqual([REAL]);
  writeFileSync(join(home, '.code-wrap', 'work-names.json'), '{}');
  const carried = write('carried.json', { wk1: 'carried-name' });
  await main(['crunch', ev, '--scope', 'work', '--work-names', carried, '--out', out, '--tz', 'UTC'], () => {});
  expect(read(out).names).toEqual(['carried-name']);
  // a map on this machine never unmasks an all-scope report
  writeFileSync(join(home, '.code-wrap', 'work-names.json'), JSON.stringify({ wk1: REAL }));
  await main(['crunch', ev, '--out', out, '--tz', 'UTC'], () => {});
  expect(readFileSync(out, 'utf8')).not.toContain(REAL);
});

it('end to end: collect with the opt-in, then crunch --scope work unmasks and --scope personal does not', async () => {
  const repo = mkWorkRepo();
  const cx = join(home, 'codex-w');
  mkdirSync(join(cx, 'sessions'), { recursive: true });
  const l = (o: object) => JSON.stringify(o);
  writeFileSync(join(cx, 'sessions', 'rollout-abc.jsonl'), [
    l({ type: 'session_meta', payload: { id: 'abc', cwd: repo } }),
    l({ type: 'event_msg', timestamp: '2026-03-02T10:00:00.000Z', payload: { type: 'user_message' } }),
    l({ type: 'event_msg', timestamp: '2026-03-02T10:20:00.000Z', payload: { type: 'user_message' } }),
  ].join('\n') + '\n');
  const f = await collect({ year: 2026, tz: 'UTC', homes: { claude: [], codex: [cx], antigravity: null, gemini: null }, extraReaders: [],
    cfg: cfg({ homes: { [cx]: 'work', [join(home, 'nowhere')]: 'personal' } }), workNamesPath: join(home, '.code-wrap', 'work-names.json'), keepWorkNames: true });
  expect(f.wall).toBe(true);
  const ev = write('real.json', f);
  const w = crunchFile(ev, { tz: 'UTC', namesPaths: null, scope: 'work', out: join(home, 'w.json') });
  expect(read(w).names).toEqual([REAL]);
  expect(readFileSync(crunchFile(ev, { tz: 'UTC', namesPaths: null, scope: 'personal', out: join(home, 'p.json') }), 'utf8')).not.toContain(REAL);
});

it('a single-file crunch drops events whose id the file lists as excluded', () => {
  const f = walled();
  const victim = (f.events.find((e) => 'project' in e && e.project.tag === 'personal') as any).project.id as string;
  const all = crunch(write('a.json', f), { out: join(home, 'a-out.json') });
  const cut = crunch(write('b.json', { ...f, excluded: [victim] }), { out: join(home, 'b-out.json') });
  const without = crunch(write('c.json', { ...f, events: f.events.filter((e) => !('project' in e) || e.project.id !== victim) }), { out: join(home, 'c-out.json') });
  expect(cut.cards.map((c: any) => c.data)).toEqual(without.cards.map((c: any) => c.data));
  expect(JSON.stringify(cut.cards)).not.toEqual(JSON.stringify(all.cards));
});
