# Coding Wrapped Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `npx coding-wrapped` reads a year of local agent transcripts and git history, crunches it to one JSON, and plays it as fourteen story cards in a local page with PNG and video export.

**Architecture:** Three stages with file boundaries between them: readers emit events (`events-<host>-<year>.json`), a pure crunch step turns events into `wrapped-<year>.json`, and a prebuilt static page served on loopback renders the cards and does the exports. Readers are one module per source behind one interface. Privacy is enforced in data, not UI: excluded sources never become events, work project names are scrubbed during crunch.

**Tech Stack:** Node 20.11+ (`node:sqlite` is optional, used on 22.13+ when present), TypeScript 5, Vitest, Vite (page build), `html-to-image` (card PNGs), `fflate` (zip), `mp4-muxer` (WebCodecs mp4), Playwright (page snapshots), ffmpeg (optional, path 2).

**Spec:** `docs/superpowers/specs/2026-12-06-coding-wrapped-design.md`. Dashboard project ARL0MQV6FDTe1oHO4qio; decision 9RWnm4TRf6NGDD7ExYAi (coverage gotcha) post-dates the spec and is folded in here.

## Global Constraints

- Node `>=20.11`, matching package.json; `node:sqlite` is optional (22.13+), imported dynamically and degraded without. ESM only (`"type": "module"`). CLI has one runtime npm dependency, fflate only; the page's dependencies are bundled at build time.
- Nothing leaves the machine: the server binds `127.0.0.1` only; no telemetry; no network calls except ElevenLabs on the ffmpeg path when the user sets `ELEVENLABS_API_KEY`.
- Every reader is read-only on its source files. Open with read flags only; never write beside a log.
- A malformed line is skipped and counted, never thrown.
- Fixtures, snapshots and docs use invented data only. Nothing committed names a home path, an employer or a person.
- Tokens counted = fresh input + output + cache writes. Cache reads are never counted (they would dominate and mean nothing to a reader).
- Idle gap = 30 minutes. A turn extends its segment by 1 minute. Import cap = 5,000 counted lines per commit. Words per token = 0.75. Words per novel = 90,000. Work week = 40 hours.
- Tag precedence: `excluded` > `work` > `personal`.
- Card size 1080x1920. Video: about 2 seconds per card, one entrance effect (`slide_up`), hard cuts.
- Every agent-derived card states its coverage window (earliest event date per agent).
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Never commit real events or report files (`.gitignore` already covers `events-*.json`, `wrapped-*.json`).
- CRLF working tree on Windows: never `sed -i` a tracked file.

## Review Focus

1. **A year with almost no agent data** (Claude Code transcripts purged after 30 days, which is the default): agent cards must say "since Nov 6", not imply a year; git cards still carry the year. Test in Task 9.
2. **Two agents running at the same time** (Claude Code in one terminal, Codex in another): hours must count the overlap once. Test in Task 8.
3. **The same repo cloned on two machines, or at two paths on one machine:** one project, commits counted once. Tests in Tasks 5 and 7.
4. **A work repo's name leaking through a side channel** (busiest-day top project, the takeover card, the PNG alt text): the name must not exist anywhere in `wrapped.json`. Test in Task 10.
5. **A session that crosses midnight or New Year:** minutes attributed to the right local day and year; out-of-year minutes dropped. Test in Task 8.

---

## File structure

```
package.json, tsconfig.json, vitest.config.ts, vite.config.ts, README.md
src/
  cli.ts                 command routing (parseArgs)
  types.ts               Event, ProjectRef, SourceStatus, EventsFile
  config.ts              ~/.coding-wrapped/config.json: roots, config dirs, tags, emails
  project.ts             cwd -> ProjectRef (repo root, root-commit id, tag)
  readers/jsonl.ts       line iterator with malformed-line counting
  readers/claude.ts      Claude Code transcripts
  readers/codex.ts       Codex rollouts
  readers/antigravity.ts Antigravity CLI transcripts (+ workspace db)
  readers/git.ts         commits, PRs, tags with exclusion rules
  readers/sanduhr.ts     usage vault rollups (optional)
  readers/decisions.ts   626 dashboard decisions export file (optional)
  collect.ts             run readers -> EventsFile
  merge.ts               merge + dedupe EventsFiles
  crunch/time.ts         local-time bucketing, segments, interval union
  crunch/metrics.ts      totals, clock, streak, busiest day, splits
  crunch/archetypes.ts   scoring rules
  crunch/report.ts       WrappedReport assembly + scrub
  crunch/types.ts        WrappedReport (shared with the page)
  serve.ts               static server + /wrapped.json + /api/*
  video-ffmpeg.ts        ffmpeg path + ElevenLabs narration
page/
  index.html, main.ts, style.css
  cards.ts               14 card renderers
  review.ts              export review (name reveal)
  export.ts              PNG + zip
  video.ts               browser video (WebCodecs mp4, MediaRecorder webm)
test/
  fixtures/...           invented logs per agent, git repo builder
  *.test.ts
```

---

### Task 1: Scaffold, types and CLI skeleton

**Files:**
- Create: `package.json`, `tsconfig.json`, `vitest.config.ts`, `src/types.ts`, `src/cli.ts`
- Test: `test/cli.test.ts`

**Interfaces:**
- Produces: `Event`, `ProjectRef`, `Tag`, `AgentId`, `SourceStatus`, `EventsFile` (all of `src/types.ts`); `main(argv: string[]): Promise<number>` in `src/cli.ts`.

- [ ] **Step 1: package.json, tsconfig, vitest config**

```json
{
  "name": "coding-wrapped",
  "version": "0.1.0",
  "description": "Your year in code, Wrapped style. Local only.",
  "type": "module",
  "bin": { "coding-wrapped": "dist/cli.js" },
  "files": ["dist", "README.md"],
  "engines": { "node": ">=22.13" },
  "scripts": {
    "build": "tsc -p tsconfig.json && vite build",
    "test": "vitest run",
    "test:page": "playwright test",
    "dev:page": "vite"
  },
  "license": "MIT",
  "author": "626Labs LLC",
  "devDependencies": {
    "@playwright/test": "^1.49.0",
    "@types/node": "^22.10.0",
    "fflate": "^0.8.2",
    "html-to-image": "^1.11.11",
    "mp4-muxer": "^5.1.5",
    "typescript": "^5.7.0",
    "vite": "^6.0.0",
    "vitest": "^2.1.0"
  }
}
```

```json
{
  "compilerOptions": {
    "target": "ES2023", "module": "NodeNext", "moduleResolution": "NodeNext",
    "outDir": "dist", "rootDir": "src", "strict": true, "esModuleInterop": true,
    "skipLibCheck": true, "declaration": false, "sourceMap": false
  },
  "include": ["src"]
}
```

```ts
// vitest.config.ts
import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { include: ['test/**/*.test.ts'], testTimeout: 20000 } });
```

Run: `npm install`

- [ ] **Step 2: Types**

```ts
// src/types.ts
export type AgentId = 'claude' | 'codex' | 'antigravity';
export type Tag = 'personal' | 'work' | 'excluded';

export interface ProjectRef { id: string; name: string; tag: Tag }

export type Event =
  | { kind: 'turn'; agent: AgentId; session: string; at: string; project: ProjectRef;
      model?: string; tokensIn?: number; tokensOut?: number; prompt: boolean; key: string }
  | { kind: 'edit'; agent: AgentId; session: string; at: string; project: ProjectRef;
      linesAdded: number; linesDeleted: number; key: string }
  | { kind: 'commit'; sha: string; at: string; project: ProjectRef;
      added: number; deleted: number; excludedAsImport: boolean; files: number }
  | { kind: 'pr'; sha: string; at: string; project: ProjectRef }
  | { kind: 'tag'; name: string; at: string; project: ProjectRef }
  | { kind: 'usage-day'; agent: AgentId; day: string; tokensIn: number; tokensOut: number;
      byModel: Record<string, number> }
  | { kind: 'decision'; at: string; project: ProjectRef; title?: string };

export interface SourceStatus {
  name: string;               // 'claude:<dir label>', 'codex', 'antigravity', 'git', 'sanduhr', 'decisions'
  status: 'read' | 'not-found' | 'failed' | 'excluded';
  events: number;
  badLines: number;
  earliest?: string;          // ISO, earliest event in the year
  error?: string;             // error class name only, never a message
}

export interface EventsFile {
  version: 1;
  host: string;
  year: number;
  generatedAt: string;
  sources: SourceStatus[];
  events: Event[];
}
```

`key` on turn and edit events is the dedupe key (agent + session + a per-line identity) used by merge.

- [ ] **Step 3: Write the failing CLI test**

```ts
// test/cli.test.ts
import { describe, it, expect } from 'vitest';
import { main } from '../src/cli.js';

describe('cli', () => {
  it('prints usage and returns 2 on an unknown command', async () => {
    const out: string[] = [];
    const code = await main(['bogus'], (s) => out.push(s));
    expect(code).toBe(2);
    expect(out.join('\n')).toContain('Usage: coding-wrapped');
  });
  it('returns 0 for --help', async () => {
    expect(await main(['--help'], () => {})).toBe(0);
  });
});
```

Run: `npx vitest run test/cli.test.ts` — Expected: FAIL, cannot find `../src/cli.js`.

- [ ] **Step 4: CLI skeleton**

`src/cli.ts` (the shebang must stay on line 1):

```ts
#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

export type Print = (s: string) => void;

const USAGE = `Usage: coding-wrapped [command] [options]

Commands:
  (none)            collect, crunch and open the report
  collect           write this machine's events file
  merge <files...>  merge events files into one
  crunch <file>     write wrapped-<year>.json from an events file
  open <file>       open the page for an existing report
  sources           list the sources found and their tags

Options:
  --year <n>        year to report (default: this year)
  --root <dir>      extra folder to search for git repos (repeatable)
  --config-dir <d>  extra Claude Code config folder (repeatable)
  --out <file>      output file
  --decisions <f>   626 dashboard decisions export (JSON)
  --help`;

export async function main(argv: string[], print: Print = console.log): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv, allowPositionals: true, strict: false,
    options: {
      year: { type: 'string' }, root: { type: 'string', multiple: true },
      'config-dir': { type: 'string', multiple: true }, out: { type: 'string' },
      decisions: { type: 'string' }, help: { type: 'boolean' },
    },
  });
  if (values.help) { print(USAGE); return 0; }
  const [cmd = 'run', ...rest] = positionals;
  const commands: Record<string, (rest: string[], v: typeof values, p: Print) => Promise<number>> = {};
  // Later tasks register: run, collect, merge, crunch, open, sources.
  const fn = commands[cmd];
  if (!fn) { print(USAGE); return 2; }
  return fn(rest, values, print);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).then((c) => process.exit(c));
}
```

Each later task adds its command to `commands` with a one-line import; the test for each command lives in that task.

- [ ] **Step 5: Run tests** — `npx vitest run test/cli.test.ts` — Expected: PASS (2 tests).

- [ ] **Step 6: Commit**

```bash
git add package.json package-lock.json tsconfig.json vitest.config.ts src/types.ts src/cli.ts test/cli.test.ts
git commit -m "feat: scaffold, event types and CLI skeleton"
```

---

### Task 2: JSONL iterator, local-time helpers

**Files:**
- Create: `src/readers/jsonl.ts`, `src/crunch/time.ts`
- Test: `test/jsonl.test.ts`, `test/time.test.ts`

**Interfaces:**
- Produces: `readJsonl(path): AsyncGenerator<Record<string, unknown>>` with a `counter: { bad: number }` argument; `localParts(iso, tz): { day: string; hour: number; weekday: number; month: string; year: number }`; `inYear(iso, year, tz): boolean`.

- [ ] **Step 1: Failing tests**

```ts
// test/jsonl.test.ts
import { it, expect } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readJsonl } from '../src/readers/jsonl.js';

it('yields objects, skips and counts malformed lines and non-objects', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cw-'));
  const f = join(dir, 'a.jsonl');
  writeFileSync(f, '{"a":1}\n\nnot json\n[1,2]\r\n{"b":2}\n{"trunc');
  const counter = { bad: 0 };
  const rows = [];
  for await (const r of readJsonl(f, counter)) rows.push(r);
  expect(rows).toEqual([{ a: 1 }, { b: 2 }]);
  expect(counter.bad).toBe(3);
});
```

```ts
// test/time.test.ts
import { it, expect } from 'vitest';
import { localParts, inYear } from '../src/crunch/time.js';

it('buckets in the given zone, not UTC', () => {
  const p = localParts('2027-01-01T03:30:00Z', 'America/Chicago');
  expect(p).toEqual({ day: '2026-12-31', hour: 21, weekday: 4, month: '2026-12', year: 2026 });
});
it('inYear uses local time', () => {
  expect(inYear('2027-01-01T03:30:00Z', 2026, 'America/Chicago')).toBe(true);
  expect(inYear('2027-01-01T06:30:00Z', 2026, 'America/Chicago')).toBe(false);
});
```

Run: `npx vitest run test/jsonl.test.ts test/time.test.ts` — Expected: FAIL (modules missing).

- [ ] **Step 2: Implement**

```ts
// src/readers/jsonl.ts
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';

export async function* readJsonl(path: string, counter: { bad: number }): AsyncGenerator<Record<string, unknown>> {
  const rl = createInterface({ input: createReadStream(path, { flags: 'r' }), crlfDelay: Infinity });
  for await (const raw of rl) {
    const line = raw.trim();
    if (!line) continue;
    let v: unknown;
    try { v = JSON.parse(line); } catch { counter.bad++; continue; }
    if (v === null || typeof v !== 'object' || Array.isArray(v)) { counter.bad++; continue; }
    yield v as Record<string, unknown>;
  }
}

export const str = (o: unknown, k: string): string | undefined =>
  o && typeof o === 'object' && typeof (o as Record<string, unknown>)[k] === 'string'
    ? (o as Record<string, string>)[k] : undefined;
export const num = (o: unknown, k: string): number => {
  const v = o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined;
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0;
};
export const obj = (o: unknown, k: string): Record<string, unknown> | undefined => {
  const v = o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined;
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
};
export const validIso = (s: string | undefined): string | undefined =>
  s && !Number.isNaN(Date.parse(s)) ? new Date(s).toISOString() : undefined;
```

```ts
// src/crunch/time.ts
const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', hourCycle: 'h23', weekday: 'short' });
    fmtCache.set(tz, f);
  }
  return f;
}
const WD: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export function localParts(iso: string | number, tz: string) {
  const parts = Object.fromEntries(fmt(tz).formatToParts(new Date(iso)).map((p) => [p.type, p.value]));
  const day = `${parts.year}-${parts.month}-${parts.day}`;
  return { day, hour: Number(parts.hour), weekday: WD[parts.weekday], month: day.slice(0, 7), year: Number(parts.year) };
}

export const inYear = (iso: string | number, year: number, tz: string) => localParts(iso, tz).year === year;
```

- [ ] **Step 3: Run** — Expected: PASS (3 tests).

- [ ] **Step 4: Commit** — `git add src/readers/jsonl.ts src/crunch/time.ts test/jsonl.test.ts test/time.test.ts && git commit -m "feat: jsonl iterator and local-time bucketing"`

---

### Task 3: Project identity and config

**Files:**
- Create: `src/config.ts`, `src/project.ts`
- Test: `test/project.test.ts`, `test/helpers/gitrepo.ts`

**Interfaces:**
- Produces: `Config` and `loadConfig(path?): Config`; `ProjectResolver` class with `resolve(cwd: string | undefined, sourceTag: Tag): ProjectRef` and `repoRoots(): string[]`; test helper `makeRepo(dir, commits: FakeCommit[]): string`.

- [ ] **Step 1: Config**

```ts
// src/config.ts
import { readFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Tag } from './types.js';

export interface Config {
  roots: string[];                 // folders to search for repos
  configDirs: string[];            // extra Claude Code config folders
  emails: string[];                // the user's git author emails (lowercased)
  tags: { folders: Record<string, Tag>; repos: Record<string, Tag> };  // folder path or repo name/path -> tag
  decisionsFile?: string;
}

export const configPath = () => join(homedir(), '.coding-wrapped', 'config.json');

export function loadConfig(path = configPath()): Config {
  const base: Config = { roots: [], configDirs: [], emails: [], tags: { folders: {}, repos: {} } };
  if (!existsSync(path)) return base;
  const raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<Config>;
  return {
    roots: (raw.roots ?? []).map((p) => resolve(p)),
    configDirs: (raw.configDirs ?? []).map((p) => resolve(p)),
    emails: (raw.emails ?? []).map((e) => e.toLowerCase()),
    tags: { folders: raw.tags?.folders ?? {}, repos: raw.tags?.repos ?? {} },
    decisionsFile: raw.decisionsFile,
  };
}

const RANK: Record<Tag, number> = { personal: 0, work: 1, excluded: 2 };
export const strongest = (...tags: (Tag | undefined)[]): Tag =>
  tags.reduce<Tag>((a, t) => (t && RANK[t] > RANK[a] ? t : a), 'personal');
```

- [ ] **Step 2: Test helper that builds fixture repos**

```ts
// test/helpers/gitrepo.ts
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
```

- [ ] **Step 3: Failing test**

```ts
// test/project.test.ts
import { it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, cpSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { makeRepo, lines } from './helpers/gitrepo.js';
import { ProjectResolver } from '../src/project.js';
import type { Config } from '../src/config.js';

const cfg = (over: Partial<Config> = {}): Config =>
  ({ roots: [], configDirs: [], emails: [], tags: { folders: {}, repos: {} }, ...over });

it('one repo at two paths is one project; subfolders resolve to the repo', () => {
  const t = mkdtempSync(join(tmpdir(), 'cw-'));
  const a = makeRepo(join(t, 'one', 'demo-app'), [{ at: '2026-03-01T10:00:00Z', email: 'me@example.com', files: { 'a.txt': lines(3) } }]);
  mkdirSync(join(a, 'src'));
  const b = join(t, 'two', 'demo-app');
  cpSync(a, b, { recursive: true });
  const r = new ProjectResolver(cfg());
  const pa = r.resolve(join(a, 'src'), 'personal');
  const pb = r.resolve(b, 'personal');
  expect(pa.id).toBe(pb.id);
  expect(pa.name).toBe('demo-app');
});

it('tags: repo tag and source tag combine by precedence', () => {
  const t = mkdtempSync(join(tmpdir(), 'cw-'));
  const a = makeRepo(join(t, 'client-site'), [{ at: '2026-03-01T10:00:00Z', email: 'me@example.com', files: { 'a.txt': 'x\n' } }]);
  const r = new ProjectResolver(cfg({ tags: { folders: {}, repos: { 'client-site': 'work' } } }));
  expect(r.resolve(a, 'personal').tag).toBe('work');
  expect(r.resolve(a, 'excluded').tag).toBe('excluded');
});

it('a folder that is not a repo gets a stable path id', () => {
  const t = mkdtempSync(join(tmpdir(), 'cw-'));
  const r = new ProjectResolver(cfg());
  expect(r.resolve(join(t, 'scratch'), 'personal')).toMatchObject({ name: 'scratch', tag: 'personal' });
  expect(r.resolve(undefined, 'personal')).toMatchObject({ name: 'unknown' });
});
```

Run: `npx vitest run test/project.test.ts` — Expected: FAIL (module missing).

- [ ] **Step 4: Implement**

```ts
// src/project.ts
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, dirname, resolve, sep } from 'node:path';
import type { ProjectRef, Tag } from './types.js';
import { type Config, strongest } from './config.js';

const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 12);
const norm = (p: string) => resolve(p).split(sep).join('/').toLowerCase();

export class ProjectResolver {
  private byCwd = new Map<string, { id: string; name: string; root?: string }>();
  private roots = new Set<string>();
  constructor(private cfg: Config) {}

  private findRoot(cwd: string): string | undefined {
    let d = resolve(cwd);
    for (;;) {
      if (existsSync(resolve(d, '.git'))) return d;
      const up = dirname(d);
      if (up === d) return undefined;
      d = up;
    }
  }

  private identify(cwd: string) {
    const hit = this.byCwd.get(cwd);
    if (hit) return hit;
    const root = this.findRoot(cwd);
    let out: { id: string; name: string; root?: string };
    if (root) {
      let first = '';
      try {
        first = execFileSync('git', ['rev-list', '--max-parents=0', 'HEAD'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
          .trim().split('\n').sort()[0] ?? '';
      } catch { /* empty repo */ }
      out = { id: hash(first ? `root:${first}` : `path:${norm(root)}`), name: basename(root), root };
      this.roots.add(root);
    } else {
      out = { id: hash(`path:${norm(cwd)}`), name: basename(resolve(cwd)) };
    }
    this.byCwd.set(cwd, out);
    return out;
  }

  resolve(cwd: string | undefined, sourceTag: Tag): ProjectRef {
    if (!cwd) return { id: hash('unknown'), name: 'unknown', tag: strongest(sourceTag) };
    const p = this.identify(cwd);
    const { folders, repos } = this.cfg.tags;
    const folderTag = Object.entries(folders).find(([f]) => norm(cwd).startsWith(norm(f)))?.[1];
    const repoTag = repos[p.name] ?? (p.root ? repos[p.root] : undefined);
    return { id: p.id, name: p.name, tag: strongest(sourceTag, folderTag, repoTag) };
  }

  repoRoots(): string[] { return [...this.roots]; }
  addRoot(root: string) { this.roots.add(resolve(root)); }
}
```

- [ ] **Step 5: Run** — Expected: PASS (3 tests).

