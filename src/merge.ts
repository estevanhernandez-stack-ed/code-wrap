import { readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { createHash } from 'node:crypto';
import { WORK_NAME, type Event, type EventsFile, type ProjectRef, type SourceStatus, type Tag } from './types.js';
import { strongest } from './config.js';

const HASHED_TAG = /^tag-[0-9a-f]{12}$/;
/** Tag names on work projects can carry product names; hash them. Idempotent. */
export const workTagName = (name: string): string =>
  HASHED_TAG.test(name) ? name : `tag-${createHash('sha256').update(name).digest('hex').slice(0, 12)}`;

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
  for (const f of files) if (f.version !== 1) throw new Error(`unsupported events file version ${String(f.version)}`);
  const year = files[0].year;
  if (files.some((f) => f.year !== year)) throw new Error('cannot merge files from different years');

  const excluded = new Set(files.flatMap((f) => f.excluded ?? []));
  const tagOf = new Map<string, Tag>();
  const nameOf = new Map<string, string>();
  for (const f of files) for (const e of f.events) {
    if (!('project' in e)) continue;
    tagOf.set(e.project.id, strongest(tagOf.get(e.project.id), e.project.tag));
    if (!nameOf.has(e.project.id)) nameOf.set(e.project.id, e.project.name);
  }
  const refFor = (p: ProjectRef): ProjectRef => {
    const tag = tagOf.get(p.id) ?? p.tag;
    return { id: p.id, name: tag === 'work' ? WORK_NAME : nameOf.get(p.id) ?? p.name, tag };
  };

  const seen = new Set<string>();
  const events: Event[] = [];
  for (const f of files) for (const e of f.events) {
    if ('project' in e && (excluded.has(e.project.id) || tagOf.get(e.project.id) === 'excluded')) continue;
    let out: Event = e;
    if ('project' in e) {
      const project = refFor(e.project);
      out = { ...e, project } as Event;
      if (out.kind === 'tag' && project.tag === 'work') out = { ...out, name: workTagName(out.name) };
    }
    const k = eventKey(out);
    if (seen.has(k)) continue;
    seen.add(k);
    events.push(out);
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
  return { version: 1, host: [...new Set(files.flatMap((f) => f.host.split('+')))].sort().join('+'), year,
    generatedAt: new Date().toISOString(), sources: [...sources.values()], events, excluded: [...excluded].sort() };
}

function readOne(path: string): EventsFile {
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(path, 'utf8')); } catch { throw new Error(`${basename(path)}: not an events file`); }
  const o = raw as Partial<EventsFile> | null;
  if (!o || typeof o !== 'object' || !Array.isArray(o.events) || !Array.isArray(o.sources)) throw new Error(`${basename(path)}: not an events file`);
  return o as EventsFile;
}

export function loadEventsFiles(inputs: string[], year?: number): EventsFile[] {
  const out: EventsFile[] = [];
  for (const input of inputs) {
    if (statSync(input).isDirectory()) {
      const suffix = year === undefined ? undefined : `-${year}.json`;
      const names = readdirSync(input).filter((n) => /^events-.*\.json$/.test(n) && (!suffix || n.endsWith(suffix))).sort();
      for (const n of names) out.push(readOne(join(input, n)));
    } else out.push(readOne(input));
  }
  return out;
}
