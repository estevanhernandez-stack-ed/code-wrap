#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

export type Print = (s: string) => void;

const USAGE = `Usage: coding-wrapped [command] [options]

Commands:
  (none)            collect, crunch and open the report
  collect           write this machine's events file
  merge <files...>  merge events files into one
  crunch <file>     write wrapped-<year>.json from an events file
  open <file>       open the page for an existing report
  sources           list the sources found and their tags

Options:
  --year <n>        year to report (default: this year)
  --root <dir>      extra folder to search for git repos (repeatable)
  --config-dir <d>  extra Claude Code config folder (repeatable)
  --out <file>      output file
  --decisions <f>   626 dashboard decisions export (JSON)
  --help`;

export type CliValues = ReturnType<typeof parseArgs>['values'];
export type Command = (rest: string[], v: CliValues, p: Print) => Promise<number>;

// Later tasks register: run, collect, merge, crunch, open, sources.
export const commands: Record<string, Command> = {};

export async function main(argv: string[], print: Print = console.log): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv, allowPositionals: true, strict: false,
    options: {
      year: { type: 'string' }, root: { type: 'string', multiple: true },
      'config-dir': { type: 'string', multiple: true }, out: { type: 'string' },
      decisions: { type: 'string' }, help: { type: 'boolean' },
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
