import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';

export const namesPath = () => join(homedir(), '.coding-wrapped', 'names.json');

export function readNameMap(path = namesPath()): Record<string, string> {
  if (!existsSync(path)) return {};
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    return Object.fromEntries(Object.entries(raw).filter(([, v]) => typeof v === 'string')) as Record<string, string>;
  } catch { return {}; }
}

/** Merge new id -> real name entries into the local map; new entries win, `remove` ids are deleted
 *  (projects seen as work or excluded). Stays on this machine. */
export function writeNameMap(entries: Record<string, string>, path = namesPath(), remove: string[] = []): void {
  const prior = readNameMap(path);
  const drop = remove.filter((id) => id in prior);
  if (!Object.keys(entries).length && !drop.length) return;
  for (const id of drop) delete prior[id];
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ ...prior, ...entries }, null, 2));
}
