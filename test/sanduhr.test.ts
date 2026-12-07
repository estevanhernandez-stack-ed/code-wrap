import { it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readSanduhr } from '../src/readers/sanduhr.js';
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
