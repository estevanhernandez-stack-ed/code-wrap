#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { writeFileSync, readFileSync, mkdirSync, realpathSync, existsSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import type { Event, EventsFile, SourceStatus } from './types.js';
import type { WrappedReport, Scope, Metrics } from './crunch/types.js';
import { computeMetrics } from './crunch/metrics.js';
import { buildReport } from './crunch/report.js';
import { inYear } from './crunch/time.js';
import { isPseudonym } from './pseudonym.js';
import { loadConfig, ConfigError, dataHome, type Config } from './config.js';
import { readDecisionTitles } from './readers/decisions.js';
import { namesPath, iconsPath, workNamesPath, readNameMap, readIconMap } from './names.js';
import { iconDataUrl, insideRoot } from './icons.js';
import { collect, type CollectOptions } from './collect.js';
import { progressLine, took } from './progress.js';
import { exportReport, ExportError } from './export.js';
import { findBrowser } from './browser.js';
import { mergeEvents, loadEventsFiles } from './merge.js';
import { serve } from './serve.js';
import { videoHandler } from './video-ffmpeg.js';
import { ARCHETYPES } from './crunch/archetypes.js';
import { collectReach, readReach, reachCard } from './reach/index.js';

export type Print = (s: string) => void;

const USAGE = `Usage: code-wrap [command] [options]

Commands:
  (none)            collect, crunch and open the report
  collect           write this machine's events file
  merge <files|dirs...>  merge events files (or folders of them) into one
  crunch <files|dirs...>  write wrapped-<year>.json from events files (or folders)
  open <file>       serve and open the page for an existing report
  export <file>     save the cards as PNGs and a video, with nobody at the screen (needs Chrome or Edge)
  sources           list the sources found and their tags
  reach             write reach-<year>.json: Store installs and Search Console traffic (this machine's credentials)

Options:
  --year <n>        year to report (default: this year)
  --root <dir>      extra folder to search for git repos (repeatable)
  --config-dir <d>  extra Claude Code config folder (repeatable)
  --out <file>      output file (export: output folder)
  --names <file>    crunch: names map from another machine (repeatable)
  --no-icons        crunch, run: no project icons on the cards (default: icons from the project's own repo, real names only)
  --tz <zone>       crunch: time zone (default: this machine's)
  --keep-names      collect: keep personal project names in the file (default: masked)
  --keep-work-names collect: keep real work project names in ~/.code-wrap/work-names.json, on this machine only
  --scope <s>       crunch, run: all (default), personal or work. personal and work need a tenant wall (config homes)
  --work-names <f>  crunch: work names map carried from the work machine (repeatable); used by --scope work only
  --work-surface    collect, crunch: projects with no tag count as work on this machine
  --host <label>    name this machine in the events file (default: hostname)
  --with <f|dir>    run: also merge these events files (repeatable)
  --port <n>        open/run: port for the local server (default: any free port)
  --no-browser      open/run: print the address, do not open a browser
  --decisions <f>   626 dashboard decisions export (JSON)
  --reach <file>    crunch, run: add the reach card from a reach file
  --site <url>      reach: Search Console property to read (repeatable; default every verified one)
  --theme <t>       export: dark (default) or light
  --show-names      export: show real project names (default: hidden)
  --no-video        export: cards only
  --browser <path>  export: the browser to use (default: the Chrome or Edge installed here)
  --untagged        sources: list by name the projects that have no tag
  --help`;

export type CliValues = ReturnType<typeof parseArgs>['values'];
export type Command = (rest: string[], v: CliValues, p: Print) => Promise<number>;

// Later tasks register: run, collect, merge, crunch, open, sources.
export const commands: Record<string, Command> = {};

const tzNow = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
/** The CLI's one clock, a seam for tests. */
export const clock = { now: (): Date => new Date() };
const yearOf = (v: CliValues) => Number(v.year ?? clock.now().getFullYear());
/** Before Jan 15 with no --year, the default year has barely started: point at last year once, after crunch. */
const earlyYearHint = (v: CliValues, year: number, print: Print) => {
  const now = clock.now();
  if (v.year !== undefined || year !== now.getFullYear() || now.getMonth() !== 0 || now.getDate() >= 15) return;
  print(`Early in the year? Pass --year ${year - 1} for last year's Wrapped.`);
};
const list = (v: unknown) => (Array.isArray(v) ? (v as string[]) : []);
// One place that turns flags into CollectOptions, shared by collect, sources and run.
const configFor = (v: CliValues): Config => {
  const cfg = loadConfig();
  if (v['work-surface']) cfg.defaultTag = 'work';
  return cfg;
};
/** Where people usually keep repos, under the home folder. */
export const COMMON_ROOTS = ['Projects', 'projects', 'code', 'Code', 'src', 'dev', 'Dev', 'repos', 'Repos', 'git', 'GitHub',
  'Github', 'github', 'Documents/GitHub', 'source/repos', 'workspace', 'Developer', 'Sites'];
