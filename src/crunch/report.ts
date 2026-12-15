import type { Metrics, NamedProject, WrappedReport, Card, Scope } from './types.js';
import { article, pickArchetype } from './archetypes.js';
import { WORK_NAME } from '../types.js';
import { shownModels } from './models.js';
import { localParts } from './time.js';

const AGENT_NAME = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity', gemini: 'Gemini CLI' } as const;
const round1 = (n: number) => Math.round(n * 10) / 10;
const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
const fmtDay = (d: string) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const big = (n: number) => n >= 1e9 ? `${round1(n / 1e9)}B` : n >= 1e6 ? `${round1(n / 1e6)}M` : n >= 1e3 ? `${round1(n / 1e3)}k` : String(n);

/** A work project shows as WORK_NAME unless the id is in `reveal` (a work report crunched where the work names live). */
const hider = (reveal: ReadonlySet<string>) => (p: NamedProject): NamedProject =>
  (p.tag === 'work' && !reveal.has(p.id) ? { id: p.id, name: WORK_NAME, tag: 'work' } : p);

export function scrub(m: Metrics, reveal: ReadonlySet<string> = new Set()): Metrics {
  const hide = hider(reveal);
  return {
    ...m,
    projects: m.projects.map((x) => ({ ...x, project: hide(x.project) })),
    busiestDay: m.busiestDay && { ...m.busiestDay, topProject: m.busiestDay.topProject && hide(m.busiestDay.topProject) },
    takeover: m.takeover && { ...m.takeover, project: hide(m.takeover.project) },
  };
}

