import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, dirname, resolve, sep } from 'node:path';
import type { ProjectRef, Tag } from './types.js';
import { type Config, strongest } from './config.js';

const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 12);
const norm = (p: string) => resolve(p).split(sep).join('/').toLowerCase();

export class ProjectResolver {
  private byCwd = new Map<string, { id: string; name: string; root?: string }>();
  private roots = new Set<string>();
  constructor(private cfg: Config) {}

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
    const root = this.findRoot(cwd);
    let out: { id: string; name: string; root?: string };
    if (root) {
      let first = '';
      try {
        first = execFileSync('git', ['rev-list', '--max-parents=0', 'HEAD'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
          .trim().split('\n').sort()[0] ?? '';
      } catch { /* empty repo */ }
      out = { id: hash(first ? `root:${first}` : `path:${norm(root)}`), name: basename(root), root };
      this.roots.add(root);
    } else {
      out = { id: hash(`path:${norm(cwd)}`), name: basename(resolve(cwd)) };
    }
    this.byCwd.set(cwd, out);
    return out;
  }

  resolve(cwd: string | undefined, sourceTag: Tag): ProjectRef {
    if (!cwd) return { id: hash('unknown'), name: 'unknown', tag: strongest(sourceTag) };
    const p = this.identify(cwd);
    const { folders, repos } = this.cfg.tags;
    const folderTag = Object.entries(folders).find(([f]) => norm(cwd).startsWith(norm(f)))?.[1];
    const repoTag = repos[p.name] ?? (p.root ? repos[p.root] : undefined);
    return { id: p.id, name: p.name, tag: strongest(sourceTag, folderTag, repoTag) };
  }

  repoRoots(): string[] { return [...this.roots]; }
  addRoot(root: string) { this.roots.add(resolve(root)); }
}
