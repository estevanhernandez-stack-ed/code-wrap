import { readFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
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
  relativeKeys?: string[];         // path keys and paths that were relative in the file, as written; `sources` warns
}

const isTag = (v: unknown): v is Tag => v === 'personal' || v === 'work' || v === 'excluded';
/** Case and stray spaces are forgiven: "Work" means work. */
const tidy = (v: unknown) => typeof v === 'string' ? v.trim().toLowerCase() : v;
/** A map of tags from the config. An unknown value stops the run: read as "no tag", it would leave an employer's
 *  project personal, with its real name on the cards. */
function parseTags(raw: unknown, where: string, path: string): Record<string, Tag> | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new ConfigError(`${path}: ${where} must be an object, like { "client-site": "work" }.`);
  const out: Record<string, Tag> = {};
  for (const [k, v] of Object.entries(raw)) {
    const t = tidy(v);
    if (!isTag(t)) throw new ConfigError(`${path}: ${where} has ${JSON.stringify(v)} for "${k}". Use "personal", "work" or "excluded".`);
    out[k] = t;
  }
  return out;
}

/**
 * Where config, the names map, voice cache and reports live: ~/.code-wrap. A machine set up before the rename has
 * ~/.coding-wrapped instead; that folder keeps working until a ~/.code-wrap exists, so nobody loses their tags.
 */
export function dataHome(): string {
  const now = join(homedir(), '.code-wrap');
  const before = join(homedir(), '.coding-wrapped');
  return !existsSync(now) && existsSync(before) ? before : now;
}
export const configPath = () => join(dataHome(), 'config.json');

/** A config file that exists but cannot be parsed, or holds a tag that is not one. The message names the user's own config path, for their terminal. */
export class ConfigError extends Error {}

/** A repo key with a separator or a drive is a path; anything else is a repo or project name. */
export const isPathKey = (k: string) => k.includes('/') || k.includes('\\') || /^[a-z]:/i.test(k);

/** A leading `~` (bare, `~/` or `~\`) is the home folder. A path still relative after that resolves against the
 *  config file's own folder, never the cwd, and is noted as written so `sources` can warn about it. */
function expander(configDir: string, relative: string[]) {
  return (p: string): string => {
    if (p === '~') return homedir();
    if (p.startsWith('~/') || p.startsWith('~\\')) return join(homedir(), ...p.slice(2).split(/[\\/]+/));
    if (isAbsolute(p)) return p;   // as written; matching normalizes
    if (/^[a-z]:[\\/]/i.test(p)) return p;   // a drive path on a POSIX machine is never local: left as written
    if (!relative.includes(p)) relative.push(p);
    return resolve(configDir, p);
  };
}

/** Re-keys a path-keyed map; two keys that land on one path keep the stronger tag. */
function rekey(m: Record<string, Tag>, f: (k: string) => string, only: (k: string) => boolean = () => true): Record<string, Tag> {
  const out: Record<string, Tag> = {};
  for (const [k, t] of Object.entries(m)) {
    const nk = only(k) ? f(k) : k;
    out[nk] = nk in out ? strongest(out[nk], t) : t;
  }
  return out;
}

export function loadConfig(path = configPath()): Config {
  const base: Config = { roots: [], configDirs: [], emails: [], tags: { folders: {}, repos: {} } };
  if (!existsSync(path)) return base;
  let raw: Partial<Config>;
  try { raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<Config>; }
  catch (e) { throw new ConfigError(`Could not read ${path}: ${(e as Error).message}`); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ConfigError(`Could not read ${path}: not a JSON object`);
  const relative: string[] = [];
  const x = expander(dirname(resolve(path)), relative);
  const homes = parseTags(raw.homes, 'homes', path);
  const defaultTag = tidy(raw.defaultTag ?? undefined);
  if (defaultTag !== undefined && defaultTag !== 'personal' && defaultTag !== 'work')
    throw new ConfigError(`${path}: defaultTag is ${JSON.stringify(raw.defaultTag)}. Use "personal" or "work".`);
  const out: Config = {
    roots: (raw.roots ?? []).map((p) => resolve(x(p))),
    configDirs: (raw.configDirs ?? []).map((p) => resolve(x(p))),
    emails: (raw.emails ?? []).map((e) => e.toLowerCase()),
    tags: { folders: rekey(parseTags(raw.tags?.folders, 'tags.folders', path) ?? {}, x),
      repos: rekey(parseTags(raw.tags?.repos, 'tags.repos', path) ?? {}, x, isPathKey) },
    decisionsFile: raw.decisionsFile === undefined ? undefined : x(raw.decisionsFile),
    maskNames: raw.maskNames === false ? false : undefined,
    defaultTag,
    homes: homes && rekey(homes, x),
    keepWorkNames: raw.keepWorkNames === true ? true : undefined,
  };
  if (relative.length) out.relativeKeys = relative;
  return out;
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
  const hits: Tag[] = [];
  for (const [k, tag] of Object.entries(cfg.tags.repos)) {
    // A key that is not a path is a repo or project name: case-insensitive.
    if ((!isPathKey(k) && k.toLowerCase() === ln) || k === name || (nr !== undefined && norm(k) === nr)) hits.push(tag);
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