/**
 * The common repo folders that exist, searched only on a machine with no `roots` and no `homes` wall in config: a
 * first run finds a person's repos with no setup, and a walled setup never picks up an employer repo it has not tagged.
 * Case-insensitive file systems list the same folder twice (Projects, projects), so each is kept once.
 */
export function defaultRoots(cfg: Config, home = homedir()): string[] {
  if (cfg.roots.length || Object.keys(cfg.homes ?? {}).length) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const r of COMMON_ROOTS) {
    const p = join(home, r);
    let real: string;
    try { real = realpathSync.native(p); } catch { continue; }
    const key = process.platform === 'win32' || process.platform === 'darwin' ? real.toLowerCase() : real;
    if (!seen.has(key)) { seen.add(key); out.push(real); }
  }
  return out;
}
export const collectOpts = (v: CliValues) => {
  const cfg = configFor(v);
  return { year: yearOf(v), tz: tzNow(), cfg, extraRoots: [...list(v.root), ...defaultRoots(cfg)],
    extraConfigDirs: list(v['config-dir']), host: typeof v.host === 'string' ? v.host : undefined,
    keepNames: v['keep-names'] === true, keepWorkNames: v['keep-work-names'] === true, workNamesPath: workNamesPath(), namesPath: namesPath(), iconsPath: v['no-icons'] === true ? null : iconsPath(),
    decisionsFile: typeof v.decisions === 'string' ? v.decisions : cfg.decisionsFile };
};

/** What a first run with no activity says instead of opening an empty report. */
export const nothingFound = (year: number) => [
  `Nothing to show for ${year} yet.`,
  "Code-Wrap looked for Claude Code, Codex, Antigravity and Gemini CLI logs, and for git repos in your agents' folders",
  'and the usual places (~/Projects, ~/code, ~/src, ~/repos, ~/GitHub and others), and found no activity this year.',
  'If your repos live somewhere else: code-wrap --root <folder>',
  `For an earlier year: code-wrap --year ${year - 1}`,
  'To see what each source found: code-wrap sources',
].join('\n');

/** Said on every run that leaves projects untagged as personal: an employer repo nobody tagged shows by its real name. */
const untaggedNote = (s: { defaulted: number; defaultTag: string }, print: Print, roots: string[]) => {
  if (!s.defaulted || s.defaultTag !== 'personal') return;
  print(`${s.defaulted} ${s.defaulted === 1 ? 'project has' : 'projects have'} no tag, so ${s.defaulted === 1 ? 'it counts' : 'they count'} as personal and can show by name. Any employer work in there? List them with: npx @626labs/code-wrap sources --untagged${roots.map((r) => ` --root "${r}"`).join('')}`);
};

/** collect with the progress line on, cleared before anything else is printed, also when it throws. */
const collectLive = async (o: CollectOptions, line = progressLine()) => {
  try { return await collect({ ...o, onProgress: line.on }); } finally { line.clear(); }
};

