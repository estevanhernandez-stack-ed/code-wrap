# Coding Wrapped: design

Status: approved in brainstorming 2026-12-06, written spec awaiting Este's review.
Decisions: 626 dashboard, logged on the Sanduhr project until Coding Wrapped has its own
(szYKMxBp1V1rGzkbfmEF, sKYCED3gmjpcO1w0CnOu, jdKy7hY6crHh1tCmZ7ZY, TBzpp1KDbIIzjBwZyRZy,
9gsFkavcqDjMqZIX7g2x, nVQGYsJr4RjnAu9XPSqi).

## What it is

A year-end report for coders, in the shape of Spotify Wrapped. One command reads a year of local
evidence (agent transcripts, git history, optional extras), reduces it to one JSON file, and plays it
as fourteen story cards in a local web page. Every card exports as an image, and the whole run exports
as a vertical video.

Audience: any coder who uses Claude Code, Codex or the Antigravity CLI. Este's own 2026 report is the
first one it produces, with the optional sources (Sanduhr, the 626 dashboard, a second config folder,
a second machine) switched on.

## Deadline and cut order

A 2026 report has to exist by 2026-12-31. If the date is at risk, cut in this order:

1. The ffmpeg video path (the browser path stays).
2. The 626 dashboard reader and card 12.
3. The Sanduhr reader and card 9.

Fallback, already logged: ship Este's report first, generalize after.

## Non-goals

- No server, no account, no upload. Nothing leaves the machine unless the user exports a file. One exception: with `ELEVENLABS_API_KEY` set, the narrated video sends each card's stats-only narration line to ElevenLabs.
- No live tracking. It reads what is already on disk once, on demand.
- No team or leaderboard view.
- No editing of the source logs, ever. Every reader is read-only.

## Architecture

Node 20+, TypeScript, one npm package, one runtime dependency: fflate only (unzips the narrated-video upload). `npx coding-wrapped` runs it; nothing to install.

Three stages, each testable alone:

```
readers  ->  events.json  ->  crunch  ->  wrapped-2026.json  ->  page (cards, image export, video export)
```

1. **Readers** turn raw files into events. One module per source, one interface:
   `read(config, year): AsyncIterable<Event>` plus `detect(): SourceStatus`.
2. **Crunch** is pure functions from events to `wrapped-<year>.json`. Every number on every card
   comes from this file and nothing else.
3. **Page** is a prebuilt static app shipped inside the package, served on `127.0.0.1` on a random
   port and opened in the default browser. It reads `wrapped-<year>.json` and nothing else.

### Commands

| Command | Does |
|---|---|
| `coding-wrapped` | collect + crunch + open the page (the default path) |
| `coding-wrapped collect [--out f]` | write this machine's `events-<host>-<year>.json` |
| `coding-wrapped merge a.json b.json ...` | merge event files, dedupe, write one events file |
| `coding-wrapped crunch events.json` | write `wrapped-<year>.json` |
| `coding-wrapped open wrapped.json` | serve the page for an existing report |
| `coding-wrapped sources` | list every source found, its status and what tag it carries |

Flags: `--year` (default: current year), `--root <dir>` (repeatable, git discovery roots),
`--config-dir <dir>` (repeatable, extra Claude Code config folders), `--video-ffmpeg` (force the ffmpeg
path when found).

User settings live in `~/.coding-wrapped/config.json`: extra roots and config folders, tags (see
Privacy), excluded repos, and the user's git emails.

## Sources

### Core (any coder)

| Source | Where | What it yields |
|---|---|---|
| Claude Code | `~/.claude/projects/*/*.jsonl`, plus `CLAUDE_CONFIG_DIR` and every `--config-dir` | sessions, turns, prompts, tokens by model, Edit/Write calls with line counts, cwd per session |
| Codex | `$CODEX_HOME` or `~/.codex`, `sessions/**/rollout-*.jsonl` | sessions, turns, tokens, model, cwd |
| Antigravity CLI | `~/.gemini/antigravity-cli/brain/**/transcript.jsonl` | sessions, turns, model; tokens and edits where the log records them |
| Git | repos found under `--root` dirs and every cwd the agent readers saw | commits by the user's emails: time, added and deleted lines per file, tags |

