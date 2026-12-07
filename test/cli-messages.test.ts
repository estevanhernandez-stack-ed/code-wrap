import { it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { main, clock } from '../src/cli.js';

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'cw-msg-'));
  vi.stubEnv('HOME', home); vi.stubEnv('USERPROFILE', home); vi.stubEnv('LOCALAPPDATA', join(home, 'local'));
  vi.stubEnv('CLAUDE_CONFIG_DIR', ''); vi.stubEnv('CODEX_HOME', '');
  mkdirSync(join(home, '.coding-wrapped'));
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });
const cfgFile = () => join(home, '.coding-wrapped', 'config.json');
const run = async (args: string[]) => { const out: string[] = []; const code = await main(args, (s) => out.push(s)); return { code, text: out.join('\n'), out }; };

// I-4
it('collect says names are masked only when they are', async () => {
  writeFileSync(cfgFile(), JSON.stringify({ emails: ['me@example.com'] }));
  const masked = await run(['collect', '--year', '2026', '--no-icons', '--out', join(home, 'a.json')]);
  expect(masked.code).toBe(0);
  expect(masked.text).toContain('Project names are masked');
  const kept = await run(['collect', '--year', '2026', '--no-icons', '--keep-names', '--out', join(home, 'b.json')]);
  expect(kept.text).not.toContain('are masked');
  expect(kept.text).toContain('holds your real personal project names');
  expect(kept.text).toContain('Move it with care');
  writeFileSync(cfgFile(), JSON.stringify({ emails: ['me@example.com'], maskNames: false }));
  const cfgKept = await run(['collect', '--year', '2026', '--no-icons', '--out', join(home, 'c.json')]);
  expect(cfgKept.text).toContain('holds your real personal project names');
  for (const r of [masked, kept, cfgKept]) expect(r.text).not.toMatch(/\.\.\.|…/);
});

// M-7
it('a malformed config exits 2 naming the config path and the parser message', async () => {
  writeFileSync(cfgFile(), '{ "emails": [ ');
  const r = await run(['sources', '--year', '2026']);
  expect(r.code).toBe(2);
  expect(r.out).toHaveLength(1);
  expect(r.out[0].startsWith(`Could not read ${cfgFile()}: `)).toBe(true);
  expect(r.out[0].length).toBeGreaterThan(`Could not read ${cfgFile()}: `.length);
});

// M-5
const fixture = join(import.meta.dirname, 'fixtures', 'report', 'events-2026.json');
const HINT = "Early in the year? Pass --year 2025 for last year's Wrapped.";
it('crunch hints at last year before Jan 15 when --year was not given', async () => {
  vi.spyOn(clock, 'now').mockReturnValue(new Date(2026, 0, 9, 12));
  const early = await run(['crunch', fixture, '--tz', 'UTC', '--no-icons', '--out', join(home, 'w1.json')]);
  expect(early.code).toBe(0);
  expect(early.out.filter((l) => l === HINT)).toHaveLength(1);
  expect(early.out[early.out.length - 1]).toBe(HINT);
  const given = await run(['crunch', fixture, '--tz', 'UTC', '--no-icons', '--year', '2026', '--out', join(home, 'w2.json')]);
  expect(given.text).not.toContain('Early in the year');
  vi.spyOn(clock, 'now').mockReturnValue(new Date(2026, 0, 15, 12));
  const later = await run(['crunch', fixture, '--tz', 'UTC', '--no-icons', '--out', join(home, 'w3.json')]);
  expect(later.text).not.toContain('Early in the year');
});