commands.collect = async (_rest, v, print) => {
  let stats = { defaulted: 0, defaultTag: 'personal' as string };
  const o = { ...collectOpts(v), onStats: (s: typeof stats) => { stats = s; } };
  const line = progressLine();
  const f = await collectLive(o, line);
  const out = (v.out as string) ?? `events-${f.host}-${f.year}.json`;
  writeFileSync(out, JSON.stringify(f));
  // The same rule collect masks by: --keep-names or maskNames false keeps real personal names in the file.
  print(o.keepNames || o.cfg.maskNames === false
    ? `Wrote ${out}: ${f.events.length} events. Personal project names are not masked: this file holds your real personal project names. Work names stay masked. Move it with care and keep it to yourself. Change the machine label with --host.`
    : `Wrote ${out}: ${f.events.length} events. Project names are masked; real names stay in ~/.code-wrap/names.json. It still holds times; keep it to yourself. Change the machine label with --host.`);
  print(`Took ${took(line.elapsed())}.`);
  untaggedNote(stats, print, list(v.root));
  return 0;
};
commands.merge = async (rest, v, print) => {
  const files = loadEventsFiles(rest, typeof v.year === 'string' ? Number(v.year) : undefined);
  if (files.length < 2) { print('merge needs two or more events files'); return 2; }
  const m = mergeEvents(files);
  const out = (v.out as string) ?? `events-${m.host}-${m.year}.json`;
  writeFileSync(out, JSON.stringify(m));
  print(`Wrote ${out}: ${m.events.length} events from ${m.host}.`);
  return 0;
};
export interface CrunchOpts { out?: string; tz?: string; namesPaths?: string[] | null; decisionsPath?: string; cfg?: Config;
  reachPath?: string;             // a reach file; its card goes before the archetype
  iconsPath?: string | null;      // local icons map; unset or null = no icons
  scope?: Scope;                  // default 'all'; personal and work need a tenant wall in every input
  workNamesPaths?: string[] | null;   // work names maps, read for --scope work only; unset = this machine's work-names.json
  onMetrics?: (m: Metrics) => void }   // hidden hook for --debug-archetypes

export class WallError extends Error {}
export const WALL_MESSAGE = 'A split report needs a tenant wall: tag every agent home as work or personal in config `homes`. Run `code-wrap sources` to see which are untagged.';
const SCOPES = ['all', 'personal', 'work'];
const scopeOf = (v: CliValues): Scope | undefined =>
  v.scope === undefined ? 'all' : typeof v.scope === 'string' && SCOPES.includes(v.scope) ? (v.scope as Scope) : undefined;
const BAD_SCOPE = '--scope must be all, personal or work.';
export const reportName = (year: number, scope: Scope) => `wrapped-${year}${scope === 'all' ? '' : `-${scope}`}.json`;

/** Source rows for a split report, rebuilt from the kept events so coverage never reflects the other tenant.
 *  Only `read` rows are emitted, and coverage starts at the earliest kept event, not the reader's log window. */
function scopedSources(events: Event[]): SourceStatus[] {
  const rows = new Map<string, SourceStatus>();
  const add = (name: string, at: string) => {
    const r = rows.get(name) ?? { name, status: 'read' as const, events: 0, badLines: 0 };
    r.events++;
    if (!r.earliest || at < r.earliest) r.earliest = at;
    rows.set(name, r);
  };
  for (const e of events) {
    if (e.kind === 'turn' || e.kind === 'edit') add(e.agent === 'claude' ? 'claude:scope' : e.agent, e.at);
    else if (e.kind === 'commit' || e.kind === 'pr' || e.kind === 'tag') add('git', e.at);
    else if (e.kind === 'decision') add('decisions', e.at);
  }
  return ['claude:scope', 'codex', 'antigravity', 'gemini', 'git', 'decisions'].flatMap((n) => rows.get(n) ?? []);
}

/** Data URLs for the projects a card names by real name. A project that is work anywhere, or still masked, gets none. */
function embedIcons(r: WrappedReport, unmasked: Set<string>, workIds: Set<string>, path: string | null | undefined): Record<string, string> {
  if (!path) return {};
  const shown = new Set<string>();
  for (const c of r.cards) {
    const d = c.data as { topProject?: { id: string } | null; project?: { id: string }; top?: { project: { id: string } }[] };
    if (c.id === 'busiest' && d.topProject) shown.add(d.topProject.id);
    if (c.id === 'takeover' && d.project) shown.add(d.project.id);
    if (c.id === 'projects') for (const p of d.top ?? []) shown.add(p.project.id);
  }
  const files = readIconMap(path);
  const out: Record<string, string> = {};
  for (const id of shown) {
    if (!unmasked.has(id) || workIds.has(id) || !(id in files)) continue;
    if (!insideRoot(files[id].path, files[id].root)) continue;
    const url = iconDataUrl(files[id].path);
    if (url) out[id] = url;
  }
  return out;
}

