import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';

export interface FakeCommit { at: string; email: string; files: Record<string, string>; message?: string; tag?: string }

const git = (cwd: string, args: string[], env: Record<string, string> = {}) =>
  execFileSync('git', args, { cwd, env: { ...process.env, ...env }, encoding: 'utf8' });

export function makeRepo(dir: string, commits: FakeCommit[], attributes = ''): string {
  mkdirSync(dir, { recursive: true });
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'core.autocrlf', 'false']);
  git(dir, ['config', 'commit.gpgsign', 'false']);
  if (attributes) writeFileSync(join(dir, '.gitattributes'), attributes);
  for (const c of commits) {
    for (const [p, content] of Object.entries(c.files)) {
      mkdirSync(dirname(join(dir, p)), { recursive: true });
      writeFileSync(join(dir, p), content);
    }
    git(dir, ['add', '-A']);
    const env = { GIT_AUTHOR_DATE: c.at, GIT_COMMITTER_DATE: c.at, GIT_AUTHOR_EMAIL: c.email,
      GIT_COMMITTER_EMAIL: c.email, GIT_AUTHOR_NAME: 'Test Coder', GIT_COMMITTER_NAME: 'Test Coder' };
    git(dir, ['commit', '-q', '-m', c.message ?? 'change'], env);
    if (c.tag) git(dir, ['tag', '-a', c.tag, '-m', c.tag], env);
  }
  return dir;
}

export const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}`).join('\n') + '\n';
