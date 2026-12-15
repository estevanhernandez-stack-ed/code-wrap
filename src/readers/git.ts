import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Event, SourceStatus } from '../types.js';
import type { ProjectResolver } from '../project.js';
import { inYear } from '../crunch/time.js';

export const IMPORT_CAP = 5000;
const LOCKFILES = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|poetry\.lock|Pipfile\.lock|uv\.lock|composer\.lock|Gemfile\.lock|go\.sum|packages\.lock\.json|flake\.lock|Podfile\.lock|deno\.lock|mix\.lock|pubspec\.lock)$/i;
const GENERATED = /(^|\/)(dist|vendor|node_modules|\.next|coverage)\/|^(build|out|target|obj)\/|\.min\.(js|css)$|\.g\.cs$|\.designer\.cs$|\.map$/i;
export const isExcludedPath = (p: string) => LOCKFILES.test(p) || GENERATED.test(p);

// A partial clone fetches what it lacks while git reads it. Both settings stop that: reading a repo never goes on the
// network and never writes to it. The first needs git 2.44; the second, no transport allowed, works on older ones.
const OFFLINE = { GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: 'none' };
const git = (cwd: string, args: string[], input?: string) =>
  execFileSync('git', args, { cwd, env: { ...process.env, ...OFFLINE }, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, input, stdio: ['pipe', 'pipe', 'ignore'] });

const isoOf = (s: string | undefined): string | undefined => {
  const d = new Date(s ?? '');
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
};

export function defaultEmails(): string[] {
  try { return [git(process.cwd(), ['config', '--global', 'user.email']).trim().toLowerCase()].filter(Boolean); }
  catch { return []; }
}

export function discoverRepos(roots: string[], depth = 3): string[] {
  const out: string[] = [];
  const visit = (d: string, left: number) => {
    if (existsSync(join(d, '.git'))) { out.push(d); return; }
    if (left === 0) return;
    let names: string[]; try { names = readdirSync(d); } catch { return; }
    for (const n of names) {
      if (n.startsWith('.') || n === 'node_modules') continue;
      const p = join(d, n);
      try { if (statSync(p).isDirectory()) visit(p, left - 1); } catch { /* skip */ }
    }
  };
  roots.forEach((r) => visit(r, depth));
  const real = new Set<string>();
  return out.filter((d) => {
    let k = d; try { k = realpathSync(d); } catch { /* keep as is */ }
    if (process.platform === 'win32') k = k.toLowerCase();
    if (real.has(k)) return false;
    real.add(k); return true;
  });
}

function attrExcluded(repo: string, paths: string[]): Set<string> {
  const out = new Set<string>();
  if (!paths.length) return out;
  try {
    const raw = git(repo, ['check-attr', '-z', 'filter', 'linguist-generated', '--stdin'], paths.join('\0') + '\0');
    const f = raw.split('\0');
    for (let i = 0; i + 2 < f.length; i += 3) {
      const [path, attr, value] = [f[i], f[i + 1], f[i + 2]];
      if ((attr === 'filter' && value === 'lfs') || (attr === 'linguist-generated' && (value === 'set' || value === 'true'))) out.add(path);
    }
  } catch { /* no attributes */ }
  return out;
}

/** Commits on the repo's default branch, local or as last fetched. A squash merge leaves the same lines on the branch it
 *  came from, so lines count only from here. */