- [ ] **Step 6: Commit** — `git add src/config.ts src/project.ts test/project.test.ts test/helpers/gitrepo.ts && git commit -m "feat: project identity by root commit, tags by precedence"`

---

### Task 4: Claude Code reader

**Files:**
- Create: `src/readers/claude.ts`, `test/fixtures/claude/projects/demo/sess-1.jsonl`, `test/fixtures/claude/projects/demo/sess-1/subagents/agent-a.jsonl`
- Test: `test/claude.test.ts`

**Interfaces:**
- Consumes: `readJsonl`, `str/num/obj/validIso` (Task 2), `ProjectResolver` (Task 3).
- Produces: `readClaude(dirs: { path: string; tag: Tag; label: string }[], year: number, tz: string, projects: ProjectResolver): AsyncGenerator<Event>` plus a returned `SourceStatus[]` via `claudeStatus` out-param: signature `readClaude(dirs, year, tz, projects, statuses: SourceStatus[])`. Also `claudeDirs(cfg: Config): { path; tag; label }[]`.

Format facts (from Sanduhr's `ClaudeLineParser` and cc-logs): lines with `type` `user` or `assistant`, `timestamp`, `sessionId`, `cwd`; assistant `message.usage` has `input_tokens`, `output_tokens`, `cache_creation_input_tokens`, `cache_read_input_tokens`, `message.model`, `message.id`; streamed assistant messages repeat the same `message.id` with the same usage, so dedupe by `message.id`. Subagent transcripts are nested under `<session>/subagents/`, so discovery is recursive. A prompt is a `user` line that is not `isMeta`, and whose `message.content` is a string or an array with a `text` part and no `tool_result` part. Edits are `tool_use` parts named `Edit` (`old_string`, `new_string`), `MultiEdit` (`edits[]`) and `Write` (`content`).

- [ ] **Step 1: Fixtures** (invented data)

`test/fixtures/claude/projects/demo/sess-1.jsonl`:

```
{"type":"user","timestamp":"2026-05-04T14:00:00Z","sessionId":"s1","cwd":"/work/demo","message":{"role":"user","content":"add a footer"}}
{"type":"assistant","timestamp":"2026-05-04T14:00:20Z","sessionId":"s1","cwd":"/work/demo","message":{"id":"m1","model":"claude-test-1","usage":{"input_tokens":100,"output_tokens":50,"cache_creation_input_tokens":10,"cache_read_input_tokens":9999},"content":[{"type":"tool_use","name":"Edit","input":{"file_path":"a.ts","old_string":"a\nb","new_string":"a\nb\nc\nd"}}]}}
{"type":"assistant","timestamp":"2026-05-04T14:00:21Z","sessionId":"s1","cwd":"/work/demo","message":{"id":"m1","model":"claude-test-1","usage":{"input_tokens":100,"output_tokens":50,"cache_creation_input_tokens":10,"cache_read_input_tokens":9999},"content":[{"type":"text","text":"done"}]}}
{"type":"user","timestamp":"2026-05-04T14:00:30Z","sessionId":"s1","cwd":"/work/demo","message":{"role":"user","content":[{"type":"tool_result","content":"ok"}]}}
{"type":"user","isMeta":true,"timestamp":"2026-05-04T14:00:31Z","sessionId":"s1","cwd":"/work/demo","message":{"role":"user","content":"meta"}}
{"type":"assistant","timestamp":"2026-05-04T14:05:00Z","sessionId":"s1","cwd":"/work/demo","message":{"id":"m2","model":"claude-test-1","usage":{"input_tokens":5,"output_tokens":5},"content":[{"type":"tool_use","name":"Write","input":{"file_path":"b.ts","content":"x\ny\nz"}},{"type":"tool_use","name":"MultiEdit","input":{"edits":[{"old_string":"q","new_string":"q\nr"}]}}]}}
garbage line
{"type":"assistant","timestamp":"2025-12-31T12:00:00Z","sessionId":"s1","cwd":"/work/demo","message":{"id":"m0","model":"claude-test-1","usage":{"input_tokens":1,"output_tokens":1}}}
```

`test/fixtures/claude/projects/demo/sess-1/subagents/agent-a.jsonl`:

```
{"type":"assistant","isSidechain":true,"timestamp":"2026-05-04T14:02:00Z","sessionId":"s1","cwd":"/work/demo","message":{"id":"m9","model":"claude-test-2","usage":{"input_tokens":7,"output_tokens":3}}}
```

- [ ] **Step 2: Failing test**

```ts
// test/claude.test.ts
import { it, expect } from 'vitest';
import { join } from 'node:path';
import { readClaude } from '../src/readers/claude.js';
import { ProjectResolver } from '../src/project.js';
import type { Event, SourceStatus } from '../src/types.js';

const dir = join(import.meta.dirname, 'fixtures', 'claude');
const cfg = { roots: [], configDirs: [], emails: [], tags: { folders: {}, repos: {} } };

it('reads turns, prompts, deduped tokens, edits and nested subagents', async () => {
  const statuses: SourceStatus[] = [];
  const ev: Event[] = [];
  for await (const e of readClaude([{ path: dir, tag: 'personal', label: 'main' }], 2026, 'UTC', new ProjectResolver(cfg), statuses)) ev.push(e);
  const turns = ev.filter((e) => e.kind === 'turn');
  const prompts = turns.filter((t) => t.kind === 'turn' && t.prompt);
  expect(prompts).toHaveLength(1);
  const tokIn = turns.reduce((a, t) => a + (t.kind === 'turn' ? t.tokensIn ?? 0 : 0), 0);
  const tokOut = turns.reduce((a, t) => a + (t.kind === 'turn' ? t.tokensOut ?? 0 : 0), 0);
  expect(tokIn).toBe(100 + 10 + 5 + 7);     // m1 once (fresh + cache write, no cache read), m2, m9
  expect(tokOut).toBe(50 + 5 + 3);
  const edits = ev.filter((e) => e.kind === 'edit');
  expect(edits.reduce((a, e) => a + (e.kind === 'edit' ? e.linesAdded : 0), 0)).toBe(4 + 3 + 2);
  expect(edits.reduce((a, e) => a + (e.kind === 'edit' ? e.linesDeleted : 0), 0)).toBe(2 + 1);
  expect(ev.some((e) => 'at' in e && e.at.startsWith('2025'))).toBe(false);
  expect(statuses[0]).toMatchObject({ name: 'claude:main', status: 'read', badLines: 1, earliest: '2026-05-04T14:00:00.000Z' });
});

it('an excluded config folder yields no events and reports excluded', async () => {
  const statuses: SourceStatus[] = [];
  const ev = [];
  for await (const e of readClaude([{ path: dir, tag: 'excluded', label: 'work' }], 2026, 'UTC', new ProjectResolver(cfg), statuses)) ev.push(e);
  expect(ev).toHaveLength(0);
  expect(statuses[0].status).toBe('excluded');
});
```

Run: `npx vitest run test/claude.test.ts` — Expected: FAIL (module missing).

- [ ] **Step 3: Implement**

```ts
// src/readers/claude.ts
import { readdirSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import type { Event, SourceStatus, Tag } from '../types.js';
import type { Config } from '../config.js';
import type { ProjectResolver } from '../project.js';
import { readJsonl, str, num, obj, validIso } from './jsonl.js';
import { inYear } from '../crunch/time.js';

export interface ClaudeDir { path: string; tag: Tag; label: string }

export function claudeDirs(cfg: Config): ClaudeDir[] {
  const seen = new Set<string>();
  const out: ClaudeDir[] = [];
  const add = (p: string, label: string) => {
    const key = p.toLowerCase();
    if (seen.has(key) || !existsSync(join(p, 'projects'))) return;
    seen.add(key);
    const tag = Object.entries(cfg.tags.folders).find(([f]) => key.startsWith(f.toLowerCase()))?.[1] ?? 'personal';
    out.push({ path: p, tag, label });
  };
  add(join(homedir(), '.claude'), '.claude');
  if (process.env.CLAUDE_CONFIG_DIR) add(process.env.CLAUDE_CONFIG_DIR, 'CLAUDE_CONFIG_DIR');
  cfg.configDirs.forEach((d, i) => add(d, `config-dir-${i + 1}`));
  return out;
}

function* walk(dir: string): Generator<string> {
  let entries: string[];
  try { entries = readdirSync(dir); } catch { return; }
  for (const name of entries) {
    const p = join(dir, name);
    let s; try { s = statSync(p); } catch { continue; }
    if (s.isDirectory()) yield* walk(p);
    else if (name.endsWith('.jsonl')) yield p;
  }
}

const countLines = (s: unknown) => (typeof s === 'string' && s.length ? s.split('\n').length : 0);

function editLines(part: Record<string, unknown>): { added: number; deleted: number } | undefined {
  const input = obj(part, 'input');
  if (!input) return undefined;
  switch (str(part, 'name')) {
    case 'Edit': return { added: countLines(input.new_string), deleted: countLines(input.old_string) };
    case 'Write': return { added: countLines(input.content), deleted: 0 };
    case 'MultiEdit': {
      const edits = Array.isArray(input.edits) ? input.edits : [];
      return edits.reduce<{ added: number; deleted: number }>((a, e) => ({
        added: a.added + countLines((e as Record<string, unknown>).new_string),
        deleted: a.deleted + countLines((e as Record<string, unknown>).old_string) }), { added: 0, deleted: 0 });
    }
    default: return undefined;
  }
}

function isPrompt(d: Record<string, unknown>): boolean {
  if (d.isMeta === true) return false;
  const content = obj(d, 'message')?.content;
  if (typeof content === 'string') return content.trim().length > 0;
  if (!Array.isArray(content)) return false;
  const types = content.map((p) => str(p, 'type'));
  return types.includes('text') && !types.includes('tool_result');
}

export async function* readClaude(dirs: ClaudeDir[], year: number, tz: string, projects: ProjectResolver,
  statuses: SourceStatus[]): AsyncGenerator<Event> {
  for (const dir of dirs) {
    const status: SourceStatus = { name: `claude:${dir.label}`, status: 'read', events: 0, badLines: 0 };
    statuses.push(status);
    if (dir.tag === 'excluded') { status.status = 'excluded'; continue; }
    const seenMsg = new Set<string>();
    const counter = { bad: 0 };
    try {
      for (const file of walk(join(dir.path, 'projects'))) {
        for await (const d of readJsonl(file, counter)) {
          const type = str(d, 'type');
          if (type !== 'user' && type !== 'assistant') continue;
          const at = validIso(str(d, 'timestamp'));
          if (!at || !inYear(at, year, tz)) continue;
          const session = str(d, 'sessionId') ?? file;
          const project = projects.resolve(str(d, 'cwd'), dir.tag);
          if (project.tag === 'excluded') continue;
          const msg = obj(d, 'message');
          const base = { agent: 'claude' as const, session, at, project };
          if (type === 'user') {
            if (!isPrompt(d)) continue;
            yield { kind: 'turn', ...base, prompt: true, key: `claude:${session}:u:${at}` };
          } else {
            const id = str(msg, 'id') ?? `${session}:${at}`;
            const first = !seenMsg.has(id);
            seenMsg.add(id);
            const usage = obj(msg, 'usage');
            yield { kind: 'turn', ...base, prompt: false, model: str(msg, 'model'), key: `claude:${session}:a:${id}:${at}`,
              tokensIn: first && usage ? num(usage, 'input_tokens') + num(usage, 'cache_creation_input_tokens') : 0,
              tokensOut: first && usage ? num(usage, 'output_tokens') : 0 };
            // A streamed message repeats its tool_use parts on every line: edits count on the first line only.
            const content = first && Array.isArray(msg?.content) ? msg.content : [];
            for (let i = 0; i < content.length; i++) {
              const part = content[i] as Record<string, unknown>;
              if (str(part, 'type') !== 'tool_use') continue;
              const l = editLines(part);
              if (l && (l.added || l.deleted))
                yield { kind: 'edit', ...base, linesAdded: l.added, linesDeleted: l.deleted, key: `claude:${session}:e:${id}:${i}` };
            }
          }
          status.events++;
          if (!status.earliest || at < status.earliest) status.earliest = at;
        }
      }
    } catch (e) {
      status.status = 'failed';
      status.error = (e as Error).constructor.name;
    }
    status.badLines = counter.bad;
  }
}
```

Edits Claude Code's own tool calls made are counted whether or not the user accepted them; the card labels the share "about", and the spec's cap at 100% holds.

- [ ] **Step 4: Run** — `npx vitest run test/claude.test.ts` — Expected: PASS (2 tests).

- [ ] **Step 5: Commit** — `git add src/readers/claude.ts test/claude.test.ts test/fixtures/claude && git commit -m "feat: Claude Code reader with deduped usage, prompts, edits"`

---

### Task 5: Codex and Antigravity readers

**Files:**
- Create: `src/readers/codex.ts`, `src/readers/antigravity.ts`, fixtures under `test/fixtures/codex/` and `test/fixtures/antigravity/`
- Test: `test/codex.test.ts`, `test/antigravity.test.ts`

**Interfaces:**
- Consumes: Tasks 2-3.
- Produces: `readCodex(homes: string[], year, tz, projects, statuses): AsyncGenerator<Event>`, `codexHomes(): string[]`; `readAntigravity(home: string | undefined, year, tz, projects, statuses): AsyncGenerator<Event>`, `antigravityHome(): string | undefined`.

Codex facts (Sanduhr `CodexTurnReader`, `CodexBurnSource`): `$CODEX_HOME` or `~/.codex`, files `sessions/**/rollout-*.jsonl`. Lines `{timestamp, type, payload}`. `session_meta` and `turn_context` carry `payload.cwd`; `turn_context` carries `payload.model`. A `session_meta` with `parent_thread_id` or `forked_from_id` marks a sub-agent rollout: its turns still count tokens but it is the same session as its parent for hours (use the parent id as session when present). `event_msg` with `payload.type` `user_message` is a prompt; `token_count` has `payload.info.total_token_usage` (`input_tokens`, `cached_input_tokens`, `cache_write_input_tokens`, `output_tokens`): count the change since the previous reading in the file; a repeated reading counts zero; a total that drops counts `payload.info.last_token_usage`. Fresh input = `input_tokens - cached_input_tokens`, plus `cache_write_input_tokens`.

Antigravity facts (Sanduhr `AntigravityTurnReader`, `AntigravityBurnSource`): home `~/.gemini/antigravity-cli`; transcripts at `brain/<conversation_id>/.system_generated/logs/transcript.jsonl` (never `transcript_full.jsonl`, which repeats tokens). Lines carry `type` and `created_at`; `USER_INPUT` is a prompt; any line with `input_tokens` or `output_tokens` is a turn with tokens (`input_tokens`, `output_tokens`; `cache_read_tokens` is not counted). The transcript names no model: model is `antigravity`. Project path comes from `conversation_summaries.db` (SQLite), table with `conversation_id` and `workspace_uris` (a JSON array; first `file:` URI). Read it with `node:sqlite` read-only; if unreadable, project is `unknown`. No edits are recorded.

- [ ] **Step 1: Fixtures**

`test/fixtures/codex/sessions/2026/10/01/rollout-a.jsonl`:

```
{"timestamp":"2026-10-01T09:00:00Z","type":"session_meta","payload":{"id":"c1","cwd":"/work/demo"}}
{"timestamp":"2026-10-01T09:00:01Z","type":"turn_context","payload":{"cwd":"/work/demo","model":"codex-test"}}
{"timestamp":"2026-10-01T09:00:02Z","type":"event_msg","payload":{"type":"user_message","message":"x"}}
{"timestamp":"2026-10-01T09:01:00Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":1000,"cached_input_tokens":600,"output_tokens":200},"last_token_usage":{"input_tokens":1000,"cached_input_tokens":600,"output_tokens":200}}}}
{"timestamp":"2026-10-01T09:01:05Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":1000,"cached_input_tokens":600,"output_tokens":200},"last_token_usage":{"input_tokens":1000,"cached_input_tokens":600,"output_tokens":200}}}}
{"timestamp":"2026-10-01T09:03:00Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":1500,"cached_input_tokens":700,"output_tokens":260},"last_token_usage":{"input_tokens":500,"cached_input_tokens":100,"output_tokens":60}}}}
{"timestamp":"2026-10-01T09:04:00Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":10,"cached_input_tokens":0,"output_tokens":5},"last_token_usage":{"input_tokens":10,"cached_input_tokens":0,"output_tokens":5}}}}
```

Antigravity: build the fixture in the test (the SQLite file is created at test time with `node:sqlite`, so no binary is committed). Transcript `brain/conv-1/.system_generated/logs/transcript.jsonl`:

```
{"type":"USER_INPUT","created_at":"2026-11-02T20:00:00Z"}
{"type":"PLANNER_RESPONSE","status":"DONE","created_at":"2026-11-02T20:00:30Z","input_tokens":300,"output_tokens":40,"cache_read_tokens":5000}
```

- [ ] **Step 2: Failing tests**

```ts
// test/codex.test.ts
import { it, expect } from 'vitest';
import { join } from 'node:path';
import { readCodex } from '../src/readers/codex.js';
import { ProjectResolver } from '../src/project.js';
import type { Event, SourceStatus } from '../src/types.js';

const cfg = { roots: [], configDirs: [], emails: [], tags: { folders: {}, repos: {} } };

it('counts token deltas, ignores repeats, handles a reset, finds prompts and model', async () => {
  const st: SourceStatus[] = [];
  const ev: Event[] = [];
  for await (const e of readCodex([join(import.meta.dirname, 'fixtures', 'codex')], 2026, 'UTC', new ProjectResolver(cfg), st)) ev.push(e);
  const turns = ev.filter((e): e is Extract<Event, { kind: 'turn' }> => e.kind === 'turn');
  expect(turns.filter((t) => t.prompt)).toHaveLength(1);
  // 1st: fresh 400 out 200; repeat: 0; delta: fresh (500-100)=400 out 60; reset: last -> fresh 10 out 5
  expect(turns.reduce((a, t) => a + (t.tokensIn ?? 0), 0)).toBe(400 + 400 + 10);
  expect(turns.reduce((a, t) => a + (t.tokensOut ?? 0), 0)).toBe(200 + 60 + 5);
  expect(turns.find((t) => !t.prompt)?.model).toBe('codex-test');
  expect(st[0]).toMatchObject({ name: 'codex', status: 'read' });
});
```

```ts
// test/antigravity.test.ts
import { it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { readAntigravity } from '../src/readers/antigravity.js';
import { ProjectResolver } from '../src/project.js';
import type { Event, SourceStatus } from '../src/types.js';

const cfg = { roots: [], configDirs: [], emails: [], tags: { folders: {}, repos: {} } };

it('reads prompts and tokens, maps the project from the summaries db', async () => {
  const home = mkdtempSync(join(tmpdir(), 'cw-agy-'));
  const logs = join(home, 'brain', 'conv-1', '.system_generated', 'logs');
  mkdirSync(logs, { recursive: true });
  writeFileSync(join(logs, 'transcript.jsonl'),
    '{"type":"USER_INPUT","created_at":"2026-11-02T20:00:00Z"}\n' +
    '{"type":"PLANNER_RESPONSE","status":"DONE","created_at":"2026-11-02T20:00:30Z","input_tokens":300,"output_tokens":40,"cache_read_tokens":5000}\n');
  writeFileSync(join(logs, 'transcript_full.jsonl'), '{"type":"PLANNER_RESPONSE","created_at":"2026-11-02T20:00:30Z","input_tokens":999,"output_tokens":999}\n');
  const proj = join(home, 'proj-x');
  mkdirSync(proj);
  const db = new DatabaseSync(join(home, 'conversation_summaries.db'));
  db.exec('CREATE TABLE conversation_summaries (conversation_id TEXT, workspace_uris TEXT)');
  db.prepare('INSERT INTO conversation_summaries VALUES (?, ?)').run('conv-1', JSON.stringify([`file:///${proj.replace(/\\/g, '/')}`]));
  db.close();
  const st: SourceStatus[] = [];
  const ev: Event[] = [];
  for await (const e of readAntigravity(home, 2026, 'UTC', new ProjectResolver(cfg), st)) ev.push(e);
  const turns = ev.filter((e): e is Extract<Event, { kind: 'turn' }> => e.kind === 'turn');
  expect(turns.filter((t) => t.prompt)).toHaveLength(1);
  expect(turns.reduce((a, t) => a + (t.tokensIn ?? 0), 0)).toBe(300);
  expect(turns[0].project.name).toBe('proj-x');
  expect(turns.find((t) => !t.prompt)?.model).toBe('antigravity');
});
```

Before writing `readAntigravity`, open a real `conversation_summaries.db` read-only (`sqlite3 <db> .schema` or `node -e` with `node:sqlite`) and confirm the table name. If it is not `conversation_summaries`, change both the fixture and the reader's query to the real name; the reader queries `SELECT conversation_id, workspace_uris FROM <table>`.

Run both — Expected: FAIL (modules missing).

- [ ] **Step 3: Implement Codex**

```ts
// src/readers/codex.ts
import { readdirSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import type { Event, SourceStatus } from '../types.js';
import type { ProjectResolver } from '../project.js';
import { readJsonl, str, num, obj, validIso } from './jsonl.js';
import { inYear } from '../crunch/time.js';

export function codexHomes(): string[] {
  const c = [process.env.CODEX_HOME, join(homedir(), '.codex')].filter((p): p is string => !!p && existsSync(join(p, 'sessions')));
  return [...new Set(c.map((p) => p.toLowerCase()))].map((l) => c.find((p) => p.toLowerCase() === l)!);
}

function* rollouts(dir: string): Generator<string> {
  let names: string[]; try { names = readdirSync(dir); } catch { return; }
  for (const n of names) {
    const p = join(dir, n);
    let s; try { s = statSync(p); } catch { continue; }
    if (s.isDirectory()) yield* rollouts(p);
    else if (n.startsWith('rollout-') && n.endsWith('.jsonl')) yield p;
  }
}

interface Usage { input: number; cached: number; write: number; output: number }
const usage = (o: Record<string, unknown> | undefined): Usage | undefined => o && {
  input: num(o, 'input_tokens'), cached: num(o, 'cached_input_tokens'), write: num(o, 'cache_write_input_tokens'), output: num(o, 'output_tokens') };
const fresh = (u: Usage) => Math.max(0, u.input - u.cached) + u.write;

export async function* readCodex(homes: string[], year: number, tz: string, projects: ProjectResolver,
  statuses: SourceStatus[]): AsyncGenerator<Event> {
  const status: SourceStatus = { name: 'codex', status: homes.length ? 'read' : 'not-found', events: 0, badLines: 0 };
  statuses.push(status);
  const counter = { bad: 0 };
  try {
    for (const home of homes) for (const file of rollouts(join(home, 'sessions'))) {
      let cwd: string | undefined, model: string | undefined, session = file;
      let prev: Usage | undefined;
      let n = 0;
      for await (const d of readJsonl(file, counter)) {
        n++;
        const p = obj(d, 'payload');
        const type = str(d, 'type');
        if (type === 'session_meta') {
          cwd = str(p, 'cwd') ?? cwd;
          session = str(p, 'parent_thread_id') ?? str(p, 'forked_from_id') ?? str(p, 'id') ?? session;
          continue;
        }
        if (type === 'turn_context') { cwd = str(p, 'cwd') ?? cwd; model = str(p, 'model') ?? model; continue; }
        if (type !== 'event_msg') continue;
        const at = validIso(str(d, 'timestamp'));
        if (!at) continue;
        const pt = str(p, 'type');
        let ev: Event | undefined;
        const project = projects.resolve(cwd, 'personal');
        if (project.tag === 'excluded') continue;
        if (pt === 'user_message') {
          ev = { kind: 'turn', agent: 'codex', session, at, project, prompt: true, key: `codex:${file}:${n}` };
        } else if (pt === 'token_count') {
          const info = obj(p, 'info');
          const total = usage(obj(info, 'total_token_usage'));
          const last = usage(obj(info, 'last_token_usage'));
          if (!total) continue;
          let delta: Usage;
          if (!prev) delta = total;
          else if (total.input < prev.input || total.output < prev.output) delta = last ?? total;
          else delta = { input: total.input - prev.input, cached: total.cached - prev.cached, write: total.write - prev.write, output: total.output - prev.output };
          prev = total;
          ev = { kind: 'turn', agent: 'codex', session, at, project, prompt: false, model, key: `codex:${file}:${n}`,
            tokensIn: fresh(delta), tokensOut: delta.output };
        }
        if (!ev || !inYear(at, year, tz)) continue;
        status.events++;
        if (!status.earliest || at < status.earliest) status.earliest = at;
        yield ev;
      }
    }
  } catch (e) { status.status = 'failed'; status.error = (e as Error).constructor.name; }
  status.badLines = counter.bad;
}
```

- [ ] **Step 4: Implement Antigravity**

```ts
// src/readers/antigravity.ts
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import type { Event, SourceStatus } from '../types.js';
import type { ProjectResolver } from '../project.js';
import { readJsonl, str, num, validIso } from './jsonl.js';
import { inYear } from '../crunch/time.js';

export function antigravityHome(): string | undefined {
  const h = join(homedir(), '.gemini', 'antigravity-cli');
  return existsSync(join(h, 'brain')) ? h : undefined;
}

async function workspaces(home: string): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  try {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(join(home, 'conversation_summaries.db'), { readOnly: true });
    const rows = db.prepare('SELECT conversation_id, workspace_uris FROM conversation_summaries').all() as
      { conversation_id: string; workspace_uris: string | null }[];
    db.close();
    for (const r of rows) {
      try {
        const first = (JSON.parse(r.workspace_uris ?? '[]') as unknown[])[0];
        if (typeof first === 'string' && first.startsWith('file:')) map.set(r.conversation_id, fileURLToPath(first));
      } catch { /* bad row */ }
    }
  } catch { /* unreadable db: projects stay unknown */ }
  return map;
}

