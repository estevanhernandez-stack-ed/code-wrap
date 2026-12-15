import { it, expect, vi, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { crunchFile, main } from '../src/cli.js';
import { pseudonym } from '../src/pseudonym.js';

afterEach(() => { vi.unstubAllEnvs(); });
const mk = () => mkdtempSync(join(tmpdir(), 'cw-'));
const commit = (sha: string, at: string, project: { id: string; name: string; tag: string }) =>
  ({ kind: 'commit', sha, at, project, added: 3, deleted: 0, excludedAsImport: false, files: 1 });
const turns = (project: { id: string; name: string; tag: string }) => ['10:00', '10:20'].map((h) =>
  ({ kind: 'turn', agent: 'claude', session: 's', at: `2026-02-01T${h}:00.000Z`, project, prompt: true, tokensIn: 1, tokensOut: 1, key: 's' + h }));
const file = (events: unknown[], host = 'x') => ({ version: 1, host, year: 2026, generatedAt: '', sources: [], excluded: [], events });

it('writes wrapped-<year>.json from an events file', () => {
  const d = mk();
  const ev = join(d, 'events.json');
  writeFileSync(ev, JSON.stringify(file([commit('a', '2026-02-01T10:00:00.000Z', { id: 'p', name: 'demo', tag: 'personal' })])));
  const out = crunchFile(ev, { out: join(d, 'wrapped-2026.json'), tz: 'UTC', namesPaths: null });
  const r = JSON.parse(readFileSync(out, 'utf8'));
  expect(r.version).toBe(1);
  expect(r.cards.map((c: { id: string }) => c.id)).toContain('ships');
});

it('ignores events outside the year and still builds', () => {
  const d = mk();
  const ev = join(d, 'events.json');
  const t = (s: string, at: string) => ({ kind: 'turn', agent: 'claude', session: s, at, project: { id: 'p', name: 'demo', tag: 'personal' }, prompt: true, tokensIn: 1, tokensOut: 1, key: s + at });
  writeFileSync(ev, JSON.stringify(file([t('a', '2025-12-20T10:00:00.000Z'), commit('a', '2026-02-01T10:00:00.000Z', { id: 'p', name: 'demo', tag: 'personal' })])));
  const r = JSON.parse(readFileSync(crunchFile(ev, { out: join(d, 'o.json'), tz: 'UTC', namesPaths: null }), 'utf8'));
  expect(r.through).toBe('2026-02-01');
});

it('unmasks personal pseudonyms from a names map, later map wins', () => {
  const d = mk();
  const ev = join(d, 'events.json');
  const stand = pseudonym('pp');
  writeFileSync(ev, JSON.stringify(file(turns({ id: 'pp', name: stand, tag: 'personal' }))));
  const m1 = join(d, 'n1.json'), m2 = join(d, 'n2.json');
  writeFileSync(m1, JSON.stringify({ pp: 'first-name' }));
  writeFileSync(m2, JSON.stringify({ pp: 'real-name' }));
  const one = readFileSync(crunchFile(ev, { out: join(d, 'a.json'), tz: 'UTC', namesPaths: [m1] }), 'utf8');
  expect(JSON.parse(one).names).toEqual(['first-name']);
  expect(one).toContain('first-name');
  const two = readFileSync(crunchFile(ev, { out: join(d, 'b.json'), tz: 'UTC', namesPaths: [m1, m2] }), 'utf8');
  expect(JSON.parse(two).names).toEqual(['real-name']);
  expect(two).not.toContain('first-name');
});

it('never unmasks a work project even when a map lists its id', () => {
  const d = mk();
  const ev = join(d, 'events.json');
  writeFileSync(ev, JSON.stringify(file(turns({ id: 'ww', name: 'a work project', tag: 'work' }))));
  const m = join(d, 'n.json');
  writeFileSync(m, JSON.stringify({ ww: 'secret-client' }));
  const txt = readFileSync(crunchFile(ev, { out: join(d, 'a.json'), tz: 'UTC', namesPaths: [m] }), 'utf8');
  expect(txt).not.toContain('secret-client');
  expect(txt).toContain('a work project');
});

it('merges several files and prints the stand-in count', async () => {
  const d = mk();
  const p = { id: 'pp', name: pseudonym('pp'), tag: 'personal' };
  writeFileSync(join(d, 'events-a-2026.json'), JSON.stringify(file([commit('a', '2026-02-01T10:00:00.000Z', p)], 'a')));
  writeFileSync(join(d, 'events-b-2026.json'), JSON.stringify(file([commit('b', '2026-02-02T10:00:00.000Z', p)], 'b')));
  vi.stubEnv('HOME', d); vi.stubEnv('USERPROFILE', d);  // the local names map resolves under the temp dir
  const lines: string[] = [];
  const out = join(d, 'w.json');
  const code = await main(['crunch', d, '--out', out, '--tz', 'UTC', '--names', join(d, 'missing.json')], (s) => lines.push(s));
  expect(code).toBe(0);
  expect(lines[0]).toBe(`Wrote ${out}`);
  expect(lines[1]).toBe('1 project shows a stand-in name. Pass --names <file> from the machine that saw them to show real names.');
});

it('needs an input', async () => {
  const lines: string[] = [];
  expect(await main(['crunch'], (s) => lines.push(s))).toBe(2);
});

it('fills standIns with the names still shown as pseudonyms, not real or unmasked names', () => {
  const d = mk();
  const ev = join(d, 'events.json');
  const stand = pseudonym('s1');
  writeFileSync(ev, JSON.stringify(file([
    ...turns({ id: 's1', name: stand, tag: 'personal' }),
    ...turns({ id: 'r1', name: 'plain-real', tag: 'personal' }),
    ...turns({ id: 'u1', name: pseudonym('u1'), tag: 'personal' })])));
  const m = join(d, 'n.json');
  writeFileSync(m, JSON.stringify({ u1: 'unmasked-name' }));
  const r = JSON.parse(readFileSync(crunchFile(ev, { out: join(d, 'a.json'), tz: 'UTC', namesPaths: [m] }), 'utf8'));
  expect(r.names).toEqual(expect.arrayContaining([stand, 'plain-real', 'unmasked-name']));
  expect(r.standIns).toEqual([stand]);
});

it('--debug-archetypes prints every archetype score, writes the report, and stays out of --help', async () => {
  const d = mk();
  vi.stubEnv('HOME', d); vi.stubEnv('USERPROFILE', d); vi.stubEnv('LOCALAPPDATA', d);
  const ev = join(d, 'events.json');
  writeFileSync(ev, JSON.stringify(file(turns({ id: 'pp', name: 'demo', tag: 'personal' }))));
  const out: string[] = [];
  const code = await main(['crunch', ev, '--tz', 'UTC', '--out', join(d, 'w.json'), '--debug-archetypes'], (s) => out.push(s));
  expect(code).toBe(0);
  for (const n of ['Night Shift Architect', 'Release Machine', 'Agent Juggler', 'Weekend Warrior', 'Streak Keeper', 'Deep Diver', 'Polymath', 'Steady Hand'])
    expect(out.some((l) => l.startsWith(n) && /\d\.\d{3}$/.test(l))).toBe(true);
  const help: string[] = [];
  await main(['--help'], (s) => help.push(s));
  expect(help.join(' ')).not.toContain('debug-archetypes');
});

it('crunch says when the report it wrote holds real project names, and stays quiet when it does not', async () => {
  const d = mk();
  vi.stubEnv('HOME', d); vi.stubEnv('USERPROFILE', d);
  const ev = join(d, 'events.json'), map = join(d, 'n.json');
  writeFileSync(ev, JSON.stringify(file(turns({ id: 'pp', name: pseudonym('pp'), tag: 'personal' }))));
  writeFileSync(map, JSON.stringify({ pp: 'real-name' }));
  const say = async (...more: string[]) => { const out: string[] = [];
    expect(await main(['crunch', ev, '--tz', 'UTC', '--out', join(d, 'o.json'), ...more], (s) => out.push(s))).toBe(0); return out.join('\n'); };
  expect(await say('--names', map)).toContain('It holds real project names. Share the exported cards, not this file.');
  expect(await say()).not.toContain('real project names');
});
