import type { AgentId, SourceStatus, Tag } from '../types.js';

export interface NamedProject { id: string; name: string; tag: Tag }
export interface Coverage { agent: AgentId | 'git'; since: string }          // YYYY-MM-DD

export interface Metrics {
  year: number; through: string; tz: string;
  hours: number; activeDays: number;
  linesAdded: number; linesDeleted: number; importsExcluded: number;
  agentLines: number; agentLinesAgents: AgentId[];
  tokens: number; tokensOut: number; tokensByMonth: Record<string, number>; prompts: number;
  biggestSession: { tokens: number; day: string; agent: AgentId } | null;
  commits: number; prs: number; tags: number;
  clock: number[][];                  // [weekday 0-6][hour 0-23] minutes
  peakHour: number; nightShare: number; weekendShare: number;
  busiestDay: { day: string; hours: number; commits: number; topProject: NamedProject | null } | null;
  streak: { days: number; start: string; end: string; active?: string[] } | null;   // active: every active day in the streak's months
  agentHours: Partial<Record<AgentId, number>>;
  modelTokens: Record<string, number>;
  projects: { project: NamedProject; hours: number }[];            // sorted desc
  takeover: { project: NamedProject; month: string; share: number } | null;
  weeklyHours: number[];
  tagsPerActiveMonth: number;
  usageBackfill: { tokens: number; since: string; biggestDay: { day: string; tokens: number } } | null;   // Sanduhr, Task 17
  decisions: { count: number; picks: { at: string; title: string }[] } | null;   // Task 18
  coverage: Coverage[];
  sources: SourceStatus[];
}

export type CardId = 'year' | 'ships' | 'clock' | 'busiest' | 'streak' | 'agents' | 'models' | 'tokens'
  | 'memory' | 'projects' | 'takeover' | 'decisions' | 'reach' | 'archetype' | 'share';

export interface Card { id: CardId; act: 'opening' | 'when' | 'how' | 'what' | 'close'; data: Record<string, unknown>;
  coverage?: string; narration: string }

export type Scope = 'all' | 'personal' | 'work';

export interface WrappedReport {
  version: 1; year: number;
  scope: Scope;                      // which tenant the report covers; older files lack it and read as 'all'
  through: string; generatedAt: string; tz: string;
  cards: Card[];                     // only cards whose data exists, in order
  names: string[];                   // every personal project name on a card, plus work names revealed in a work report (for review)
  sources: { name: string; status: string; since?: string; events: number }[];
  projectIcons: Record<string, string>;   // project id -> data URL; only personal projects shown by real name, else {}
  standIns?: string[];               // the names in `names` still shown as crunch pseudonyms; absent in older files
  decisionTitles: string[];          // up to ten newest personal decision titles, for the review screen; [] without an export
}
