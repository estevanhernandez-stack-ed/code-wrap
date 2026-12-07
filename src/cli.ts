#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { writeFileSync } from 'node:fs';
import { loadConfig } from './config.js';
import { namesPath } from './names.js';
import { collect } from './collect.js';
import { mergeEvents, loadEventsFiles } from './merge.js';

export type Print = (s: string) => void;

const USAGE = `Usage: coding-wrapped [command] [options]

Commands:
  (none)            collect, crunch and open the report
  collect           write this machine's events file
  merge <files|dirs...>  merge events files (or folders of them) into one
  crunch <file>     write wrapped-<year>.json from an events file
  open <file>       open the page for an existing report
  sources           list the sources found and their tags

Options:
  --year <n>        year to report (default: this year)
  --root <dir>      extra folder to search for git repos (repeatable)
  --config-dir <d>  extra Claude Code config folder (repeatable)
  --out <file>      output file
  --keep-names      collect: keep personal project names in the file (default: masked)
  --work-surface    collect: projects with no tag count as work on this machine
  --host <label>    name this machine in the events file (default: hostname)
  --decisions <f>   626 dashboard decisions export (JSON)
  --help`;

export type CliValues = ReturnType<typeof parseArgs>['values'];
export type Command = (rest: string[], v: CliValues, p: Print) => Promise<number>;

// Later tasks register: run, collect, merge, crunch, open, sources.
export const commands: Record<string, Command> = {};

const tzNow = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const yearOf = (v: CliValues) => Number(v.year ?? new Date().getFullYear());
const list = (v: unknown) => (Array.isArray(v) ? (v as string[]) : []);
const opts = (v: CliValues) => {
  const cfg = loadConfig();
  if (v['work-surface']) cfg.defaultTag = 'work';
  return { year: yearOf(v), tz: tzNow(), cfg, extraRoots: list(v.root),
    extraConfigDirs: list(v['config-dir']), host: typeof v.host === 'string' ? v.host : undefined,
    keepNames: v['keep-names'] === true };
};

commands.collect = async (_rest, v, print) => {
  const f = await collect({ ...opts(v), namesPath: namesPath() });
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
commands.sources = async (_rest, v, print) => {
  let stats = { defaulted: 0, defaultTag: 'personal' as string };
  const f = await collect({ ...opts(v), onStats: (s) => { stats = s; } });
  for (const s of f.sources)
    print(`${s.name.padEnd(28)} ${s.status.padEnd(10)} ${String(s.events).padStart(8)} events  since ${s.earliest?.slice(0, 10) ?? '-'}${s.badLines ? `  (${s.badLines} unreadable lines)` : ''}`);
  if (stats.defaulted) print(`${stats.defaulted} projects have no tag and count as ${stats.defaultTag}. Tag them in config.json, or run collect with --work-surface on a work machine.`);
  print('Tags and emails: ~/.coding-wrapped/config.json');
  return 0;
};

export async function main(argv: string[], print: Print = console.log): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv, allowPositionals: true, strict: false,
    options: {
      year: { type: 'string' }, root: { type: 'string', multiple: true },
      'config-dir': { type: 'string', multiple: true }, out: { type: 'string' },
      decisions: { type: 'string' }, host: { type: 'string' }, 'keep-names': { type: 'boolean' }, 'work-surface': { type: 'boolean' }, help: { type: 'boolean' },
    },
  });
  if (values.help) { print(USAGE); return 0; }
  const [cmd = 'run', ...rest] = positionals;
  const fn = Object.hasOwn(commands, cmd) ? commands[cmd] : undefined;
  if (!fn) { print(USAGE); return 2; }
  return fn(rest, values, print);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).then((c) => process.exit(c));
}
