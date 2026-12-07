import { hostname } from 'node:os';
import type { Event, EventsFile, SourceStatus, Tag } from './types.js';
import type { Config } from './config.js';
import { ProjectResolver } from './project.js';
import { readClaude, claudeDirs, type ClaudeDir } from './readers/claude.js';
import { readCodex, codexHomes } from './readers/codex.js';
import { readAntigravity, antigravityHome } from './readers/antigravity.js';
import { readSanduhr, sanduhrVault } from './readers/sanduhr.js';
import { readDecisions } from './readers/decisions.js';
import { readGit, discoverRepos, defaultEmails } from './readers/git.js';
import { WORK_NAME } from './types.js';
import { pseudonym, maskTagName } from './pseudonym.js';
import { writeNameMap, writeIconMap } from './names.js';
import { findIcon } from './icons.js';

export interface CollectOptions {
  year: number; tz: string; cfg: Config; extraRoots?: string[]; extraConfigDirs?: string[]; host?: string;
  decisionsFile?: string;         // 626 dashboard decisions export; unset = not read
  keepNames?: boolean;            // CLI --keep-names: keep personal names in the file
  onStats?: (s: { defaulted: number; defaultTag: Tag }) => void;  // counts of untagged projects, no names
  namesPath?: string | null;      // where the local id -> real name map goes; unset or null = do not write
  iconsPath?: string | null;      // where the local id -> icon file path map goes; unset or null = do not write
  homes?: { claude?: ClaudeDir[]; codex?: string[]; antigravity?: string | null };
  extraReaders?: ((ctx: { year: number; tz: string; projects: ProjectResolver; statuses: SourceStatus[] }) => AsyncGenerator<Event>)[];
}

export const hostLabel = (raw: string): string =>
  raw.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'host';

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
  const extra = o.extraReaders ?? [({ year, statuses }) => readSanduhr(sanduhrVault(), year, statuses),
    ({ year, tz, statuses }) => readDecisions(o.decisionsFile, year, tz, cfg, statuses)];
  for (const r of extra) await drain(r({ year: o.year, tz: o.tz, projects, statuses }));
  // Work names never leave the machine, and personal names are masked unless asked otherwise.
  // Real personal names go to the local map only, never into the events file.
  const maskPersonal = !o.keepNames && cfg.maskNames !== false;
  const real: Record<string, string> = {};
  const scrubbed = events.map((e): Event => {
    if (!('project' in e)) return e;
    const { tag, id, name } = e.project;
    if (tag === 'excluded') return e;
    if (tag === 'personal') real[id] = name;
    const masked = tag === 'work' || maskPersonal;
    if (!masked) return e;
    const out = { ...e, project: { ...e.project, name: tag === 'work' ? WORK_NAME : pseudonym(id) } } as Event;
    return out.kind === 'tag' ? { ...out, name: maskTagName(out.name) } : out;
  });
  if (o.namesPath) {
    // A project seen as work or excluded this run must not linger in the map from an earlier run.
    const drop = new Set(projects.excludedIds());
    for (const e of events) if ('project' in e && e.project.tag === 'work') drop.add(e.project.id);
    writeNameMap(real, o.namesPath, [...drop].filter((id) => !(id in real)));
  }
  if (o.iconsPath) {
    // Icons follow names: personal projects with a repo root only, and work or excluded ids are dropped.
    const found: Record<string, { path: string; root: string }> = {};
    const gone: string[] = [];   // personal, but the icon file is no longer in the repo
    for (const id of Object.keys(real)) {
      const root = projects.rootOf(id);
      const icon = root && findIcon(root);
      if (icon && root) found[id] = { path: icon, root }; else gone.push(id);
    }
    const drop = new Set(projects.excludedIds());
    for (const e of events) if ('project' in e && e.project.tag === 'work') drop.add(e.project.id);
    writeIconMap(found, o.iconsPath, [...[...drop].filter((id) => !(id in real)), ...gone]);
  }
  o.onStats?.({ defaulted: projects.defaultedCount(), defaultTag: projects.defaultedTag() });
  return { version: 1, host: hostLabel(o.host ?? hostname()), year: o.year, generatedAt: new Date().toISOString(),
    sources: statuses, events: scrubbed, excluded: projects.excludedIds().sort() };
}