The Codex and Antigravity log formats are known from Sanduhr Windows 5.0
(`AgentActivityWatcher`, `CodexTurnReader`, `AntigravityTurnReader`, `AntigravityBurnSource`,
`CodexHomes`). Coding Wrapped reimplements them in TypeScript; it does not depend on Sanduhr.

Git emails default to `git config --global user.email` plus every author email on commits in repos
the agents worked in that matches the user's GitHub noreply pattern; the user confirms the list once
in `sources` and it is saved.

### Optional (switched on when found)

| Source | Detects by | Yields |
|---|---|---|
| Sanduhr usage vault | the vault folder for the platform | daily token rollups, kept from days before transcript coverage starts (the long memory) |
| 626 dashboard | a configured MCP or API token | decisions logged, one user-chosen decision |
| Second config folder | a configured `--config-dir` | more Claude Code sessions (same reader) |
| Second machine | a merged events file | everything, merged |

A source that is not found is skipped, and the cards that need it are skipped. No empty card ever
renders.

## Events

```ts
type Event =
  | { kind: 'turn'; agent: AgentId; session: string; at: string; project: ProjectRef;
      model?: string; tokensIn?: number; tokensOut?: number; prompt: boolean }
  | { kind: 'edit'; agent: AgentId; session: string; at: string; project: ProjectRef;
      linesAdded: number; linesDeleted: number }
  | { kind: 'commit'; sha: string; at: string; project: ProjectRef;
      added: number; deleted: number; excludedAsImport: boolean; files: number }
  | { kind: 'tag'; name: string; at: string; project: ProjectRef }
  | { kind: 'usage-day'; agent: AgentId; day: string; tokensIn: number; tokensOut: number;
      byModel: Record<string, number>; vault: string }                       // Sanduhr; vault = 12-hex hash of host + root folder
  | { kind: 'decision'; at: string; project: ProjectRef; title?: string }    // 626

type ProjectRef = { id: string; name: string; tag: 'personal' | 'work' | 'excluded' }
```

`at` is ISO 8601 with offset; the crunch step buckets in the user's local time zone. `project.id` is
a stable hash of the repo's root commit (falling back to its normalized remote, then its path), so the
same repo on two machines is one project.

## Crunch rules

- **Year:** calendar year in local time. A run before Dec 31 is labeled "through <date>"; a later run
  replaces it.
- **Hours:** per session, first turn to last turn, with any gap over 30 minutes cut out. Sessions on
  different agents that overlap in time count once (the union of intervals), so two agents running in
  parallel do not double the hours.
- **Lines shipped:** `added` summed over commits by the user's emails, excluding:
  lockfiles (`package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`, `Cargo.lock`, `poetry.lock`,
  `*.lock` and the like), generated and vendored paths (`dist/`, `build/`, `vendor/`, `node_modules/`,
  `*.min.*`, `*.g.cs`, files git marks `linguist-generated`), binaries, and LFS pointers.
  A commit over 5,000 counted lines is an import: excluded, and counted in `importsExcluded`.
  Deleted lines are reported separately, never netted.
- **Agent-written share:** lines added by `edit` events divided by lines shipped, capped at 100%.
  Reported only when at least one agent's logs record edits, and the card names which agents did.
- **Streak:** consecutive local days with at least one turn or commit.
- **Busiest day:** the day with the most hours; ties go to the day with more commits.

Output: `wrapped-<year>.json`, one object per card plus `sources[]` (name, status, counts, skipped
reason) and `meta` (year, through date, generated at, version, time zone).

