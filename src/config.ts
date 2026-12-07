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