export async function* readAntigravity(home: string | undefined, year: number, tz: string, projects: ProjectResolver,
  statuses: SourceStatus[]): AsyncGenerator<Event> {
  const status: SourceStatus = { name: 'antigravity', status: home ? 'read' : 'not-found', events: 0, badLines: 0 };
  statuses.push(status);
  if (!home) return;
  const counter = { bad: 0 };
  try {
    const ws = await workspaces(home);
    for (const conv of readdirSync(join(home, 'brain'))) {
      const file = join(home, 'brain', conv, '.system_generated', 'logs', 'transcript.jsonl');
      if (!existsSync(file)) continue;
      const project = projects.resolve(ws.get(conv), 'personal');
      if (project.tag === 'excluded') continue;
      let n = 0;
      for await (const d of readJsonl(file, counter)) {
        n++;
        const at = validIso(str(d, 'created_at'));
        if (!at || !inYear(at, year, tz)) continue;
        const base = { agent: 'antigravity' as const, session: conv, at, project, key: `agy:${conv}:${n}` };
        let ev: Event | undefined;
        if (str(d, 'type') === 'USER_INPUT') ev = { kind: 'turn', ...base, prompt: true };
        else if ('input_tokens' in d || 'output_tokens' in d)
          ev = { kind: 'turn', ...base, prompt: false, model: 'antigravity', tokensIn: num(d, 'input_tokens'), tokensOut: num(d, 'output_tokens') };
        if (!ev) continue;
        status.events++;
        if (!status.earliest || at < status.earliest) status.earliest = at;
        yield ev;
      }
    }
  } catch (e) { status.status = 'failed'; status.error = (e as Error).constructor.name; }
  status.badLines = counter.bad;
}
```

- [ ] **Step 5: Run** — `npx vitest run test/codex.test.ts test/antigravity.test.ts` — Expected: PASS.

- [ ] **Step 6: Commit** — `git add src/readers/codex.ts src/readers/antigravity.ts test/codex.test.ts test/antigravity.test.ts test/fixtures/codex && git commit -m "feat: Codex and Antigravity CLI readers"`

---

### Task 6: Git reader

**Files:**
- Create: `src/readers/git.ts`
- Test: `test/git.test.ts`

**Interfaces:**
- Consumes: `ProjectResolver` (roots it collected plus `addRoot`), `Config.emails`, `Config.roots`.
- Produces: `discoverRepos(roots: string[], depth = 3): string[]`; `readGit(repos: string[], emails: string[], year: number, tz: string, projects: ProjectResolver, statuses: SourceStatus[]): AsyncGenerator<Event>`; `defaultEmails(): string[]`; exported `isExcludedPath(path: string): boolean` and `IMPORT_CAP = 5000`.

Rules: commits by the user's emails only (case-insensitive), `--no-merges`, all refs (`--all`) so unmerged branches count, deduped by SHA within the run. Excluded paths: binary rows (`-\t-`), lockfiles, generated or vendored paths, and paths whose `.gitattributes` mark `filter=lfs` or `linguist-generated`. A commit over `IMPORT_CAP` counted added lines is emitted with `excludedAsImport: true`. PRs: GitHub merge commits by anyone (`Merge pull request #`) whose second parent includes a user commit is overkill: count merge commits whose subject starts `Merge pull request #` in repos the user committed to that year, plus non-merge user commits whose subject ends `(#<n>)` (squash merges). Tags: annotated or lightweight tags dated in the year, in repos the user committed to.

- [ ] **Step 1: Failing test**

```ts
// test/git.test.ts
import { it, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { makeRepo, lines } from './helpers/gitrepo.js';
import { readGit, discoverRepos, isExcludedPath } from '../src/readers/git.js';
import { ProjectResolver } from '../src/project.js';
import type { Event, SourceStatus } from '../src/types.js';

const cfg = { roots: [], configDirs: [], emails: [], tags: { folders: {}, repos: {} } };

it('counts the user\'s lines with exclusions, flags imports, finds tags and squash PRs', async () => {
  const t = mkdtempSync(join(tmpdir(), 'cw-git-'));
  const repo = makeRepo(join(t, 'code', 'demo-app'), [
    { at: '2025-12-30T10:00:00Z', email: 'me@example.com', files: { 'old.ts': lines(50) } },
    { at: '2026-02-01T10:00:00Z', email: 'ME@example.com', files: { 'src/a.ts': lines(10), 'package-lock.json': lines(4000) } },
    { at: '2026-02-02T10:00:00Z', email: 'other@example.com', files: { 'src/b.ts': lines(99) } },
    { at: '2026-02-03T10:00:00Z', email: 'me@example.com', files: { 'dist/app.js': lines(300), 'gen/x.ts': lines(20), 'src/c.ts': lines(5) }, message: 'feat: c (#12)', tag: 'v1.0.0' },
    { at: '2026-02-04T10:00:00Z', email: 'me@example.com', files: { 'vendor/big.ts': lines(10), 'src/import.ts': lines(6000) } },
  ], 'gen/** linguist-generated\n');
  expect(discoverRepos([join(t, 'code')])).toHaveLength(1);
  const st: SourceStatus[] = [];
  const ev: Event[] = [];
  for await (const e of readGit([repo], ['me@example.com'], 2026, 'UTC', new ProjectResolver(cfg), st)) ev.push(e);
  const commits = ev.filter((e): e is Extract<Event, { kind: 'commit' }> => e.kind === 'commit');
  expect(commits).toHaveLength(3);
  const counted = commits.filter((c) => !c.excludedAsImport);
  // src/a.ts 10 + src/c.ts 5. Lockfile, dist/, gen/ (linguist-generated), other author, 2025 commit: not counted.
  expect(counted.reduce((a, c) => a + c.added, 0)).toBe(10 + 5);
  expect(commits.filter((c) => c.excludedAsImport)).toHaveLength(1);
  expect(ev.filter((e) => e.kind === 'pr')).toHaveLength(1);
  expect(ev.filter((e) => e.kind === 'tag')).toHaveLength(1);
});

it('path exclusions', () => {
  for (const p of ['yarn.lock', 'a/pnpm-lock.yaml', 'Cargo.lock', 'node_modules/x.js', 'build/out.js', 'x.min.js', 'Foo.g.cs', 'vendor/a.go'])
    expect(isExcludedPath(p)).toBe(true);
  expect(isExcludedPath('src/lockfile-reader.ts')).toBe(false);
});
```

Run: `npx vitest run test/git.test.ts` — Expected: FAIL (module missing).

- [ ] **Step 2: Implement**

```ts
// src/readers/git.ts
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Event, SourceStatus } from '../types.js';
import type { ProjectResolver } from '../project.js';
import { inYear } from '../crunch/time.js';

export const IMPORT_CAP = 5000;
const LOCKFILES = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|poetry\.lock|Pipfile\.lock|uv\.lock|composer\.lock|Gemfile\.lock|go\.sum|packages\.lock\.json|[^/]+\.lock)$/i;
const GENERATED = /(^|\/)(dist|build|out|vendor|node_modules|\.next|coverage|target|bin|obj)\/|\.min\.(js|css)$|\.g\.cs$|\.designer\.cs$|\.map$/i;
export const isExcludedPath = (p: string) => LOCKFILES.test(p) || GENERATED.test(p);

const git = (cwd: string, args: string[], input?: string) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, input, stdio: ['pipe', 'pipe', 'ignore'] });

export function defaultEmails(): string[] {
  try { return [git(process.cwd(), ['config', '--global', 'user.email']).trim().toLowerCase()].filter(Boolean); }
  catch { return []; }
}

export function discoverRepos(roots: string[], depth = 3): string[] {
  const out: string[] = [];
  const visit = (d: string, left: number) => {
    if (existsSync(join(d, '.git'))) { out.push(d); return; }
    if (left === 0) return;
    let names: string[]; try { names = readdirSync(d); } catch { return; }
    for (const n of names) {
      if (n.startsWith('.') || n === 'node_modules') continue;
      const p = join(d, n);
      try { if (statSync(p).isDirectory()) visit(p, left - 1); } catch { /* skip */ }
    }
  };
  roots.forEach((r) => visit(r, depth));
  return out;
}

function attrExcluded(repo: string, paths: string[]): Set<string> {
  const out = new Set<string>();
  if (!paths.length) return out;
  try {
    const raw = git(repo, ['check-attr', '-z', 'filter', 'linguist-generated', '--stdin'], paths.join('\0') + '\0');
    const f = raw.split('\0');
    for (let i = 0; i + 2 < f.length; i += 3) {
      const [path, attr, value] = [f[i], f[i + 1], f[i + 2]];
      if ((attr === 'filter' && value === 'lfs') || (attr === 'linguist-generated' && (value === 'set' || value === 'true'))) out.add(path);
    }
  } catch { /* no attributes */ }
  return out;
}

export async function* readGit(repos: string[], emails: string[], year: number, tz: string, projects: ProjectResolver,
  statuses: SourceStatus[]): AsyncGenerator<Event> {
  const status: SourceStatus = { name: 'git', status: repos.length ? 'read' : 'not-found', events: 0, badLines: 0 };
  statuses.push(status);
  const mine = new Set(emails.map((e) => e.toLowerCase()));
  const seen = new Set<string>();
  const since = `${year - 1}-12-30`, until = `${year + 1}-01-02`;   // widened; inYear() trims by local time
  const emit = (e: Event & { at: string }) => {
    status.events++;
    if (!status.earliest || e.at < status.earliest) status.earliest = e.at;
    return e;
  };
  for (const repo of repos) {
    const project = projects.resolve(repo, 'personal');
    if (project.tag === 'excluded') continue;
    let raw: string;
    try {
      raw = git(repo, ['log', '--all', '--no-merges', '--numstat', '--no-renames', `--since=${since}`, `--until=${until}`,
        '--format=%x1e%H%x1f%aI%x1f%ae%x1f%s']);
    } catch (e) { status.status = 'failed'; status.error = (e as Error).constructor.name; continue; }
    const commits = raw.split('\x1e').slice(1).map((block) => {
      const [head, ...rest] = block.split('\n');
      const [sha, at, email, subject] = head.split('\x1f');
      const files = rest.filter(Boolean).map((l) => l.split('\t')).filter((p) => p.length === 3);
      return { sha, at: new Date(at).toISOString(), email: email.toLowerCase(), subject, files };
    }).filter((c) => mine.has(c.email) && inYear(c.at, year, tz) && !seen.has(c.sha));
    if (!commits.length) continue;
    const allPaths = [...new Set(commits.flatMap((c) => c.files.map((f) => f[2])))];
    const attr = attrExcluded(repo, allPaths);
    for (const c of commits) {
      seen.add(c.sha);
      let added = 0, deleted = 0;
      for (const [a, d, p] of c.files) {
        if (a === '-' || isExcludedPath(p) || attr.has(p)) continue;
        added += Number(a); deleted += Number(d);
      }
      yield emit({ kind: 'commit', sha: c.sha, at: c.at, project, added, deleted, excludedAsImport: added > IMPORT_CAP, files: c.files.length });
      if (/\(#\d+\)\s*$/.test(c.subject)) yield emit({ kind: 'pr', sha: c.sha, at: c.at, project });
    }
    try {
      const merges = git(repo, ['log', '--all', '--merges', `--since=${since}`, `--until=${until}`, '--format=%H%x1f%aI%x1f%s']);
      for (const l of merges.split('\n').filter(Boolean)) {
        const [sha, at, subject] = l.split('\x1f');
        const iso = new Date(at).toISOString();
        if (subject.startsWith('Merge pull request #') && inYear(iso, year, tz) && !seen.has(sha)) {
          seen.add(sha);
          yield emit({ kind: 'pr', sha, at: iso, project });
        }
      }
      const tags = git(repo, ['for-each-ref', 'refs/tags', '--format=%(refname:short)%1f%(creatordate:iso-strict)']);
      for (const l of tags.split('\n').filter(Boolean)) {
        const [name, at] = l.split('\x1f');
        const iso = new Date(at).toISOString();
        if (inYear(iso, year, tz)) yield emit({ kind: 'tag', name, at: iso, project });
      }
    } catch { /* merges and tags are best effort */ }
  }
}
```

- [ ] **Step 3: Run** — Expected: PASS (2 tests).

- [ ] **Step 4: Commit** — `git add src/readers/git.ts test/git.test.ts && git commit -m "feat: git reader with lockfile, generated, LFS and import exclusions"`

---

### Task 7: Collect, merge and the `collect`, `merge`, `sources` commands

**Files:**
- Create: `src/collect.ts`, `src/merge.ts`
- Modify: `src/cli.ts` (register commands)
- Test: `test/merge.test.ts`, `test/collect.test.ts`

**Interfaces:**
- Consumes: every reader (Tasks 4-6), `loadConfig`, `ProjectResolver`.
- Produces: `collect(opts: CollectOptions): Promise<EventsFile>` where `CollectOptions = { year: number; tz: string; cfg: Config; extraRoots?: string[]; extraConfigDirs?: string[]; homes?: { claude?: ClaudeDir[]; codex?: string[]; antigravity?: string | null } }` (the `homes` override exists for tests); `mergeEvents(files: EventsFile[]): EventsFile`; `eventKey(e: Event): string`.

Collect order matters: agent readers run first so their cwds register repo roots, then git reads those roots plus `discoverRepos(cfg.roots ∪ extraRoots)`. Emails: `cfg.emails` if set, else `defaultEmails()`.

- [ ] **Step 1: Failing merge test**

```ts
// test/merge.test.ts
import { it, expect } from 'vitest';
import { mergeEvents } from '../src/merge.js';
import type { EventsFile, Event } from '../src/types.js';

const p = { id: 'p1', name: 'demo', tag: 'personal' as const };
const file = (host: string, events: Event[], earliest: string): EventsFile => ({
  version: 1, host, year: 2026, generatedAt: '2026-12-06T00:00:00Z', events,
  sources: [{ name: 'git', status: 'read', events: events.length, badLines: 0, earliest }] });

it('dedupes commits by sha and turns by key; keeps both machines\' unique events', () => {
  const c: Event = { kind: 'commit', sha: 'abc', at: '2026-03-01T10:00:00.000Z', project: p, added: 5, deleted: 0, excludedAsImport: false, files: 1 };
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
```

Run — Expected: FAIL (module missing).

- [ ] **Step 2: Implement merge**

```ts
// src/merge.ts
import type { Event, EventsFile, SourceStatus } from './types.js';

export function eventKey(e: Event): string {
  switch (e.kind) {
    case 'commit': case 'pr': return `${e.kind}:${e.sha}`;
    case 'tag': return `tag:${e.project.id}:${e.name}`;
    case 'turn': case 'edit': return `${e.kind}:${e.key}`;
    case 'usage-day': return `usage:${e.agent}:${e.day}`;
    case 'decision': return `decision:${e.at}:${e.title ?? ''}`;
  }
}

export function mergeEvents(files: EventsFile[]): EventsFile {
  if (!files.length) throw new Error('nothing to merge');
  const year = files[0].year;
  if (files.some((f) => f.year !== year)) throw new Error('cannot merge files from different years');
  const seen = new Set<string>();
  const events: Event[] = [];
  for (const f of files) for (const e of f.events) {
    const k = eventKey(e);
    if (seen.has(k)) continue;
    seen.add(k);
    events.push(e);
  }
  const sources = new Map<string, SourceStatus>();
  for (const f of files) for (const s of f.sources) {
    const prev = sources.get(s.name);
    if (!prev) { sources.set(s.name, { ...s }); continue; }
    prev.events += s.events;
    prev.badLines += s.badLines;
    if (s.status === 'read') prev.status = 'read';
    if (s.earliest && (!prev.earliest || s.earliest < prev.earliest)) prev.earliest = s.earliest;
  }
  return { version: 1, host: [...new Set(files.map((f) => f.host))].sort().join('+'), year,
    generatedAt: new Date().toISOString(), sources: [...sources.values()], events };
}
```

Same-name sources across machines merge into one row (`claude:.claude` on two machines becomes one row with summed counts); that keeps the sources line short.

- [ ] **Step 3: Failing collect test** (fixtures from Tasks 4-6, no real home folders)

```ts
// test/collect.test.ts
import { it, expect } from 'vitest';
import { join } from 'node:path';
import { collect } from '../src/collect.js';

it('runs every reader and never touches the real home folders', async () => {
  const fx = join(import.meta.dirname, 'fixtures');
  const f = await collect({
    year: 2026, tz: 'UTC',
    cfg: { roots: [], configDirs: [], emails: ['me@example.com'], tags: { folders: {}, repos: {} } },
    homes: { claude: [{ path: join(fx, 'claude'), tag: 'personal', label: 'main' }], codex: [join(fx, 'codex')], antigravity: null },
  });
  expect(f.version).toBe(1);
  expect(f.sources.map((s) => s.name)).toEqual(['claude:main', 'codex', 'antigravity', 'git']);
  expect(f.events.some((e) => e.kind === 'turn' && e.agent === 'claude')).toBe(true);
  expect(f.events.some((e) => e.kind === 'turn' && e.agent === 'codex')).toBe(true);
});
```

- [ ] **Step 4: Implement collect and the commands**

