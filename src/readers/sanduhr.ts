import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { homedir, hostname } from 'node:os';
import type { AgentId, Event, SourceStatus, Tag } from '../types.js';

// meta.json "agent": "codex" | "antigravity"; absent or null is a Claude Code root.
const metaAgent = (v: unknown): AgentId | undefined =>
  v === undefined || v === null ? 'claude' : v === 'codex' || v === 'antigravity' ? v : undefined;

/** An agent home on this machine and its tenant tag, for attributing vault roots. Paths are compared locally only. */
export interface VaultHome { agent: AgentId; path: string; tag: Tag | undefined }

const trimEnd = (p: string) => p.replace(/[\\/]+$/, '');
const fold = (p: string) => trimEnd(resolve(p).split(sep).join('/')).toLowerCase();
// The Mac names a Claude Code root by the first 16 hex digits of the SHA-256 of the home's standardized,
// lowercased path (Sanduhr mac/Sources/Sanduhr/Services/VaultService.swift, VaultFolderID).
const macRootId = (p: string) => createHash('sha256').update(trimEnd(resolve(p)).toLowerCase()).digest('hex').slice(0, 16);

/** The homes a vault root holds, by Sanduhr's naming. A Claude Code root is the home's folder name under the user
 *  profile (Windows) or the hash of its path (Mac). `codex` and `antigravity` are agent roots that fold every home of
 *  that agent. An empty list means the root cannot be attributed. */
function homesOf(root: string, agent: AgentId, homes: VaultHome[]): VaultHome[] {
  const mine = homes.filter((h) => h.agent === agent);
  if (agent !== 'claude') return root === agent ? mine : [];
  const lower = root.toLowerCase();
  return mine.filter((h) => fold(join(homedir(), root)) === fold(h.path) || macRootId(h.path) === lower);
}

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

/** `homes` walls the vault. When any home is excluded, a root attributed to an excluded home is skipped, and so is a
 *  root that cannot be attributed (fail closed); both are counted, as numbers. With no exclusion every root is read. */
export async function* readSanduhr(vault: string | undefined, year: number, statuses: SourceStatus[], homes?: VaultHome[]): AsyncGenerator<Event> {
  const status: SourceStatus = { name: 'sanduhr', status: vault ? 'read' : 'not-found', events: 0, badLines: 0 };
  statuses.push(status);
  if (!vault) return;
  let roots: string[] = [];
  try { roots = readdirSync(vault, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort(); }
  catch { status.status = 'failed'; status.error = 'ReadError'; return; }
  const walled = homes?.some((h) => h.tag === 'excluded') === true;
  if (walled) { status.rootsExcluded = 0; status.rootsUnattributed = 0; }
  for (const root of roots) {
    // Read only the agent field; nothing else in meta.json (it can hold paths) may reach an event.
    let agent: AgentId | undefined;
    try {
      const meta = JSON.parse(readFileSync(join(vault, root, 'meta.json'), 'utf8')) as { agent?: unknown } | null;
      if (!meta || typeof meta !== 'object') throw new Error('meta');
      agent = metaAgent(meta.agent);
    } catch { status.badLines++; continue; }
    if (!agent) continue;
    if (walled) {
      const owners = homesOf(root, agent, homes ?? []);
      if (!owners.length) { status.rootsUnattributed = (status.rootsUnattributed ?? 0) + 1; continue; }
      if (owners.some((h) => h.tag === 'excluded')) { status.rootsExcluded = (status.rootsExcluded ?? 0) + 1; continue; }
    }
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
