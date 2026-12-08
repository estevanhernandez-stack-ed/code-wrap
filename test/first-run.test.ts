import { it, expect } from 'vitest';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultRoots, nothingFound } from '../src/cli.js';
import type { Config } from '../src/config.js';

const cfg = (o: Partial<Config> = {}): Config => ({ roots: [], configDirs: [], emails: [], tags: { folders: {}, repos: {} }, ...o });

it('an unconfigured machine searches the usual repo folders that exist, each once', () => {
  const home = mkdtempSync(join(tmpdir(), 'cw-first-'));
  mkdirSync(join(home, 'Projects'));
  mkdirSync(join(home, 'code'));
  mkdirSync(join(home, 'Documents', 'GitHub'), { recursive: true });
  const got = defaultRoots(cfg(), home).map((p) => p.toLowerCase());
  expect(got).toHaveLength(3);   // Projects and projects are one folder on Windows and macOS
  expect(got.some((p) => p.endsWith('projects'))).toBe(true);
  expect(got.some((p) => p.endsWith('code'))).toBe(true);
  expect(got.some((p) => p.endsWith('github'))).toBe(true);
});

it('a machine with roots or a tenant wall in config gets no default folders', () => {
  const home = mkdtempSync(join(tmpdir(), 'cw-first-'));
  mkdirSync(join(home, 'Projects'));
  expect(defaultRoots(cfg({ roots: [join(home, 'elsewhere')] }), home)).toEqual([]);
  expect(defaultRoots(cfg({ homes: { [join(home, '.claude')]: 'personal' } }), home)).toEqual([]);
});

it('the empty-year message names what to try next', () => {
  const m = nothingFound(2026);
  expect(m).toContain('Nothing to show for 2026 yet.');
  expect(m).toContain('code-wrap --root <folder>');
  expect(m).toContain('code-wrap --year 2025');
  expect(m).toContain('code-wrap sources');
});