```ts
// src/collect.ts
import { hostname } from 'node:os';
import type { Event, EventsFile, SourceStatus } from './types.js';
import type { Config } from './config.js';
import { ProjectResolver } from './project.js';
import { readClaude, claudeDirs, type ClaudeDir } from './readers/claude.js';
import { readCodex, codexHomes } from './readers/codex.js';
import { readAntigravity, antigravityHome } from './readers/antigravity.js';
import { readGit, discoverRepos, defaultEmails } from './readers/git.js';

export interface CollectOptions {
  year: number; tz: string; cfg: Config; extraRoots?: string[]; extraConfigDirs?: string[];
  homes?: { claude?: ClaudeDir[]; codex?: string[]; antigravity?: string | null };
  extraReaders?: ((ctx: { year: number; tz: string; projects: ProjectResolver; statuses: SourceStatus[] }) => AsyncGenerator<Event>)[];
}

export async function collect(o: CollectOptions): Promise<EventsFile> {
  const cfg = { ...o.cfg, configDirs: [...o.cfg.configDirs, ...(o.extraConfigDirs ?? [])] };
  const projects = new ProjectResolver(cfg);
  const statuses: SourceStatus[] = [];
  const events: Event[] = [];
  const drain = async (g: AsyncGenerator<Event>) => { for await (const e of g) events.push(e); };
  await drain(readClaude(o.homes?.claude ?? claudeDirs(cfg), o.year, o.tz, projects, statuses));
  await drain(readCodex(o.homes?.codex ?? codexHomes(), o.year, o.tz, projects, statuses));
  await drain(readAntigravity(o.homes?.antigravity === null ? undefined : o.homes?.antigravity ?? antigravityHome(), o.year, o.tz, projects, statuses));
  for (const r of discoverRepos([...cfg.roots, ...(o.extraRoots ?? [])])) projects.addRoot(r);
  const emails = cfg.emails.length ? cfg.emails : defaultEmails();
  await drain(readGit(projects.repoRoots(), emails, o.year, o.tz, projects, statuses));
  for (const r of o.extraReaders ?? []) await drain(r({ year: o.year, tz: o.tz, projects, statuses }));
  return { version: 1, host: hostname().toLowerCase(), year: o.year, generatedAt: new Date().toISOString(), sources: statuses, events };
}
```

In `src/cli.ts`, register (replace the comment line in `main`):

```ts
import { readFileSync, writeFileSync } from 'node:fs';
import { loadConfig } from './config.js';
import { collect } from './collect.js';
import { mergeEvents } from './merge.js';
import type { EventsFile } from './types.js';

const tzNow = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const yearOf = (v: Record<string, unknown>) => Number(v.year ?? new Date().getFullYear());
const list = (v: unknown) => (Array.isArray(v) ? (v as string[]) : []);

commands.collect = async (_rest, v, print) => {
  const f = await collect({ year: yearOf(v), tz: tzNow(), cfg: loadConfig(), extraRoots: list(v.root), extraConfigDirs: list(v['config-dir']) });
  const out = (v.out as string) ?? `events-${f.host}-${f.year}.json`;
  writeFileSync(out, JSON.stringify(f));
  print(`Wrote ${out}: ${f.events.length} events. It holds project names and times; keep it to yourself.`);
  return 0;
};
commands.merge = async (rest, v, print) => {
  if (rest.length < 2) { print('merge needs two or more events files'); return 2; }
  const m = mergeEvents(rest.map((p) => JSON.parse(readFileSync(p, 'utf8')) as EventsFile));
  const out = (v.out as string) ?? `events-${m.host}-${m.year}.json`;
  writeFileSync(out, JSON.stringify(m));
  print(`Wrote ${out}: ${m.events.length} events from ${m.host}.`);
  return 0;
};
commands.sources = async (_rest, v, print) => {
  const f = await collect({ year: yearOf(v), tz: tzNow(), cfg: loadConfig(), extraRoots: list(v.root), extraConfigDirs: list(v['config-dir']) });
  for (const s of f.sources)
    print(`${s.name.padEnd(28)} ${s.status.padEnd(10)} ${String(s.events).padStart(8)} events  since ${s.earliest?.slice(0, 10) ?? '-'}${s.badLines ? `  (${s.badLines} unreadable lines)` : ''}`);
  print(`Tags and emails: ${'~/.coding-wrapped/config.json'}`);
  return 0;
};
```

Move `commands` to module scope so the registrations above can sit beside it.

- [ ] **Step 5: Run** — `npx vitest run` — Expected: all PASS.

- [ ] **Step 6: Commit** — `git add src/collect.ts src/merge.ts src/cli.ts test/merge.test.ts test/collect.test.ts && git commit -m "feat: collect, merge and sources commands"`

---

### Task 8: Segments, hours and interval union

**Files:**
- Modify: `src/crunch/time.ts`
- Test: `test/hours.test.ts`

**Interfaces:**
- Consumes: turn and edit events.
- Produces: `type Segment = { start: number; end: number; agent: AgentId; projectId: string }` (epoch ms); `segments(events: Event[], year: number, tz: string): Segment[]`; `union(segs: { start: number; end: number }[]): { start: number; end: number }[]`; `totalMs(intervals): number`; `minutesBy(intervals, tz, keyFn: (parts) => string): Map<string, number>`.

Rules (Global Constraints): within one agent session, consecutive activity times (turns and edits) closer than 30 minutes join one segment; a segment ends 1 minute after its last activity; segments are clipped to the local year.

- [ ] **Step 1: Failing tests**

```ts
// test/hours.test.ts
import { it, expect } from 'vitest';
import { segments, union, totalMs, minutesBy } from '../src/crunch/time.js';
import type { Event } from '../src/types.js';

const p = { id: 'p', name: 'demo', tag: 'personal' as const };
const turn = (agent: 'claude' | 'codex', session: string, at: string): Event =>
  ({ kind: 'turn', agent, session, at, project: p, prompt: false, key: `${session}${at}` });
const H = 3600_000, M = 60_000;

it('cuts idle gaps over 30 minutes and adds a minute per segment', () => {
  const s = segments([turn('claude', 'a', '2026-04-01T10:00:00Z'), turn('claude', 'a', '2026-04-01T10:29:00Z'),
    turn('claude', 'a', '2026-04-01T11:30:00Z')], 2026, 'UTC');
  expect(s).toHaveLength(2);
  expect(totalMs(union(s))).toBe(30 * M + 1 * M);
});

it('two agents at the same time count once', () => {
  const s = segments([turn('claude', 'a', '2026-04-01T10:00:00Z'), turn('claude', 'a', '2026-04-01T10:20:00Z'),
    turn('codex', 'b', '2026-04-01T10:10:00Z'), turn('codex', 'b', '2026-04-01T10:30:00Z')], 2026, 'UTC');
  expect(totalMs(union(s))).toBe(31 * M);
});

it('a session across New Year is clipped to the year, minutes land on the right local day', () => {
  const s = segments([turn('claude', 'a', '2026-12-31T23:40:00Z'), turn('claude', 'a', '2027-01-01T00:10:00Z')], 2026, 'UTC');
  expect(totalMs(union(s))).toBe(20 * M);
  const byDay = minutesBy(union(s), 'UTC', (x) => x.day);
  expect(byDay.get('2026-12-31')).toBe(20);
  expect(byDay.has('2027-01-01')).toBe(false);
});

it('union merges touching intervals', () => {
  expect(union([{ start: 0, end: H }, { start: H, end: 2 * H }, { start: 5 * H, end: 6 * H }])).toEqual([{ start: 0, end: 2 * H }, { start: 5 * H, end: 6 * H }]);
});
```

Note on the New Year test: the readers drop out-of-year events, so in practice the `00:10` turn never arrives; the segment still must clip, because a 23:59 turn's extra minute crosses midnight. The test feeds both to pin the clip.

Run — Expected: FAIL.

- [ ] **Step 2: Implement** (append to `src/crunch/time.ts`)

```ts
import type { AgentId, Event } from '../types.js';

export const IDLE_MS = 30 * 60_000;
export const TAIL_MS = 60_000;
export interface Interval { start: number; end: number }
export interface Segment extends Interval { agent: AgentId; projectId: string }

function yearBounds(year: number, tz: string): Interval {
  // Find local midnight Jan 1 of year and year+1 by searching UTC hours around them (zones are within +-14h).
  const edge = (y: number) => {
    for (let h = -15; h <= 15; h++) {
      const t = Date.UTC(y, 0, 1, 0, 0) - h * 3600_000;
      const p = localParts(t, tz);
      const prev = localParts(t - 60_000, tz);
      if (p.year === y && p.day === `${y}-01-01` && p.hour === 0 && prev.year === y - 1) return t;
    }
    // Zones with a non-hour offset: walk minutes.
    for (let m = -15 * 60; m <= 15 * 60; m++) {
      const t = Date.UTC(y, 0, 1) - m * 60_000;
      if (localParts(t, tz).year === y && localParts(t - 60_000, tz).year === y - 1) return t;
    }
    return Date.UTC(y, 0, 1);
  };
  return { start: edge(year), end: edge(year + 1) };
}

export function segments(events: Event[], year: number, tz: string): Segment[] {
  const bySession = new Map<string, { t: number[]; agent: AgentId; projectId: string }>();
  for (const e of events) {
    if (e.kind !== 'turn' && e.kind !== 'edit') continue;
    const k = `${e.agent}:${e.session}:${e.project.id}`;
    let s = bySession.get(k);
    if (!s) bySession.set(k, (s = { t: [], agent: e.agent, projectId: e.project.id }));
    s.t.push(Date.parse(e.at));
  }
  const yb = yearBounds(year, tz);
  const out: Segment[] = [];
  for (const s of bySession.values()) {
    s.t.sort((a, b) => a - b);
    let start = s.t[0], last = s.t[0];
    const push = () => {
      const seg = { start: Math.max(start, yb.start), end: Math.min(last + TAIL_MS, yb.end), agent: s.agent, projectId: s.projectId };
      if (seg.end > seg.start) out.push(seg);
    };
    for (const t of s.t.slice(1)) {
      if (t - last > IDLE_MS) { push(); start = t; }
      last = t;
    }
    push();
  }
  return out;
}

export function union(segs: Interval[]): Interval[] {
  const s = [...segs].sort((a, b) => a.start - b.start);
  const out: Interval[] = [];
  for (const x of s) {
    const top = out[out.length - 1];
    if (top && x.start <= top.end) top.end = Math.max(top.end, x.end);
    else out.push({ start: x.start, end: x.end });
  }
  return out;
}

export const totalMs = (iv: Interval[]) => iv.reduce((a, x) => a + (x.end - x.start), 0);

export function minutesBy(iv: Interval[], tz: string, key: (p: ReturnType<typeof localParts>) => string): Map<string, number> {
  const m = new Map<string, number>();
  for (const x of iv) {
    for (let t = x.start; t < x.end; t += 60_000) {
      const k = key(localParts(t, tz));
      m.set(k, (m.get(k) ?? 0) + Math.min(1, (x.end - t) / 60_000));
    }
  }
  return m;
}
```

`minutesBy` walks minute by minute: a heavy year is about 100k minutes, well under a second. If profiling says otherwise, step by hour and split at hour edges.

- [ ] **Step 3: Run** — Expected: PASS (4 tests).

- [ ] **Step 4: Commit** — `git add src/crunch/time.ts test/hours.test.ts && git commit -m "feat: session segments, idle cut, interval union"`

---

### Task 9: Metrics

**Files:**
- Create: `src/crunch/metrics.ts`, `src/crunch/types.ts`
- Test: `test/metrics.test.ts`

**Interfaces:**
- Consumes: Task 8.
- Produces: `computeMetrics(f: EventsFile, tz: string): Metrics` with the `Metrics` type in `src/crunch/types.ts` (below). Task 10 turns `Metrics` into cards; Task 11 scores archetypes from `Metrics`.

```ts
// src/crunch/types.ts
import type { AgentId, SourceStatus, Tag } from '../types.js';

export interface NamedProject { id: string; name: string; tag: Tag }
export interface Coverage { agent: AgentId | 'git'; since: string }          // YYYY-MM-DD

export interface Metrics {
  year: number; through: string; tz: string;
  hours: number; activeDays: number;
  linesAdded: number; linesDeleted: number; importsExcluded: number;
  agentLines: number; agentLinesAgents: AgentId[];
  tokens: number; tokensByMonth: Record<string, number>; prompts: number;
  biggestSession: { tokens: number; day: string; agent: AgentId } | null;
  commits: number; prs: number; tags: number;
  clock: number[][];                  // [weekday 0-6][hour 0-23] minutes
  peakHour: number; nightShare: number; weekendShare: number;
  busiestDay: { day: string; hours: number; commits: number; topProject: NamedProject | null } | null;
  streak: { days: number; start: string; end: string } | null;
  agentHours: Partial<Record<AgentId, number>>;
  modelTokens: Record<string, number>;
  projects: { project: NamedProject; hours: number }[];            // sorted desc
  takeover: { project: NamedProject; month: string; share: number } | null;
  weeklyHours: number[];
  tagsPerActiveMonth: number;
  usageBackfill: { tokens: number; since: string; biggestDay: { day: string; tokens: number } } | null;   // Sanduhr, Task 17
  decisions: { count: number; picks: { at: string; title: string }[] } | null;   // Task 18
  coverage: Coverage[];
  sources: SourceStatus[];
}
```

Rules:
- `hours` = `totalMs(union(all segments))` / 3.6e6, rounded to one decimal.
- `activeDays` and `streak` use the set of local days with any turn, edit or commit.
- Lines: sum over `commit` events with `excludedAsImport: false`; `importsExcluded` counts the others. `agentLines` = sum of `edit.linesAdded`; `agentLinesAgents` = agents with at least one edit event.
- Tokens: sum of `tokensIn + tokensOut` over turns; `modelTokens` keyed by `model ?? 'unknown'`; `biggestSession` = the session with the most tokens.
- Agent hours: per agent, `totalMs(union(that agent's segments))`.
- Project hours: per project, `totalMs(union(that project's segments))`; `projects` holds every project with any hours; Task 10 slices.
- `clock`: `minutesBy(union(all), tz, p => `${p.weekday}:${p.hour}`)`. `nightShare` = minutes with hour >= 21 or < 4 over all minutes; `weekendShare` = weekday 0 or 6.
- `busiestDay`: max minutes by day; tie goes to more commits; `topProject` = most segment minutes that day.
- `takeover`: for each month with 10+ hours, the project with the largest share of that month's per-project minutes; take the max share across months.
- `weeklyHours`: hours per ISO-ish week index (`Math.floor((dayOfYear) / 7)`), zeros included up to `through`.
- `coverage`: for each agent with events and for git, the `earliest` from `sources` (minimum across same-agent rows), as a date.
- `through` = the latest local day with any event, or Dec 31 if the run is after the year.

- [ ] **Step 1: Failing test** (a hand-built events file; every expected number is derivable by reading the fixture)

```ts
// test/metrics.test.ts
import { it, expect } from 'vitest';
import { computeMetrics } from '../src/crunch/metrics.js';
import type { Event, EventsFile } from '../src/types.js';

const A = { id: 'a', name: 'alpha', tag: 'personal' as const };
const B = { id: 'b', name: 'beta', tag: 'personal' as const };
const t = (agent: 'claude' | 'codex', s: string, at: string, project = A, tokens = 0, model = 'm1', prompt = false): Event =>
  ({ kind: 'turn', agent, session: s, at, project, prompt, model, tokensIn: tokens, tokensOut: 0, key: s + at });
const commit = (sha: string, at: string, added: number, imp = false): Event =>
  ({ kind: 'commit', sha, at, project: A, added, deleted: 1, excludedAsImport: imp, files: 1 });

const events: Event[] = [
  // Sat 2026-03-07 22:00-23:00 claude on alpha (night + weekend), 1000 tokens
  t('claude', 's1', '2026-03-07T22:00:00Z', A, 1000, 'm1', true), t('claude', 's1', '2026-03-07T22:30:00Z'), t('claude', 's1', '2026-03-07T22:59:00Z'),
  // Sun 2026-03-08 10:00-10:20 codex on beta, 500 tokens
  t('codex', 's2', '2026-03-08T10:00:00Z', B, 500, 'm2'), t('codex', 's2', '2026-03-08T10:19:00Z', B),
  // Mon 2026-03-09 commit
  commit('c1', '2026-03-09T12:00:00Z', 40), commit('c2', '2026-03-09T13:00:00Z', 9000, true),
  { kind: 'edit', agent: 'claude', session: 's1', at: '2026-03-07T22:10:00Z', project: A, linesAdded: 30, linesDeleted: 0, key: 'e1' },
  { kind: 'tag', name: 'v1', at: '2026-03-09T13:00:00Z', project: A },
];
const f: EventsFile = { version: 1, host: 'x', year: 2026, generatedAt: '2026-12-06T00:00:00Z', events,
  sources: [{ name: 'claude:main', status: 'read', events: 4, badLines: 0, earliest: '2026-03-07T22:00:00.000Z' },
            { name: 'codex', status: 'read', events: 2, badLines: 0, earliest: '2026-03-08T10:00:00.000Z' },
            { name: 'git', status: 'read', events: 3, badLines: 0, earliest: '2026-03-09T12:00:00.000Z' }] };

it('computes the headline numbers', () => {
  const m = computeMetrics(f, 'UTC');
  expect(m.hours).toBe(1.3);                     // 60 min + 20 min = 80 min = 1.33 h
  expect(m.linesAdded).toBe(40);
  expect(m.importsExcluded).toBe(1);
  expect(m.agentLines).toBe(30);
  expect(m.tokens).toBe(1500);
  expect(m.prompts).toBe(1);
  expect(m.commits).toBe(2);
  expect(m.tags).toBe(1);
  expect(m.streak).toEqual({ days: 3, start: '2026-03-07', end: '2026-03-09' });
  expect(m.busiestDay?.day).toBe('2026-03-07');
  expect(m.busiestDay?.topProject?.name).toBe('alpha');
  expect(m.peakHour).toBe(22);
  expect(m.weekendShare).toBe(1);
  expect(m.nightShare).toBeCloseTo(60 / 80);
  expect(m.agentHours.claude).toBe(1);
  expect(m.modelTokens).toEqual({ m1: 1000, m2: 500 });
  expect(m.projects.map((p) => p.project.name)).toEqual(['alpha', 'beta']);
  expect(m.coverage).toEqual([{ agent: 'claude', since: '2026-03-07' }, { agent: 'codex', since: '2026-03-08' }, { agent: 'git', since: '2026-03-09' }]);
});
```

Run — Expected: FAIL.

- [ ] **Step 2: Implement `src/crunch/metrics.ts`**

