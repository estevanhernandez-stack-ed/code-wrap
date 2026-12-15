import { hostname } from 'node:os';
import type { Event, EventsFile, SourceStatus, Tag } from './types.js';
import { type Config, homeTagFor, strongest } from './config.js';
import { basename, dirname } from 'node:path';
import { ProjectResolver } from './project.js';
import { readClaude, claudeDirs, type ClaudeDir } from './readers/claude.js';
import { readCodex, codexHomes } from './readers/codex.js';
import { readAntigravity, antigravityHome } from './readers/antigravity.js';
import { readClaudeHistory } from './readers/claude-history.js';
import { readGeminiCli, geminiTmp } from './readers/gemini-cli.js';
import { readSanduhr, sanduhrVault, type VaultHome } from './readers/sanduhr.js';
import { readDecisions } from './readers/decisions.js';
import { readGit, discoverRepos, defaultEmails } from './readers/git.js';
import { WORK_NAME } from './types.js';
import { pseudonym, maskTagName } from './pseudonym.js';
import { writeNameMap, writeIconMap, writeIdMap } from './names.js';
import { findIcon } from './icons.js';
import type { OnProgress } from './progress.js';

export interface CollectOptions {
  year: number; tz: string; cfg: Config; extraRoots?: string[]; extraConfigDirs?: string[]; host?: string;
  decisionsFile?: string;         // 626 dashboard decisions export; unset = not read
  keepNames?: boolean;            // CLI --keep-names: keep personal names in the file
  onStats?: (s: { defaulted: number; defaultTag: Tag }) => void;  // counts of untagged projects, no names
  onUntagged?: (names: string[]) => void;   // the untagged projects by name: local use only, never written
  onProgress?: OnProgress;        // what is being read, with counts and no names
  onWall?: (s: { wall: boolean; untaggedHomes: string[]; keepWorkNames: boolean }) => void;  // tenant wall status; homes by last path segment only
  keepWorkNames?: boolean;        // CLI --keep-work-names (or cfg.keepWorkNames): real work names go to the local work-names map
  workNamesPath?: string | null;  // where the local id -> real work name map goes; unset or null = do not write
  namesPath?: string | null;      // where the local id -> real name map goes; unset or null = do not write
  iconsPath?: string | null;      // where the local id -> icon file path map goes; unset or null = do not write
  homes?: { claude?: ClaudeDir[]; codex?: string[]; antigravity?: string | null; gemini?: string | null };
  extraReaders?: ((ctx: { year: number; tz: string; projects: ProjectResolver; statuses: SourceStatus[] }) => AsyncGenerator<Event>)[];
}

export const hostLabel = (raw: string): string =>
  raw.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'host';