export function buildReport(raw: Metrics, o: { scope?: Scope; revealWork?: ReadonlySet<string>; hasDecisionTitles?: boolean } = {}): WrappedReport {
  const reveal = o.revealWork ?? new Set<string>();
  const m = scrub(raw, reveal);
  const agentCov = m.coverage.filter((c) => c.agent !== 'git' && c.since > `${m.year}-01-07`);
  // Three or more agents say "since" once, so the footer stays at two lines.
  const coverage = !agentCov.length ? undefined : agentCov.length < 3
    ? agentCov.map((c) => `${AGENT_NAME[c.agent as keyof typeof AGENT_NAME]} since ${fmtDay(c.since)}`).join(' · ')
    : `Since: ${agentCov.map((c) => `${AGENT_NAME[c.agent as keyof typeof AGENT_NAME]} ${fmtDay(c.since)}`).join(' · ')}`;
  const cards: Card[] = [];
  const add = (c: Card, show: boolean) => { if (show) cards.push(c); };

  // The decisions card has something to show only when there are titles to pick from. Without them its one number joins the ships card.
  const decided = m.decisions?.count ?? 0;
  const foldDecisions = decided > 0 && m.commits > 0 && !o.hasDecisionTitles;

  add({ id: 'year', act: 'opening', coverage, data: { hours: m.hours, linesAdded: m.linesAdded,
    linesDeleted: m.linesDeleted, importsExcluded: m.importsExcluded,
    tokens: m.tokens, prompts: m.prompts, commits: m.commits, activeDays: m.activeDays },
    narration: m.hours || m.tokens
      ? `${count(Math.round(m.hours), 'hour')} with an agent, ${big(m.linesAdded)} ${m.linesAdded === 1 ? 'line' : 'lines'} committed, ${big(m.tokens)} tokens.`
      : `${big(m.linesAdded)} ${m.linesAdded === 1 ? 'line' : 'lines'} in ${count(m.commits, 'commit')}, over ${count(m.activeDays, 'day')} with code.` },
    m.hours > 0 || m.linesAdded > 0 || m.tokens > 0);
  add({ id: 'ships', act: 'opening', data: { commits: m.commits, prs: m.prs, tags: m.tags, ...(foldDecisions ? { decisions: decided } : {}) },
    narration: `${[count(m.commits, 'commit'), ...(m.prs ? [`${count(m.prs, 'pull request')} merged`] : []), ...(m.tags ? [`${count(m.tags, 'release')} tagged`] : []),
      ...(foldDecisions ? [`${count(decided, 'decision')} logged`] : [])].join(', ')}.` }, m.commits > 0);
  add({ id: 'clock', act: 'when', coverage, data: { clock: m.clock, peakHour: m.peakHour },
    narration: `Your most dangerous hour: ${m.peakHour % 12 || 12} ${m.peakHour < 12 ? 'AM' : 'PM'}.` }, m.hours > 0);
  add({ id: 'busiest', act: 'when', coverage, data: { ...m.busiestDay },
    narration: m.busiestDay ? `Your biggest day was ${fmtDay(m.busiestDay.day)}: ${count(m.busiestDay.hours, 'hour')} with an agent running.` : '' }, !!m.busiestDay);
  add({ id: 'streak', act: 'when', coverage, data: { ...m.streak },
    narration: m.streak ? `${m.streak.days} days in a row, from ${fmtDay(m.streak.start)} to ${fmtDay(m.streak.end)}.` : '' }, !!m.streak && m.streak.days > 2);   // two days is a weekend
  const agents = Object.entries(m.agentHours).filter(([, h]) => (h ?? 0) > 0).sort((a, b) => b[1]! - a[1]!);
  add({ id: 'agents', act: 'how', coverage, data: { hours: Object.fromEntries(agents), top: agents[0]?.[0] },
    narration: agents.length ? `Your top agent was ${AGENT_NAME[agents[0][0] as keyof typeof AGENT_NAME]}.` : '' }, agents.length > 0);
  const models = Object.keys(m.modelTokens);
  const novels = round1(m.tokensOut * 0.75 / 90_000);   // what the agents wrote; prompts and cache are not prose
  add({ id: 'models', act: 'how', coverage, data: { tokens: Object.fromEntries(shownModels(m.modelTokens)), count: models.length },
    narration: `${models.length} ${models.length === 1 ? 'model' : 'models'} carried the year.` }, m.tokens > 0);
  add({ id: 'tokens', act: 'how', coverage, data: { tokens: m.tokens, novels, biggestSession: m.biggestSession, byMonth: m.tokensByMonth, backfill: m.usageBackfill },
    narration: `${big(m.tokens)} tokens.${novels >= 1 ? ` The output alone would fill about ${count(Math.round(novels), 'novel')}.` : ''}${m.usageBackfill ? ` Sanduhr kept the receipts back to ${fmtDay(m.usageBackfill.since)}.` : ''}` }, m.tokens > 0);
  add({ id: 'projects', act: 'what', coverage, data: { top: m.projects.slice(0, 5) },
    narration: m.projects.length === 1 ? '1 project had your whole year.' : `${m.projects.length} projects. Here are your top ${Math.min(5, m.projects.length)}.` }, m.projects.length > 0);
  add({ id: 'takeover', act: 'what', coverage, data: { ...m.takeover },
    narration: m.takeover ? `One project took over ${new Date(m.takeover.month + '-15').toLocaleDateString('en-US', { month: 'long', timeZone: 'UTC' })}.` : '' }, !!m.takeover);
  add({ id: 'decisions', act: 'what', data: { ...m.decisions },
    narration: m.decisions ? `${count(decided, 'decision')} logged.` : '' }, decided > 0 && !foldDecisions);
  const arch = pickArchetype(m);
  // hourly: minutes per hour of day over the whole year; the card draws its clock signature from it.
  const hourly = Array.from({ length: 24 }, (_, h) => m.clock.reduce((a, row) => a + (row?.[h] ?? 0), 0));
  add({ id: 'archetype', act: 'close', coverage, data: { ...arch, hourly, nightShare: m.nightShare }, narration: arch ? `You are ${article(arch.name)} ${arch.name}.` : '' }, !!arch);
  add({ id: 'share', act: 'close', data: { hours: m.hours, linesAdded: m.linesAdded, tokens: m.tokens, streak: m.streak?.days ?? 0,
    commits: m.commits, activeDays: m.activeDays,
    topAgent: agents[0]?.[0] ?? null, archetype: arch?.name ?? null },
    narration: `That was your ${m.year}. Share it.` }, cards.length > 0 && cards[0].id === 'year');

  const names = [...new Set([m.busiestDay?.topProject, m.takeover?.project, ...m.projects.slice(0, 5).map((p) => p.project)]
    .filter((p): p is NamedProject => !!p && (p.tag === 'personal' || (p.tag === 'work' && reveal.has(p.id)))).map((p) => p.name))];

  return { version: 1, year: m.year, scope: o.scope ?? 'all', through: m.through, generatedAt: new Date().toISOString(), tz: m.tz, cards, names,
    sources: m.sources.map((s) => ({ name: s.name, status: s.status, since: s.earliest && localParts(s.earliest, m.tz).day, events: s.events })), projectIcons: {}, standIns: [], decisionTitles: [] };
}
