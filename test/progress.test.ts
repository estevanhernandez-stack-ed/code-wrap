import { it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { progressLine, took } from '../src/progress.js';
import { collect } from '../src/collect.js';
import { makeRepo } from './helpers/gitrepo.js';

const screen = (o: { isTTY?: boolean; columns?: number } = { isTTY: true, columns: 80 }) => {
  const wrote: string[] = [];
  let t = 0;
  return { wrote, tick: (ms: number) => { t += ms; }, line: progressLine({ ...o, write: (s) => wrote.push(s) }, () => t) };
};
const text = (s: string) => s.replace('\r\x1b[K', '');

it('says what it is reading, how far along and for how long', () => {
  const s = screen();
  s.tick(72_000);
  s.line.on('Reading git', 31, 1057, 'repos');
  expect(s.wrote.map(text)).toEqual(['Reading git, 31 of 1,057 repos (1m 12s)']);
});

it('redraws at most ten times a second, but always shows a new step and the last count', () => {
  const s = screen();
  for (let i = 1; i <= 500; i++) { s.tick(1); s.line.on('Reading Claude Code', i, 500, 'transcripts'); }
  s.line.on('Reading Codex');
  expect(s.wrote.length).toBeLessThan(9);
  expect(text(s.wrote.at(-2)!)).toContain('500 of 500');
  expect(text(s.wrote.at(-1)!)).toBe('Reading Codex (1s)');
});

it('fits the window, and clears itself once', () => {
  const s = screen({ isTTY: true, columns: 20 });
  s.line.on('Applying tags and masking names');
  expect(text(s.wrote[0]).length).toBeLessThan(20);
  s.line.clear(); s.line.clear();
  expect(s.wrote.slice(1)).toEqual(['\r\x1b[K']);
});

it('writes nothing when the output is not a terminal', () => {
  const s = screen({});
  s.line.on('Reading git', 1, 2, 'repos'); s.line.clear();
  expect(s.wrote).toEqual([]);
});

it('spells out durations', () => {
  expect([0, 59_400, 60_000, 139_627, 3_720_000].map(took)).toEqual(['0s', '59s', '1m 0s', '2m 20s', '1h 2m']);
});

it('collect counts every transcript and repo, and never reports a name or a path', async () => {
  const t = mkdtempSync(join(tmpdir(), 'cw-prog-'));
  const commit = [{ at: '2026-03-01T10:00:00Z', email: 'me@example.com', files: { 'a.ts': 'x\n' } }];
  makeRepo(join(t, 'secret-one'), commit); makeRepo(join(t, 'secret-two'), commit);
  const home = join(t, 'home');
  mkdirSync(join(home, 'projects', 'p'), { recursive: true });
  for (const n of ['a', 'b', 'c']) writeFileSync(join(home, 'projects', 'p', `${n}.jsonl`), '');
  const said: unknown[][] = [];
  await collect({ year: 2026, tz: 'UTC', extraReaders: [], namesPath: null, onProgress: (...a) => { said.push(a); },
    homes: { claude: [{ path: home, tag: undefined, label: '.claude' }], codex: [], antigravity: null, gemini: null },
    cfg: { roots: [t], configDirs: [], emails: ['me@example.com'], tags: { folders: {}, repos: {} } } });
  expect(said).toContainEqual(['Reading Claude Code', 3, 3, 'transcripts']);
  expect(said).toContainEqual(['Checking git branches', 2, 2, 'repos']);
  expect(said).toContainEqual(['Reading git', 2, 2, 'repos']);
  expect(JSON.stringify(said)).not.toMatch(/secret|jsonl|home/);
});

it('piped, the command prints no progress and says how long it took', () => {
  const home = mkdtempSync(join(tmpdir(), 'cw-prog-home-'));
  const r = spawnSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', 'collect', '--year', '2026', '--out', join(home, 'e.json')],
    { encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: join(home, 'l'), CLAUDE_CONFIG_DIR: '', CODEX_HOME: '' } });
  expect(r.stderr).toBe('');
  expect(r.stdout).toMatch(/Took \d+s\./);
});