```ts
import type { AgentId, Event, EventsFile } from '../types.js';
import type { Metrics, NamedProject } from './types.js';
import { segments, union, totalMs, minutesBy, localParts, type Segment } from './time.js';

const round1 = (h: number) => Math.round(h * 10) / 10;
const hoursOf = (s: Segment[]) => totalMs(union(s)) / 3_600_000;
const addDays = (day: string, n: number) => new Date(Date.parse(day + 'T00:00:00Z') + n * 86_400_000).toISOString().slice(0, 10);

export function computeMetrics(f: EventsFile, tz: string): Metrics {
  const ev = f.events;
  const segs = segments(ev, f.year, tz);
  const all = union(segs);
  const projectsById = new Map<string, NamedProject>();
  for (const e of ev) if ('project' in e) projectsById.set(e.project.id, e.project);

  const turns = ev.filter((e): e is Extract<Event, { kind: 'turn' }> => e.kind === 'turn');
  const edits = ev.filter((e): e is Extract<Event, { kind: 'edit' }> => e.kind === 'edit');
  const commits = ev.filter((e): e is Extract<Event, { kind: 'commit' }> => e.kind === 'commit');
  const day = (iso: string) => localParts(iso, tz).day;

  // Tokens
  const modelTokens: Record<string, number> = {};
  const tokensByMonth: Record<string, number> = {};
  const bySession = new Map<string, { tokens: number; day: string; agent: AgentId }>();
  let tokens = 0;
  for (const t of turns) {
    const n = (t.tokensIn ?? 0) + (t.tokensOut ?? 0);
    if (!n) continue;
    tokens += n;
    const k = t.model ?? 'unknown';
    modelTokens[k] = (modelTokens[k] ?? 0) + n;
    const mo = localParts(t.at, tz).month;
    tokensByMonth[mo] = (tokensByMonth[mo] ?? 0) + n;
    const sk = `${t.agent}:${t.session}`;
    const s = bySession.get(sk) ?? { tokens: 0, day: day(t.at), agent: t.agent };
    s.tokens += n;
    bySession.set(sk, s);
  }
  const biggestSession = [...bySession.values()].sort((a, b) => b.tokens - a.tokens)[0] ?? null;

  // Days and streak
  const days = new Set<string>([...turns, ...edits, ...commits].map((e) => day(e.at)));
  const sorted = [...days].sort();
  let streak: Metrics['streak'] = null;
  for (let i = 0; i < sorted.length; ) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === addDays(sorted[j], 1)) j++;
    const len = j - i + 1;
    if (!streak || len > streak.days) streak = { days: len, start: sorted[i], end: sorted[j] };
    i = j + 1;
  }

  // Clock
  const byWH = minutesBy(all, tz, (p) => `${p.weekday}:${p.hour}`);
  const clock = Array.from({ length: 7 }, () => Array(24).fill(0) as number[]);
  let totalMin = 0, night = 0, weekend = 0;
  for (const [k, v] of byWH) {
    const [w, h] = k.split(':').map(Number);
    clock[w][h] += v; totalMin += v;
    if (h >= 21 || h < 4) night += v;
    if (w === 0 || w === 6) weekend += v;
  }
  const hourTotals = Array.from({ length: 24 }, (_, h) => clock.reduce((a, row) => a + row[h], 0));
  const peakHour = hourTotals.indexOf(Math.max(...hourTotals));

  // Busiest day
  const minByDay = minutesBy(all, tz, (p) => p.day);
  const commitsByDay = new Map<string, number>();
  for (const c of commits) commitsByDay.set(day(c.at), (commitsByDay.get(day(c.at)) ?? 0) + 1);
  const bestDay = [...minByDay.entries()].sort((a, b) => b[1] - a[1] || (commitsByDay.get(b[0]) ?? 0) - (commitsByDay.get(a[0]) ?? 0))[0];
  let busiestDay: Metrics['busiestDay'] = null;
  if (bestDay) {
    const perProject = new Map<string, number>();
    for (const s of segs) {
      const m = minutesBy([s], tz, (p) => p.day).get(bestDay[0]) ?? 0;
      if (m) perProject.set(s.projectId, (perProject.get(s.projectId) ?? 0) + m);
    }
    const top = [...perProject.entries()].sort((a, b) => b[1] - a[1])[0];
    busiestDay = { day: bestDay[0], hours: round1(bestDay[1] / 60), commits: commitsByDay.get(bestDay[0]) ?? 0,
      topProject: top ? projectsById.get(top[0]) ?? null : null };
  }

  // Splits
  const group = <K extends string>(key: (s: Segment) => K) => {
    const m = new Map<K, Segment[]>();
    for (const s of segs) { const k = key(s); m.set(k, [...(m.get(k) ?? []), s]); }
    return m;
  };
  const agentHours: Partial<Record<AgentId, number>> = {};
  for (const [a, s] of group((s) => s.agent)) agentHours[a] = round1(hoursOf(s));
  const projects = [...group((s) => s.projectId)].map(([id, s]) => ({ project: projectsById.get(id)!, hours: round1(hoursOf(s)) }))
    .sort((a, b) => b.hours - a.hours);

  // Takeover
  let takeover: Metrics['takeover'] = null;
  const monthProject = new Map<string, Map<string, number>>();
  for (const s of segs) for (const [mo, min] of minutesBy([s], tz, (p) => p.month)) {
    const mp = monthProject.get(mo) ?? new Map<string, number>();
    mp.set(s.projectId, (mp.get(s.projectId) ?? 0) + min);
    monthProject.set(mo, mp);
  }
  for (const [mo, mp] of monthProject) {
    const total = [...mp.values()].reduce((a, b) => a + b, 0);
    if (total < 600) continue;
    const [id, min] = [...mp.entries()].sort((a, b) => b[1] - a[1])[0];
    if (!takeover || min / total > takeover.share) takeover = { project: projectsById.get(id)!, month: mo, share: min / total };
  }

  // Weekly
  const jan1 = `${f.year}-01-01`;
  const lastDay = sorted[sorted.length - 1] ?? jan1;
  const weeks = Math.floor((Date.parse(lastDay) - Date.parse(jan1)) / (7 * 86_400_000)) + 1;
  const weeklyHours = Array(weeks).fill(0) as number[];
  for (const [d, min] of minByDay) {
    const w = Math.floor((Date.parse(d) - Date.parse(jan1)) / (7 * 86_400_000));
    if (w >= 0 && w < weeks) weeklyHours[w] += min / 60;
  }

  // Coverage
  const coverage: Metrics['coverage'] = [];
  for (const agent of ['claude', 'codex', 'antigravity', 'git'] as const) {
    const rows = f.sources.filter((s) => (agent === 'claude' ? s.name.startsWith('claude:') : s.name === agent) && s.earliest);
    if (!rows.length) continue;
    const since = rows.map((r) => r.earliest!).sort()[0];
    coverage.push({ agent, since: day(since) });
  }

  const activeMonths = new Set([...days].map((d) => d.slice(0, 7))).size || 1;
  const tagCount = ev.filter((e) => e.kind === 'tag').length;
  return {
    year: f.year, through: lastDay, tz,
    hours: round1(totalMs(all) / 3_600_000), activeDays: days.size,
    linesAdded: commits.filter((c) => !c.excludedAsImport).reduce((a, c) => a + c.added, 0),
    linesDeleted: commits.filter((c) => !c.excludedAsImport).reduce((a, c) => a + c.deleted, 0),
    importsExcluded: commits.filter((c) => c.excludedAsImport).length,
    agentLines: edits.reduce((a, e) => a + e.linesAdded, 0),
    agentLinesAgents: [...new Set(edits.map((e) => e.agent))],
    tokens, tokensByMonth, prompts: turns.filter((t) => t.prompt).length, biggestSession,
    commits: commits.length, prs: ev.filter((e) => e.kind === 'pr').length, tags: tagCount,
    clock, peakHour, nightShare: totalMin ? night / totalMin : 0, weekendShare: totalMin ? weekend / totalMin : 0,
    busiestDay, streak, agentHours, modelTokens, projects, takeover, weeklyHours,
    tagsPerActiveMonth: tagCount / activeMonths,
    usageBackfill: null, decisions: null, coverage, sources: f.sources,
  };
}
```

- [ ] **Step 3: Run** — Expected: PASS. If `hours` reads `1.3` vs `1.33`, keep `round1`: the card shows one decimal.

- [ ] **Step 4: Commit** — `git add src/crunch/metrics.ts src/crunch/types.ts test/metrics.test.ts && git commit -m "feat: year metrics with coverage windows"`

---

### Task 10: Report assembly and the work-name scrub

**Files:**
- Create: `src/crunch/report.ts`
- Modify: `src/crunch/types.ts` (add `WrappedReport`, `Card`)
- Test: `test/report.test.ts`

**Interfaces:**
- Consumes: `Metrics` (Task 9), `pickArchetype` (Task 11). **Execute Task 11 before this task**: Task 11 depends only on `Metrics`, and this task imports it.
- Produces: `buildReport(m: Metrics): WrappedReport`; `scrub(m: Metrics): Metrics`; types below.

```ts
// add to src/crunch/types.ts
export type CardId = 'year' | 'ships' | 'clock' | 'busiest' | 'streak' | 'agents' | 'models' | 'tokens'
  | 'memory' | 'projects' | 'takeover' | 'decisions' | 'archetype' | 'share';

export interface Card { id: CardId; act: 'opening' | 'when' | 'how' | 'what' | 'close'; data: Record<string, unknown>;
  coverage?: string; narration: string }

export interface WrappedReport {
  version: 1; year: number; through: string; generatedAt: string; tz: string;
  cards: Card[];                     // only cards whose data exists, in order
  names: string[];                   // every personal project name that appears on a card (for review)
  sources: { name: string; status: string; since?: string; events: number }[];
}
```

Rules:
- `scrub` runs first: every `NamedProject` with tag `work` becomes `{ id, name: 'a work project', tag: 'work' }` everywhere in `Metrics` (projects, busiestDay.topProject, takeover.project). Excluded projects never reach here (Task 4-7 drop them).
- Card 1 `year`: `{ hours, workWeeks: round1(hours/40), linesAdded, linesDeleted, importsExcluded, agentShare: agentLines ? min(1, agentLines/linesAdded) : null, agentShareAgents, tokens, prompts }`; skipped only if hours, lines and tokens are all 0.
- Card 2 `ships`: needs commits > 0. Card 3 `clock`, 4 `busiest`, 5 `streak`: need hours > 0 (streak also with commits only). Card 6 `agents` needs 1+ agent with hours. Card 7 `models` needs tokens > 0. Card 8 `tokens`: `{ tokens, novels: round1(tokens*0.75/90000), biggestSession, byMonth }`. Card 9 `memory` needs `usageBackfill`. Card 10 `projects`: top five. Card 11 `takeover` needs `takeover`. Card 12 `decisions` needs `decisions`. Card 13 `archetype` needs `pickArchetype` non-null. Card 14 `share` always (when card 1 renders).
- `coverage` on each agent-derived card (1, 3, 4, 6, 7, 8, 10, 11): `"Claude Code since Sep 2 · Codex since Oct 1"` built from `Metrics.coverage` excluding git; omitted when every agent's `since` is Jan 1-7.
- `narration`: one 8-20 word line per card built from its data (used by the ffmpeg path, Task 20), for example card 5: `` `${days} days in a row, from ${fmt(start)} to ${fmt(end)}.` ``. Never contains a personal project name (narration is spoken in a shared video); it says "your top project" instead.
- `names`: distinct personal project names appearing in cards 4, 10, 11.

- [ ] **Step 1: Failing test**

```ts
// test/report.test.ts
import { it, expect } from 'vitest';
import { buildReport } from '../src/crunch/report.js';
import { computeMetrics } from '../src/crunch/metrics.js';
import type { Event, EventsFile } from '../src/types.js';

const W = { id: 'w', name: 'secret-client-portal', tag: 'work' as const };
const P = { id: 'p', name: 'side-quest', tag: 'personal' as const };
const t = (s: string, at: string, project: typeof W | typeof P): Event =>
  ({ kind: 'turn', agent: 'claude', session: s, at, project, prompt: true, tokensIn: 100, tokensOut: 10, model: 'm', key: s + at });
const evs: Event[] = [];
for (let d = 1; d <= 20; d++) {
  const day = String(d).padStart(2, '0');
  evs.push(t('w' + d, `2026-06-${day}T09:00:00Z`, W), t('w' + d, `2026-06-${day}T09:29:00Z`, W));
  if (d < 4) evs.push(t('p' + d, `2026-06-${day}T20:00:00Z`, P), t('p' + d, `2026-06-${day}T20:10:00Z`, P));
}
const f: EventsFile = { version: 1, host: 'x', year: 2026, generatedAt: '', events: evs,
  sources: [{ name: 'claude:main', status: 'read', events: evs.length, badLines: 0, earliest: '2026-06-01T09:00:00.000Z' }] };

it('a work project name never appears anywhere in the report', () => {
  const r = buildReport(computeMetrics(f, 'UTC'));
  expect(JSON.stringify(r)).not.toContain('secret-client-portal');
  expect(JSON.stringify(r)).toContain('a work project');
  expect(r.names).toEqual(['side-quest']);
});

it('skips cards without data and states coverage', () => {
  const r = buildReport(computeMetrics(f, 'UTC'));
  const ids = r.cards.map((c) => c.id);
  expect(ids).not.toContain('ships');      // no commits
  expect(ids).not.toContain('memory');
  expect(ids).not.toContain('decisions');
  expect(ids[0]).toBe('year');
  expect(ids[ids.length - 1]).toBe('share');
  expect(r.cards.find((c) => c.id === 'year')?.coverage).toBe('Claude Code since Jun 1');
  for (const c of r.cards) expect(c.narration).not.toContain('side-quest');
});
```

Run — Expected: FAIL.

- [ ] **Step 2: Implement `src/crunch/report.ts`**

```ts
import type { Metrics, NamedProject, WrappedReport, Card } from './types.js';
import { pickArchetype } from './archetypes.js';

const AGENT_NAME = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' } as const;
const round1 = (n: number) => Math.round(n * 10) / 10;
const fmtDay = (d: string) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const big = (n: number) => n >= 1e9 ? `${round1(n / 1e9)}B` : n >= 1e6 ? `${round1(n / 1e6)}M` : n >= 1e3 ? `${round1(n / 1e3)}k` : String(n);

const hide = (p: NamedProject): NamedProject => (p.tag === 'work' ? { id: p.id, name: 'a work project', tag: 'work' } : p);

export function scrub(m: Metrics): Metrics {
  return {
    ...m,
    projects: m.projects.map((x) => ({ ...x, project: hide(x.project) })),
    busiestDay: m.busiestDay && { ...m.busiestDay, topProject: m.busiestDay.topProject && hide(m.busiestDay.topProject) },
    takeover: m.takeover && { ...m.takeover, project: hide(m.takeover.project) },
  };
}

export function buildReport(raw: Metrics): WrappedReport {
  const m = scrub(raw);
  const agentCov = m.coverage.filter((c) => c.agent !== 'git' && c.since > `${m.year}-01-07`);
  const coverage = agentCov.length
    ? agentCov.map((c) => `${AGENT_NAME[c.agent as keyof typeof AGENT_NAME]} since ${fmtDay(c.since)}`).join(' · ')
    : undefined;
  const cards: Card[] = [];
  const add = (c: Card, show: boolean) => { if (show) cards.push(c); };
  const agentShare = m.linesAdded && m.agentLines ? Math.min(1, m.agentLines / m.linesAdded) : null;

  add({ id: 'year', act: 'opening', coverage, data: { hours: m.hours, workWeeks: round1(m.hours / 40), linesAdded: m.linesAdded,
    linesDeleted: m.linesDeleted, importsExcluded: m.importsExcluded, agentShare, agentShareAgents: m.agentLinesAgents,
    tokens: m.tokens, prompts: m.prompts },
    narration: `${Math.round(m.hours)} hours with an agent, ${big(m.linesAdded)} lines shipped, ${big(m.tokens)} tokens.` },
    m.hours > 0 || m.linesAdded > 0 || m.tokens > 0);
  add({ id: 'ships', act: 'opening', data: { commits: m.commits, prs: m.prs, tags: m.tags },
    narration: `${m.commits} commits, ${m.prs} pull requests merged, ${m.tags} releases tagged.` }, m.commits > 0);
  add({ id: 'clock', act: 'when', coverage, data: { clock: m.clock, peakHour: m.peakHour },
    narration: `Your most dangerous hour: ${m.peakHour % 12 || 12} ${m.peakHour < 12 ? 'AM' : 'PM'}.` }, m.hours > 0);
  add({ id: 'busiest', act: 'when', coverage, data: { ...m.busiestDay },
    narration: m.busiestDay ? `Your biggest day was ${fmtDay(m.busiestDay.day)}: ${m.busiestDay.hours} hours on your top project.` : '' }, !!m.busiestDay);
  add({ id: 'streak', act: 'when', data: { ...m.streak },
    narration: m.streak ? `${m.streak.days} days in a row, from ${fmtDay(m.streak.start)} to ${fmtDay(m.streak.end)}.` : '' }, !!m.streak && m.streak.days > 1);
  const agents = Object.entries(m.agentHours).filter(([, h]) => (h ?? 0) > 0).sort((a, b) => b[1]! - a[1]!);
  add({ id: 'agents', act: 'how', coverage, data: { hours: Object.fromEntries(agents), top: agents[0]?.[0] },
    narration: agents.length ? `Your top agent was ${AGENT_NAME[agents[0][0] as keyof typeof AGENT_NAME]}.` : '' }, agents.length > 0);
  const models = Object.entries(m.modelTokens).sort((a, b) => b[1] - a[1]);
  add({ id: 'models', act: 'how', coverage, data: { tokens: Object.fromEntries(models) },
    narration: `${models.length} models carried the year.` }, m.tokens > 0);
  add({ id: 'tokens', act: 'how', coverage, data: { tokens: m.tokens, novels: round1(m.tokens * 0.75 / 90_000),
    biggestSession: m.biggestSession, byMonth: m.tokensByMonth },
    narration: `${big(m.tokens)} tokens. That is ${round1(m.tokens * 0.75 / 90_000)} novels of text.` }, m.tokens > 0);
  add({ id: 'memory', act: 'how', data: { ...m.usageBackfill },
    narration: m.usageBackfill ? `Sanduhr kept the receipts back to ${fmtDay(m.usageBackfill.since)}.` : '' }, !!m.usageBackfill);
  add({ id: 'projects', act: 'what', coverage, data: { top: m.projects.slice(0, 5) },
    narration: `${m.projects.length} projects. Here are your top five.` }, m.projects.length > 0);
  add({ id: 'takeover', act: 'what', coverage, data: { ...m.takeover },
    narration: m.takeover ? `One project took over ${new Date(m.takeover.month + '-15').toLocaleDateString('en-US', { month: 'long' })}.` : '' }, !!m.takeover);
  add({ id: 'decisions', act: 'what', data: { ...m.decisions },
    narration: m.decisions ? `${m.decisions.count} decisions logged.` : '' }, !!m.decisions && m.decisions.count > 0);
  const arch = pickArchetype(m);
  add({ id: 'archetype', act: 'close', data: { ...arch }, narration: arch ? `You are a ${arch.name}.` : '' }, !!arch);
  add({ id: 'share', act: 'close', data: { hours: m.hours, linesAdded: m.linesAdded, tokens: m.tokens, streak: m.streak?.days ?? 0,
    topAgent: agents[0]?.[0] ?? null, archetype: arch?.name ?? null },
    narration: `That was your ${m.year}. Share it.` }, cards.length > 0 && cards[0].id === 'year');

  const names = [...new Set([m.busiestDay?.topProject, m.takeover?.project, ...m.projects.slice(0, 5).map((p) => p.project)]
    .filter((p): p is NamedProject => !!p && p.tag === 'personal').map((p) => p.name))];

  return { version: 1, year: m.year, through: m.through, generatedAt: new Date().toISOString(), tz: m.tz, cards, names,
    sources: m.sources.map((s) => ({ name: s.name, status: s.status, since: s.earliest?.slice(0, 10), events: s.events })) };
}
```

The `busiest` narration says "your top project" by design (spoken video). Card data still carries the name for the review screen.

- [ ] **Step 3: Run** (after Task 11 is committed) — Expected: PASS (2 tests).

- [ ] **Step 4: Commit** — `git add src/crunch/report.ts src/crunch/types.ts test/report.test.ts && git commit -m "feat: report assembly with work-name scrub and coverage lines"`

---

### Task 11: Archetypes

**Files:**
- Create: `src/crunch/archetypes.ts`
- Test: `test/archetypes.test.ts`

**Interfaces:**
- Consumes: `Metrics`.
- Produces: `ARCHETYPES: Archetype[]`; `pickArchetype(m: Metrics): { name: string; reason: string; stat: string } | null`.

Each rule returns 0 to 1. Highest wins; ties go by table order; a winner below 0.35 means no card (the year was too thin to type). Starting thresholds, tuned later against real years (Task 19 Step 4):

| Archetype | Score |
|---|---|
| Night Shift Architect | `nightShare / 0.5` capped at 1 |
| Release Machine | `tagsPerActiveMonth / 4` capped at 1 |
| Agent Juggler | normalized entropy of `agentHours`, 0 unless 2+ agents each over 15% |
| Weekend Warrior | `weekendShare / 0.45` capped at 1 |
| Streak Keeper | `streak.days / activeDays`, 0 unless streak >= 14 |
| Deep Diver | top project hours share, 0 under 0.4 |
| Polymath | projects with 10+ hours / 12, capped at 1 |
| Steady Hand | `1 - coefficientOfVariation(weeklyHours)` clamped 0-1, 0 unless 20+ weeks |

- [ ] **Step 1: Failing test** — one synthetic `Metrics` per archetype must pick that archetype.

```ts
// test/archetypes.test.ts
import { it, expect } from 'vitest';
import { pickArchetype } from '../src/crunch/archetypes.js';
import type { Metrics } from '../src/crunch/types.js';

const base = (): Metrics => ({
  year: 2026, through: '2026-12-31', tz: 'UTC', hours: 300, activeDays: 150, linesAdded: 1, linesDeleted: 0, importsExcluded: 0,
  agentLines: 0, agentLinesAgents: [], tokens: 1, tokensByMonth: {}, prompts: 1, biggestSession: null, commits: 1, prs: 0, tags: 0,
  clock: [], peakHour: 14, nightShare: 0.05, weekendShare: 0.1, busiestDay: null, streak: { days: 5, start: '', end: '' },
  agentHours: { claude: 300 }, modelTokens: {}, weeklyHours: Array(10).fill(1).map((_, i) => (i % 2 ? 30 : 2)),
  projects: [{ project: { id: 'a', name: 'a', tag: 'personal' }, hours: 90 }, { project: { id: 'b', name: 'b', tag: 'personal' }, hours: 80 },
    { project: { id: 'c', name: 'c', tag: 'personal' }, hours: 70 }, { project: { id: 'd', name: 'd', tag: 'personal' }, hours: 60 }],
  takeover: null, tagsPerActiveMonth: 0, usageBackfill: null, decisions: null, coverage: [], sources: [],
});

const cases: [string, Partial<Metrics>][] = [
  ['Night Shift Architect', { nightShare: 0.6 }],
  ['Release Machine', { tagsPerActiveMonth: 5 }],
  ['Agent Juggler', { agentHours: { claude: 100, codex: 100, antigravity: 100 } }],
  ['Weekend Warrior', { weekendShare: 0.5 }],
  ['Streak Keeper', { streak: { days: 140, start: '', end: '' } }],
  ['Deep Diver', { projects: [{ project: { id: 'a', name: 'a', tag: 'personal' }, hours: 280 }, { project: { id: 'b', name: 'b', tag: 'personal' }, hours: 20 }] }],
  ['Polymath', { projects: Array.from({ length: 13 }, (_, i) => ({ project: { id: `p${i}`, name: `p${i}`, tag: 'personal' as const }, hours: 23 })) }],
  ['Steady Hand', { weeklyHours: Array(30).fill(10) }],
];

for (const [name, over] of cases) it(`picks ${name}`, () => {
  expect(pickArchetype({ ...base(), ...over })?.name).toBe(name);
});

it('a thin year gets no archetype', () => {
  expect(pickArchetype(base())).toBeNull();
});
```

Run — Expected: FAIL.

- [ ] **Step 2: Implement**

