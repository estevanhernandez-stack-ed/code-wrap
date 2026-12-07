import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir, hostname } from 'node:os';
import type { AgentId, Event, SourceStatus } from '../types.js';

// meta.json "agent": "codex" | "antigravity"; absent or null is a Claude Code root.
const metaAgent = (v: unknown): AgentId | undefined =>
  v === undefined || v === null ? 'claude' : v === 'codex' || v === 'antigravity' ? v : undefined;

export function sanduhrVault(): string | undefined {
  const c = process.platform === 'win32'
    ? join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'Sanduhr', 'vault')
    : join(homedir(), 'Library', 'Application Support', 'Sanduhr', 'vault');
  return existsSync(c) ? c : undefined;
}

type Shard = { schema_version?: number; days?: Record<string, { total?: number; input?: number; output?: number; by_model?: Record<string, number> }> };

const okNum = (x: unknown) => x === undefined || (typeof x === 'number' && Number.isFinite(x) && x >= 0);
const validDay = (d: NonNullable<Shard['days']>[string]): boolean => {
  if (!okNum(d.total) || !okNum(d.input) || !okNum(d.output)) return false;
  const m = d.by_model as unknown;
  if (m === undefined) return true;
  if (!m || typeof m !== 'object' || Array.isArray(m)) return false;
  return Object.values(m).every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0);
};
// A real calendar date whose year and month match the shard file's YYYY-MM.
const realDay = (day: string, ym: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day.slice(0, 7) !== ym) return false;
  const t = Date.parse(day + 'T00:00:00Z');
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === day;
};

export async function* readSanduhr(vault: string | undefined, year: number, statuses: SourceStatus[]): AsyncGenerator<Event> {
  const status: SourceStatus = { name: 'sanduhr', status: vault ? 'read' : 'not-found', events: 0, badLines: 0 };
  statuses.push(status);
  if (!vault) return;
  let roots: string[] = [];
  try { roots = readdirSync(vault, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort(); }
  catch { status.status = 'failed'; status.error = 'ReadError'; return; }
  for (const root of roots) {
    // Read only the agent field; nothing else in meta.json (it can hold paths) may reach an event.
    let agent: AgentId | undefined;
    try {
      const meta = JSON.parse(readFileSync(join(vault, root, 'meta.json'), 'utf8')) as { agent?: unknown } | null;
      if (!meta || typeof meta !== 'object') throw new Error('meta');
      agent = metaAgent(meta.agent);
    } catch { status.badLines++; continue; }
    if (!agent) continue;
    const id = createHash('sha256').update(hostname().toLowerCase() + ':' + root).digest('hex').slice(0, 12);
    let files: string[] = [];
    try { files = readdirSync(join(vault, root)).filter((f) => /^rollups-\d{4}-(0[1-9]|1[0-2])\.json$/.test(f) && f.slice(8, 12) === String(year)).sort(); }
    catch { status.badLines++; continue; }
    for (const f of files) {
      let shard: Shard;
      try { shard = JSON.parse(readFileSync(join(vault, root, f), 'utf8')) as Shard; } catch { status.badLines++; continue; }
      if (!shard || typeof shard !== 'object') { status.badLines++; continue; }
      if ((shard.schema_version ?? 1) > 1) { status.status = 'failed'; status.error = 'SchemaVersion'; continue; }
      for (const [day, d] of Object.entries(shard.days ?? {})) {
        if (!realDay(day, f.slice(8, 15)) || !d || typeof d !== 'object' || Array.isArray(d) || !validDay(d)) { status.badLines++; continue; }
        const input = d.input ?? 0, output = d.output ?? 0, total = d.total ?? 0;
        const legacy = input + output === 0 && total > 0;
        status.events++;
        if (!status.earliest || day < status.earliest.slice(0, 10)) status.earliest = `${day}T00:00:00.000Z`;
        yield { kind: 'usage-day', agent, day, vault: id, tokensIn: legacy ? total : input, tokensOut: legacy ? 0 : output, byModel: d.by_model ?? {} };
      }
    }
  }
}
