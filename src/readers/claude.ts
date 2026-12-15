import { readdirSync, statSync, existsSync } from 'node:fs';
import { join, basename } from 'node:path';
import { homedir } from 'node:os';
import type { Event, SourceStatus, Tag } from '../types.js';
import { folderTagFor, norm, type Config } from '../config.js';
import type { ProjectResolver } from '../project.js';
import { readJsonl, str, num, obj, validIso } from './jsonl.js';
import { inYear } from '../crunch/time.js';

export interface ClaudeDir { path: string; tag: Tag | undefined; label: string }

export function claudeDirs(cfg: Config): ClaudeDir[] {
  const seen = new Set<string>();
  const out: ClaudeDir[] = [];
  const add = (p: string, label: string) => {
    const key = norm(p);
    if (seen.has(key) || !existsSync(join(p, 'projects'))) return;
    seen.add(key);
    out.push({ path: p, tag: folderTagFor(cfg, p), label });
  };
  add(join(homedir(), '.claude'), '.claude');
  if (process.env.CLAUDE_CONFIG_DIR) add(process.env.CLAUDE_CONFIG_DIR, 'CLAUDE_CONFIG_DIR');
  cfg.configDirs.forEach((d, i) => add(d, `config-dir-${i + 1}`));
  return out;
}

function* walk(dir: string): Generator<string> {
  let entries: string[];
  try { entries = readdirSync(dir); } catch { return; }
  for (const name of entries) {
    const p = join(dir, name);
    let s; try { s = statSync(p); } catch { continue; }
    if (s.isDirectory()) yield* walk(p);
    else if (name.endsWith('.jsonl')) yield p;
  }
}

const countLines = (s: unknown) => (typeof s === 'string' && s.length ? s.split('\n').length : 0);

function editLines(part: Record<string, unknown>): { added: number; deleted: number } | undefined {
  const input = obj(part, 'input');
  if (!input) return undefined;
  switch (str(part, 'name')) {
    case 'Edit': return { added: countLines(input.new_string), deleted: countLines(input.old_string) };
    case 'Write': return { added: countLines(input.content), deleted: 0 };
    case 'MultiEdit': {
      const edits = Array.isArray(input.edits) ? input.edits : [];
      return edits.reduce<{ added: number; deleted: number }>((a, e) => ({
        added: a.added + countLines((e as Record<string, unknown>).new_string),
        deleted: a.deleted + countLines((e as Record<string, unknown>).old_string) }), { added: 0, deleted: 0 });
    }
    default: return undefined;
  }
}

function isPrompt(d: Record<string, unknown>): boolean {
  if (d.isMeta === true || d.isSidechain === true) return false;
  const content = obj(d, 'message')?.content;
  if (typeof content === 'string') return content.trim().length > 0;
  if (!Array.isArray(content)) return false;
  const types = content.map((p) => str(p, 'type'));
  return types.includes('text') && !types.includes('tool_result');
}

export async function* readClaude(dirs: ClaudeDir[], year: number, tz: string, projects: ProjectResolver,
  statuses: SourceStatus[], progress?: (done: number, total: number) => void): AsyncGenerator<Event> {
  // Listed first, so the count has a total.
  const filesOf = new Map(dirs.map((d) => [d, d.tag === 'excluded' ? [] : [...walk(join(d.path, 'projects'))]]));
  const total = [...filesOf.values()].reduce((a, f) => a + f.length, 0);
  let reading = 0;
  for (const dir of dirs) {
    const status: SourceStatus = { name: `claude:${dir.label}`, status: 'read', events: 0, badLines: 0 };
    statuses.push(status);
    if (dir.tag === 'excluded') { status.status = 'excluded'; continue; }
    const seenMsg = new Set<string>();
    const seenTool = new Set<string>();
    const counter = { bad: 0 };
    let readable = 0;
    let failure: string | undefined;
    for (const file of filesOf.get(dir)!) {
      progress?.(++reading, total);
      try {
        for await (const d of readJsonl(file, counter)) {
          const type = str(d, 'type');
          if (type !== 'user' && type !== 'assistant') continue;
          const at = validIso(str(d, 'timestamp'));
          if (!at || !inYear(at, year, tz)) continue;
          const session = str(d, 'sessionId') ?? basename(file, '.jsonl');
          const project = projects.resolve(str(d, 'cwd'), dir.tag, 'claude');
          if (project.tag === 'excluded') continue;
          const msg = obj(d, 'message');
          const base = { agent: 'claude' as const, session, at, project };
          if (type === 'user') {
            if (!isPrompt(d)) continue;
            yield { kind: 'turn', ...base, prompt: true, key: `claude:${session}:u:${at}` };
          } else {
            const id = str(msg, 'id') ?? `${session}:${at}`;
            // Usage is identical on every line of a streamed message: count it once.
            const first = !seenMsg.has(id);
            seenMsg.add(id);
            const usage = obj(msg, 'usage');
            yield { kind: 'turn', ...base, prompt: false, model: str(msg, 'model'), key: `claude:${session}:a:${id}:${at}`,
              tokensIn: first && usage ? num(usage, 'input_tokens') + num(usage, 'cache_creation_input_tokens') : 0,
              tokensOut: first && usage ? num(usage, 'output_tokens') : 0 };
            // tool_use parts can arrive on any line of a message and may repeat: dedupe by the part's own id.
            const content = Array.isArray(msg?.content) ? msg.content : [];
            for (let i = 0; i < content.length; i++) {
              const part = content[i] as Record<string, unknown>;
              if (str(part, 'type') !== 'tool_use') continue;
              const toolId = str(part, 'id') ?? `${id}:${i}`;
              if (seenTool.has(toolId)) continue;
              seenTool.add(toolId);
              const l = editLines(part);
              if (l && (l.added || l.deleted))
                yield { kind: 'edit', ...base, linesAdded: l.added, linesDeleted: l.deleted, key: `claude:${session}:e:${toolId}` };
            }
          }
          status.events++;
          if (!status.earliest || at < status.earliest) status.earliest = at;
        }
        readable++;
      } catch (e) {
        failure = (e as Error).constructor.name;
      }
    }
    if (failure && readable === 0) { status.status = 'failed'; status.error = failure; }
    status.badLines = counter.bad;
  }
}
