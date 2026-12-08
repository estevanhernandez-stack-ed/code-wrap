import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Event, SourceStatus } from '../types.js';
import type { ProjectResolver } from '../project.js';
import type { ClaudeDir } from './claude.js';
import { readJsonl, str, num } from './jsonl.js';
import { inYear } from '../crunch/time.js';

/** What the transcripts already cover: their session ids, and each home's earliest transcript event (by dir path). */
export interface TranscriptCover { sessions: Set<string>; from: Map<string, string> }

/**
 * Claude Code's prompt history (`<home>/history.jsonl`): one line per prompt typed, with a timestamp, the project
 * folder and the session id. Transcript cleanup never prunes it, so it is the only Claude record of months whose
 * transcripts are gone. It has no replies and no tokens, so it yields prompt turns only, and only where the
 * transcripts are silent: a session a transcript was read for, or a time at or after the home's earliest transcript,
 * is skipped. Two homes can share history lines (a config folder copied to a new seat), so each prompt is yielded
 * once across homes. The prompt text is never read into an event.
 */
export async function* readClaudeHistory(dirs: ClaudeDir[], year: number, tz: string, projects: ProjectResolver,
  statuses: SourceStatus[], cover: TranscriptCover): AsyncGenerator<Event> {
  const seen = new Set<string>();
  for (const dir of dirs) {
    const file = join(dir.path, 'history.jsonl');
    const status: SourceStatus = { name: `claude-history:${dir.label}`, status: existsSync(file) ? 'read' : 'not-found', events: 0, badLines: 0 };
    statuses.push(status);
    if (status.status === 'not-found') continue;
    if (dir.tag === 'excluded') { status.status = 'excluded'; continue; }
    const from = cover.from.get(dir.path);
    const counter = { bad: 0 };
    try {
      for await (const d of readJsonl(file, counter)) {
        const ts = num(d, 'timestamp');
        if (!ts || !(str(d, 'display') ?? '').trim()) continue;
        const at = new Date(ts).toISOString();
        if (!inYear(at, year, tz) || (from && at >= from)) continue;
        const sid = str(d, 'sessionId');
        if (sid && cover.sessions.has(sid)) continue;
        const session = sid ?? `history:${at.slice(0, 10)}`;
        const key = `claude-history:${session}:${ts}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const project = projects.resolve(str(d, 'project'), dir.tag, 'claude');
        if (project.tag === 'excluded') continue;
        status.events++;
        if (!status.earliest || at < status.earliest) status.earliest = at;
        yield { kind: 'turn', agent: 'claude', session, at, project, prompt: true, key };
      }
    } catch (e) {
      status.status = 'failed';
      status.error = (e as Error).constructor.name;
    }
    status.badLines = counter.bad;
  }
}