```ts
// src/crunch/archetypes.ts
import type { Metrics } from './types.js';

export interface Archetype { name: string; score: (m: Metrics) => number; reason: (m: Metrics) => string }
const cap = (x: number) => Math.max(0, Math.min(1, x));
const pct = (x: number) => `${Math.round(x * 100)}%`;
const totalH = (m: Metrics) => m.projects.reduce((a, p) => a + p.hours, 0) || 1;

export const ARCHETYPES: Archetype[] = [
  { name: 'Night Shift Architect', score: (m) => cap(m.nightShare / 0.5), reason: (m) => `${pct(m.nightShare)} of your hours came after 9 PM` },
  { name: 'Release Machine', score: (m) => cap(m.tagsPerActiveMonth / 4), reason: (m) => `${Math.round(m.tagsPerActiveMonth * 10) / 10} releases a month` },
  { name: 'Agent Juggler', score: (m) => {
      const h = Object.values(m.agentHours).filter((x): x is number => !!x);
      const sum = h.reduce((a, b) => a + b, 0);
      if (h.length < 2 || h.filter((x) => x / sum > 0.15).length < 2) return 0;
      const ent = -h.reduce((a, x) => a + (x / sum) * Math.log(x / sum), 0);
      return cap(ent / Math.log(h.length));
    }, reason: (m) => `${Object.keys(m.agentHours).length} agents, none of them in charge` },
  { name: 'Weekend Warrior', score: (m) => cap(m.weekendShare / 0.45), reason: (m) => `${pct(m.weekendShare)} of your hours on weekends` },
  { name: 'Streak Keeper', score: (m) => (m.streak && m.streak.days >= 14 ? cap(m.streak.days / m.activeDays) : 0),
    reason: (m) => `${m.streak?.days} days without a break` },
  { name: 'Deep Diver', score: (m) => { const s = (m.projects[0]?.hours ?? 0) / totalH(m); return s < 0.4 ? 0 : cap(s); },
    reason: (m) => `${pct((m.projects[0]?.hours ?? 0) / totalH(m))} of your hours in one project` },
  { name: 'Polymath', score: (m) => cap(m.projects.filter((p) => p.hours >= 10).length / 12),
    reason: (m) => `${m.projects.filter((p) => p.hours >= 10).length} projects with real time in them` },
  { name: 'Steady Hand', score: (m) => {
      const w = m.weeklyHours;
      if (w.length < 20) return 0;
      const mean = w.reduce((a, b) => a + b, 0) / w.length;
      if (!mean) return 0;
      const sd = Math.sqrt(w.reduce((a, x) => a + (x - mean) ** 2, 0) / w.length);
      return cap(1 - sd / mean);
    }, reason: () => 'the same pace, week after week' },
];

export function pickArchetype(m: Metrics) {
  let best: { a: Archetype; s: number } | null = null;
  for (const a of ARCHETYPES) {
    const s = a.score(m);
    if (!best || s > best.s) best = { a, s };
  }
  if (!best || best.s < 0.35) return null;
  return { name: best.a.name, reason: best.a.reason(m), stat: best.a.reason(m) };
}
```

If a case fails because another archetype also scores high on the shared base (for example Steady Hand on a flat `weeklyHours`), adjust the base fixture, not the thresholds: the base must score under 0.35 on every rule. The `base` above alternates 2 and 30 hours over 10 weeks for exactly that reason.

- [ ] **Step 3: Run** — Expected: PASS (9 tests).

- [ ] **Step 4: Commit** — `git add src/crunch/archetypes.ts test/archetypes.test.ts && git commit -m "feat: archetype scoring rules"`

---

### Task 12: `crunch` command

**Files:**
- Modify: `src/cli.ts`
- Test: `test/crunch-cmd.test.ts`

**Interfaces:**
- Consumes: `computeMetrics`, `buildReport`.
- Produces: `crunchFile(eventsPath: string, out?: string): string` (returns the path written) exported from `src/cli.ts` helpers; `commands.crunch`.

- [ ] **Step 1: Failing test**

```ts
// test/crunch-cmd.test.ts
import { it, expect } from 'vitest';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { crunchFile } from '../src/cli.js';

it('writes wrapped-<year>.json from an events file', () => {
  const d = mkdtempSync(join(tmpdir(), 'cw-'));
  const ev = join(d, 'events.json');
  writeFileSync(ev, JSON.stringify({ version: 1, host: 'x', year: 2026, generatedAt: '', sources: [], events: [
    { kind: 'commit', sha: 'a', at: '2026-02-01T10:00:00.000Z', project: { id: 'p', name: 'demo', tag: 'personal' }, added: 3, deleted: 0, excludedAsImport: false, files: 1 }] }));
  const out = crunchFile(ev, join(d, 'wrapped-2026.json'));
  const r = JSON.parse(readFileSync(out, 'utf8'));
  expect(r.version).toBe(1);
  expect(r.cards.map((c: { id: string }) => c.id)).toContain('ships');
});
```

- [ ] **Step 2: Implement** (in `src/cli.ts`)

```ts
import { computeMetrics } from './crunch/metrics.js';
import { buildReport } from './crunch/report.js';

export function crunchFile(eventsPath: string, out?: string): string {
  const f = JSON.parse(readFileSync(eventsPath, 'utf8')) as EventsFile;
  const r = buildReport(computeMetrics(f, tzNow()));
  const path = out ?? `wrapped-${f.year}.json`;
  writeFileSync(path, JSON.stringify(r, null, 2));
  return path;
}
commands.crunch = async (rest, v, print) => {
  if (!rest[0]) { print('crunch needs an events file'); return 2; }
  print(`Wrote ${crunchFile(rest[0], v.out as string | undefined)}`);
  return 0;
};
```

- [ ] **Step 3: Run** — `npx vitest run` — Expected: all PASS.

- [ ] **Step 4: Commit** — `git add src/cli.ts test/crunch-cmd.test.ts && git commit -m "feat: crunch command"`

---

### Task 13: Server, `open` and the default command

**Files:**
- Create: `src/serve.ts`, `test/fixtures/report/make-events.ts`, `test/fixtures/report/events-2026.json` (generated, committed: invented data)
- Modify: `src/cli.ts` (add `--port`, `--no-browser`; register `open` and `run`)
- Test: `test/serve.test.ts`

**Interfaces:**
- Consumes: `crunchFile`, `collect`.
- Produces: `serve(opts: { reportPath: string; pageDir: string; port?: number; ffmpeg: boolean }): Promise<{ url: string; close(): Promise<void> }>`. Routes: `GET /` and static files from `pageDir`; `GET /wrapped.json`; `GET /api/caps` → `{ ffmpeg: boolean }`; `POST /api/video` (Task 20; returns 404 until then).

Rules: bind `127.0.0.1` only. Static paths are resolved inside `pageDir` and anything escaping it is a 404. The default `run` command: collect → write events and report into `~/.coding-wrapped/<year>/` → serve → open the browser (`start ""`, `open`, or `xdg-open` by platform) unless `--no-browser`.

- [ ] **Step 1: Fixture year generator** (deterministic, invented; used by page and Playwright tests)

```ts
// test/fixtures/report/make-events.ts  — run: npx tsx test/fixtures/report/make-events.ts
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Event, EventsFile } from '../../../src/types.js';

let seed = 42;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
const projects = ['lighthouse', 'paper-boat', 'tiny-forge', 'night-owl-cli', 'glasswing'].map((n, i) => ({ id: `p${i}`, name: n, tag: 'personal' as const }));
const work = { id: 'w0', name: 'acme-internal', tag: 'work' as const };
const events: Event[] = [];
for (let d = 0; d < 330; d++) {
  if (rnd() < 0.25) continue;
  const date = new Date(Date.UTC(2026, 0, 1) + d * 86_400_000);
  const proj = rnd() < 0.2 ? work : projects[Math.floor(rnd() ** 2 * projects.length)];
  const agent = rnd() < 0.7 ? 'claude' : rnd() < 0.7 ? 'codex' : 'antigravity';
  const startH = rnd() < 0.4 ? 21 + Math.floor(rnd() * 3) : 9 + Math.floor(rnd() * 8);
  const session = `s${d}`;
  const turns = 4 + Math.floor(rnd() * 30);
  for (let i = 0; i < turns; i++) {
    const at = new Date(date.getTime() + startH * 3_600_000 + i * (2 + rnd() * 6) * 60_000).toISOString();
    events.push({ kind: 'turn', agent, session, at, project: proj, prompt: i % 3 === 0, key: `${session}:${i}`,
      model: agent === 'claude' ? (rnd() < 0.6 ? 'model-large' : 'model-fast') : agent === 'codex' ? 'model-codex' : 'antigravity',
      tokensIn: Math.floor(rnd() * 40_000), tokensOut: Math.floor(rnd() * 6_000) });
    if (agent === 'claude' && rnd() < 0.3)
      events.push({ kind: 'edit', agent, session, at, project: proj, linesAdded: Math.floor(rnd() * 60), linesDeleted: Math.floor(rnd() * 20), key: `${session}:e${i}` });
  }
  if (rnd() < 0.6) events.push({ kind: 'commit', sha: `c${d}`, at: new Date(date.getTime() + 20 * 3_600_000).toISOString(), project: proj,
    added: Math.floor(rnd() * 400), deleted: Math.floor(rnd() * 120), excludedAsImport: false, files: 3 });
  if (rnd() < 0.05) events.push({ kind: 'tag', name: `v0.${d}`, at: date.toISOString(), project: proj });
}
const file: EventsFile = { version: 1, host: 'fixture', year: 2026, generatedAt: '2026-12-06T00:00:00.000Z', events,
  sources: [{ name: 'claude:main', status: 'read', events: 1, badLines: 0, earliest: '2026-01-02T09:00:00.000Z' },
            { name: 'codex', status: 'read', events: 1, badLines: 0, earliest: '2026-03-01T09:00:00.000Z' },
            { name: 'git', status: 'read', events: 1, badLines: 0, earliest: '2026-01-02T20:00:00.000Z' }] };
writeFileSync(join(import.meta.dirname, 'events-2026.json'), JSON.stringify(file));
```

Add `tsx` to devDependencies. Run it once and commit the output.

- [ ] **Step 2: Failing test**

```ts
// test/serve.test.ts
import { it, expect, afterAll } from 'vitest';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { serve } from '../src/serve.js';

const d = mkdtempSync(join(tmpdir(), 'cw-srv-'));
mkdirSync(join(d, 'page'));
writeFileSync(join(d, 'page', 'index.html'), '<!doctype html><title>t</title>');
writeFileSync(join(d, 'secret.txt'), 'nope');
writeFileSync(join(d, 'wrapped.json'), '{"version":1}');
const s = await serve({ reportPath: join(d, 'wrapped.json'), pageDir: join(d, 'page'), ffmpeg: false });
afterAll(() => s.close());

it('binds loopback and serves page, report and caps', async () => {
  expect(s.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
  expect((await fetch(s.url)).status).toBe(200);
  expect(await (await fetch(s.url + 'wrapped.json')).json()).toEqual({ version: 1 });
  expect(await (await fetch(s.url + 'api/caps')).json()).toEqual({ ffmpeg: false });
});

it('never serves a file outside the page folder', async () => {
  expect((await fetch(s.url + '..%2Fsecret.txt')).status).toBe(404);
  expect((await fetch(s.url + '%2e%2e/secret.txt')).status).toBe(404);
});
```

- [ ] **Step 3: Implement `src/serve.ts`**

```ts
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.mp3': 'audio/mpeg' };

export type VideoHandler = (req: IncomingMessage, res: ServerResponse) => Promise<void>;

export async function serve(o: { reportPath: string; pageDir: string; port?: number; ffmpeg: boolean; video?: VideoHandler }) {
  const root = resolve(o.pageDir);
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://x');
      if (url.pathname === '/wrapped.json') return send(res, 200, await readFile(o.reportPath), '.json');
      if (url.pathname === '/api/caps') return send(res, 200, JSON.stringify({ ffmpeg: o.ffmpeg }), '.json');
      if (url.pathname === '/api/video' && req.method === 'POST' && o.video) return o.video(req, res);
      const rel = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
      const file = resolve(root, '.' + rel);
      if (file !== root && !file.startsWith(root + sep)) return send(res, 404, 'not found', '.txt');
      return send(res, 200, await readFile(file), extname(file));
    } catch { send(res, 404, 'not found', '.txt'); }
  });
  await new Promise<void>((ok) => server.listen(o.port ?? 0, '127.0.0.1', ok));
  const addr = server.address() as { port: number };
  return { url: `http://127.0.0.1:${addr.port}/`, close: () => new Promise<void>((ok) => server.close(() => ok())) };
}

function send(res: ServerResponse, code: number, body: string | Buffer, ext: string) {
  res.writeHead(code, { 'content-type': TYPES[ext] ?? 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(body);
}
```

- [ ] **Step 4: Register `open` and `run`** in `src/cli.ts`

```ts
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from './serve.js';

const pageDir = () => join(dirname(fileURLToPath(import.meta.url)), 'page');
export const hasFfmpeg = () => spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0
  && spawnSync('ffprobe', ['-version'], { stdio: 'ignore' }).status === 0;
const openBrowser = (url: string) => {
  const [cmd, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  spawn(cmd, args as string[], { stdio: 'ignore', detached: true }).unref();
};

async function openReport(reportPath: string, v: Record<string, unknown>, print: Print) {
  const s = await serve({ reportPath, pageDir: pageDir(), port: v.port ? Number(v.port) : undefined, ffmpeg: hasFfmpeg() });
  print(`Your Wrapped is at ${s.url} (this machine only). Ctrl+C to stop.`);
  if (!v['no-browser']) openBrowser(s.url);
  await new Promise(() => {});   // serve until interrupted
  return 0;
}
commands.open = async (rest, v, print) => (rest[0] ? openReport(rest[0], v, print) : (print('open needs a report file'), 2));
commands.run = async (_rest, v, print) => {
  const year = yearOf(v);
  const dir = join(homedir(), '.coding-wrapped', String(year));
  mkdirSync(dir, { recursive: true });
  const f = await collect({ year, tz: tzNow(), cfg: loadConfig(), extraRoots: list(v.root), extraConfigDirs: list(v['config-dir']) });
  const ev = join(dir, `events-${f.host}-${year}.json`);
  writeFileSync(ev, JSON.stringify(f));
  for (const s of f.sources) print(`  ${s.name}: ${s.status}${s.earliest ? `, since ${s.earliest.slice(0, 10)}` : ''}`);
  return openReport(crunchFile(ev, join(dir, `wrapped-${year}.json`)), v, print);
};
```

Add `port: { type: 'string' }` and `'no-browser': { type: 'boolean' }` to the `parseArgs` options. Running with no command now runs `run`.

- [ ] **Step 5: Run** — `npx vitest run` — Expected: all PASS.

- [ ] **Step 6: Commit** — `git add src/serve.ts src/cli.ts test/serve.test.ts test/fixtures/report package.json package-lock.json && git commit -m "feat: loopback server, open and default run"`

---

### Task 14: Page and the fourteen cards

**Files:**
- Create: `vite.config.ts`, `page/index.html`, `page/main.ts`, `page/cards.ts`, `page/style.css`, `playwright.config.ts`, `test/page/cards.spec.ts`
- Test: Playwright snapshots

**Interfaces:**
- Consumes: `WrappedReport`, `Card` (import types from `../src/crunch/types.js`).
- Produces: `renderCard(card: Card, names: NameMap): HTMLElement` (a 1080x1920 element), `type NameMap = (name: string) => string` (Task 15 supplies the reveal logic; here it is identity), `startPlayer(report: WrappedReport, root: HTMLElement)`.

- [ ] **Step 1: Visual design pass.** Invoke the `626labs-design` skill with this brief: fourteen 1080x1920 story cards, five acts (opening, when, how, what, close), one big number or one chart per card, a coverage line in small type at the foot of agent cards, a sources line on the share card, legible when downscaled to a phone. Output: CSS custom properties and per-card layout notes. Write the result into `page/style.css` (tokens at the top) and note the chosen fonts; self-host any font under `page/fonts/` (no CDN: the page works offline). Show Este two card mocks (card 1 and card 13) before Step 2 and wait for a yes; the look is theirs to approve.

- [ ] **Step 2: Vite config and HTML**

```ts
// vite.config.ts
import { defineConfig } from 'vite';
export default defineConfig({ root: 'page', base: './', build: { outDir: '../dist/page', emptyOutDir: true },
  server: { proxy: { '/wrapped.json': 'http://127.0.0.1:4789', '/api': 'http://127.0.0.1:4789' } } });
```

```html
<!-- page/index.html -->
<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Coding Wrapped</title><link rel="stylesheet" href="./style.css"></head>
<body>
  <main id="stage" aria-live="polite"></main>
  <nav id="controls">
    <button id="prev" aria-label="Previous card">Prev</button>
    <span id="pos"></span>
    <button id="next" aria-label="Next card">Next</button>
    <button id="export">Export</button>
  </nav>
  <script type="module" src="./main.ts"></script>
</body>
</html>
```

- [ ] **Step 3: Card renderers** (structure and text; the look comes from `style.css`)

```ts
// page/cards.ts
import type { Card } from '../src/crunch/types.js';

export type NameMap = (name: string) => string;
const AGENT: Record<string, string> = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };
const n = (x: number) => x.toLocaleString('en-US');
const big = (x: number) => x >= 1e9 ? `${(x / 1e9).toFixed(1)}B` : x >= 1e6 ? `${(x / 1e6).toFixed(1)}M` : x >= 1e4 ? `${Math.round(x / 1e3)}k` : n(x);
const day = (d: string) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' });
const hour = (h: number) => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

type D = Record<string, any>;
const BODY: Record<Card['id'], (d: D, names: NameMap) => string> = {
  year: (d) => `<h2>Your year</h2>
    <div class="trio"><div><b>${n(Math.round(d.hours))}</b><span>hours with an agent</span><small>${d.workWeeks} work weeks</small></div>
    <div><b>${big(d.linesAdded)}</b><span>lines shipped</span><small>and ${big(d.linesDeleted)} deleted${d.agentShare != null ? ` · about ${Math.round(d.agentShare * 100)}% written by an agent` : ''}</small></div>
    <div><b>${big(d.tokens)}</b><span>tokens</span><small>${n(d.prompts)} prompts</small></div></div>
    ${d.importsExcluded ? `<p class="fine">${d.importsExcluded} import-sized commits not counted.</p>` : ''}`,
  ships: (d) => `<h2>You shipped</h2><div class="trio"><div><b>${n(d.commits)}</b><span>commits</span></div>
    <div><b>${n(d.prs)}</b><span>pull requests merged</span></div><div><b>${n(d.tags)}</b><span>releases tagged</span></div></div>`,
  clock: (d) => `<h2>Your clock</h2><div class="heat">${(d.clock as number[][]).map((row) =>
      `<div class="row">${row.map((m) => `<i style="--v:${Math.min(1, m / Math.max(1, ...(d.clock as number[][]).flat()))}"></i>`).join('')}</div>`).join('')}</div>
    <p class="lede">Most dangerous at <b>${hour(d.peakHour)}</b>.</p>`,
  busiest: (d, names) => `<h2>Your biggest day</h2><b class="hero">${day(d.day)}</b>
    <p class="lede">${d.hours} hours, ${d.commits} commits${d.topProject ? `, mostly on ${esc(names(d.topProject.name))}` : ''}.</p>`,
  streak: (d) => `<h2>Longest streak</h2><b class="hero">${d.days} days</b><p class="lede">${day(d.start)} to ${day(d.end)}.</p>`,
  agents: (d) => { const tot = Object.values(d.hours as Record<string, number>).reduce((a, b) => a + b, 0);
    return `<h2>Your agents</h2><ul class="bars">${Object.entries(d.hours as Record<string, number>).map(([a, h]) =>
      `<li style="--w:${h / tot}"><span>${AGENT[a]}</span><b>${Math.round((h / tot) * 100)}%</b></li>`).join('')}</ul>
      <p class="lede">Top agent: <b>${AGENT[d.top]}</b>.</p>`; },
  models: (d) => { const tot = Object.values(d.tokens as Record<string, number>).reduce((a, b) => a + b, 0);
    return `<h2>Model mix</h2><ul class="bars">${Object.entries(d.tokens as Record<string, number>).slice(0, 6).map(([m, t]) =>
      `<li style="--w:${t / tot}"><span>${esc(m)}</span><b>${Math.round((t / tot) * 100)}%</b></li>`).join('')}</ul>`; },
  tokens: (d) => `<h2>Token burn</h2><b class="hero">${big(d.tokens)}</b>
    <p class="lede">About ${d.novels} novels of text.</p>
    ${d.biggestSession ? `<p class="fine">Biggest session: ${big(d.biggestSession.tokens)} tokens on ${day(d.biggestSession.day)}.</p>` : ''}`,
  memory: (d) => `<h2>The long memory</h2><b class="hero">${big(d.tokens)}</b>
    <p class="lede">tokens Sanduhr kept from before your transcripts, back to ${day(d.since)}.</p>`,
  projects: (d, names) => `<h2>Top projects</h2><ol class="top">${(d.top as { project: { name: string }; hours: number }[]).map((p) =>
    `<li><span>${esc(names(p.project.name))}</span><b>${Math.round(p.hours)} h</b></li>`).join('')}</ol>`,
  takeover: (d, names) => `<h2>The project that took over</h2><b class="hero">${esc(names(d.project.name))}</b>
    <p class="lede">${Math.round(d.share * 100)}% of ${new Date(d.month + '-15').toLocaleDateString('en-US', { month: 'long' })}.</p>`,
  decisions: (d) => `<h2>Decisions made</h2><b class="hero">${n(d.count)}</b>
    ${(d.picks as { title: string }[])[0] ? `<p class="lede">"${esc(d.picks[0].title)}"</p>` : ''}`,
  archetype: (d) => `<h2>You are a</h2><b class="hero">${esc(d.name)}</b><p class="lede">${esc(d.reason)}.</p>`,
  share: (d) => `<h2>My ${''}year in code</h2><div class="trio"><div><b>${n(Math.round(d.hours))}</b><span>hours</span></div>
    <div><b>${big(d.linesAdded)}</b><span>lines</span></div><div><b>${d.streak}</b><span>day streak</span></div></div>
    ${d.archetype ? `<p class="lede">${esc(d.archetype)}</p>` : ''}${d.topAgent ? `<p class="fine">Mostly with ${AGENT[d.topAgent]}</p>` : ''}`,
};

export function renderCard(card: Card, names: NameMap, year: number, sourcesLine?: string): HTMLElement {
  const el = document.createElement('section');
  el.className = `card act-${card.act} card-${card.id}`;
  el.dataset.card = card.id;
  el.innerHTML = `<div class="year">${year}</div>${BODY[card.id](card.data, names).replace('My year', `My ${year}`)}`
    + (card.coverage ? `<footer class="coverage">${card.coverage}</footer>` : '')
    + (card.id === 'share' && sourcesLine ? `<footer class="sources">${sourcesLine}</footer>` : '');
  return el;
}
```

Fix the `share` heading while transcribing: render `My ${year} in code` directly by passing `year` into the body function (change the `BODY` signature to `(d, names, year)`), and drop the `.replace` hack. The renderer must not depend on string surgery.

- [ ] **Step 4: Player**

```ts
// page/main.ts
import type { WrappedReport } from '../src/crunch/types.js';
import { renderCard, type NameMap } from './cards.js';

export let names: NameMap = (s) => s;
export function setNames(m: NameMap) { names = m; }

export function sourcesLine(r: WrappedReport) {
  return r.sources.map((s) => `${s.name}${s.status === 'read' ? (s.since ? ` since ${s.since}` : '') : `: ${s.status}`}`).join(' · ');
}

async function start() {
  const r = (await (await fetch('./wrapped.json')).json()) as WrappedReport;
  const stage = document.getElementById('stage')!;
  let i = 0;
  const show = () => {
    stage.replaceChildren(renderCard(r.cards[i], names, r.year, sourcesLine(r)));
    document.getElementById('pos')!.textContent = `${i + 1} / ${r.cards.length}`;
  };
  document.getElementById('prev')!.onclick = () => { i = Math.max(0, i - 1); show(); };
  document.getElementById('next')!.onclick = () => { i = Math.min(r.cards.length - 1, i + 1); show(); };
  addEventListener('keydown', (e) => { if (e.key === 'ArrowRight') document.getElementById('next')!.click(); if (e.key === 'ArrowLeft') document.getElementById('prev')!.click(); });
  (window as unknown as { __report: WrappedReport }).__report = r;
  show();
}
start();
```

`style.css` must scale the 1080x1920 card to fit the viewport (`transform: scale(...)` from a `--fit` variable set by a resize handler, or `zoom` where supported); the card's own box stays 1080x1920 so export renders at full size.

- [ ] **Step 5: Playwright snapshots**

```ts
// playwright.config.ts
import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: 'test/page',
  use: { baseURL: 'http://127.0.0.1:4789', viewport: { width: 1200, height: 2000 } },
  webServer: { command: 'npm run build && npx tsx src/cli.ts crunch test/fixtures/report/events-2026.json --out test/fixtures/report/wrapped-2026.json && node dist/cli.js open test/fixtures/report/wrapped-2026.json --port 4789 --no-browser',
    url: 'http://127.0.0.1:4789', reuseExistingServer: false, timeout: 120_000 },
});
```

```ts
// test/page/cards.spec.ts
import { test, expect } from '@playwright/test';