function crunchCore(inputs: string | string[], o: CrunchOpts = {}): { path: string; standIns: number; icons: number; year: number; realNames: boolean } {
  const files = loadEventsFiles(typeof inputs === 'string' ? [inputs] : inputs);
  if (!files.length) throw new Error('no events files found');
  const f = files.length === 1 ? { ...files[0], events: files[0].events.filter((e) => !('project' in e) || !(files[0].excluded ?? []).includes(e.project.id)) } : mergeEvents(files);
  const scope = o.scope ?? 'all';
  if (scope !== 'all' && f.wall !== true) throw new WallError(WALL_MESSAGE);
  const tz = o.tz ?? tzNow();
  const inY = (e: Event) => e.kind === 'usage-day' ? e.day.slice(0, 4) === String(f.year) : inYear(e.at, f.year, tz);
  const paths = o.namesPaths === undefined ? [namesPath()] : o.namesPaths ?? [];
  const names: Record<string, string> = {};
  for (const p of paths) Object.assign(names, readNameMap(p));
  // Work names unmask only in a work report, from this machine's map or one carried by hand.
  const workNames: Record<string, string> = {};
  if (scope === 'work') for (const p of o.workNamesPaths === undefined ? [workNamesPath()] : o.workNamesPaths ?? []) Object.assign(workNames, readNameMap(p));
  const revealWork = new Set<string>();
  // A split keeps one tenant. Vault days carry no project, so no tenant: they stay out of both split reports.
  const inScope = (e: Event) => scope === 'all' || ('project' in e && e.project.tag === scope);
  const standIn = new Set<string>();
  const standInNames = new Set<string>();
  const unmasked = new Set<string>();   // personal ids whose real name came from a names map
  const workIds = new Set<string>();
  const events = f.events.filter((e) => inY(e) && inScope(e)).map((e): Event => {
    if ('project' in e && e.project.tag === 'work') workIds.add(e.project.id);
    if ('project' in e && e.project.tag === 'work' && workNames[e.project.id] !== undefined) {
      revealWork.add(e.project.id);
      return { ...e, project: { ...e.project, name: workNames[e.project.id] } } as Event;
    }
    if (!('project' in e) || e.project.tag !== 'personal') return e;
    const real = names[e.project.id];
    if (real !== undefined) unmasked.add(e.project.id);
    if (real !== undefined) return { ...e, project: { ...e.project, name: real } } as Event;
    if (isPseudonym(e.project.name)) { standIn.add(e.project.id); standInNames.add(e.project.name); }
    return e;
  });
  const clean: EventsFile = { ...f, events, sources: scope === 'all' ? f.sources : scopedSources(events) };
  const metrics = computeMetrics(clean, tz);
  o.onMetrics?.(metrics);
  const titles = o.decisionsPath && scope !== 'work' ? readDecisionTitles(o.decisionsPath, f.year, tz, o.cfg ?? loadConfig()) : [];
  const r = buildReport(metrics, { scope, revealWork, hasDecisionTitles: titles.length > 0 });
  if (o.reachPath) {
    const rc = reachCard(readReach(o.reachPath), f.year, scope);
    if (rc) {
      const at = r.cards.findIndex((c) => c.id === 'archetype' || c.id === 'share');
      r.cards.splice(at < 0 ? r.cards.length : at, 0, rc.card);
      r.names = [...new Set([...r.names, ...rc.names])];
    }
  }
  r.standIns = r.names.filter((n) => standInNames.has(n));
  r.projectIcons = embedIcons(r, unmasked, workIds, o.iconsPath);
  r.decisionTitles = titles;
  const path = o.out ?? reportName(f.year, scope);
  writeFileSync(path, JSON.stringify(r, null, 2));
  return { path, standIns: standIn.size, icons: Object.keys(r.projectIcons).length, year: f.year,
    realNames: r.names.some((n) => !standInNames.has(n)) };
}

const REAL_NAMES = 'It holds real project names. Share the exported cards, not this file.';
export function crunchFile(inputs: string | string[], o: CrunchOpts = {}): string {
  return crunchCore(inputs, o).path;
}

