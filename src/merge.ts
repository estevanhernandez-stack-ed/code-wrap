import { readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { WORK_NAME, type Event, type EventsFile, type ProjectRef, type SourceStatus, type Tag } from './types.js';
import { strongest } from './config.js';
import { pseudonym, maskTagName, isPseudonym } from './pseudonym.js';

export function eventKey(e: Event): string {
  switch (e.kind) {
    case 'commit': case 'pr': return `${e.kind}:${e.sha}`;
    case 'tag': return `tag:${e.project.id}:${e.name}`;
    case 'turn': case 'edit': return `${e.kind}:${e.key}`;
    case 'usage-day': return `usage:${e.vault}:${e.agent}:${e.day}`;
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
  const masked = new Set<string>();  // masked in any input stays masked
  for (const f of files) for (const e of f.events) {
    if (!('project' in e)) continue;
    tagOf.set(e.project.id, strongest(tagOf.get(e.project.id), e.project.tag));
    if (e.project.name === WORK_NAME || isPseudonym(e.project.name)) masked.add(e.project.id);
    if (!nameOf.has(e.project.id)) nameOf.set(e.project.id, e.project.name);
  }
  const refFor = (p: ProjectRef): ProjectRef => {
    const tag = tagOf.get(p.id) ?? p.tag;
    const name = tag === 'work' ? WORK_NAME : masked.has(p.id) ? pseudonym(p.id) : nameOf.get(p.id) ?? p.name;
    return { id: p.id, name, tag };
  };

  const seen = new Set<string>();
  const commitAt = new Map<string, number>();
  const events: Event[] = [];
  for (const f of files) for (const e of f.events) {
    if ('project' in e && (excluded.has(e.project.id) || tagOf.get(e.project.id) === 'excluded')) continue;
    let out: Event = e;
    if ('project' in e) {
      const project = refFor(e.project);
      out = { ...e, project } as Event;
      if (out.kind === 'tag' && (project.tag === 'work' || masked.has(project.id))) out = { ...out, name: maskTagName(out.name) };
    }
    const k = eventKey(out);
    if (seen.has(k)) {
      // One machine's clone may be behind: on the default branch anywhere means on it, and knowing beats not knowing.
      const at = commitAt.get(k);
      if (at !== undefined && out.kind === 'commit' && out.onDefault !== undefined) {
        const was = events[at] as Extract<Event, { kind: 'commit' }>;
        if (!was.onDefault) events[at] = { ...was, onDefault: out.onDefault };
      }
      continue;
    }
    seen.add(k);
    if (out.kind === 'commit') commitAt.set(k, events.length);
    events.push(out);
  }

  const sources = new Map<string, SourceStatus>();
  for (const f of files) for (const s of f.sources) {
    const prev = sources.get(s.name);
    if (!prev) { sources.set(s.name, { ...s }); continue; }
    prev.events += s.events;
    prev.badLines += s.badLines;
    for (const k of ['rootsExcluded', 'rootsUnattributed'] as const)
      if (s[k] !== undefined) prev[k] = (prev[k] ?? 0) + s[k];
    if (s.status === 'read') prev.status = 'read';
    if (s.earliest && (!prev.earliest || s.earliest < prev.earliest)) prev.earliest = s.earliest;
  }
  return { version: 1, host: [...new Set(files.flatMap((f) => f.host.split('+')))].sort().join('+'), year,
    generatedAt: new Date().toISOString(), sources: [...sources.values()], events, excluded: [...excluded].sort(),
    wall: files.every((f) => f.wall === true) };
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
