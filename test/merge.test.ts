import { it, expect } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mergeEvents, loadEventsFiles } from '../src/merge.js';
import type { EventsFile, Event, ProjectRef } from '../src/types.js';

const p: ProjectRef = { id: 'p1', name: 'demo', tag: 'personal' };
const file = (host: string, events: Event[], earliest: string, excluded: string[] = []): EventsFile => ({
  version: 1, host, year: 2026, generatedAt: '2026-12-06T00:00:00Z', events, excluded,
  sources: [{ name: 'git', status: 'read', events: events.length, badLines: 0, earliest }] });

const commit = (sha: string, project: ProjectRef = p): Event =>
  ({ kind: 'commit', sha, at: '2026-03-01T10:00:00.000Z', project, added: 5, deleted: 0, excludedAsImport: false, files: 1 });

it('dedupes commits by sha and turns by key; keeps both machines\' unique events', () => {
  const c = commit('abc');
  const tA: Event = { kind: 'turn', agent: 'claude', session: 's', at: '2026-03-01T10:00:00.000Z', project: p, prompt: true, key: 'k1' };
  const tB: Event = { ...tA, key: 'k2', at: '2026-03-02T10:00:00.000Z' };
  const m = mergeEvents([file('neb', [c, tA], '2026-03-01T10:00:00.000Z'), file('dunder', [c, tA, tB], '2026-02-01T00:00:00.000Z')]);
  expect(m.events).toHaveLength(3);
  expect(m.host).toBe('dunder+neb');
  expect(m.sources.find((s) => s.name === 'git')?.earliest).toBe('2026-02-01T00:00:00.000Z');
});

it('refuses to merge different years', () => {
  expect(() => mergeEvents([file('a', [], '2026-01-01T00:00:00Z'), { ...file('b', [], '2025-01-01T00:00:00Z'), year: 2025 }])).toThrow(/year/);
});

it('refuses an unsupported version and treats a missing excluded as empty', () => {
  const bad = { ...file('a', [], '2026-01-01T00:00:00Z'), version: 2 } as unknown as EventsFile;
  expect(() => mergeEvents([bad, file('b', [], '2026-01-01T00:00:00Z')])).toThrow('unsupported events file version 2');
  const old = file('a', [commit('x')], '2026-01-01T00:00:00Z') as Partial<EventsFile>;
  delete old.excluded;
  expect(mergeEvents([old as EventsFile, file('b', [], '2026-01-01T00:00:00Z')]).events).toHaveLength(1);
});

it('strongest tag wins across files and a work project loses its name everywhere', () => {
  const a = file('a', [commit('s1', { ...p, tag: 'personal' })], '2026-03-01T10:00:00.000Z');
  const b = file('b', [commit('s2', { ...p, tag: 'work' })], '2026-03-01T10:00:00.000Z');
  const m = mergeEvents([a, b]);
  expect(m.events).toHaveLength(2);
  for (const e of m.events) {
    if (e.kind !== 'commit') throw new Error('unexpected kind');
    expect(e.project.tag).toBe('work');
    expect(e.project.name).toBe('a work project');
  }
  expect(JSON.stringify(m)).not.toContain('demo');
});

it('work tag names are hashed at merge, idempotently; host labels re-merge without repeats', () => {
  const tagEv = (project: ProjectRef): Event => ({ kind: 'tag', name: 'acme-portal-2.1', at: '2026-03-01T10:00:00.000Z', project });
  const m = mergeEvents([file('a', [tagEv({ ...p, tag: 'personal' })], '2026-03-01T10:00:00.000Z'), file('b', [tagEv({ ...p, tag: 'work' })], '2026-03-01T10:00:00.000Z')]);
  expect(JSON.stringify(m)).not.toContain('acme-portal');
  expect(m.events).toHaveLength(1);
  expect(m.events[0]).toMatchObject({ kind: 'tag', name: expect.stringMatching(/^tag-[0-9a-f]{12}$/) });
  const again = mergeEvents([m, m]);
  expect(again.events).toEqual(m.events);
  expect(mergeEvents([m, file('c', [], '2026-03-01T10:00:00.000Z')]).host).toBe('a+b+c');
  expect(mergeEvents([m, file('a', [], '2026-03-01T10:00:00.000Z')]).host).toBe('a+b');
});

it('an id excluded in one file drops its events from the others and travels on', () => {
  const a = file('a', [], '2026-03-01T10:00:00.000Z', ['p1']);
  const b = file('b', [commit('s1'), commit('s2', { id: 'p2', name: 'other', tag: 'personal' })], '2026-03-01T10:00:00.000Z');
  const m = mergeEvents([a, b]);
  expect(m.events).toHaveLength(1);
  expect(m.events[0]).toMatchObject({ sha: 's2' });
  expect(m.excluded).toEqual(['p1']);
});

it('loadEventsFiles reads a directory, filters by year, skips other names, names the bad file by basename', () => {
  const d = mkdtempSync(join(tmpdir(), 'cw-merge-'));
  const w = (n: string, f: unknown) => writeFileSync(join(d, n), typeof f === 'string' ? f : JSON.stringify(f));
  w('events-a-2026.json', file('a', [], '2026-01-01T00:00:00Z'));
  w('events-b-2026.json', file('b', [], '2026-01-01T00:00:00Z'));
  w('events-c-2025.json', { ...file('c', [], '2025-01-01T00:00:00Z'), year: 2025 });
  w('notes.json', { hello: 1 });
  const got = loadEventsFiles([d], 2026);
  expect(got.map((f) => f.host)).toEqual(['a', 'b']);
  expect(loadEventsFiles([d]).map((f) => f.host)).toEqual(['a', 'b', 'c']);
  expect(loadEventsFiles([join(d, 'events-a-2026.json')])).toHaveLength(1);
  w('events-z-2026.json', '{not json');
  expect(() => loadEventsFiles([d], 2026)).toThrow('events-z-2026.json: not an events file');
});

it('keeps usage-day events from two vaults for the same agent and day, and collapses a repeat', () => {
  const u = (vault: string): Event => ({ kind: 'usage-day', agent: 'codex', day: '2026-03-01', tokensIn: 5, tokensOut: 1, byModel: {}, vault });
  const m = mergeEvents([file('neb', [u('aaaaaaaaaaaa')], '2026-03-01T00:00:00Z'), file('dunder', [u('bbbbbbbbbbbb'), u('aaaaaaaaaaaa')], '2026-03-01T00:00:00Z')]);
  expect(m.events).toHaveLength(2);
});

it('a commit on the default branch on any machine is on it; knowing beats not knowing', () => {
  const on = (v?: boolean): Event => ({ ...commit('abc'), ...(v === undefined ? {} : { onDefault: v }) }) as Event;
  const at = '2026-03-01T10:00:00.000Z';
  const got = (...v: (boolean | undefined)[]) => (mergeEvents(v.map((x, i) => file(`h${i}`, [on(x)], at))).events[0] as Extract<Event, { kind: 'commit' }>).onDefault;
  expect(got(false, true)).toBe(true);
  expect(got(true, false)).toBe(true);
  expect(got(undefined, false)).toBe(false);
  expect(got(undefined, undefined)).toBeUndefined();
});
