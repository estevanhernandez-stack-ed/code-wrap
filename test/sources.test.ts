import { it, expect, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { main } from '../src/cli.js';
import { makeRepo, lines } from './helpers/gitrepo.js';

const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, CLAUDE: process.env.CLAUDE_CONFIG_DIR, CODEX: process.env.CODEX_HOME, LOCAL: process.env.LOCALAPPDATA };
afterEach(() => {
  for (const [k, v] of [['HOME', saved.HOME], ['USERPROFILE', saved.USERPROFILE], ['CLAUDE_CONFIG_DIR', saved.CLAUDE], ['CODEX_HOME', saved.CODEX], ['LOCALAPPDATA', saved.LOCAL]] as const) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

it('sources prints the untagged count line, counts only', async () => {
  const home = mkdtempSync(join(tmpdir(), 'cw-home-'));
  process.env.HOME = home; process.env.USERPROFILE = home;
  delete process.env.CLAUDE_CONFIG_DIR; delete process.env.CODEX_HOME;
  process.env.LOCALAPPDATA = join(home, 'AppData', 'Local');
  mkdirSync(join(home, '.coding-wrapped'));
  writeFileSync(join(home, '.coding-wrapped', 'config.json'), JSON.stringify({ emails: ['me@example.com'] }));
  const root = join(home, 'code');
  for (const n of ['alpha-repo', 'beta-repo'])
    makeRepo(join(root, n), [{ at: '2026-03-01T10:00:00Z', email: 'me@example.com', files: { 'a.txt': lines(2) + n } }]);
  const out: string[] = [];
  expect(await main(['sources', '--year', '2026', '--root', root], (s) => out.push(s))).toBe(0);
  const text = out.join('\n');
  expect(text).toContain('2 projects have no tag and count as personal. Tag them in config.json, or run collect with --work-surface on a work machine.');
  expect(text).not.toContain('alpha-repo');
  out.length = 0;
  await main(['sources', '--year', '2026', '--root', root, '--work-surface'], (s) => out.push(s));
  expect(out.join('\n')).toContain('2 projects have no tag and count as work.');
});
