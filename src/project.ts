import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, resolve, sep } from 'node:path';
import type { AgentId, ProjectRef, Tag } from './types.js';
import { type Config, strongest, folderTagFor, repoTagFor } from './config.js';

const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 12);
const baseOf = (p: string) => p.split(/[\\/]+/).filter(Boolean).pop() ?? '';
// A Windows drive path cannot be local on a POSIX machine; resolve() would graft it onto the cwd.
const foreignPath = (p: string) => sep === '/' && /^[a-zA-Z]:[\\/]/.test(p);

export class ProjectResolver {
  private byCwd = new Map<string, { id: string; name: string; root?: string }>();
  private roots = new Set<string>();
  private excluded = new Set<string>();
  private defaulted = new Set<string>();
  private explicitIds = new Set<string>();
  private configTags = new Map<string, Tag>();
  constructor(private cfg: Config) {}

  /** The tag config `tags.folders` / `tags.repos` gave this project, if any. It overrides home-derived tags. */
  configTagOf(id: string): Tag | undefined { return this.configTags.get(id); }

  private findRoot(cwd: string): string | undefined {
    let d = resolve(cwd);
    for (;;) {
      if (existsSync(resolve(d, '.git'))) return d;
      const up = dirname(d);
      if (up === d) return undefined;
      d = up;
    }
  }

  private identify(cwd: string) {
    const hit = this.byCwd.get(cwd);
    if (hit) return hit;
    const root = foreignPath(cwd) ? undefined : this.findRoot(cwd);
    let out: { id: string; name: string; root?: string };
    if (root) {
      let first = '';
      try {
        first = execFileSync('git', ['rev-list', '--max-parents=0', 'HEAD'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
          .trim().split('\n').sort()[0] ?? '';
      } catch { /* empty repo */ }
      out = { id: hash(first ? `root:${first}` : `dir:${baseOf(root).toLowerCase()}`), name: baseOf(root), root };
      this.roots.add(root);
    } else {
      out = { id: hash(`dir:${baseOf(cwd).toLowerCase()}`), name: baseOf(cwd) };
    }
    this.byCwd.set(cwd, out);
    return out;
  }

  /** Explicit tags combine by precedence; with none, the surface default applies. */
  private tagOf(id: string, explicit: (Tag | undefined)[]): Tag {
    const set = explicit.filter((t): t is Tag => t !== undefined);
    if (set.length) { this.explicitIds.add(id); return strongest(...set); }
    this.defaulted.add(id);
    return this.cfg.defaultTag ?? 'personal';
  }

  resolve(cwd: string | undefined, sourceTag?: Tag, agent?: AgentId): ProjectRef {
    // With no cwd there is no project to find. The stand-in id is scoped by agent and source tag, so a cwd-less
    // line from a work home never makes a personal home's cwd-less lines work (one shared id would).
    if (!cwd) {
      const id = hash(`unknown:${agent ?? 'any'}:${sourceTag ?? 'default'}`);
      return { id, name: 'unknown', tag: this.tagOf(id, [sourceTag]) };
    }
    const p = this.identify(cwd);
    const folder = folderTagFor(this.cfg, cwd), repo = repoTagFor(this.cfg, p.name, p.root);
    const merged = this.tagOf(p.id, [sourceTag, folder, repo]);
    // A tag set in config for the folder or repo beats the tag inherited from the agent home: a personal repo
    // opened from a work home stays personal. An excluded home still wins; it is never read anyway.
    const cfgTag = folder || repo ? strongest(folder, repo) : undefined;
    if (cfgTag) this.configTags.set(p.id, strongest(this.configTags.get(p.id), cfgTag));
    const tag = cfgTag && merged !== 'excluded' ? cfgTag : merged;
    if (tag === 'excluded') this.excluded.add(p.id);
    return { id: p.id, name: p.name, tag };
  }

  /** Projects that resolved with no explicit tag and took the default. Count only, never names. */
  defaultedCount(): number { let n = 0; for (const id of this.defaulted) if (!this.explicitIds.has(id)) n++; return n; }
  /** The same projects by name, for the owner's own terminal and only when asked. */
  defaultedNames(): string[] {
    const open = new Set([...this.defaulted].filter((id) => !this.explicitIds.has(id)));
    return [...new Set([...this.byCwd.values()].filter((p) => open.has(p.id)).map((p) => p.name))].sort((a, b) => a.localeCompare(b));
  }
  defaultedTag(): Tag { return this.cfg.defaultTag ?? 'personal'; }
  excludedIds(): string[] { return [...this.excluded]; }
  repoRoots(): string[] { return [...this.roots]; }
  /** Repo root per project id. Folder-name fallback ids have none. Local use only: never written to an events file. */
  rootOf(id: string): string | undefined {
    for (const p of this.byCwd.values()) if (p.id === id && p.root) return p.root;
    return undefined;
  }
  addRoot(root: string) { this.roots.add(resolve(root)); }
}