export async function collect(o: CollectOptions): Promise<EventsFile> {
  const cfg = { ...o.cfg, configDirs: [...o.cfg.configDirs, ...(o.extraConfigDirs ?? [])] };
  const projects = new ProjectResolver(cfg);
  const statuses: SourceStatus[] = [];
  const events: Event[] = [];
  const step: OnProgress = (...a) => o.onProgress?.(...a);
  const drain = async (g: AsyncGenerator<Event>) => { for await (const e of g) events.push(e); };
  // The tenant wall: a home tagged in config `homes` gives every project seen from it that tag, explicitly.
  const claude = (o.homes?.claude ?? claudeDirs(cfg)).map((d): ClaudeDir => {
    const h = homeTagFor(cfg, d.path);
    return { ...d, tag: h ? strongest(d.tag, h) : d.tag };
  });
  const codex = o.homes?.codex ?? codexHomes();
  const agy = o.homes?.antigravity === null ? undefined : o.homes?.antigravity ?? antigravityHome();
  // A Gemini home may be keyed by the antigravity folder or by the .gemini folder around it.
  const agyTag = agy ? homeTagFor(cfg, agy, dirname(agy)) : undefined;
  // Gemini CLI's tmp folder sits in the .gemini home: either may carry the tag.
  const gem = o.homes?.gemini === null ? undefined : o.homes?.gemini ?? geminiTmp();
  const gemTag = gem ? homeTagFor(cfg, gem, dirname(gem)) : undefined;
  const discovered = [...claude.map((d) => ({ path: d.path, tagged: homeTagFor(cfg, d.path) !== undefined })),
    ...codex.map((p) => ({ path: p, tagged: homeTagFor(cfg, p) !== undefined })),
    ...(agy ? [{ path: agy, tagged: agyTag !== undefined }] : []),
    ...(gem ? [{ path: dirname(gem), tagged: gemTag !== undefined }] : [])];
  const untaggedHomes = discovered.filter((h) => !h.tagged).map((h) => basename(h.path));
  const wall = discovered.length > 0 && untaggedHomes.length === 0;
  step('Reading Claude Code');
  await drain(readClaude(claude, o.year, o.tz, projects, statuses, (i, n) => step('Reading Claude Code', i, n, 'transcripts')));
  // With no Claude home at all, say so like every other source instead of leaving Claude Code off the list.
  if (!claude.length) statuses.push({ name: 'claude', status: 'not-found', events: 0, badLines: 0 });
  step('Reading Codex');
  await drain(readCodex(codex, o.year, o.tz, projects, statuses, (h) => homeTagFor(cfg, h)));
  step('Reading Antigravity');
  await drain(readAntigravity(agy, o.year, o.tz, projects, statuses, agyTag));
  step('Looking for git repos');
  for (const r of discoverRepos([...cfg.roots, ...(o.extraRoots ?? [])])) projects.addRoot(r);
  const emails = cfg.emails.length ? cfg.emails : defaultEmails();
  await drain(readGit(projects.repoRoots(), emails, o.year, o.tz, projects, statuses,
    (s, i, n) => step(s === 'branches' ? 'Checking git branches' : 'Reading git', i, n, 'repos')));
  // Prompt history fills only where transcripts are silent: before each home's earliest transcript, in sessions
  // no transcript was read for.
  const cover = { sessions: new Set<string>(), from: new Map<string, string>() };
  for (const e of events) if (e.kind === 'turn' && e.agent === 'claude') cover.sessions.add(e.session);
  for (const d of claude) {
    const earliest = statuses.find((s) => s.name === `claude:${d.label}`)?.earliest;
    if (earliest) cover.from.set(d.path, earliest);
  }
  step('Reading prompt history');
  await drain(readClaudeHistory(claude, o.year, o.tz, projects, statuses, cover));
  // After git discovery, so a chat folder named by the hash of its project path can be matched to a repo root.
  step('Reading Gemini CLI');
  await drain(readGeminiCli(gem, o.year, o.tz, projects, statuses, gemTag, projects.repoRoots()));
  // Vault roots are attributed to the homes found here plus every home named in config `homes`, so an excluded home
  // that was not found as an agent home still walls its root. The paths are compared locally and never written.
  const vaultHomes: VaultHome[] = [...claude.map((d): VaultHome => ({ agent: 'claude', path: d.path, tag: d.tag })),
    ...codex.map((p): VaultHome => ({ agent: 'codex', path: p, tag: homeTagFor(cfg, p) })),
    ...(agy ? [{ agent: 'antigravity' as const, path: agy, tag: agyTag }] : []),
    ...Object.entries(cfg.homes ?? {}).map(([p, tag]): VaultHome => ({ agent: 'claude', path: p, tag }))];
  const extra = o.extraReaders ?? [({ year, statuses }) => readSanduhr(sanduhrVault(), year, statuses, vaultHomes),
    ({ year, tz, statuses }) => readDecisions(o.decisionsFile, year, tz, cfg, statuses)];
  step('Reading other sources');
  for (const r of extra) await drain(r({ year: o.year, tz: o.tz, projects, statuses }));
  step('Applying tags and masking names');
  // A project is one tag everywhere: the strongest any of its events carries. This is what makes a project
  // touched from a work home work in every event, including those read from a personal home or from git.
  // A folder or repo tag set in config beats that: it is the owner's word on the project, so a personal repo
  // once opened from a work home stays personal. Excluded still wins over everything.
  const finalTag = new Map<string, Tag>();
  for (const id of projects.excludedIds()) finalTag.set(id, 'excluded');
  for (const e of events) if ('project' in e) finalTag.set(e.project.id, strongest(finalTag.get(e.project.id), e.project.tag));
  for (const [id, tag] of finalTag) {
    const cfgTag = projects.configTagOf(id);
    if (cfgTag && tag !== 'excluded') finalTag.set(id, cfgTag);
  }
  // An id that is excluded anywhere loses every event, whichever reader saw it. Dropped, never retagged:
  // excluded events would pass the scrub below with their real names.
  const kept: Event[] = [];
  for (const e of events) {
    if (!('project' in e)) { kept.push(e); continue; }
    const tag = finalTag.get(e.project.id)!;
    if (tag === 'excluded') continue;
    kept.push(tag === e.project.tag ? e : { ...e, project: { ...e.project, tag } } as Event);
  }
  events.length = 0;
  // Never spread here: a year of events passes V8's argument limit and throws a stack overflow.
  for (const e of kept) events.push(e);
  // Work names never leave the machine, and personal names are masked unless asked otherwise.
  // Real personal names go to the local map only, never into the events file.
  const maskPersonal = !o.keepNames && cfg.maskNames !== false;
  const real: Record<string, string> = {};
  const workReal: Record<string, string> = {};   // real work names; written only on the opt-in
  const scrubbed = events.map((e): Event => {
    if (!('project' in e)) return e;
    const { tag, id, name } = e.project;
    if (tag === 'personal') real[id] = name;
    if (tag === 'work' && name !== WORK_NAME && name !== pseudonym(id)) workReal[id] = name;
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
  if (o.workNamesPath) {
    // Opt-in only. Off, the file never gains an entry and any entry for an id seen this run is removed.
    const keep = o.keepWorkNames === true || cfg.keepWorkNames === true;
    const seen = new Set<string>();
    for (const e of events) if ('project' in e) seen.add(e.project.id);
    const drop = new Set(projects.excludedIds());
    for (const id of seen) if (!keep || !(id in workReal)) drop.add(id);
    writeIdMap(o.workNamesPath, keep ? workReal : {}, [...drop]);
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
  o.onUntagged?.(projects.defaultedNames());
  o.onWall?.({ wall, untaggedHomes, keepWorkNames: o.keepWorkNames === true || cfg.keepWorkNames === true });
  return { version: 1, host: hostLabel(o.host ?? hostname()), year: o.year, generatedAt: new Date().toISOString(),
    sources: statuses, events: scrubbed, excluded: projects.excludedIds().sort(), wall };
}
