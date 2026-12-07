import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Event, ProjectRef, SourceStatus, Tag } from '../types.js';
import { WORK_NAME } from '../types.js';
import type { Config } from '../config.js';
import { repoTagFor } from '../config.js';
import { pseudonym } from '../pseudonym.js';
import { validIso } from './jsonl.js';
import { inYear } from '../crunch/time.js';

interface Row { at: string; tag: Tag; project: ProjectRef; title?: string }

const projectFor = (cfg: Config, name: unknown): ProjectRef => {
  const raw = typeof name === 'string' && name ? name : undefined;
  const tag: Tag = (raw ? repoTagFor(cfg, raw, undefined) : undefined) ?? cfg.defaultTag ?? 'personal';
  const id = createHash('sha256').update('decision-project:' + (raw ? raw.toLowerCase() : 'none')).digest('hex').slice(0, 12);
  return { id, name: tag === 'work' ? WORK_NAME : pseudonym(id), tag };
};

/** Parses the export. Rows outside the year or with no valid date are dropped; bad rows are counted. */
function parseRows(file: string, year: number, tz: string, cfg: Config): { rows: Row[]; bad: number; error?: string } {
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { return { rows: [], bad: 0, error: (e as Error).constructor.name }; }
  if (!Array.isArray(raw)) return { rows: [], bad: 0, error: 'NotAnArray' };
  const rows: Row[] = [];
  let bad = 0;
  for (const r of raw) {
    const o = r && typeof r === 'object' ? (r as Record<string, unknown>) : undefined;
    const at = o && typeof o.createdAt === 'string' ? validIso(o.createdAt) : undefined;
    if (!o || !at) { bad++; continue; }
    if (!inYear(at, year, tz)) continue;
    const project = projectFor(cfg, o.projectName);
    rows.push({ at, tag: project.tag, project, title: typeof o.decision === 'string' ? o.decision.slice(0, 140) : undefined });
  }
  return { rows, bad };
}

// Events never carry decision text; project ids are hashes and names are masked here, before any file is written.
export async function* readDecisions(file: string | undefined, year: number, tz: string, cfg: Config,
  statuses: SourceStatus[]): AsyncGenerator<Event> {
  const status: SourceStatus = { name: 'decisions', status: file ? 'read' : 'not-found', events: 0, badLines: 0 };
  statuses.push(status);
  if (!file) return;
  const { rows, bad, error } = parseRows(file, year, tz, cfg);
  if (error) { status.status = 'failed'; status.error = error; return; }
  status.badLines = bad;
  for (const r of rows) {
    if (r.tag === 'excluded') continue;
    status.events++;
    if (!status.earliest || r.at < status.earliest) status.earliest = r.at;
    yield { kind: 'decision', at: r.at, project: r.project };
  }
}

/** Crunch-time only: the newest titles from the local export, never work or excluded rows. */
export function readDecisionTitles(file: string, year: number, tz: string, cfg: Config, limit = 10): string[] {
  return parseRows(file, year, tz, cfg).rows
    .filter((r) => r.tag === 'personal' && r.title)
    .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
    .slice(0, limit).map((r) => r.title!);
}