function defaultBranch(repo: string, since: string): string[] {
  const ok = (ref: string) => { try { git(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]); return true; } catch { return false; } };
  let names = ['main', 'master'];
  try { names = [git(repo, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']).trim().replace('refs/remotes/origin/', '')]; } catch { /* no remote */ }
  for (const n of names) {
    const refs = [`refs/remotes/origin/${n}`, `refs/heads/${n}`].filter(ok);
    if (refs.length) return git(repo, ['log', '--format=%H', `--since=${since}`, ...refs, '--']).split('\n').filter(Boolean);
  }
  return ok('HEAD') ? git(repo, ['log', '--format=%H', `--since=${since}`, 'HEAD', '--']).split('\n').filter(Boolean) : [];
}

/** Release automation signs tags and version commits itself; the person it works for is whoever wrote the code. */
const isBot = (email: string) => /\[bot\]@|^(github-)?actions?@github\.com$/i.test(email);
const bare = (email: string | undefined) => (email ?? '').replace(/^<|>$/g, '').toLowerCase();

/** Answers "is this commit the user's?" for merges and tagged commits. A merge is theirs when they made it or when the
 *  branch it brought in holds a commit of theirs: GitHub's merge button often signs with a noreply address. */
function ownership(repo: string, mine: Set<string>) {
  const authors = (args: string[]): string[] => {
    try { return git(repo, ['log', '--format=%ae', ...args]).split('\n').filter(Boolean).map(bare); }
    catch { return []; }   // a shallow clone may not hold the parents
  };
  return (sha: string, author: string, parents: string[]): boolean => {
    if (mine.has(author)) return true;
    if (parents.length > 1) return authors(['--no-merges', `${parents[0]}..${parents[1]}`, '--']).some((e) => mine.has(e));
    // A bot's version commit: the latest person's commit under it decides.
    return isBot(author) && mine.has(authors(['--no-merges', '-n', '50', sha, '--']).find((e) => !isBot(e)) ?? '');
  };
}

export async function* readGit(repos: string[], emails: string[], year: number, tz: string, projects: ProjectResolver,
  statuses: SourceStatus[], progress?: (step: 'branches' | 'log', done: number, total: number) => void): AsyncGenerator<Event> {
  const status: SourceStatus = { name: 'git', status: repos.length ? 'read' : 'not-found', events: 0, badLines: 0 };
  statuses.push(status);
  const mine = new Set(emails.map((e) => e.toLowerCase()));
  const seen = new Set<string>();
  const seenTags = new Set<string>();
  const since = `${year - 1}-12-30`;   // --since filters by committer date, inYear() trims by author date, so no --until
  let readable = 0;
  let failure: string | undefined;
  const emit = (e: Event & { at: string }) => {
    status.events++;
    if (!status.earliest || e.at < status.earliest) status.earliest = e.at;
    return e;
  };
  // Over every repo first: a commit on one clone's stale branch may be on the default branch of another.
  const onDefault = new Set<string>();
  for (const [i, repo] of repos.entries()) {
    progress?.('branches', i + 1, repos.length);
    if (projects.resolve(repo).tag === 'excluded') continue;
    try { for (const sha of defaultBranch(repo, since)) onDefault.add(sha); } catch { /* reported below */ }
  }
  for (const [i, repo] of repos.entries()) {
    progress?.('log', i + 1, repos.length);
    const project = projects.resolve(repo);
    if (project.tag === 'excluded') continue;
    let raw: string;
    const log = (...stat: string[]) => git(repo, ['-c', 'core.quotepath=off', 'log', '--all', '--no-merges', ...stat, `--since=${since}`,
      '--format=%x1e%H%x1f%aI%x1f%ae%x1f%s']);
    try {
      // A partial clone cannot say what changed without fetching: its commits count, with no lines.
      try { raw = log('--numstat', '--no-renames'); } catch { raw = log(); }
    } catch (e) { failure = (e as Error).constructor.name; continue; }
    readable++;
    const commits = raw.split('\x1e').slice(1).flatMap((block) => {
      const [head, ...rest] = block.split('\n');
      const [sha, atRaw, email, ...subj] = head.split('\x1f');
      const at = isoOf(atRaw);
      if (!sha || !at || !email) { status.badLines++; return []; }
      const files = rest.filter(Boolean).map((l) => l.split('\t')).filter((p) => p.length === 3);
      return [{ sha, at, email: email.toLowerCase(), subject: subj.join('\x1f'), files }];
    }).filter((c) => mine.has(c.email) && inYear(c.at, year, tz) && !seen.has(c.sha));
    if (!commits.length) continue;
    const allPaths = [...new Set(commits.flatMap((c) => c.files.map((f) => f[2])))];
    const attr = attrExcluded(repo, allPaths);
    // When none of the user's work here has reached the default branch there is nothing to count twice: keep it all.
    const merged = commits.some((c) => onDefault.has(c.sha));
    for (const c of commits) {
      seen.add(c.sha);
      let added = 0, deleted = 0;
      for (const [a, d, p] of c.files) {
        if (a === '-' || isExcludedPath(p) || attr.has(p)) continue;
        added += Number(a) || 0; deleted += Number(d) || 0;
      }
      yield emit({ kind: 'commit', sha: c.sha, at: c.at, project, added, deleted, excludedAsImport: added > IMPORT_CAP, files: c.files.length,
        onDefault: !merged || onDefault.has(c.sha) });
      if (/\(#\d+\)\s*$/.test(c.subject)) yield emit({ kind: 'pr', sha: c.sha, at: c.at, project });
    }
    const isMine = ownership(repo, mine);
    try {
      const merges = git(repo, ['log', '--all', '--merges', `--since=${since}`, '--format=%H%x1f%aI%x1f%ae%x1f%P%x1f%s']);
      for (const l of merges.split('\n').filter(Boolean)) {
        const [sha, atRaw, email, parents, ...subj] = l.split('\x1f');
        const iso = isoOf(atRaw);
        if (iso && subj.join('\x1f').startsWith('Merge pull request #') && inYear(iso, year, tz) && !seen.has(sha)
          && isMine(sha, bare(email), parents.split(' '))) {
          seen.add(sha);
          yield emit({ kind: 'pr', sha, at: iso, project });
        }
      }
      // The starred fields are the commit under an annotated tag; a lightweight tag is the commit itself.
      const tags = git(repo, ['for-each-ref', 'refs/tags', '--format=' + ['refname:short', 'creatordate:iso-strict', 'objectname', 'taggeremail',
        'authoremail', 'parent', '*objectname', '*authoremail', '*parent'].map((k) => `%(${k})`).join('%1f')]);
      for (const l of tags.split('\n').filter(Boolean)) {
        const [name, atRaw, obj, taggerRaw, author, parents, under, underAuthor, underParents] = l.split('\x1f');
        const tagger = bare(taggerRaw);
        const iso = isoOf(atRaw);
        const tk = `${obj}:${name}`;
        if (!iso || !inYear(iso, year, tz) || seenTags.has(tk)) continue;
        // A person who signed a tag owns it. An unsigned tag, or a bot's, belongs to whoever owns the commit.
        const own = tagger && !isBot(tagger) ? mine.has(tagger)
          : under ? isMine(under, bare(underAuthor), underParents.split(' ')) : isMine(obj, bare(author), parents.split(' '));
        if (own) {
          seenTags.add(tk);
          yield emit({ kind: 'tag', name, at: iso, project });
        }
      }
    } catch { /* merges and tags are best effort */ }
  }
  if (failure && readable === 0) { status.status = 'failed'; status.error = failure; }
}