commands.crunch = async (rest, v, print) => {
  if (!rest.length) { print('crunch needs an events file or folder'); return 2; }
  const names = list(v.names);
  const scope = scopeOf(v);
  if (!scope) { print(BAD_SCOPE); return 2; }
  let done: ReturnType<typeof crunchCore>;
  try { done = crunchCore(rest, { scope, workNamesPaths: [workNamesPath(), ...list(v['work-names'])], out: typeof v.out === 'string' ? v.out : undefined,
    tz: typeof v.tz === 'string' ? v.tz : undefined, namesPaths: [namesPath(), ...names],
    decisionsPath: typeof v.decisions === 'string' ? v.decisions : undefined, cfg: configFor(v),
    reachPath: typeof v.reach === 'string' ? v.reach : undefined,
    iconsPath: v['no-icons'] === true ? null : iconsPath(),
    // Hidden flag, not in --help: every archetype's score for this year, to tune thresholds against a real year.
    onMetrics: v['debug-archetypes'] === true ? (m) => { for (const [name, score] of ARCHETYPES.map((a) => [a.name, a.score(m)] as const)) print(`${name.padEnd(24)} ${score.toFixed(3)}`); } : undefined }); }
  catch (e) { if (e instanceof WallError) { print(e.message); return 2; } throw e; }
  const { path, standIns, icons, year, realNames } = done;
  print(`Wrote ${path}`);
  if (realNames) print(REAL_NAMES);
  if (icons) print(`${icons} ${icons === 1 ? 'icon' : 'icons'} found`);
  if (standIns) print(`${standIns} ${standIns === 1 ? 'project shows' : 'projects show'} a stand-in name. Pass --names <file> from the machine that saw them to show real names.`);
  earlyYearHint(v, year, print);
  return 0;
};
// Counts only: which roots were skipped is never printed.
const vaultSkips = (s: SourceStatus) => s.rootsExcluded === undefined && s.rootsUnattributed === undefined ? ''
  : `  (vault roots skipped: ${s.rootsExcluded ?? 0} from excluded homes, ${s.rootsUnattributed ?? 0} not matched to a home)`;
commands.sources = async (_rest, v, print) => {
  let stats = { defaulted: 0, defaultTag: 'personal' as string };
  let wall = { wall: false, untaggedHomes: [] as string[], keepWorkNames: false };
  let untagged: string[] = [];
  const opts = collectOpts(v);
  const f = await collectLive({ ...opts, namesPath: null, workNamesPath: null, iconsPath: null, onStats: (s) => { stats = s; }, onWall: (w) => { wall = w; }, onUntagged: (n) => { untagged = n; } });
  for (const s of f.sources)
    print(`${s.name.padEnd(28)} ${s.status.padEnd(10)} ${String(s.events).padStart(8)} events  since ${s.earliest?.slice(0, 10) ?? '-'}${s.badLines ? `  (${s.badLines} unreadable lines)` : ''}${vaultSkips(s)}`);
  if (stats.defaulted) print(`${stats.defaulted} projects have no tag and count as ${stats.defaultTag}. Tag them in config.json, or run collect with --work-surface on a work machine.${v.untagged ? '' : ' List them with --untagged.'}`);
  if (v.untagged) for (const n of untagged) print(`  ${n}`);
  // Homes by their last path segment only, never the full path.
  if (wall.wall) print('Tenant wall: proper. Every agent home found is tagged, so --scope personal and --scope work are available.');
  else if (wall.untaggedHomes.length) print(`Tenant wall: not set. Untagged homes: ${wall.untaggedHomes.join(', ')}. Add each to config.json as "homes": { "<full path of the home>": "work" } (or "personal" or "excluded").`);
  else print('Tenant wall: not set. No agent home was found on this machine, so there is nothing to wall.');
  if (wall.keepWorkNames) print('Work names kept on this machine, in ~/.code-wrap/work-names.json. They show only in a --scope work report.');
  // The key as the user wrote it in their own config, never a discovered path.
  for (const k of opts.cfg.relativeKeys ?? []) print(`Config: "${k}" is a relative path, so it is read from the config file's folder. Use a full path or start it with ~/.`);
  print('Tags and emails: ~/.code-wrap/config.json');
  return 0;
};

const pageDir = () => join(dirname(fileURLToPath(import.meta.url)), 'page');
export const hasFfmpeg = () => spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0
  && spawnSync('ffprobe', ['-version'], { stdio: 'ignore' }).status === 0;