## Cards

1080x1920 portrait, five acts. A card's source requirement decides whether it renders.

| # | Card | Shows | Needs |
|---|---|---|---|
| 1 | The year in three numbers | hours (and the work-weeks equivalent), lines shipped (with deletions beneath and the agent-written share), tokens and prompts | core |
| 2 | Commits and ships | commits, merged PRs where git shows merge commits, tags | git |
| 3 | Your clock | 24-hour heatmap by day of week, the peak hour named | core |
| 4 | Your busiest day | the date, its hours, commits and top project | core |
| 5 | Longest streak | days, start and end dates | core |
| 6 | Agent split | share of hours per agent, top agent | core |
| 7 | Model mix | share of tokens per model | core |
| 8 | Token burn | the total in a picture (novels' worth, at 90k words a novel), the biggest session, tokens by month | core |
| 9 | The long memory | tokens the vault kept from days before each agent's transcript coverage starts, since when, the biggest day | Sanduhr |
| 10 | Top projects | top five by hours | core |
| 11 | The project that took over | the project with the largest share of any one month | core |
| 12 | Decisions made | count, one decision the user picks in review | 626 dashboard |
| 13 | Your coder archetype | the archetype, its one-line reason, the stat behind it | core |
| 14 | The share card | the year on one card: card 1's numbers, top agent, archetype, streak | core |

Visual design is its own pass with the 626labs-design skill before the page is built; this spec fixes
the content, not the look.

### Archetypes

Each archetype is a scoring function over the crunched JSON returning 0 to 1. Highest wins; ties go by
the table order. Each has a fixture year that must produce it.

| Archetype | Scores on |
|---|---|
| Night Shift Architect | share of hours between 21:00 and 04:00 |
| Release Machine | tags per active month |
| Agent Juggler | evenness of the agent split (normalized entropy), at least two agents over 15% |
| Weekend Warrior | share of hours on Saturday and Sunday |
| Streak Keeper | longest streak over active days |
| Deep Diver | top project's share of all hours |
| Polymath | distinct projects with 10+ hours |
| Steady Hand | low variance of weekly hours |

Thresholds are tuned against fixtures and Este's real year before release, and recorded in the
archetype module beside each rule.

## Privacy and employer work

- Nothing leaves the machine, except the narration lines sent to ElevenLabs when the user sets `ELEVENLABS_API_KEY` for the narrated video (stats only, never a project name). The page is served on loopback only. No telemetry.
- Every source and every repo carries a tag: `personal` (default), `work` or `excluded`. Tags are set
  per config folder and per repo in `config.json`, or in the `sources` command. A project with no
  explicit tag takes `defaultTag` from config (`personal` when unset). `collect --work-surface` sets
  that default to `work` for the run, so on a work laptop an untagged employer repo counts as work;
  an explicit `personal` tag still un-hides a side project there. `sources` prints how many projects
  fell back to the default (a count, never names).
- `work` counts toward every total. Its project names are replaced by "a work project" in the JSON
  itself, at collect time and again at crunch, so no later step can reveal them.
- `excluded` is dropped at read time and never enters the events file.
- **Export review:** before any image or video export, a review screen lists every name about to
  appear. Personal project names are hidden by default and can be revealed one at a time. Work names
  never appear there because they were never in the JSON.
- Project names are masked in the events file by default. Each project gets a pseudonym derived from
  its id (`Project <Adjective> <Noun>` from two fixed 64-word lists), so the same project reads the
  same on every machine. Git tag names of masked projects are hashed too. The real names of personal
  projects stay in `~/.coding-wrapped/names.json` on the machine that saw them, never in the events
  file, so that machine can unmask them locally. `collect --keep-names` (or `maskNames: false` in
  config) opts out for personal projects only; work names stay scrubbed regardless.
- Event files still hold times and pseudonymous activity. `collect` says so when it writes one, and the
  README says not to post them.

## Export

### Images

Each card renders to a 1080x1920 PNG in the browser (the card DOM drawn to canvas). "Export all"
writes a zip.

### Video, path 1 (built first): in the browser

The page draws the card PNGs onto a 1080x1920 canvas in sequence, one entrance effect for the whole
video (per the demo-video rules: one effect, hard cuts), about 2 seconds per card, about 30 seconds in
all. Recording uses WebCodecs with an mp4 muxer where the browser supports it, else MediaRecorder to
webm. Optional music track from a file the user picks. No narration on this path.

### Video, path 2 (second): ffmpeg

When `ffmpeg` and `ffprobe` are on PATH, the CLI renders the same PNGs through the tiktok-video-maker
and demo-video pipeline: per-card segments concatenated with `-c copy`, optional ElevenLabs narration
when `ELEVENLABS_API_KEY` and a voice id are in env (never in config, never logged), narration-timed
card durations, cache-first voiceover files. The page offers this button only when the CLI reports
ffmpeg present.

## Several machines

`collect` on each machine writes an events file. `merge` concatenates them and dedupes: commits by
SHA, tags by project and name, turns by agent, session and timestamp. Hours, streaks and busiest days
are computed after the merge, so a day split across machines counts once.

Files move by hand (a USB stick, a synced folder); nothing is uploaded. `merge` takes files or
folders, and a folder contributes every `events-*.json` directly inside it. Each machine can be
labelled with `--host`, so a machine named after a person is relabelled before its file moves.

Work project names are replaced by "a work project" when `collect` writes the file, so an employer's
repo names never travel. Personal names are masked there too, with id-derived pseudonyms, unless
`--keep-names` is given; the real names stay in `~/.coding-wrapped/names.json` on the machine that
saw them. `merge` keeps a project masked if any input masked it, whatever another file carries. A
work laptop runs `collect --work-surface` so repos nobody tagged count as work.

The ids of excluded projects travel in the file as 12-hex hashes (never
names or paths), and `merge` drops those projects' events from every file. When two machines tag the
same project differently, the strongest tag wins (excluded, then work, then personal) on every
event. A folder that is not a repo gets an id from its folder name alone, so the same folder on two
machines is one project; two unrelated folders with the same name also merge, and that cost is
accepted.

## Errors

- A reader that throws marks its source `failed` with the error class (never the message if it might
  hold a path) and the run continues.
- A malformed line is skipped and counted per source.
- A year with no turns and no commits ends with a plain message, not an empty page.
- The last card carries a sources line: what was read, what was skipped and why.

## Testing

- **Readers:** fixture logs per agent with invented data, including malformed lines, compressed
  files and a session that crosses midnight and the new year.
- **Git:** a fixture repo built by a script (lockfile commit, import-sized commit, generated file,
  LFS pointer, two emails).
- **Crunch:** golden `wrapped.json` per fixture year; overlap and idle-gap cases for hours; a two-
  machine merge that must equal the single-machine result.
- **Archetypes:** one fixture year per archetype that must produce it.
- **Privacy:** a fixture with a `work` repo whose name must not appear anywhere in the crunched JSON
  or in any exported PNG's source DOM; an `excluded` repo that must not appear in the events file.
- **Page:** Playwright screenshot snapshots of all fourteen cards from a fixture; a card whose source
  is missing must not render.
- **Video:** the browser path records a fixture run and checks duration and frame size.

## Repo and project

New public repo `coding-wrapped` under Este's GitHub account, styled `626Labs LLC`, with its own
626 dashboard project (created on Este's yes). Fixtures and screenshots use invented data only.
Nothing committed names a home path, an employer or a person.

## Open questions

1. The npm package name: `coding-wrapped` is unchecked.
2. Whether the Antigravity CLI transcript records token counts and edits; the card notes say so if not.
3. Music for the browser video: user-supplied only, or a bundled royalty-free track.