test('every card renders and matches its snapshot', async ({ page }) => {
  await page.goto('/');
  const count = await page.evaluate(() => (window as any).__report.cards.length);
  expect(count).toBeGreaterThanOrEqual(12);
  for (let i = 0; i < count; i++) {
    const card = page.locator('#stage .card');
    const id = await card.getAttribute('data-card');
    await expect(card).toHaveScreenshot(`card-${String(i + 1).padStart(2, '0')}-${id}.png`, { maxDiffPixelRatio: 0.01 });
    await page.click('#next');
  }
});

test('the work project name is nowhere in the page', async ({ page }) => {
  await page.goto('/');
  const html = await page.evaluate(() => JSON.stringify((window as any).__report));
  expect(html).not.toContain('acme-internal');
});
```

The fixture events file has no decisions and no Sanduhr data, so cards 9 and 12 are absent: that pins "a card without its source does not render". Add `wrapped-2026.json` under `test/fixtures/report/` to `.gitignore` exceptions only if you commit it; simpler: do not commit it (the webServer regenerates it), and add `!test/fixtures/report/events-2026.json` to `.gitignore` because `events-*.json` is ignored.

Run: `npx playwright install chromium && npx playwright test --update-snapshots` once, eyeball every snapshot PNG (a broken or empty card is a failure even if the test passes), then `npx playwright test` — Expected: PASS.

- [ ] **Step 6: Commit** — `git add vite.config.ts page playwright.config.ts test/page .gitignore && git commit -m "feat: page, card renderers and snapshot tests"`

---

### Task 15: Export review and PNG export

**Files:**
- Create: `page/review.ts`, `page/export.ts`
- Modify: `page/main.ts` (wire the Export button), `page/index.html` (review dialog markup)
- Test: `test/page/export.spec.ts`

**Interfaces:**
- Consumes: `renderCard`, `setNames`.
- Produces: `openReview(r: WrappedReport): Promise<NameMap | null>` (null = cancelled); `cardPng(card, names, year, line): Promise<Blob>`; `exportAll(r, names): Promise<Blob>` (zip).

Rules: hidden by default. A hidden personal name renders as `Project A`, `Project B`… in order of first appearance in `r.names`, stable for the whole export. The review lists every entry of `r.names` with a Reveal checkbox (unchecked). Work names are not listed (they are already "a work project"). The on-screen player keeps real names; only exports go through the map. Export renders each card off-screen at 1080x1920 with `html-to-image`'s `toBlob(el, { width: 1080, height: 1920, pixelRatio: 1 })`, zips with `fflate.zipSync`, and downloads `coding-wrapped-<year>-cards.zip`; a per-card button downloads one PNG.

- [ ] **Step 1: Failing test**

```ts
// test/page/export.spec.ts
import { test, expect } from '@playwright/test';

test('exports hide project names unless revealed', async ({ page }) => {
  await page.goto('/');
  await page.click('#export');
  await expect(page.locator('#review')).toBeVisible();
  const boxes = page.locator('#review input[type=checkbox]');
  expect(await boxes.count()).toBeGreaterThan(0);
  for (const b of await boxes.all()) await expect(b).not.toBeChecked();
  const html = await page.evaluate(() => (window as any).__exportPreview('projects'));
  expect(html).toContain('Project A');
  expect(html).not.toContain('lighthouse');
  await page.locator('#review input[type=checkbox]').first().check();
  const revealed = await page.evaluate(() => (window as any).__exportPreview('projects'));
  expect(revealed).not.toContain('Project A');
});

test('export all downloads a zip with one PNG per card', async ({ page }) => {
  await page.goto('/');
  await page.click('#export');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#review-export-all')]);
  expect(dl.suggestedFilename()).toBe('coding-wrapped-2026-cards.zip');
});
```

`__exportPreview(cardId)` is a test hook defined in `review.ts` that returns the outer HTML of the card rendered with the current review map. Expose it only when `location.hostname === '127.0.0.1'` (always true here; the point is it is not a public API).

- [ ] **Step 2: Implement**

```ts
// page/review.ts
import type { WrappedReport } from '../src/crunch/types.js';
import { renderCard, type NameMap } from './cards.js';
import { sourcesLine } from './main.js';

export function nameMap(r: WrappedReport, revealed: Set<string>): NameMap {
  const alias = new Map(r.names.map((n, i) => [n, `Project ${String.fromCharCode(65 + (i % 26))}${i >= 26 ? Math.floor(i / 26) : ''}`]));
  return (name) => (revealed.has(name) || !alias.has(name) ? name : alias.get(name)!);
}

export function openReview(r: WrappedReport): Promise<{ names: NameMap; all: boolean } | null> {
  const dlg = document.getElementById('review') as HTMLDialogElement;
  const list = dlg.querySelector('ul')!;
  const revealed = new Set<string>();
  list.replaceChildren(...r.names.map((n) => {
    const li = document.createElement('li');
    li.innerHTML = `<label><input type="checkbox"> <span></span></label>`;
    li.querySelector('span')!.textContent = n;
    li.querySelector('input')!.onchange = (e) => { (e.target as HTMLInputElement).checked ? revealed.add(n) : revealed.delete(n); };
    return li;
  }));
  (window as any).__exportPreview = (id: string) => {
    const c = r.cards.find((x) => x.id === id);
    return c ? renderCard(c, nameMap(r, revealed), r.year, sourcesLine(r)).outerHTML : '';
  };
  dlg.showModal();
  return new Promise((ok) => {
    (document.getElementById('review-export-all') as HTMLButtonElement).onclick = () => { dlg.close(); ok({ names: nameMap(r, revealed), all: true }); };
    (document.getElementById('review-cancel') as HTMLButtonElement).onclick = () => { dlg.close(); ok(null); };
  });
}
```

```ts
// page/export.ts
import { toBlob } from 'html-to-image';
import { zipSync } from 'fflate';
import type { Card, WrappedReport } from '../src/crunch/types.js';
import { renderCard, type NameMap } from './cards.js';
import { sourcesLine } from './main.js';

export async function cardPng(card: Card, names: NameMap, r: WrappedReport): Promise<Blob> {
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:-20000px;top:0;width:1080px;height:1920px;';
  const el = renderCard(card, names, r.year, sourcesLine(r));
  host.append(el);
  document.body.append(host);
  try {
    await document.fonts.ready;
    const b = await toBlob(el, { width: 1080, height: 1920, pixelRatio: 1, cacheBust: true });
    if (!b) throw new Error('card render failed');
    return b;
  } finally { host.remove(); }
}

export async function exportAll(r: WrappedReport, names: NameMap) {
  const files: Record<string, Uint8Array> = {};
  for (const [i, c] of r.cards.entries())
    files[`${String(i + 1).padStart(2, '0')}-${c.id}.png`] = new Uint8Array(await (await cardPng(c, names, r)).arrayBuffer());
  download(new Blob([zipSync(files, { level: 0 })], { type: 'application/zip' }), `coding-wrapped-${r.year}-cards.zip`);
}

export function download(b: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(b);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}
```

In `page/index.html` add:

```html
<dialog id="review" aria-labelledby="review-title">
  <h2 id="review-title">Before you share</h2>
  <p>Project names are hidden on exported cards. Tick a name to show it.</p>
  <ul></ul>
  <button id="review-export-all">Export cards</button>
  <button id="review-video">Export video</button>
  <button id="review-cancel">Cancel</button>
</dialog>
```

In `page/main.ts`, wire `#export`: `const res = await openReview(r); if (res?.all) await exportAll(r, res.names);`. `#review-video` is wired in Task 16.

- [ ] **Step 3: Run** — `npx playwright test` — Expected: PASS. Open one exported PNG and confirm it is a full 1080x1920 card with hidden names.

- [ ] **Step 4: Commit** — `git add page test/page/export.spec.ts && git commit -m "feat: export review with hidden names, PNG and zip export"`

---

### Task 16: Browser video export

**Files:**
- Create: `page/video.ts`
- Modify: `page/review.ts` (wire `#review-video`, music file picker), `page/index.html`
- Test: `test/page/video.spec.ts`

**Interfaces:**
- Consumes: `cardPng`, the review `NameMap`.
- Produces: `recordVideo(r: WrappedReport, names: NameMap, music?: File): Promise<{ blob: Blob; ext: 'mp4' | 'webm' }>`.

Rules: 1080x1920, 30 fps, 2.0 s per card, `slide_up` entrance over the first 0.3 s of each card (card slides up 8% of height with opacity 0 to 1, ease-out), hard cuts. Path choice: no music and `VideoEncoder` supports `avc1.640028` at 1080x1920 → WebCodecs + `mp4-muxer` (faster than real time, mp4). Otherwise → `canvas.captureStream(30)` + `MediaRecorder` (real time, webm), mixing the music track through an `AudioContext` destination when a file was picked. Ruling: music forces the MediaRecorder path so v1 needs no AAC encoder; the spec's open question 3 resolves as user-supplied music only.

- [ ] **Step 1: Failing test**

```ts
// test/page/video.spec.ts
import { test, expect } from '@playwright/test';

test('records a vertical video of every card', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/');
  const info = await page.evaluate(async () => {
    const { blob, ext } = await (window as any).__recordVideo();
    const url = URL.createObjectURL(blob);
    const v = document.createElement('video');
    v.src = url; v.muted = true;
    await new Promise((ok) => { v.onloadedmetadata = ok; });
    if (v.duration === Infinity) { v.currentTime = 1e9; await new Promise((ok) => { v.ontimeupdate = ok; }); }
    return { ext, w: v.videoWidth, h: v.videoHeight, d: v.duration, cards: (window as any).__report.cards.length };
  });
  expect(info.w).toBe(1080);
  expect(info.h).toBe(1920);
  expect(Math.abs(info.d - info.cards * 2)).toBeLessThan(1);
});
```

`__recordVideo` is a test hook in `video.ts` that records with identity names (localhost only, as in Task 15). Chromium in Playwright supports `VideoEncoder` with H.264 on most hosts; if the CI image lacks it the test exercises the webm path, which is fine: the assertion is on size and duration, not the container.

- [ ] **Step 2: Implement**

```ts
// page/video.ts
import { Muxer, ArrayBufferTarget } from 'mp4-muxer';
import type { WrappedReport } from '../src/crunch/types.js';
import type { NameMap } from './cards.js';
import { cardPng } from './export.js';

const W = 1080, H = 1920, FPS = 30, PER = 2.0, ENTER = 0.3;
const ease = (x: number) => 1 - (1 - x) ** 3;

function drawFrame(ctx: CanvasRenderingContext2D, img: ImageBitmap, t: number) {
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, W, H);
  const p = Math.min(1, t / ENTER);
  ctx.globalAlpha = ease(p);
  ctx.drawImage(img, 0, (1 - ease(p)) * H * 0.08, W, H);
  ctx.globalAlpha = 1;
}

async function bitmaps(r: WrappedReport, names: NameMap) {
  const out: ImageBitmap[] = [];
  for (const c of r.cards) out.push(await createImageBitmap(await cardPng(c, names, r)));
  return out;
}

async function webcodecs(imgs: ImageBitmap[]): Promise<Blob | null> {
  const config: VideoEncoderConfig = { codec: 'avc1.640028', width: W, height: H, bitrate: 8_000_000, framerate: FPS };
  if (typeof VideoEncoder === 'undefined' || !(await VideoEncoder.isConfigSupported(config)).supported) return null;
  const muxer = new Muxer({ target: new ArrayBufferTarget(), video: { codec: 'avc', width: W, height: H }, fastStart: 'in-memory' });
  let failed: unknown = null;
  const enc = new VideoEncoder({ output: (chunk, meta) => muxer.addVideoChunk(chunk, meta), error: (e) => { failed = e; } });
  enc.configure(config);
  const canvas = new OffscreenCanvas(W, H);
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  const perCard = Math.round(PER * FPS);
  let frame = 0;
  for (const img of imgs) for (let f = 0; f < perCard; f++, frame++) {
    drawFrame(ctx, img, f / FPS);
    const vf = new VideoFrame(canvas, { timestamp: Math.round((frame * 1e6) / FPS), duration: Math.round(1e6 / FPS) });
    enc.encode(vf, { keyFrame: f === 0 });
    vf.close();
    if (enc.encodeQueueSize > 30) await new Promise((ok) => setTimeout(ok, 0));
  }
  await enc.flush();
  if (failed) throw failed;
  muxer.finalize();
  return new Blob([muxer.target.buffer], { type: 'video/mp4' });
}

async function recorder(imgs: ImageBitmap[], music?: File): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  const stream = canvas.captureStream(FPS);
  let audio: HTMLAudioElement | undefined;
  if (music) {
    audio = new Audio(URL.createObjectURL(music));
    const ac = new AudioContext();
    const dest = ac.createMediaStreamDestination();
    ac.createMediaElementSource(audio).connect(dest);
    dest.stream.getAudioTracks().forEach((t) => stream.addTrack(t));
  }
  const mime = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'].find((m) => MediaRecorder.isTypeSupported(m))!;
  const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 8_000_000 });
  const chunks: Blob[] = [];
  rec.ondataavailable = (e) => chunks.push(e.data);
  const done = new Promise<void>((ok) => { rec.onstop = () => ok(); });
  rec.start(250);
  await audio?.play();
  const t0 = performance.now();
  const total = imgs.length * PER * 1000;
  await new Promise<void>((ok) => {
    const tick = () => {
      const t = performance.now() - t0;
      if (t >= total) return ok();
      const i = Math.min(imgs.length - 1, Math.floor(t / (PER * 1000)));
      drawFrame(ctx, imgs[i], (t - i * PER * 1000) / 1000);
      requestAnimationFrame(tick);
    };
    tick();
  });
  rec.stop();
  audio?.pause();
  await done;
  return new Blob(chunks, { type: 'video/webm' });
}

export async function recordVideo(r: WrappedReport, names: NameMap, music?: File) {
  const imgs = await bitmaps(r, names);
  if (!music) {
    const mp4 = await webcodecs(imgs);
    if (mp4) return { blob: mp4, ext: 'mp4' as const };
  }
  return { blob: await recorder(imgs, music), ext: 'webm' as const };
}

if (location.hostname === '127.0.0.1')
  (window as any).__recordVideo = () => recordVideo((window as any).__report, (s: string) => s);
```

Wire `#review-video` in `review.ts`: resolve the dialog with `{ names, all: false, video: true, music }`, where `music` comes from an `<input type="file" accept="audio/*" id="review-music">` in the dialog (optional). `main.ts` then calls `recordVideo` and `download(blob, \`coding-wrapped-${r.year}.${ext}\`)`, showing "Recording… (about N seconds)" while it runs. A recording keeps the tab in the foreground: the MediaRecorder path pauses when the tab is hidden, so the status line says so.

- [ ] **Step 3: Run** — `npx playwright test test/page/video.spec.ts` — Expected: PASS. Then play the exported file once, start to finish: one entrance effect, no black frames, every card on screen for about 2 seconds.

- [ ] **Step 4: Commit** — `git add page test/page/video.spec.ts && git commit -m "feat: in-browser video export (WebCodecs mp4, MediaRecorder webm)"`

---

### Task 17: Sanduhr vault reader and the long-memory card

**Files:**
- Create: `src/readers/sanduhr.ts`
- Modify: `src/collect.ts` (add as an extra reader), `src/crunch/metrics.ts` (fill `usageBackfill`)
- Test: `test/sanduhr.test.ts`

**Interfaces:**
- Produces: `sanduhrVault(): string | undefined`; `readSanduhr(vault: string | undefined, year: number, statuses: SourceStatus[]): AsyncGenerator<Event>` (yields `usage-day`).

