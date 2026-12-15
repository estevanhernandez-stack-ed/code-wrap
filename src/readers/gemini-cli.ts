import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import type { Event, ProjectRef, SourceStatus, Tag } from '../types.js';
import type { ProjectResolver } from '../project.js';
import { readJsonl, str, num, obj, validIso } from './jsonl.js';
import { inYear } from '../crunch/time.js';

/** Gemini CLI keeps one folder per project under `~/.gemini/tmp`, holding `chats/` and `logs.json`. */
export function geminiTmp(): string | undefined {
  const t = join(homedir(), '.gemini', 'tmp');
  return existsSync(t) ? t : undefined;
}

// Gemini CLI as an A2A agent server: every session is one identical machine prompt with no reply. Not coding.
const AUTOMATED_SESSIONS = new Set(['a2a-server']);

type Msg = Record<string, unknown>;

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** The project folder a tmp folder belongs to: its `.project_root`, else a known repo root whose hash names it. */
function projectPath(dir: string, name: string, byHash: Map<string, string>): string | undefined {
  try {
    const p = readFileSync(join(dir, '.project_root'), 'utf8').trim();
    if (p) return p;
  } catch { /* older layout: the folder is named by the hash of the project path */ }
  return byHash.get(name);
}

function readJson(path: string): unknown {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return undefined; }
}

/** A chat file's session id and messages. A `.jsonl` chat is a header line then `$set` snapshots: the last one wins. */
async function chat(path: string, counter: { bad: number }): Promise<{ session?: string; messages: Msg[] }> {
  if (path.endsWith('.json')) {
    const o = readJson(path);
    if (!o || typeof o !== 'object') { counter.bad++; return { messages: [] }; }
    const m = (o as Msg).messages;
    return { session: str(o, 'sessionId'), messages: Array.isArray(m) ? m.filter((x): x is Msg => !!x && typeof x === 'object') : [] };
  }
  let session: string | undefined;
  let snapshot: Msg[] | undefined;
  const loose: Msg[] = [];
  for await (const d of readJsonl(path, counter)) {
    if (!session && str(d, 'sessionId') && 'startTime' in d) {
      session = str(d, 'sessionId');
      if (AUTOMATED_SESSIONS.has(session!)) return { session, messages: [] };
      continue;
    }
    const set = obj(d, '$set');
    if (set && Array.isArray(set.messages)) snapshot = set.messages.filter((x): x is Msg => !!x && typeof x === 'object');
    else if (str(d, 'type') && str(d, 'timestamp')) loose.push(d);
  }
  return { session, messages: snapshot ?? loose };
}

export async function* readGeminiCli(tmp: string | undefined, year: number, tz: string, projects: ProjectResolver,
  statuses: SourceStatus[], sourceTag?: Tag, knownRoots: string[] = []): AsyncGenerator<Event> {
  const status: SourceStatus = { name: 'gemini', status: tmp ? 'read' : 'not-found', events: 0, badLines: 0 };
  statuses.push(status);
  if (!tmp) return;
  if (sourceTag === 'excluded') { status.status = 'excluded'; return; }
  const byHash = new Map(knownRoots.map((r) => [sha256(r), r] as const));
  const counter = { bad: 0 };
  let folders: string[] = [];
  try { folders = readdirSync(tmp).filter((n) => { try { return statSync(join(tmp, n)).isDirectory(); } catch { return false; } }); }
  catch (e) { status.status = 'failed'; status.error = (e as Error).constructor.name; return; }
  const seen = new Set<string>();
  type Turn = Extract<Event, { kind: 'turn' }>;
  const emit = (ev: Turn): Turn | undefined => {
    if (seen.has(ev.key)) return undefined;
    seen.add(ev.key);
    status.events++;
    if (!status.earliest || ev.at < status.earliest) status.earliest = ev.at;
    return ev;
  };
  for (const name of folders) {
    const dir = join(tmp, name);
    let project: ProjectRef | undefined;
    const proj = () => (project ??= projects.resolve(projectPath(dir, name, byHash), sourceTag, 'gemini'));
    const chats = join(dir, 'chats');
    let files: string[] = [];
    try { files = readdirSync(chats).filter((f) => /^session-.*\.jsonl?$/.test(f)); } catch { /* no chats */ }
    for (const f of files) {
      let c;
      try { c = await chat(join(chats, f), counter); } catch { counter.bad++; continue; }
      if (!c.messages.length) continue;
      const session = c.session ?? f;
      if (proj().tag === 'excluded') break;
      for (const m of c.messages) {
        const at = validIso(str(m, 'timestamp'));
        if (!at || !inYear(at, year, tz)) continue;
        const type = str(m, 'type');
        const base = { agent: 'gemini' as const, session, at, project: proj() };
        let ev: Turn | undefined;
        if (type === 'user') ev = { kind: 'turn', ...base, prompt: true, key: `gemini:${session}:u:${at.slice(0, 19)}` };
        else if (type === 'gemini') {
          const t = obj(m, 'tokens');
          ev = { kind: 'turn', ...base, prompt: false, model: str(m, 'model') ?? 'gemini', key: `gemini:${session}:a:${str(m, 'id') ?? at}`,
            tokensIn: t ? Math.max(0, num(t, 'input') - num(t, 'cached')) : 0,   // input includes the cached part
            tokensOut: t ? num(t, 'output') + num(t, 'thoughts') : 0 };
        }
        const out = ev && emit(ev);
        if (out) yield out;
      }
    }
    // logs.json lists prompts only. It fills sessions whose chat file is gone; prompts already read from a chat are skipped.
    const logs = readJson(join(dir, 'logs.json'));
    if (!Array.isArray(logs)) continue;
    for (const l of logs) {
      if (str(l, 'type') !== 'user') continue;
      const session = str(l, 'sessionId');
      const at = validIso(str(l, 'timestamp'));
      if (!session || AUTOMATED_SESSIONS.has(session) || !at || !inYear(at, year, tz)) continue;
      if (proj().tag === 'excluded') break;
      const out = emit({ kind: 'turn', agent: 'gemini', session, at, project: proj(), prompt: true, key: `gemini:${session}:u:${at.slice(0, 19)}` });
      if (out) yield out;
    }
  }
  status.badLines = counter.bad;
}
