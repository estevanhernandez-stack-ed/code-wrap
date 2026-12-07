#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { writeFileSync, mkdirSync, realpathSync, existsSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import type { Event, EventsFile } from './types.js';
import type { WrappedReport } from './crunch/types.js';
import { computeMetrics } from './crunch/metrics.js';
import { buildReport } from './crunch/report.js';
import { inYear } from './crunch/time.js';
import { isPseudonym } from './pseudonym.js';
import { loadConfig, type Config } from './config.js';
import { readDecisionTitles } from './readers/decisions.js';
import { namesPath, iconsPath, readNameMap, readIconMap } from './names.js';
import { iconDataUrl, insideRoot } from './icons.js';
import { collect } from './collect.js';
import { mergeEvents, loadEventsFiles } from './merge.js';
import { serve } from './serve.js';

export type Print = (s: string) => void;

const USAGE = `Usage: coding-wrapped [command] [options]

Commands:
  (none)            collect, crunch and open the report
  collect           write this machine's events file
  merge <files|dirs...>  merge events files (or folders of them) into one
  crunch <files|dirs...>  write wrapped-<year>.json from events files (or folders)
  open <file>       serve and open the page for an existing report
  sources           list the sources found and their tags

Options:
  --year <n>        year to report (default: this year)
  --root <dir>      extra folder to search for git repos (repeatable)
  --config-dir <d>  extra Claude Code config folder (repeatable)
  --out <file>      output file
  --names <file>    crunch: names map from another machine (repeatable)
  --no-icons        crunch, run: no project icons on the cards (default: icons from the project's own repo, real names only)
  --tz <zone>       crunch: time zone (default: this machine's)
  --keep-names      collect: keep personal project names in the file (default: masked)
  --work-surface    collect, crunch: projects with no tag count as work on this machine
  --host <label>    name this machine in the events file (default: hostname)
  --with <f|dir>    run: also merge these events files (repeatable)
  --port <n>        open/run: port for the local server (default: any free port)
  --no-browser      open/run: print the address, do not open a browser
  --decisions <f>   626 dashboard decisions export (JSON)
  --help`;

export type CliValues = ReturnType<typeof parseArgs>['values'];
export type Command = (rest: string[], v: CliValues, p: Print) => Promise<number>;

// Later tasks register: run, collect, merge, crunch, open, sources.
export const commands: Record<string, Command> = {};

const tzNow = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const yearOf = (v: CliValues) => Number(v.year ?? new Date().getFullYear());
const list = (v: unknown) => (Array.isArray(v) ? (v as string[]) : []);
// One place that turns flags into CollectOptions, shared by collect, sources and run.
const configFor = (v: CliValues): Config => {
  const cfg = loadConfig();
  if (v['work-surface']) cfg.defaultTag = 'work';
  return cfg;
};
export const collectOpts = (v: CliValues) => {
  const cfg = configFor(v);
  return { year: yearOf(v), tz: tzNow(), cfg, extraRoots: list(v.root),
    extraConfigDirs: list(v['config-dir']), host: typeof v.host === 'string' ? v.host : undefined,
    keepNames: v['keep-names'] === true, namesPath: namesPath(), iconsPath: v['no-icons'] === true ? null : iconsPath(),
    decisionsFile: typeof v.decisions === 'string' ? v.decisions : cfg.decisionsFile };
};

commands.collect = async (_rest, v, print) => {
  const f = await collect(collectOpts(v));
  const out = (v.out as string) ?? `events-${f.host}-${f.year}.json`;
  writeFileSync(out, JSON.stringify(f));
  print(`Wrote ${out}: ${f.events.length} events. Project names are masked; real names stay in ~/.coding-wrapped/names.json. It still holds times; keep it to yourself. Change the machine label with --host.`);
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
  iconsPath?: string | null }   // local icons map; unset or null = no icons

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

function crunchCore(inputs: string | string[], o: CrunchOpts = {}): { path: string; standIns: number; icons: number } {
  const files = loadEventsFiles(typeof inputs === 'string' ? [inputs] : inputs);
  if (!files.length) throw new Error('no events files found');
  const f = files.length === 1 ? files[0] : mergeEvents(files);
  const tz = o.tz ?? tzNow();
  const inY = (e: Event) => e.kind === 'usage-day' ? e.day.slice(0, 4) === String(f.year) : inYear(e.at, f.year, tz);
  const paths = o.namesPaths === undefined ? [namesPath()] : o.namesPaths ?? [];
  const names: Record<string, string> = {};
  for (const p of paths) Object.assign(names, readNameMap(p));
  const standIn = new Set<string>();
  const standInNames = new Set<string>();
  const unmasked = new Set<string>();   // personal ids whose real name came from a names map
  const workIds = new Set<string>();
  const events = f.events.filter(inY).map((e): Event => {
    if ('project' in e && e.project.tag === 'work') workIds.add(e.project.id);
    if (!('project' in e) || e.project.tag !== 'personal') return e;
    const real = names[e.project.id];
    if (real !== undefined) unmasked.add(e.project.id);
    if (real !== undefined) return { ...e, project: { ...e.project, name: real } } as Event;
    if (isPseudonym(e.project.name)) { standIn.add(e.project.id); standInNames.add(e.project.name); }
    return e;
  });
  const clean: EventsFile = { ...f, events };
  const r = buildReport(computeMetrics(clean, tz));
  r.standIns = r.names.filter((n) => standInNames.has(n));
  r.projectIcons = embedIcons(r, unmasked, workIds, o.iconsPath);
  if (o.decisionsPath) r.decisionTitles = readDecisionTitles(o.decisionsPath, f.year, tz, o.cfg ?? loadConfig());
  const path = o.out ?? `wrapped-${f.year}.json`;
  writeFileSync(path, JSON.stringify(r, null, 2));
  return { path, standIns: standIn.size, icons: Object.keys(r.projectIcons).length };
}