Format facts (Sanduhr `VaultStore`, `VaultModels`, schema_version 1): vault root `%LOCALAPPDATA%\Sanduhr\vault` on Windows, `~/Library/Application Support/Sanduhr/vault` on the Mac (confirm the Mac path in `mac/README.md` or the Mac vault source before relying on it; if it differs, use what the source says). Each subfolder is one root (on Neb only `codex` exists; a Claude root is named by Sanduhr's root-name constant: read it from `VaultStore` callers in `windows-dotnet/src/Sanduhr.Core` and map it to `claude`). `rollups-YYYY-MM.json` = `{ schema_version, days: { "YYYY-MM-DD": { total, input, output, by_model, by_project, sessions } } }`. A day with `input + output == 0` and `total > 0` is legacy: count `total` as input. Readers accept every `schema_version <= 1`; a higher version is skipped with status `failed` and error `SchemaVersion`.

Rule (spec change, ruled here): the vault holds token burn, not limit utilization, so card 9 becomes **The long memory**: tokens the vault kept from days before each agent's transcript coverage starts. Backfill only counts vault days strictly earlier than that agent's earliest transcript day, so nothing is counted twice. `Metrics.usageBackfill = { tokens, since, biggestDay }`, and backfilled tokens also add into `tokens`, `tokensByMonth` and `modelTokens`. Update the spec's card table row 9 and the Sanduhr source row in the same commit.

- [ ] **Step 1: Failing test**

```ts
// test/sanduhr.test.ts
import { it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readSanduhr } from '../src/readers/sanduhr.js';
import { computeMetrics } from '../src/crunch/metrics.js';
import type { Event, SourceStatus } from '../src/types.js';

it('reads rollup days and backfills only before transcript coverage', async () => {
  const v = mkdtempSync(join(tmpdir(), 'cw-vault-'));
  mkdirSync(join(v, 'codex'));
  writeFileSync(join(v, 'codex', 'rollups-2026-09.json'), JSON.stringify({ schema_version: 1, days: {
    '2026-09-10': { total: 900, input: 800, output: 100, by_model: { 'model-codex': 900 }, by_project: {}, sessions: 2 },
    '2026-09-20': { total: 50, input: 0, output: 0, by_model: {}, by_project: {}, sessions: 1 },
    '2026-10-02': { total: 999, input: 900, output: 99, by_model: {}, by_project: {}, sessions: 1 } } }));
  const st: SourceStatus[] = [];
  const ev: Event[] = [];
  for await (const e of readSanduhr(v, 2026, st)) ev.push(e);
  expect(ev).toHaveLength(3);
  const p = { id: 'p', name: 'x', tag: 'personal' as const };
  ev.push({ kind: 'turn', agent: 'codex', session: 's', at: '2026-10-01T10:00:00.000Z', project: p, prompt: false, tokensIn: 10, tokensOut: 0, key: 'k' });
  const m = computeMetrics({ version: 1, host: 'x', year: 2026, generatedAt: '', events: ev,
    sources: [...st, { name: 'codex', status: 'read', events: 1, badLines: 0, earliest: '2026-10-01T10:00:00.000Z' }] }, 'UTC');
  expect(m.usageBackfill).toEqual({ tokens: 950, since: '2026-09-10', biggestDay: { day: '2026-09-10', tokens: 900 } });
  expect(m.tokens).toBe(960);
});
```

- [ ] **Step 2: Implement the reader**

```ts
// src/readers/sanduhr.ts
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import type { AgentId, Event, SourceStatus } from '../types.js';

const ROOT_AGENT: Record<string, AgentId> = { codex: 'codex', antigravity: 'antigravity', claude: 'claude' };   // confirm the Claude root name (see facts)

export function sanduhrVault(): string | undefined {
  const c = process.platform === 'win32'
    ? join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'Sanduhr', 'vault')
    : join(homedir(), 'Library', 'Application Support', 'Sanduhr', 'vault');
  return existsSync(c) ? c : undefined;
}

export async function* readSanduhr(vault: string | undefined, year: number, statuses: SourceStatus[]): AsyncGenerator<Event> {
  const status: SourceStatus = { name: 'sanduhr', status: vault ? 'read' : 'not-found', events: 0, badLines: 0 };
  statuses.push(status);
  if (!vault) return;
  for (const root of readdirSync(vault)) {
    const agent = ROOT_AGENT[root.toLowerCase()];
    if (!agent) continue;
    let files: string[] = [];
    try { files = readdirSync(join(vault, root)).filter((f) => /^rollups-\d{4}-\d{2}\.json$/.test(f) && f.slice(8, 12) === String(year)); } catch { continue; }
    for (const f of files) {
      let shard: { schema_version?: number; days?: Record<string, { total?: number; input?: number; output?: number; by_model?: Record<string, number> }> };
      try { shard = JSON.parse(readFileSync(join(vault, root, f), 'utf8')); } catch { status.badLines++; continue; }
      if ((shard.schema_version ?? 1) > 1) { status.status = 'failed'; status.error = 'SchemaVersion'; continue; }
      for (const [day, d] of Object.entries(shard.days ?? {})) {
        const input = d.input ?? 0, output = d.output ?? 0, total = d.total ?? 0;
        const legacy = input + output === 0 && total > 0;
        status.events++;
        if (!status.earliest || day < status.earliest) status.earliest = `${day}T00:00:00.000Z`;
        yield { kind: 'usage-day', agent, day, tokensIn: legacy ? total : input, tokensOut: legacy ? 0 : output, byModel: d.by_model ?? {} };
      }
    }
  }
}
```

- [ ] **Step 3: Backfill in metrics** (in `computeMetrics`, before the return)

```ts
const usage = ev.filter((e): e is Extract<Event, { kind: 'usage-day' }> => e.kind === 'usage-day');
const firstTranscript = (a: AgentId) => coverage.find((c) => c.agent === a)?.since ?? '9999-12-31';
const back = usage.filter((u) => u.day < firstTranscript(u.agent));
let usageBackfill: Metrics['usageBackfill'] = null;
if (back.length) {
  const perDay = new Map<string, number>();
  for (const u of back) {
    const t = u.tokensIn + u.tokensOut;
    perDay.set(u.day, (perDay.get(u.day) ?? 0) + t);
    tokens += t;
    tokensByMonth[u.day.slice(0, 7)] = (tokensByMonth[u.day.slice(0, 7)] ?? 0) + t;
    for (const [mdl, n] of Object.entries(u.byModel)) modelTokens[mdl] = (modelTokens[mdl] ?? 0) + n;
  }
  const [bd, bt] = [...perDay.entries()].sort((a, b) => b[1] - a[1])[0];
  usageBackfill = { tokens: [...perDay.values()].reduce((a, b) => a + b, 0), since: [...perDay.keys()].sort()[0], biggestDay: { day: bd, tokens: bt } };
}
```

and return `usageBackfill` instead of `null`. `coverage` must be computed before this block, and must ignore the `sanduhr` source row.

Register in `collect.ts`: `extraReaders` default includes `({ year, statuses }) => readSanduhr(sanduhrVault(), year, statuses)`; the collect test passes `extraReaders: []` so it never reads the real vault.

- [ ] **Step 4: Run** — `npx vitest run` — Expected: all PASS.

- [ ] **Step 5: Commit** — `git add src/readers/sanduhr.ts src/collect.ts src/crunch/metrics.ts test/sanduhr.test.ts test/collect.test.ts docs/superpowers/specs && git commit -m "feat: Sanduhr vault backfill and the long-memory card"`

---

### Task 18: 626 dashboard decisions (export file)

**Files:**
- Create: `src/readers/decisions.ts`
- Modify: `src/collect.ts`, `src/crunch/metrics.ts` (fill `decisions`), `page/review.ts` (pick one decision to show)
- Test: `test/decisions.test.ts`

**Interfaces:**
- Produces: `readDecisions(file: string | undefined, year: number, tz: string, projects: ProjectResolver, statuses): AsyncGenerator<Event>`.

Ruling: no dashboard API client. The reader takes a JSON file (`--decisions <file>` or `config.decisionsFile`) shaped `[{ "createdAt": ISO, "decision": string, "projectName"?: string }]`. Any user can produce one; Este produces it by asking Claude to export the year's decisions through the dashboard MCP. That keeps the CLI network-free and the reader general. Decision titles are user text: they are only shown on card 12 when the user picks one in the review screen (default: none picked, the card shows the count only). `Metrics.decisions = { count, picks: [] }`; the review screen lists the ten most recent titles as radio options, "none" selected, and passes the pick into the export's card data.

- [ ] **Step 1: Failing test**

```ts
// test/decisions.test.ts
import { it, expect } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readDecisions } from '../src/readers/decisions.js';
import { ProjectResolver } from '../src/project.js';
import type { Event, SourceStatus } from '../src/types.js';

it('reads the year\'s decisions from an export file, skipping bad rows', async () => {
  const f = join(mkdtempSync(join(tmpdir(), 'cw-')), 'd.json');
  writeFileSync(f, JSON.stringify([{ createdAt: '2026-04-01T10:00:00Z', decision: 'Picked X over Y' },
    { createdAt: '2025-04-01T10:00:00Z', decision: 'old' }, { decision: 'no date' }, 'junk']));
  const st: SourceStatus[] = [];
  const ev: Event[] = [];
  for await (const e of readDecisions(f, 2026, 'UTC', new ProjectResolver({ roots: [], configDirs: [], emails: [], tags: { folders: {}, repos: {} } }), st)) ev.push(e);
  expect(ev).toHaveLength(1);
  expect(st[0]).toMatchObject({ name: 'decisions', status: 'read', events: 1, badLines: 2 });
});
```

- [ ] **Step 2: Implement**

```ts
// src/readers/decisions.ts
import { readFileSync } from 'node:fs';
import type { Event, SourceStatus } from '../types.js';
import type { ProjectResolver } from '../project.js';
import { validIso } from './jsonl.js';
import { inYear } from '../crunch/time.js';

export async function* readDecisions(file: string | undefined, year: number, tz: string, projects: ProjectResolver,
  statuses: SourceStatus[]): AsyncGenerator<Event> {
  const status: SourceStatus = { name: 'decisions', status: file ? 'read' : 'not-found', events: 0, badLines: 0 };
  statuses.push(status);
  if (!file) return;
  let rows: unknown;
  try { rows = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { status.status = 'failed'; status.error = (e as Error).constructor.name; return; }
  if (!Array.isArray(rows)) { status.status = 'failed'; status.error = 'NotAnArray'; return; }
  for (const r of rows) {
    const at = r && typeof r === 'object' ? validIso((r as Record<string, unknown>).createdAt as string | undefined) : undefined;
    if (!at) { status.badLines++; continue; }
    if (!inYear(at, year, tz)) continue;
    const name = (r as Record<string, unknown>).projectName;
    const project = { id: `decision:${typeof name === 'string' ? name : 'none'}`, name: typeof name === 'string' ? name : 'unknown', tag: 'personal' as const };
    const title = (r as Record<string, unknown>).decision;
    status.events++;
    if (!status.earliest || at < status.earliest) status.earliest = at;
    yield { kind: 'decision', at, project, title: typeof title === 'string' ? title.slice(0, 140) : undefined };
  }
}
```

In `computeMetrics`: `const dec = ev.filter(e => e.kind === 'decision'); decisions = dec.length ? { count: dec.length, picks: [] } : null;` and pass the ten most recent titles through `WrappedReport` as `decisionTitles` (add the field to `WrappedReport`) for the review screen. Register the reader in `collect.ts` with `cfg.decisionsFile ?? v.decisions`.

- [ ] **Step 3: Run** — `npx vitest run && npx playwright test` — Expected: all PASS.

- [ ] **Step 4: Commit** — `git add src page test && git commit -m "feat: decisions card from a dashboard export file"`

---

### Task 19: README, real-data run across machines, archetype tuning

**Files:**
- Create: `README.md`
- Modify: `src/crunch/archetypes.ts` (thresholds, only if Step 4 says so)

- [ ] **Step 1: README** (for any coder; invented example numbers only)

Sections: what it is (two sentences), run it (`npx coding-wrapped`), what it reads (table of sources and paths), what it never does (no upload, no telemetry, loopback only, read-only on logs), several machines (`collect` on each, move the files yourself, `merge`, `crunch`, `open`), employer work (tags in `~/.coding-wrapped/config.json` with an example using `client-site`), **why your year might look short** (Claude Code deletes transcripts after `cleanupPeriodDays`, 30 by default: set it to 3650 in `~/.claude/settings.json` today for next year's Wrapped; the coverage line on each card tells you how far back your logs go), exports, the trademark line ("Claude" and "Claude Code" are trademarks of Anthropic PBC, "Codex" of OpenAI, "Antigravity" of Google LLC, used nominatively; not affiliated), license MIT, 626Labs LLC.

- [ ] **Step 2: Run on Dunder first.** Este's building lives on Dunder. On Dunder: `npm run build`, then `node dist/cli.js sources` and read the list with Este: confirm the git emails, tag the employer config folder and repos `work` (or `excluded`, Este's call per folder), then `node dist/cli.js collect --out events-dunder-2026.json`. Check `cleanupPeriodDays` in both config folders on Dunder and say how far back its transcripts go. Never paste the events file or its numbers anywhere public; it holds real project names.

- [ ] **Step 3: Collect on Neb and the Mac, merge, open.** `collect` on Neb (and on the Mac, if Este wants it in), move the files to one machine by hand, then `merge events-dunder-2026.json events-neb-2026.json [events-mac-2026.json] --out events-all-2026.json`, `crunch events-all-2026.json`, `open wrapped-2026.json`. Walk every card with Este. Anything wrong is a bug against a task above, fixed with a test, not a hand edit of the JSON.

- [ ] **Step 4: Tune archetypes.** Print every archetype's score for Este's real year (add a hidden `--debug-archetypes` flag that prints `ARCHETYPES.map(a => [a.name, a.score(m)])`). If the winner feels wrong to Este, adjust thresholds, re-run the archetype tests (fixtures must still pass), and record the new thresholds and the reason in a comment beside each changed rule. Log the change as a decision on the dashboard project.

- [ ] **Step 5: Commit** — `git add README.md src/crunch/archetypes.ts src/cli.ts && git commit -m "docs: README; tune archetypes against a real year"`

---

### Task 20: ffmpeg video with narration (first to cut)

**Files:**
- Create: `src/video-ffmpeg.ts`
- Modify: `src/cli.ts` (pass the handler to `serve`), `page/review.ts` (show "Narrated video" when `/api/caps` says ffmpeg)
- Test: `test/ffmpeg.test.ts` (skipped when ffmpeg is absent)

**Interfaces:**
- Consumes: card PNGs posted by the page, card `narration` lines from the report.
- Produces: `renderVideo(o: { pngs: Buffer[]; narration: string[]; workDir: string; voice?: { key: string; voiceId: string } }): Promise<string>` (mp4 path); `videoHandler(reportPath): VideoHandler` for `serve`.

Rules (from the demo-video and tiktok-video-maker recipes): one segment per card, each `max(2.0, narrationSeconds + 0.35)` long; still image over a blurred, darkened copy of itself; one `slide_up` entrance; segments concatenated with `-c copy`. Narration is cache-first: `~/.coding-wrapped/voice/<sha256(voiceId + text)>.mp3` is reused if present; otherwise ElevenLabs `POST https://api.elevenlabs.io/v1/text-to-speech/{voiceId}` with header `xi-api-key` and body `{ "text": ..., "model_id": "eleven_multilingual_v2" }` writes it. Key and voice id come only from `ELEVENLABS_API_KEY` and `ELEVENLABS_VOICE_ID` in env; never logged, never written to config. No key: silent video at 2.0 s per card. A configured key that fails is an error shown to the user, not silent fallback. The page posts a zip of the reviewed PNGs (names already mapped) as the request body; the server never re-renders cards itself, so the review screen stays the only place names are decided.

- [ ] **Step 1: Failing test**

```ts
// test/ffmpeg.test.ts
import { it, expect } from 'vitest';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { renderVideo } from '../src/video-ffmpeg.js';

const has = spawnSync('ffmpeg', ['-version']).status === 0;

it.skipIf(!has)('renders a silent vertical mp4 at 2 s per card', async () => {
  const d = mkdtempSync(join(tmpdir(), 'cw-ff-'));
  const png = join(d, 'c.png');
  execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'color=c=0x223344:s=1080x1920', '-frames:v', '1', png], { stdio: 'ignore' });
  const out = await renderVideo({ pngs: [readFileSync(png), readFileSync(png), readFileSync(png)], narration: ['a', 'b', 'c'], workDir: d });
  const probe = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', out], { encoding: 'utf8' });
  const j = JSON.parse(probe);
  expect(j.streams[0]).toMatchObject({ width: 1080, height: 1920 });
  expect(Math.abs(Number(j.format.duration) - 6)).toBeLessThan(0.3);
});
```

- [ ] **Step 2: Implement**

```ts
// src/video-ffmpeg.ts
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { unzipSync } from 'fflate';
import type { VideoHandler } from './serve.js';

const FPS = 30;
const ff = (args: string[]) => execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...args]);
const seconds = (file: string) => Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { encoding: 'utf8' }).trim());

async function voiceFor(text: string, voice: { key: string; voiceId: string }): Promise<string> {
  const dir = join(homedir(), '.coding-wrapped', 'voice');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, createHash('sha256').update(voice.voiceId + '\n' + text).digest('hex') + '.mp3');
  if (existsSync(file)) return file;
  const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voice.voiceId)}`, {
    method: 'POST', headers: { 'xi-api-key': voice.key, 'content-type': 'application/json', accept: 'audio/mpeg' },
    body: JSON.stringify({ text, model_id: 'eleven_multilingual_v2' }) });
  if (!res.ok) throw new Error(`narration failed: HTTP ${res.status}`);
  writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  return file;
}

export async function renderVideo(o: { pngs: Buffer[]; narration: string[]; workDir: string; voice?: { key: string; voiceId: string } }): Promise<string> {
  mkdirSync(o.workDir, { recursive: true });
  const segs: string[] = [];
  for (const [i, png] of o.pngs.entries()) {
    const img = join(o.workDir, `card-${i}.png`);
    writeFileSync(img, png);
    const audio = o.voice && o.narration[i] ? await voiceFor(o.narration[i], o.voice) : undefined;
    const dur = Math.max(2.0, audio ? seconds(audio) + 0.35 : 0);
    const seg = join(o.workDir, `seg-${i}.mp4`);
    const filter = `[0:v]scale=1080:1920,boxblur=30:5,eq=brightness=-0.25[bg];[0:v]scale=-2:1766[fg];`
      + `[bg][fg]overlay=x=(W-w)/2:y='(H-h)/2+(H*0.08)*max(0,1-t/0.3)',format=yuv420p[v]`;
    const args = ['-loop', '1', '-framerate', String(FPS), '-t', dur.toFixed(3), '-i', img];
    if (audio) args.push('-i', audio); else args.push('-f', 'lavfi', '-t', dur.toFixed(3), '-i', 'anullsrc=r=48000:cl=stereo');
    ff([...args, '-filter_complex', filter, '-map', '[v]', '-map', '1:a', '-c:v', 'libx264', '-preset', 'medium', '-crf', '20',
      '-r', String(FPS), '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-af', 'apad', '-t', dur.toFixed(3), seg]);
    segs.push(seg);
  }
  const list = join(o.workDir, 'list.txt');
  writeFileSync(list, segs.map((s) => `file '${s.replace(/'/g, "'\\''")}'`).join('\n'));
  const out = join(o.workDir, 'coding-wrapped.mp4');
  ff(['-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', out]);
  return out;
}

export function videoHandler(reportPath: string, workRoot: string): VideoHandler {
  return async (req: IncomingMessage, res: ServerResponse) => {
    const body = Buffer.concat(await req.toArray());
    const files = unzipSync(new Uint8Array(body));
    const pngs = Object.keys(files).sort().map((k) => Buffer.from(files[k]));
    const report = JSON.parse((await import('node:fs')).readFileSync(reportPath, 'utf8')) as { cards: { narration: string }[] };
    const key = process.env.ELEVENLABS_API_KEY, voiceId = process.env.ELEVENLABS_VOICE_ID;
    try {
      const out = await renderVideo({ pngs, narration: report.cards.map((c) => c.narration), workDir: join(workRoot, `video-${Date.now()}`),
        voice: key && voiceId ? { key, voiceId } : undefined });
      res.writeHead(200, { 'content-type': 'video/mp4' });
      res.end((await import('node:fs')).readFileSync(out));
    } catch (e) {
      res.writeHead(500, { 'content-type': 'text/plain' });
      res.end((e as Error).message.startsWith('narration failed') ? (e as Error).message : 'video render failed');
    }
  };
}
```

Move `fflate` from devDependencies to dependencies (the CLI now unzips at runtime; this is the one runtime dependency, and the Global Constraint "zero runtime npm dependencies" is amended to "fflate only" in the same commit). Pass `video: videoHandler(reportPath, dir)` to `serve` in `openReport`. The page: when caps report ffmpeg, the review dialog shows "Narrated video (ffmpeg)", which zips the reviewed PNGs (same code as `exportAll`, without the download), POSTs to `/api/video`, and downloads the returned mp4. The card's per-card duration may exceed 2 s with narration; the narration line never contains a personal project name (Task 10), so a narrated video cannot leak one even if the user reveals names on the cards.

- [ ] **Step 3: Run** — `npx vitest run test/ffmpeg.test.ts` — Expected: PASS where ffmpeg is installed, SKIPPED otherwise. Then render Este's narrated video once with their key in env and watch it with sound, start to finish.

- [ ] **Step 4: Commit** — `git add src/video-ffmpeg.ts src/cli.ts page package.json package-lock.json test/ffmpeg.test.ts && git commit -m "feat: ffmpeg video path with cache-first ElevenLabs narration"`

---

## Execution order

1 → 2 → 3 → 4 → 5 → 6 → 7 → 8 → 9 → **11 → 10** → 12 → 13 → 14 → 15 → 16 → 17 → 18 → 19 → 20.

Cut order if 2026-12-31 is at risk (decision bWGmmHcjZ9tKomBzKRJv): Task 20, then Task 18, then Task 17. Tasks 1-16 and 19 are the year-end report; the merge (Task 7) is core because Este's building is on Dunder.

## Self-review

- **Spec coverage:** readers (4-6, 17, 18), events file and merge (7), crunch rules (8-9), cards and coverage lines (10, 14), archetypes (11), privacy tags and scrub (3, 4-6, 10, 15), loopback server (13), image export (15), browser video (16), ffmpeg video (20), several machines (7, 19), errors and sources line (every reader, 14), testing (every task). Spec changes ruled in this plan: card 9 becomes The long memory (17); decisions come from an export file (18); music is user-supplied only and forces the webm path (16); `fflate` becomes the one runtime dependency (20); coverage windows on agent cards (decision 9RWnm4TRf6NGDD7ExYAi). Task 17 updates the spec file with the card 9 change; fold the other three into that same spec commit.
- **Placeholder scan:** two tasks carry a confirm-first step against real files (Antigravity's table name in Task 5, Sanduhr's Claude root name and Mac vault path in Task 17). Each names the exact file to read and what to change if the fact differs; neither ships a guess.
- **Type consistency:** `Event`, `ProjectRef`, `SourceStatus`, `EventsFile` (Task 1) are used unchanged downstream; `Metrics` (Task 9) gains only `usageBackfill.biggestDay`, already in the type; `WrappedReport` gains `decisionTitles` in Task 18, added to the type there.
- **Review Focus:** short year (Task 10 coverage test), overlapping agents (Task 8), one repo two clones (Tasks 3, 7), work-name leak (Tasks 10, 14), midnight and New Year (Task 8).

