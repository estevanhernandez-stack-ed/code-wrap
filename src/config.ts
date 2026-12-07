import { readFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import type { Tag } from './types.js';

export interface Config {
  roots: string[];                 // folders to search for repos
  configDirs: string[];            // extra Claude Code config folders
  emails: string[];                // the user's git author emails (lowercased)
  tags: { folders: Record<string, Tag>; repos: Record<string, Tag> };  // folder path or repo name/path -> tag
  decisionsFile?: string;
  maskNames?: boolean;             // false: keep personal project names in the events file
  defaultTag?: 'personal' | 'work';  // tag for projects with no explicit tag (work laptop: 'work')
  homes?: Record<string, Tag>;     // agent config home path -> tenant tag: the tenant wall
  keepWorkNames?: boolean;         // true: write real work project names to work-names.json on this machine
}

const isTag = (v: unknown): v is Tag => v === 'personal' || v === 'work' || v === 'excluded';
/** Keeps the entries with a valid tag; anything that is not an object of tags yields undefined. */
function parseHomes(raw: unknown): Record<string, Tag> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, Tag> = {};
  for (const [k, v] of Object.entries(raw)) if (isTag(v)) out[k] = v;
  return out;
}

export const configPath = () => join(homedir(), '.coding-wrapped', 'config.json');

export function loadConfig(path = configPath()): Config {
  const base: Config = { roots: [], configDirs: [], emails: [], tags: { folders: {}, repos: {} } };
  if (!existsSync(path)) return base;
  const raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<Config>;
  return {
    roots: (raw.roots ?? []).map((p) => resolve(p)),
    configDirs: (raw.configDirs ?? []).map((p) => resolve(p)),
    emails: (raw.emails ?? []).map((e) => e.toLowerCase()),
    tags: { folders: raw.tags?.folders ?? {}, repos: raw.tags?.repos ?? {} },
    decisionsFile: raw.decisionsFile,
    maskNames: raw.maskNames === false ? false : undefined,
    defaultTag: raw.defaultTag === 'work' || raw.defaultTag === 'personal' ? raw.defaultTag : undefined,
    homes: parseHomes(raw.homes),
    keepWorkNames: raw.keepWorkNames === true ? true : undefined,
  };
}

const RANK: Record<Tag, number> = { personal: 0, work: 1, excluded: 2 };
export const strongest = (...tags: (Tag | undefined)[]): Tag =>
  tags.reduce<Tag>((a, t) => (t && RANK[t] > RANK[a] ? t : a), 'personal');

export const norm = (p: string) => resolve(p).split(sep).join('/').toLowerCase();

export function folderTagFor(cfg: Config, path: string): Tag | undefined {
  const np = norm(path);
  const hits: Tag[] = [];
  for (const [k, tag] of Object.entries(cfg.tags.folders)) {
    const nk = norm(k).replace(/\/+$/, '');
    if (np === nk || np.startsWith(nk + '/')) hits.push(tag);
  }
  return hits.length ? strongest(...hits) : undefined;
}

export function repoTagFor(cfg: Config, name: string, root: string | undefined): Tag | undefined {
  const nr = root ? norm(root) : undefined;
  const ln = name.toLowerCase();
  const isPath = (k: string) => k.includes('/') || k.includes('\\') || /^[a-z]:/i.test(k);
  const hits: Tag[] = [];
  for (const [k, tag] of Object.entries(cfg.tags.repos)) {
    // A key that is not a path is a repo or project name: case-insensitive.
    if ((!isPath(k) && k.toLowerCase() === ln) || k === name || (nr !== undefined && norm(k) === nr)) hits.push(tag);
  }
  return hits.length ? strongest(...hits) : undefined;
}

/** The tag config `homes` gives an agent home, matched with the same path rule as folders. Any of the paths may match. */
export function homeTagFor(cfg: Config, ...paths: string[]): Tag | undefined {
  const entries = Object.entries(cfg.homes ?? {}).map(([k, t]) => [norm(k).replace(/\/+$/, ''), t] as const);
  for (const p of paths) {
    const np = norm(p).replace(/\/+$/, '');
    const hit = entries.find(([k]) => k === np);
    if (hit) return hit[1];
  }
  return undefined;
}
