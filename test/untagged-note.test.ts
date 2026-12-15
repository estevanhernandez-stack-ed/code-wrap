import { it, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { makeRepo } from './helpers/gitrepo.js';

it('a run with untagged projects says so, and the command it prints lists them by name', () => {
  const home = mkdtempSync(join(tmpdir(), 'cw-note-')), t = mkdtempSync(join(tmpdir(), 'cw-note-root-'));
  makeRepo(join(t, 'client-thing'), [{ at: '2026-03-01T10:00:00Z', email: 'me@example.com', files: { 'a.ts': 'x\n' } }]);
  const run = (...a: string[]) => execFileSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...a],
    { encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: join(home, 'l'), CLAUDE_CONFIG_DIR: '', CODEX_HOME: '' } });
  const said = run('collect', '--year', '2026', '--root', t, '--out', join(home, 'e.json'));
  expect(said).toContain('1 project has no tag');
  expect(said).toContain(`sources --untagged --root "${t}"`);
  expect(said).not.toContain('client-thing');
  expect(run('sources', '--year', '2026', '--untagged', '--root', t)).toContain('  client-thing');
});
