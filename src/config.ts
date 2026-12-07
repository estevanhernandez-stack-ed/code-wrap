import { readFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Tag } from './types.js';

export interface Config {
  roots: string[];                 // folders to search for repos
  configDirs: string[];            // extra Claude Code config folders
  emails: string[];                // the user's git author emails (lowercased)
  tags: { folders: Record<string, Tag>; repos: Record<string, Tag> };  // folder path or repo name/path -> tag
  decisionsFile?: string;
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
  };
}

const RANK: Record<Tag, number> = { personal: 0, work: 1, excluded: 2 };
export const strongest = (...tags: (Tag | undefined)[]): Tag =>
  tags.reduce<Tag>((a, t) => (t && RANK[t] > RANK[a] ? t : a), 'personal');
