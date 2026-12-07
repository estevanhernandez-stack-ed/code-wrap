import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import type { Event, SourceStatus, Tag } from '../types.js';
import type { ProjectResolver } from '../project.js';
import { readJsonl, str, num, validIso } from './jsonl.js';
import { inYear } from '../crunch/time.js';

export function antigravityHome(): string | undefined {
  const h = join(homedir(), '.gemini', 'antigravity-cli');
  return existsSync(join(h, 'brain')) ? h : undefined;
}

interface Sqlite { prepare(sql: string): { all(): unknown[] }; close(): void }

async function workspaces(home: string): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  try {
    // Variable specifier: node:sqlite is absent from older Node and from this project's type set.
    const mod = 'node:sqlite';
    const { DatabaseSync } = (await import(mod)) as { DatabaseSync: new (path: string, o: { readOnly: boolean }) => Sqlite };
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
  } catch { /* no node:sqlite or unreadable db: projects stay unknown */ }
  return map;
}

export async function* readAntigravity(home: string | undefined, year: number, tz: string, projects: ProjectResolver,
  statuses: SourceStatus[], sourceTag?: Tag): AsyncGenerator<Event> {
  const status: SourceStatus = { name: 'antigravity', status: home ? 'read' : 'not-found', events: 0, badLines: 0 };
  statuses.push(status);
  if (!home) return;
  if (sourceTag === 'excluded') { status.status = 'excluded'; return; }   // an excluded home is not read at all
  const counter = { bad: 0 };
  let readable = 0;
  let failure: string | undefined;
  let convs: string[] = [];
  try { convs = readdirSync(join(home, 'brain')); } catch (e) { failure = (e as Error).constructor.name; }
  const ws = convs.length ? await workspaces(home) : new Map<string, string>();
  for (const conv of convs) {
    const file = join(home, 'brain', conv, '.system_generated', 'logs', 'transcript.jsonl');
    if (!existsSync(file)) continue;
    try {
      const project = projects.resolve(ws.get(conv), sourceTag, 'antigravity');
      if (project.tag === 'excluded') { readable++; continue; }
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
      readable++;
    } catch (e) {
      failure = (e as Error).constructor.name;
    }
  }
  if (failure && readable === 0) { status.status = 'failed'; status.error = failure; }
  status.badLines = counter.bad;
}