const openBrowser = (url: string) => {
  const [cmd, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  const child = spawn(cmd as string, args as string[], { stdio: 'ignore', detached: true });
  child.on('error', () => {});   // no opener installed: the printed address still works
  child.unref();
};

/**
 * The server once stopped with exit code 4 and no message, and this code never returns 4. From here on it always
 * says why it stopped: a signal, an uncaught error, or the exit code. No line at all means the process was killed
 * from outside, which skips every handler.
 */
function watchExit(print: Print): void {
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP'] as const)
    process.on(sig, () => { print(`Stopped (${sig}).`); process.exit(0); });
  process.on('uncaughtException', (e) => { console.error(`Server stopped on an error: ${e instanceof Error ? e.stack ?? e.message : String(e)}`); process.exit(1); });
  process.on('unhandledRejection', (e) => { console.error(`Server stopped on an error: ${e instanceof Error ? e.stack ?? e.message : String(e)}`); process.exit(1); });
  process.on('exit', (code) => { if (code !== 0) console.error(`Server exited with code ${code}.`); });
}

async function openReport(reportPath: string, v: CliValues, print: Print): Promise<number> {
  const s = await serve({ reportPath, pageDir: pageDir(), port: v.port ? Number(v.port) : undefined, ffmpeg: hasFfmpeg(),
    voice: !!process.env.ELEVENLABS_API_KEY?.trim(), video: videoHandler(reportPath) });
  print(`Your Wrapped is at ${s.url} (this machine only). Ctrl+C to stop.`);
  if (!v['no-browser']) openBrowser(s.url);
  watchExit(print);
  await new Promise(() => {});   // serve until interrupted
  return 0;
}
commands.reach = async (_rest, v, print) => {
  const year = v.year ? Number(v.year) : new Date().getFullYear();
  if (!Number.isInteger(year)) { print('--year must be a year, like 2026'); return 2; }
  const today = new Date().toISOString().slice(0, 10);
  const through = today < `${year}-12-31` ? today : `${year}-12-31`;
  const r = await collectReach(year, through, { sites: list(v.site) });
  const out = typeof v.out === 'string' ? v.out : `reach-${year}.json`;
  writeFileSync(out, JSON.stringify(r, null, 2));
  for (const s of r.sources) print(`  ${s.name}: ${s.status}${s.error ? ` (${s.error})` : ''}`);
  if (r.sources.find((s) => s.name === 'store')?.status === 'not-found') print('  Store: set STORE_TENANT_ID, STORE_CLIENT_ID and STORE_CLIENT_SECRET (the Partner Center Azure AD app).');
  if (r.sources.find((s) => s.name === 'search-console')?.status === 'not-found')
    print('  Search Console: run gcloud auth application-default login --scopes=https://www.googleapis.com/auth/webmasters.readonly,https://www.googleapis.com/auth/cloud-platform');
  const installs = (r.store?.apps ?? []).reduce((a, x) => a + x.installs, 0);
  const clicks = (r.search?.sites ?? []).reduce((a, x) => a + x.clicks, 0);
  print(`Wrote ${out}: ${installs} Store installs, ${clicks} search clicks. Keep it on this machine.`);
  return 0;
};

commands.open = async (rest, v, print) => {
  if (!rest[0]) { print('open needs a report file'); return 2; }
  if (!existsSync(rest[0])) { print(`No report at ${rest[0]}. Run crunch first, or pass the path to a wrapped-<year>.json.`); return 2; }
  return openReport(rest[0], v, print);
};
commands.export = async (rest, v, print) => {
  if (!rest[0]) { print('export needs a report file'); return 2; }
  if (!existsSync(rest[0])) { print(`No report at ${rest[0]}. Run crunch first, or pass the path to a wrapped-<year>.json.`); return 2; }
  const theme = v.theme ?? 'dark';
  if (theme !== 'dark' && theme !== 'light') { print('--theme must be dark or light'); return 2; }
  let report: WrappedReport;
  try { report = JSON.parse(readFileSync(rest[0], 'utf8')); } catch { print(`${rest[0]} is not a report. Pass a wrapped-<year>.json.`); return 2; }
  if (!Array.isArray(report?.cards) || !Number.isInteger(report.year)) { print(`${rest[0]} is not a report. Pass a wrapped-<year>.json.`); return 2; }
  if (!report.cards.length) { print('No cards yet: the report has no data for this year.'); return 1; }
  const browser = typeof v.browser === 'string' ? v.browser : findBrowser();
  if (!browser || !existsSync(browser)) {
    print(browser ? `No browser at ${browser}.` : 'export needs Chrome or Edge, and neither was found. Pass its path with --browser, or use Export on the page: code-wrap open <file>');
    return 2;
  }
  const showNames = v['show-names'] === true;
  const line = progressLine();
  try {
    const x = await exportReport({ reportPath: rest[0], pageDir: pageDir(), outDir: typeof v.out === 'string' ? v.out : `code-wrap-${report.year}`,
      year: report.year, browser, theme, showNames, video: v['no-video'] !== true, onStep: (s) => line.on(s) });
    line.clear();
    print(`Wrote ${x.cards} ${x.cards === 1 ? 'card' : 'cards'} to ${x.cardsDir}`);
    if (x.video) print(`Wrote ${x.video}`);
    print(showNames ? 'Real project names show on them. Look before you share.' : 'Project names are hidden on them. Add --show-names to show them.');
    print(`Took ${took(line.elapsed())}.`);
    return 0;
  } catch (e) {
    line.clear();
    if (e instanceof ExportError) { print(e.message); return 1; }
    throw e;
  }
};
commands.run = async (_rest, v, print) => {
  const scope = scopeOf(v);
  if (!scope) { print(BAD_SCOPE); return 2; }
  let stats = { defaulted: 0, defaultTag: 'personal' as string };
  const o = { ...collectOpts(v), onStats: (s: typeof stats) => { stats = s; } };
  const dir = join(dataHome(), String(o.year));
  const line = progressLine();
  const f = await collectLive(o, line);
  if (!f.events.length && !list(v.with).length) { print(nothingFound(o.year)); return 1; }
  if (scope !== 'all' && f.wall !== true && !list(v.with).length) { print(WALL_MESSAGE); return 2; }   // before anything is written
  mkdirSync(dir, { recursive: true });
  const ev = join(dir, `events-${f.host}-${o.year}.json`);
  writeFileSync(ev, JSON.stringify(f));
  for (const s of f.sources) print(`  ${s.name}: ${s.status}${s.earliest ? `, since ${s.earliest.slice(0, 10)}` : ''}`);
  let done: ReturnType<typeof crunchCore>;
  line.on('Building the report');
  try {
    done = crunchCore([ev, ...list(v.with)], { out: join(dir, reportName(o.year, scope)), scope,
      tz: typeof v.tz === 'string' ? v.tz : o.tz, namesPaths: [namesPath(), ...list(v.names)],
      workNamesPaths: [workNamesPath(), ...list(v['work-names'])],
      decisionsPath: o.decisionsFile, cfg: o.cfg, iconsPath: o.iconsPath, reachPath: typeof v.reach === 'string' ? v.reach : undefined });
  } catch (e) { line.clear(); if (e instanceof WallError) { print(e.message); return 2; } throw e; }
  line.clear();
  earlyYearHint(v, o.year, print);
  print(`Wrote ${done.path}`);
  print(`Took ${took(line.elapsed())}.`);
  if (done.realNames) print(REAL_NAMES);
  untaggedNote(stats, print, list(v.root));
  return openReport(done.path, v, print);
};

export async function main(argv: string[], print: Print = console.log): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv, allowPositionals: true, strict: false,
    options: {
      year: { type: 'string' }, root: { type: 'string', multiple: true },
      'config-dir': { type: 'string', multiple: true }, out: { type: 'string' },
      decisions: { type: 'string' }, host: { type: 'string' }, 'keep-names': { type: 'boolean' }, 'keep-work-names': { type: 'boolean' }, scope: { type: 'string' }, 'work-names': { type: 'string', multiple: true }, 'work-surface': { type: 'boolean' }, 'no-icons': { type: 'boolean' }, untagged: { type: 'boolean' }, theme: { type: 'string' }, 'show-names': { type: 'boolean' }, 'no-video': { type: 'boolean' }, browser: { type: 'string' }, 'debug-archetypes': { type: 'boolean' }, help: { type: 'boolean' },
      names: { type: 'string', multiple: true }, tz: { type: 'string' },
      port: { type: 'string' }, 'no-browser': { type: 'boolean' }, with: { type: 'string', multiple: true },
      reach: { type: 'string' }, site: { type: 'string', multiple: true },
    },
  });
  if (values.help) { print(USAGE); return 0; }
  const [cmd = 'run', ...rest] = positionals;
  const fn = Object.hasOwn(commands, cmd) ? commands[cmd] : undefined;
  if (!fn) { print(USAGE); return 2; }
  try { return await fn(rest, values, print); }
  catch (e) { if (e instanceof ConfigError) { print(e.message); return 2; } throw e; }
}

const isEntry = (): boolean => {
  const argv1 = process.argv[1];
  if (!argv1) return false;
  try { return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(argv1); } catch { return false; }
};

if (isEntry()) {
  main(process.argv.slice(2)).then((c) => process.exit(c))
    .catch((e) => { console.error(e instanceof Error ? e.message : String(e)); process.exit(1); });
}
