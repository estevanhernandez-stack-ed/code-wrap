import { it, expect, describe, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { readSanduhr, type VaultHome } from '../src/readers/sanduhr.js';
import { collect } from '../src/collect.js';
import { computeMetrics } from '../src/crunch/metrics.js';
import type { Event, SourceStatus } from '../src/types.js';

const root = (v: string, name: string, meta: unknown | undefined, rollups: Record<string, unknown> = {}) => {
  mkdirSync(join(v, name));
  if (meta !== undefined) writeFileSync(join(v, name, 'meta.json'), JSON.stringify(meta));
  for (const [f, body] of Object.entries(rollups)) writeFileSync(join(v, name, f), JSON.stringify(body));
};
const drain = async (v: string | undefined) => {
  const st: SourceStatus[] = [];
  const ev: Event[] = [];
  for await (const e of readSanduhr(v, 2026, st)) ev.push(e);
  return { st, ev };
};

it('reads rollup days and backfills only before transcript coverage', async () => {
  const v = mkdtempSync(join(tmpdir(), 'cw-vault-'));
  root(v, 'aaaa', { agent: 'codex' }, { 'rollups-2026-09.json': { schema_version: 1, days: {
    '2026-09-10': { total: 900, input: 800, output: 100, by_model: { 'model-codex': 900 }, by_project: {}, sessions: 2 },
    '2026-09-20': { total: 50, input: 0, output: 0, by_model: {}, by_project: {}, sessions: 1 },
    } }, 'rollups-2026-10.json': { schema_version: 1, days: {
    '2026-10-02': { total: 999, input: 900, output: 99, by_model: {}, by_project: {}, sessions: 1 } } } });
  const { st, ev } = await drain(v);
  expect(ev).toHaveLength(3);
  const legacy = ev.find((e) => e.kind === 'usage-day' && e.day === '2026-09-20');
  expect(legacy).toMatchObject({ tokensIn: 50, tokensOut: 0 });
  const p = { id: 'p', name: 'x', tag: 'personal' as const };
  ev.push({ kind: 'turn', agent: 'codex', session: 's', at: '2026-10-01T10:00:00.000Z', project: p, prompt: false, tokensIn: 10, tokensOut: 0, key: 'k' });
  const m = computeMetrics({ version: 1, host: 'x', year: 2026, generatedAt: '', events: ev, excluded: [],
    sources: [...st, { name: 'codex', status: 'read', events: 1, badLines: 0, earliest: '2026-10-01T10:00:00.000Z' }] }, 'UTC');
  expect(m.usageBackfill).toEqual({ tokens: 950, since: '2026-09-10', biggestDay: { day: '2026-09-10', tokens: 900 } });
  expect(m.tokens).toBe(960);
  expect(m.tokensByMonth['2026-09']).toBe(950);
  expect(m.modelTokens['model-codex']).toBe(900);
  expect(m.coverage.some((c) => (c.agent as string) === 'sanduhr')).toBe(false);
});

it('maps a meta.json without agent to claude, and emits an opaque vault id', async () => {
  const v = mkdtempSync(join(tmpdir(), 'cw-vault-'));
  const day = { total: 5, input: 3, output: 2, by_model: {}, by_project: {}, sessions: 1 };
  root(v, 'secret-folder-name', { path: 'C:/some/private/path' }, { 'rollups-2026-03.json': { schema_version: 1, days: { '2026-03-01': day } } });
  root(v, 'other', { agent: 'codex' }, { 'rollups-2026-03.json': { schema_version: 1, days: { '2026-03-01': day } } });
  const { ev } = await drain(v);
  expect(ev.map((e) => e.kind === 'usage-day' && e.agent).sort()).toEqual(['claude', 'codex']);
  const ids = ev.map((e) => e.kind === 'usage-day' ? e.vault : '');
  expect(ids[0]).toMatch(/^[0-9a-f]{12}$/);
  expect(ids[0]).not.toBe(ids[1]);
  expect(JSON.stringify(ev)).not.toContain('private');
  expect(JSON.stringify(ev)).not.toContain('secret-folder-name');
});

it('skips a root without meta.json (badLines 1) and an unknown agent', async () => {
  const v = mkdtempSync(join(tmpdir(), 'cw-vault-'));
  const shard = { 'rollups-2026-03.json': { schema_version: 1, days: { '2026-03-01': { total: 5, input: 3, output: 2 } } } };
  root(v, 'nometa', undefined, shard);
  root(v, 'weird', { agent: 'mystery' }, shard);
  const { st, ev } = await drain(v);
  expect(ev).toHaveLength(0);
  expect(st[0]).toMatchObject({ name: 'sanduhr', badLines: 1 });
});

it('marks the source failed on schema_version 2', async () => {
  const v = mkdtempSync(join(tmpdir(), 'cw-vault-'));
  root(v, 'a', { agent: 'codex' }, { 'rollups-2026-03.json': { schema_version: 2, days: { '2026-03-01': { total: 5, input: 3, output: 2 } } } });
  const { st, ev } = await drain(v);
  expect(ev).toHaveLength(0);
  expect(st[0]).toMatchObject({ status: 'failed', error: 'SchemaVersion' });
});

it('reports not-found without a vault', async () => {
  const { st } = await drain(undefined);
  expect(st[0]).toMatchObject({ name: 'sanduhr', status: 'not-found' });
});

const day = (o: Record<string, unknown>) => ({ total: 5, input: 3, output: 2, by_model: {}, by_project: {}, sessions: 1, ...o });
const one = async (days: Record<string, unknown>, file = 'rollups-2026-03.json') => {
  const v = mkdtempSync(join(tmpdir(), 'cw-vault-'));
  root(v, 'a', { agent: 'codex' }, { [file]: { schema_version: 1, days } });
  return drain(v);
};

it('skips and counts days with non-numeric, negative or non-finite values', async () => {
  const { st, ev } = await one({
    '2026-03-01': day({ total: '5' }), '2026-03-02': day({ input: -1 }), '2026-03-03': day({ output: null }),
    '2026-03-04': day({ by_model: [1] }), '2026-03-05': day({ by_model: { m: '9' } }), '2026-03-06': day({ by_model: { m: -2 } }),
    '2026-03-07': day({ by_model: null }), '2026-03-08': day({}), '2026-03-09': { total: 4, input: 4 } });
  expect(ev.map((e) => e.kind === 'usage-day' && e.day)).toEqual(['2026-03-08', '2026-03-09']);
  expect(st[0].badLines).toBe(7);
});

it('requires a real calendar date matching the shard file year and month', async () => {
  const { st, ev } = await one({ '2026-13-45': day({}), '2026-02-30': day({}), '2026-04-01': day({}), '2025-03-01': day({}), 'nope': day({}), '2026-03-31': day({}) });
  expect(ev.map((e) => e.kind === 'usage-day' && e.day)).toEqual(['2026-03-31']);
  expect(st[0].badLines).toBe(5);
});

it('maps agent null to claude', async () => {
  const v = mkdtempSync(join(tmpdir(), 'cw-vault-'));
  root(v, 'a', { agent: null }, { 'rollups-2026-03.json': { schema_version: 1, days: { '2026-03-01': day({}) } } });
  const { ev } = await drain(v);
  expect(ev[0]).toMatchObject({ agent: 'claude' });
});

it('marks the source failed with ReadError when the vault path is not a directory', async () => {
  const d = mkdtempSync(join(tmpdir(), 'cw-vault-'));
  const file = join(d, 'not-a-dir');
  writeFileSync(file, 'x');
  const { st, ev } = await drain(file);
  expect(ev).toHaveLength(0);
  expect(st[0]).toMatchObject({ status: 'failed', error: 'ReadError' });
});

const metricsFor = (ev: Event[], st: SourceStatus[], extra: SourceStatus[]) =>
  computeMetrics({ version: 1, host: 'x', year: 2026, generatedAt: '', events: ev, excluded: [], sources: [...st, ...extra] }, 'UTC');

it('breaks biggestDay ties to the earliest day', async () => {
  const { st, ev } = await one({ '2026-03-09': day({ total: 7, input: 7, output: 0 }), '2026-03-02': day({ total: 7, input: 7, output: 0 }) });
  const m = metricsFor(ev, st, []);
  expect(m.usageBackfill).toEqual({ tokens: 14, since: '2026-03-02', biggestDay: { day: '2026-03-02', tokens: 7 } });
});

it('backfills per agent: only codex has transcript coverage, so all claude vault days count', async () => {
  const v = mkdtempSync(join(tmpdir(), 'cw-vault-'));
  const shard = (days: Record<string, unknown>) => ({ 'rollups-2026-09.json': { schema_version: 1, days } });
  root(v, 'c1', { agent: 'codex' }, shard({ '2026-09-05': day({ total: 10, input: 10, output: 0 }), '2026-09-25': day({ total: 20, input: 20, output: 0 }) }));
  root(v, 'k1', {}, shard({ '2026-09-05': day({ total: 100, input: 100, output: 0 }), '2026-09-25': day({ total: 200, input: 200, output: 0 }) }));
  const { st, ev } = await drain(v);
  const m = metricsFor(ev, st, [{ name: 'codex', status: 'read', events: 1, badLines: 0, earliest: '2026-09-20T10:00:00.000Z' }]);
  expect(m.usageBackfill).toEqual({ tokens: 310, since: '2026-09-05', biggestDay: { day: '2026-09-25', tokens: 200 } });
  expect(m.tokens).toBe(310);
});

it('counts impossible days inside the shard month without throwing, and keeps the good ones', async () => {
  const { st, ev } = await one({ '2026-03-45': day({}), '2026-03-00': day({}), '2026-03-10': day({}) });
  expect(ev.map((e) => e.kind === 'usage-day' && e.day)).toEqual(['2026-03-10']);
  expect(st[0]).toMatchObject({ status: 'read', badLines: 2 });
});

it('ignores a rollups file whose month is outside 01-12', async () => {
  const { st, ev } = await one({ '2026-13-01': day({}) }, 'rollups-2026-13.json');
  expect(ev).toHaveLength(0);
  expect(st[0]).toMatchObject({ status: 'read', badLines: 0 });
});

it('counts an array day entry as bad', async () => {
  const { st, ev } = await one({ '2026-03-01': [1, 2], '2026-03-02': day({}) });
  expect(ev.map((e) => e.kind === 'usage-day' && e.day)).toEqual(['2026-03-02']);
  expect(st[0].badLines).toBe(1);
});

// I-2: one vault root per agent home. An excluded home's root must not count, and with any exclusion a root that
// cannot be attributed is skipped too (fail closed). Root names follow Sanduhr: on Windows a Claude root is the
// home's folder name under the user profile; on the Mac it is 16 hex of the SHA-256 of the lowercased path.
describe('vault roots attributed to agent homes', () => {
  let profile: string;
  beforeEach(() => {
    profile = mkdtempSync(join(tmpdir(), 'cw-vprof-'));
    vi.stubEnv('HOME', profile); vi.stubEnv('USERPROFILE', profile); vi.stubEnv('LOCALAPPDATA', join(profile, 'local'));
  });
  afterEach(() => { vi.unstubAllEnvs(); });

  const macId = (p: string) => createHash('sha256').update(resolve(p).toLowerCase()).digest('hex').slice(0, 16);
  const setup = () => {
    const v = mkdtempSync(join(tmpdir(), 'cw-vault-'));
    const excludedHome = join(profile, 'elsewhere', 'claude-hidden');     // Mac form root
    const personalHome = join(profile, '.claude-mine');                    // Windows form root
    const shard = (d: string, total: number) => ({ 'rollups-2026-03.json': { schema_version: 1, days: { [d]: day({ total, input: total, output: 0 }) } } });
    root(v, macId(excludedHome), {}, shard('2026-03-01', 100));
    root(v, '.claude-mine', {}, shard('2026-03-02', 20));
    root(v, 'feedfacefeedface', {}, shard('2026-03-03', 3));               // matches no home
    const homes: VaultHome[] = [
      { agent: 'claude', path: excludedHome, tag: 'excluded' },
      { agent: 'claude', path: personalHome, tag: 'personal' },
    ];
    return { v, homes };
  };
  const run = async (v: string, homes?: VaultHome[]) => {
    const st: SourceStatus[] = [];
    const ev: Event[] = [];
    for await (const e of readSanduhr(v, 2026, st, homes)) ev.push(e);
    return { st, ev, days: ev.map((e) => (e.kind === 'usage-day' ? e.day : '')).sort() };
  };

  it('with an exclusion, only the personal root counts; both skips are counted as numbers', async () => {
    const { v, homes } = setup();
    const { st, days } = await run(v, homes);
    expect(days).toEqual(['2026-03-02']);
    expect(st[0]).toMatchObject({ status: 'read', events: 1, rootsExcluded: 1, rootsUnattributed: 1 });
    expect(JSON.stringify(st)).not.toContain('claude');
  });

  it('without an exclusion, all three roots count, as before', async () => {
    const { v, homes } = setup();
    const { st, days } = await run(v, homes.map((h) => ({ ...h, tag: 'personal' as const })));
    expect(days).toEqual(['2026-03-01', '2026-03-02', '2026-03-03']);
    expect(st[0].rootsExcluded).toBeUndefined();
    expect(st[0].rootsUnattributed).toBeUndefined();
    expect((await run(v)).days).toEqual(['2026-03-01', '2026-03-02', '2026-03-03']);
  });

  it('the codex root folds every Codex home: one excluded Codex home skips it', async () => {
    const v = mkdtempSync(join(tmpdir(), 'cw-vault-'));
    root(v, 'codex', { agent: 'codex' }, { 'rollups-2026-03.json': { schema_version: 1, days: { '2026-03-04': day({}) } } });
    const codex = (tag: 'personal' | 'excluded'): VaultHome[] => [
      { agent: 'codex', path: join(profile, '.codex'), tag: 'personal' }, { agent: 'codex', path: join(profile, 'cx2'), tag }];
    expect((await run(v, codex('excluded'))).st[0]).toMatchObject({ events: 0, rootsExcluded: 1 });
    expect((await run(v, codex('personal'))).days).toEqual(['2026-03-04']);
    // an exclusion elsewhere and no Codex home known: the codex root is unattributable
    expect((await run(v, [{ agent: 'claude', path: join(profile, '.claude'), tag: 'excluded' }])).st[0])
      .toMatchObject({ events: 0, rootsUnattributed: 1 });
  });

  it('collect walls the vault by config homes', async () => {
    const vault = process.platform === 'win32' ? join(profile, 'local', 'Sanduhr', 'vault') : join(profile, 'Library', 'Application Support', 'Sanduhr', 'vault');
    mkdirSync(vault, { recursive: true });
    const work = join(profile, '.claude-work');
    root(vault, macId(work), {}, { 'rollups-2026-03.json': { schema_version: 1, days: { '2026-03-05': day({}) } } });
    root(vault, '.claude-play', {}, { 'rollups-2026-03.json': { schema_version: 1, days: { '2026-03-06': day({}) } } });
    const base = { roots: [], configDirs: [], emails: ['me@example.com'], tags: { folders: {}, repos: {} } };
    const go = (homesCfg: Record<string, 'personal' | 'excluded'>) => collect({ year: 2026, tz: 'UTC', cfg: { ...base, homes: homesCfg },
      homes: { claude: [], codex: [], antigravity: null, gemini: null } });
    const cut = await go({ [work]: 'excluded', [join(profile, '.claude-play')]: 'personal' });
    expect(cut.events.filter((e) => e.kind === 'usage-day').map((e) => (e as any).day)).toEqual(['2026-03-06']);
    const all = await go({ [work]: 'personal' });
    expect(all.events.filter((e) => e.kind === 'usage-day').map((e) => (e as any).day).sort()).toEqual(['2026-03-05', '2026-03-06']);
  });
});
