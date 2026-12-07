import { readdirSync, statSync, existsSync } from 'node:fs';
import { join, basename } from 'node:path';
import { homedir } from 'node:os';
import type { Event, SourceStatus, Tag } from '../types.js';
import type { ProjectResolver } from '../project.js';
import { readJsonl, str, num, obj, validIso } from './jsonl.js';
import { inYear } from '../crunch/time.js';

export function codexHomes(): string[] {
  const c = [process.env.CODEX_HOME, join(homedir(), '.codex')].filter((p): p is string => !!p && existsSync(join(p, 'sessions')));
  return [...new Set(c.map((p) => p.toLowerCase()))].map((l) => c.find((p) => p.toLowerCase() === l)!);
}

// The sessions root must be readable (a failure surfaces); unreadable subfolders are skipped.
function* rollouts(dir: string, root = true): Generator<string> {
  let names: string[];
  try { names = readdirSync(dir); } catch (e) { if (root) throw e; return; }
  for (const n of names) {
    const p = join(dir, n);
    let s; try { s = statSync(p); } catch { continue; }
    if (s.isDirectory()) yield* rollouts(p, false);
    else if (n.startsWith('rollout-') && n.endsWith('.jsonl')) yield p;
  }
}

interface Usage { input: number; cached: number; write: number; output: number }
const usage = (o: Record<string, unknown> | undefined): Usage | undefined => o && {
  input: num(o, 'input_tokens'), cached: num(o, 'cached_input_tokens'), write: num(o, 'cache_write_input_tokens'), output: num(o, 'output_tokens') };
const fresh = (u: Usage) => Math.max(0, u.input - u.cached) + u.write;

// An empty string is never an id.
const idOf = (o: unknown, k: string): string | undefined => {
  const v = str(o, k);
  return v && v.length ? v : undefined;
};

const clamp = (u: Usage): Usage => ({ input: Math.max(0, u.input), cached: Math.max(0, u.cached), write: Math.max(0, u.write), output: Math.max(0, u.output) });

export async function* readCodex(homes: string[], year: number, tz: string, projects: ProjectResolver,
  statuses: SourceStatus[], homeTag?: (home: string) => Tag | undefined): AsyncGenerator<Event> {
  const status: SourceStatus = { name: 'codex', status: homes.length ? 'read' : 'not-found', events: 0, badLines: 0 };
  statuses.push(status);
  const counter = { bad: 0 };
  let readable = 0;
  let failure: string | undefined;
  let skipped = 0;
  for (const home of homes) {
    const sourceTag = homeTag?.(home);
    if (sourceTag === 'excluded') { skipped++; continue; }   // an excluded home is not read at all
    let files: string[];
    try { files = [...rollouts(join(home, 'sessions'))]; } catch (e) { failure = (e as Error).constructor.name; continue; }
    for (const file of files) {
    // A rollout is identified by its file name (carries the thread uuid), never its absolute path.
    const rid = basename(file, '.jsonl');
    try {
      let cwd: string | undefined, model: string | undefined, session = rid;
      let child = false;
      let prev: Usage | undefined;
      let n = 0;
      for await (const d of readJsonl(file, counter)) {
        n++;
        const p = obj(d, 'payload');
        const type = str(d, 'type');
        if (type === 'session_meta') {
          cwd = str(p, 'cwd') ?? cwd;
          const parent = idOf(p, 'parent_thread_id') ?? idOf(p, 'forked_from_id');
          // A forked rollout repeats its meta: once a child, always a child.
          if (parent) { child = true; session = parent; }
          else if (!child) session = idOf(p, 'id') ?? session;
          continue;
        }
        if (type === 'turn_context') { cwd = str(p, 'cwd') ?? cwd; model = str(p, 'model') ?? model; continue; }
        if (type !== 'event_msg') continue;
        const at = validIso(str(d, 'timestamp'));
        if (!at) continue;
        const pt = str(p, 'type');
        let ev: Event | undefined;
        const project = projects.resolve(cwd, sourceTag, 'codex');
        if (pt === 'task_started' || pt === 'user_message') {
          if (child) continue;
          ev = { kind: 'turn', agent: 'codex', session, at, project, prompt: true, key: `codex:${rid}:${n}` };
        } else if (pt === 'token_count') {
          const info = obj(p, 'info');
          const total = usage(obj(info, 'total_token_usage'));
          const last = usage(obj(info, 'last_token_usage'));
          if (!total) continue;
          let delta: Usage;
          if (!prev) delta = total;
          else if (total.input < prev.input || total.cached < prev.cached || total.write < prev.write || total.output < prev.output) delta = last ?? total;
          else delta = { input: total.input - prev.input, cached: total.cached - prev.cached, write: total.write - prev.write, output: total.output - prev.output };
          delta = clamp(delta);
          prev = total; // baseline advances even for excluded readings, so their tokens never leak into the next delta
          if (project.tag === 'excluded') continue;
          ev = { kind: 'turn', agent: 'codex', session, at, project, prompt: false, model, key: `codex:${rid}:${n}`,
            tokensIn: fresh(delta), tokensOut: delta.output };
        }
        if (!ev || project.tag === 'excluded' || !inYear(at, year, tz)) continue;
        status.events++;
        if (!status.earliest || at < status.earliest) status.earliest = at;
        yield ev;
      }
      readable++;
    } catch (e) {
      failure = (e as Error).constructor.name;
    }
    }
  }
  if (homes.length && skipped === homes.length) status.status = 'excluded';
  else if (failure && readable === 0) { status.status = 'failed'; status.error = failure; }
  status.badLines = counter.bad;
}