export function crunchFile(inputs: string | string[], o: CrunchOpts = {}): string {
  return crunchCore(inputs, o).path;
}

commands.crunch = async (rest, v, print) => {
  if (!rest.length) { print('crunch needs an events file or folder'); return 2; }
  const names = list(v.names);
  const { path, standIns, icons } = crunchCore(rest, { out: typeof v.out === 'string' ? v.out : undefined,
    tz: typeof v.tz === 'string' ? v.tz : undefined, namesPaths: [namesPath(), ...names],
    decisionsPath: typeof v.decisions === 'string' ? v.decisions : undefined, cfg: configFor(v),
    iconsPath: v['no-icons'] === true ? null : iconsPath() });
  print(`Wrote ${path}`);
  if (icons) print(`${icons} ${icons === 1 ? 'icon' : 'icons'} found`);
  if (standIns) print(`${standIns} ${standIns === 1 ? 'project shows' : 'projects show'} a stand-in name. Pass --names <file> from the machine that saw them to show real names.`);
  return 0;
};
commands.sources = async (_rest, v, print) => {
  let stats = { defaulted: 0, defaultTag: 'personal' as string };
  const f = await collect({ ...collectOpts(v), namesPath: null, onStats: (s) => { stats = s; } });
  for (const s of f.sources)
    print(`${s.name.padEnd(28)} ${s.status.padEnd(10)} ${String(s.events).padStart(8)} events  since ${s.earliest?.slice(0, 10) ?? '-'}${s.badLines ? `  (${s.badLines} unreadable lines)` : ''}`);
  if (stats.defaulted) print(`${stats.defaulted} projects have no tag and count as ${stats.defaultTag}. Tag them in config.json, or run collect with --work-surface on a work machine.`);
  print('Tags and emails: ~/.coding-wrapped/config.json');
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

async function openReport(reportPath: string, v: CliValues, print: Print): Promise<number> {
  const s = await serve({ reportPath, pageDir: pageDir(), port: v.port ? Number(v.port) : undefined, ffmpeg: hasFfmpeg() });
  print(`Your Wrapped is at ${s.url} (this machine only). Ctrl+C to stop.`);
  if (!v['no-browser']) openBrowser(s.url);
  await new Promise(() => {});   // serve until interrupted
  return 0;
}
commands.open = async (rest, v, print) => {
  if (!rest[0]) { print('open needs a report file'); return 2; }
  if (!existsSync(rest[0])) { print(`No report at ${rest[0]}. Run crunch first, or pass the path to a wrapped-<year>.json.`); return 2; }
  return openReport(rest[0], v, print);
};
commands.run = async (_rest, v, print) => {
  const o = collectOpts(v);
  const dir = join(homedir(), '.coding-wrapped', String(o.year));
  mkdirSync(dir, { recursive: true });
  const f = await collect(o);
  const ev = join(dir, `events-${f.host}-${o.year}.json`);
  writeFileSync(ev, JSON.stringify(f));
  for (const s of f.sources) print(`  ${s.name}: ${s.status}${s.earliest ? `, since ${s.earliest.slice(0, 10)}` : ''}`);
  const report = crunchFile([ev, ...list(v.with)], { out: join(dir, `wrapped-${o.year}.json`),
    tz: typeof v.tz === 'string' ? v.tz : o.tz, namesPaths: [namesPath(), ...list(v.names)],
    decisionsPath: o.decisionsFile, cfg: o.cfg, iconsPath: o.iconsPath });
  return openReport(report, v, print);
};

export async function main(argv: string[], print: Print = console.log): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv, allowPositionals: true, strict: false,
    options: {
      year: { type: 'string' }, root: { type: 'string', multiple: true },
      'config-dir': { type: 'string', multiple: true }, out: { type: 'string' },
      decisions: { type: 'string' }, host: { type: 'string' }, 'keep-names': { type: 'boolean' }, 'work-surface': { type: 'boolean' }, 'no-icons': { type: 'boolean' }, help: { type: 'boolean' },
      names: { type: 'string', multiple: true }, tz: { type: 'string' },
      port: { type: 'string' }, 'no-browser': { type: 'boolean' }, with: { type: 'string', multiple: true },
    },
  });
  if (values.help) { print(USAGE); return 0; }
  const [cmd = 'run', ...rest] = positionals;
  const fn = Object.hasOwn(commands, cmd) ? commands[cmd] : undefined;
  if (!fn) { print(USAGE); return 2; }
  return fn(rest, values, print);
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
