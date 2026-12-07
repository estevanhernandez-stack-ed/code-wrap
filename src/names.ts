import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';

const dataDir = () => join(homedir(), '.coding-wrapped');
export const namesPath = () => join(dataDir(), 'names.json');
export const iconsPath = () => join(dataDir(), 'icons.json');
export const workNamesPath = () => join(dataDir(), 'work-names.json');

/** Read a local project id -> string map (names, icon paths). Anything unreadable or malformed is {}. */
export function readIdMap(path: string): Record<string, string> {
  if (!existsSync(path)) return {};
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    return Object.fromEntries(Object.entries(raw).filter(([, v]) => typeof v === 'string')) as Record<string, string>;
  } catch { return {}; }
}

/** Merge new id -> string entries into a local map; new entries win, `remove` ids are deleted
 *  (projects seen as work or excluded). Stays on this machine. */
export function writeIdMap(path: string, entries: Record<string, string>, remove: string[] = []): void {
  const prior = readIdMap(path);
  const drop = remove.filter((id) => id in prior);
  if (!Object.keys(entries).length && !drop.length) return;
  for (const id of drop) delete prior[id];
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ ...prior, ...entries }, null, 2));
}

export const readNameMap = (path = namesPath()): Record<string, string> => readIdMap(path);
export const writeNameMap = (entries: Record<string, string>, path = namesPath(), remove: string[] = []): void =>
  writeIdMap(path, entries, remove);
/** An icon entry keeps the repo root next to the file path so crunch can re-verify containment. */
export interface IconEntry { path: string; root: string }
const isEntry = (v: unknown): v is IconEntry => !!v && typeof v === 'object'
  && typeof (v as IconEntry).path === 'string' && typeof (v as IconEntry).root === 'string';
/** Entries without both strings (an older icons.json held bare paths) are dropped: they cannot be verified. */
export function readIconMap(path = iconsPath()): Record<string, IconEntry> {
  if (!existsSync(path)) return {};
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    return Object.fromEntries(Object.entries(raw).filter(([, v]) => isEntry(v)).map(([k, v]) => [k, { path: (v as IconEntry).path, root: (v as IconEntry).root }]));
  } catch { return {}; }
}
export function writeIconMap(entries: Record<string, IconEntry>, path = iconsPath(), remove: string[] = []): void {
  const prior = readIconMap(path);
  const drop = remove.filter((id) => id in prior);
  if (!Object.keys(entries).length && !drop.length) return;
  for (const id of drop) delete prior[id];
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ ...prior, ...entries }, null, 2));
}
