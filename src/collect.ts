import { hostname } from 'node:os';
import type { Event, EventsFile, SourceStatus } from './types.js';
import type { Config } from './config.js';
import { ProjectResolver } from './project.js';
import { readClaude, claudeDirs, type ClaudeDir } from './readers/claude.js';
import { readCodex, codexHomes } from './readers/codex.js';
import { readAntigravity, antigravityHome } from './readers/antigravity.js';
import { readGit, discoverRepos, defaultEmails } from './readers/git.js';
import { WORK_NAME } from './types.js';
import { workTagName } from './merge.js';

export interface CollectOptions {
  year: number; tz: string; cfg: Config; extraRoots?: string[]; extraConfigDirs?: string[]; host?: string;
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
  for (const r of o.extraReaders ?? []) await drain(r({ year: o.year, tz: o.tz, projects, statuses }));
  // Work names never leave the machine: scrub them here, before any file is written.
  const scrubbed = events.map((e): Event => {
    if (!('project' in e) || e.project.tag !== 'work') return e;
    const out = { ...e, project: { ...e.project, name: WORK_NAME } } as Event;
    return out.kind === 'tag' ? { ...out, name: workTagName(out.name) } : out;
  });
  return { version: 1, host: hostLabel(o.host ?? hostname()), year: o.year, generatedAt: new Date().toISOString(),
    sources: statuses, events: scrubbed, excluded: projects.excludedIds().sort() };
}
