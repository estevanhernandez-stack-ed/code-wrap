export type AgentId = 'claude' | 'codex' | 'antigravity' | 'gemini';
export type Tag = 'personal' | 'work' | 'excluded';

export const WORK_NAME = 'a work project';

export interface ProjectRef { id: string; name: string; tag: Tag }

export type Event =
  | { kind: 'turn'; agent: AgentId; session: string; at: string; project: ProjectRef;
      model?: string; tokensIn?: number; tokensOut?: number; prompt: boolean; key: string }
  | { kind: 'edit'; agent: AgentId; session: string; at: string; project: ProjectRef;
      linesAdded: number; linesDeleted: number; key: string }
  | { kind: 'commit'; sha: string; at: string; project: ProjectRef;
      added: number; deleted: number; excludedAsImport: boolean; files: number;
      onDefault?: boolean }   // on the repo's default branch; unset: not known (older files)
  | { kind: 'pr'; sha: string; at: string; project: ProjectRef }
  | { kind: 'tag'; name: string; at: string; project: ProjectRef }
  | { kind: 'usage-day'; agent: AgentId; day: string; tokensIn: number; tokensOut: number;
      byModel: Record<string, number>; vault: string }
  | { kind: 'decision'; at: string; project: ProjectRef; title?: string };

export interface SourceStatus {
  name: string;               // 'claude:<dir label>', 'claude-history:<dir label>', 'codex', 'antigravity', 'gemini', 'git', 'sanduhr', 'decisions'
  status: 'read' | 'not-found' | 'failed' | 'excluded';
  events: number;
  badLines: number;
  earliest?: string;          // ISO, earliest event in the year
  error?: string;             // error class name only, never a message
  rootsExcluded?: number;     // sanduhr, when a home is excluded: vault roots skipped as an excluded home's
  rootsUnattributed?: number; // sanduhr, when a home is excluded: vault roots skipped because no home matched them
}

export interface EventsFile {
  version: 1;
  host: string;
  year: number;
  generatedAt: string;
  sources: SourceStatus[];
  events: Event[];
  wall?: boolean;       // at least one agent home was found and every one found is tagged in config homes. Absent reads as false.
  excluded: string[];   // project ids (12-hex hashes) tagged excluded on this surface; never names or paths
}
