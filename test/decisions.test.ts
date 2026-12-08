import { it, expect, vi, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { collect } from '../src/collect.js';
import { readNameMap } from '../src/names.js';
import { readDecisions } from '../src/readers/decisions.js';
import { crunchFile, main } from '../src/cli.js';
import { pseudonym } from '../src/pseudonym.js';
import { computeMetrics } from '../src/crunch/metrics.js';
import type { Config } from '../src/config.js';
import type { Event, SourceStatus } from '../src/types.js';

const cfg = (over: Partial<Config> = {}): Config => ({ roots: [], configDirs: [], emails: [], tags: { folders: {}, repos: {} }, ...over });
const mk = () => mkdtempSync(join(tmpdir(), 'cw-'));
const write = (rows: unknown, d = mk()) => { const f = join(d, 'd.json'); writeFileSync(f, JSON.stringify(rows)); return f; };
const run = async (f: string | undefined, c = cfg()) => {
  const st: SourceStatus[] = [];
  const ev: Event[] = [];
  for await (const e of readDecisions(f, 2026, 'UTC', c, st)) ev.push(e);
  return { st, ev };
};

it('reads the year\'s decisions from an export file, skipping bad rows', async () => {
  const f = write([{ createdAt: '2026-04-01T10:00:00Z', decision: 'Picked X over Y' },
    { createdAt: '2025-04-01T10:00:00Z', decision: 'old' }, { decision: 'no date' }, 'junk']);
  const { st, ev } = await run(f);
  expect(ev).toHaveLength(1);
  expect(st[0]).toMatchObject({ name: 'decisions', status: 'read', events: 1, badLines: 2 });
});

it('no file means not-found and nothing read', async () => {
  const { st, ev } = await run(undefined);
  expect(ev).toEqual([]);
  expect(st[0]).toMatchObject({ name: 'decisions', status: 'not-found', events: 0 });
});

it('a missing or malformed file fails without throwing', async () => {
  const d = mk();
  writeFileSync(join(d, 'bad.json'), '{not json');
  expect((await run(join(d, 'bad.json'))).st[0].status).toBe('failed');
  expect((await run(write({ a: 1 }))).st[0]).toMatchObject({ status: 'failed', error: 'NotAnArray' });
  expect((await run(join(d, 'nope.json'))).st[0].status).toBe('failed');
});

it('events carry no decision text and no raw project name', async () => {
  const f = write([{ createdAt: '2026-04-01T10:00:00Z', decision: 'SECRET-TITLE', projectName: 'secret-proj' }]);
  const { ev } = await run(f);
  expect(ev).toHaveLength(1);
  expect('title' in ev[0]).toBe(false);
  const json = JSON.stringify(ev);
  expect(json).not.toContain('SECRET-TITLE');
  expect(json).not.toContain('secret-proj');
  const p = (ev[0] as Extract<Event, { kind: 'decision' }>).project;
  expect(p.id).toMatch(/^[0-9a-f]{12}$/);
  expect(p.name).toBe(pseudonym(p.id));
  expect(p.tag).toBe('personal');
});

it('a work-tagged project is named as a work project; an excluded one yields nothing', async () => {
  const f = write([{ createdAt: '2026-04-01T10:00:00Z', decision: 'WORKTITLE', projectName: 'client-app' },
    { createdAt: '2026-04-02T10:00:00Z', decision: 'HIDDEN', projectName: 'private-app' }]);
  const { ev, st } = await run(f, cfg({ tags: { folders: {}, repos: { 'client-app': 'work', 'private-app': 'excluded' } } }));
  expect(ev).toHaveLength(1);
  expect((ev[0] as Extract<Event, { kind: 'decision' }>).project).toMatchObject({ name: 'a work project', tag: 'work' });
  expect(JSON.stringify(ev)).not.toMatch(/WORKTITLE|client-app|HIDDEN|private-app/);
  expect(st[0].events).toBe(1);
});

it('defaultTag work makes untagged decisions work', async () => {
  const { ev } = await run(write([{ createdAt: '2026-04-01T10:00:00Z', decision: 'x' }]), cfg({ defaultTag: 'work' }));
  expect((ev[0] as Extract<Event, { kind: 'decision' }>).project.tag).toBe('work');
});

it('metrics count decision events with no picks', () => {
  const ev = [{ kind: 'decision', at: '2026-04-01T10:00:00.000Z', project: { id: 'a', name: 'n', tag: 'personal' } }] as Event[];
  const m = computeMetrics({ version: 1, host: 'h', year: 2026, generatedAt: '', sources: [], events: ev, excluded: [] }, 'UTC');
  expect(m.decisions).toEqual({ count: 1, picks: [] });
});

const evFile = (d: string) => {
  const f = join(d, 'events.json');
  const project = { id: 'p', name: 'demo', tag: 'personal' };
  writeFileSync(f, JSON.stringify({ version: 1, host: 'x', year: 2026, generatedAt: '', sources: [], excluded: [], events: [
    { kind: 'commit', sha: 'a', at: '2026-02-01T10:00:00.000Z', project, added: 3, deleted: 0, excludedAsImport: false, files: 1 },
    { kind: 'decision', at: '2026-04-01T10:00:00.000Z', project },
  ] }));
  return f;
};

it('crunch fills decisionTitles from the export: newest first, ten at most, no work rows', () => {
  const d = mk();
  const rows = Array.from({ length: 12 }, (_, i) => ({ createdAt: `2026-03-${String(i + 1).padStart(2, '0')}T10:00:00Z`, decision: `d${i + 1}` }));
  rows.push({ createdAt: '2026-03-30T10:00:00Z', decision: 'worky', projectName: 'client-app' } as never);
  rows.push({ createdAt: '2025-03-30T10:00:00Z', decision: 'lastyear' } as never);
  rows.push({ createdAt: '2026-03-05T10:00:00Z', decision: 'x'.repeat(200) } as never);
  const c = cfg({ tags: { folders: {}, repos: { 'client-app': 'work' } } });
  const r = JSON.parse(readFileSync(crunchFile(evFile(d), { out: join(d, 'o.json'), tz: 'UTC', namesPaths: null, decisionsPath: write(rows, d), cfg: c }), 'utf8'));
  expect(r.decisionTitles).toHaveLength(10);
  expect(r.decisionTitles.slice(0, 3)).toEqual(['d12', 'd11', 'd10']);
  expect(r.decisionTitles).not.toContain('worky');
  expect(r.decisionTitles).not.toContain('lastyear');
  expect(r.decisionTitles.every((t: string) => t.length <= 140)).toBe(true);
});

it('crunch without decisionsPath leaves decisionTitles empty', () => {
  const d = mk();
  const r = JSON.parse(readFileSync(crunchFile(evFile(d), { out: join(d, 'o.json'), tz: 'UTC', namesPaths: null }), 'utf8'));
  expect(r.decisionTitles).toEqual([]);
});

afterEach(() => { vi.unstubAllEnvs(); });

it('a repo-name key matches the decision project name case-insensitively', async () => {
  const f = write([{ createdAt: '2026-04-01T10:00:00Z', decision: 'WORKTITLE', projectName: 'Client-App' }]);
  const c = cfg({ tags: { folders: {}, repos: { 'client-app': 'work' } } });
  const { ev } = await run(f, c);
  expect((ev[0] as Extract<Event, { kind: 'decision' }>).project).toMatchObject({ name: 'a work project', tag: 'work' });
  const d = mk();
  const r = JSON.parse(readFileSync(crunchFile(evFile(d), { out: join(d, 'o.json'), tz: 'UTC', namesPaths: null, decisionsPath: f, cfg: c }), 'utf8'));
  expect(r.decisionTitles).not.toContain('WORKTITLE');
});

it('crunch --work-surface leaves untagged decision titles out; without it they are included', async () => {
  const d = mk();
  const home = join(d, 'home');
  vi.stubEnv('HOME', home); vi.stubEnv('USERPROFILE', home); vi.stubEnv('LOCALAPPDATA', join(d, 'local'));
  const dec = write([{ createdAt: '2026-04-01T10:00:00Z', decision: 'UNTAGGED-TITLE' }], d);
  const ev = evFile(d);
  const crunch = async (extra: string[], out: string) => {
    expect(await main(['crunch', ev, '--decisions', dec, '--tz', 'UTC', '--out', out, ...extra], () => {})).toBe(0);
    return JSON.parse(readFileSync(out, 'utf8')).decisionTitles as string[];
  };
  expect(await crunch([], join(d, 'a.json'))).toContain('UNTAGGED-TITLE');
  expect(await crunch(['--work-surface'], join(d, 'b.json'))).not.toContain('UNTAGGED-TITLE');
});

it('collect with the decisions reader leaks no raw project name into the file or names.json', async () => {
  const d = mk();
  const dec = write([{ createdAt: '2026-04-01T10:00:00Z', decision: 'x', projectName: 'raw-secret-name' }], d);
  const namesPath = join(d, 'home', 'names.json');
  const f = await collect({ year: 2026, tz: 'UTC', cfg: cfg(), namesPath, homes: { claude: [], codex: [], antigravity: null, gemini: null },
    extraReaders: [({ year, tz, statuses }) => readDecisions(dec, year, tz, cfg(), statuses)] });
  expect(f.events).toHaveLength(1);
  expect(JSON.stringify(f)).not.toContain('raw-secret-name');
  expect(JSON.stringify(readNameMap(namesPath))).not.toContain('raw-secret-name');
  expect(readFileSync(namesPath, 'utf8')).not.toContain('raw-secret-name');
});
