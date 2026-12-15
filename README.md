# Code-Wrap

Your year in code, Wrapped style. Code-Wrap reads the agent logs, git history and usage records already on your machine, then plays your year back as story cards in a local page: hours your agents ran, lines committed, your peak hour, your longest streak, your top projects. Export the cards as PNGs or a vertical video and share them.

Nothing leaves your machine. Project names are hidden on anything you export unless you choose to show them.

## Quick start

You need [Node.js](https://nodejs.org) 20.11 or newer.

1. Run it:

   ```
   npx @626labs/code-wrap
   ```

2. Your browser opens on your year. Step through the cards with the arrow keys or the buttons.
3. Press **Export**. Pick which project names to show (none, by default), then save the cards as PNGs or a video.

It finds Claude Code, Codex, Antigravity, Gemini CLI and git on its own. No account, no key, no config.

## Your data stays put

- The page runs on `127.0.0.1` only. No upload, no telemetry, no account.
- Every reader only reads. Your logs and repos are never changed.
- Project names are hidden on exports until you tick them. Share the exported cards, not the files behind them: your report (`wrapped-<year>.json`) and everything in `~/.code-wrap` hold real names. Only the events file is masked.
- If you use the same machine for an employer, you can wall that work off completely. See [Employer work](#employer-work).
- Two optional extras touch the network, and only when you set them up: the [narrated video](#narrated-video-and-what-leaves-the-machine) and [reach](#reach-store-installs-and-search-traffic).

## Do this today for a fuller year

Claude Code deletes transcripts after 30 days unless you tell it not to, so your first Wrapped may only see a month of Claude history. In `~/.claude/settings.json`:

```json
{ "cleanupPeriodDays": 3650 }
```

Git history always covers the whole year. More in [Why your year might look short](#why-your-year-might-look-short).

## Commands

With no command, `code-wrap` collects, crunches and opens this year's report. Pass `--year 2025` for another year.

```
code-wrap sources          # what it found, what each source holds, how far back it goes
code-wrap collect          # write this machine's events file
code-wrap crunch events-laptop-2026.json
code-wrap open wrapped-2026.json
code-wrap export wrapped-2026.json   # cards and video, with nobody at the screen
code-wrap --help
```

To keep it around, install it once with `npm install -g @626labs/code-wrap`, then run `code-wrap` any time.

From a clone instead of npm:

```
npm install && npm run build && node dist/cli.js
```

Everything below is for going further: more machines, employer work, store and search numbers, a narrated video.

## What it reads

| Source | Where | Notes |
|---|---|---|
| Claude Code | `~/.claude/projects/**/*.jsonl`, plus `$CLAUDE_CONFIG_DIR` and any `configDirs` in config | Turns, tokens, edits |
| Claude Code prompt history | `<config folder>/history.jsonl` | Prompt turns only, so days whose transcripts were deleted still count |
| Codex | `~/.codex/sessions` (or `$CODEX_HOME`) | Turns and tokens |
| Gemini CLI | `~/.gemini/tmp/*/chats` | Turns and tokens |
| Antigravity | `~/.gemini/antigravity-cli` | Needs a Node with `node:sqlite` to map conversations to projects; without it the rest still works |
| Git | Repos found under `roots` in config and `--root <dir>` (searched 3 levels deep), plus the folders your agents worked in. With no `roots` and no `homes` in config, the [usual repo folders](#where-a-first-run-looks) too | Commits by your emails, PR merges you made or that brought in your commits, and tags you made. A tag nobody signed, or that a release bot made, counts when the tagged commit is yours. Lines count from the default branch, so a squashed branch is not counted twice. Lockfiles, generated files and commits over 5,000 counted lines are left out of line counts |
| Sanduhr vault | `%LOCALAPPDATA%\Sanduhr\vault` on Windows, `~/Library/Application Support/Sanduhr/vault` on macOS | Optional. Daily token usage that reaches back past what the agents kept |
| Decisions export | `--decisions <file>` or `decisionsFile` in config | Optional. A JSON array of `{ createdAt, decision, projectName }`. Only the count and dates travel; titles stay on the report machine |

Hours are hours an agent was running, by the clock: two agents at once count once. They are not your hours at the keyboard.

A big year can take a few minutes to read. A line in your terminal shows what is being read and how far along it is, and the run says how long it took when it is done.

### Where a first run looks

With no `roots` and no `homes` in config, Code-Wrap searches these folders under your home folder for git repos, if they exist: `Projects`, `code`, `src`, `dev`, `repos`, `git`, `GitHub`, `Documents/GitHub`, `source/repos`, `workspace`, `Developer` and `Sites`. Set `roots` to choose your own.

### Partial clones

Reading a repo never goes on the network. A partial clone (`git clone --filter=blob:none`) cannot say how many lines changed without downloading them, so its commits count with no lines.

Tokens counted are fresh input, output and cache writes. Cache reads are not counted. A session is split at 30 minute gaps.

Your git email defaults to `git config --global user.email`. Set `emails` in config if you commit under others.

## What it never does

- No upload and no telemetry. The page is served on `127.0.0.1` only.
- Every reader is read-only on its source files.
- A malformed line is skipped and counted, never fatal.
- One exception: the narrated video, below. It is off unless you set an ElevenLabs key.
- The `reach` command, below, is the other network call. It only runs when you ask for it, and it only reads your own Store and Search Console numbers.

## Config

`~/.code-wrap/config.json`. Every key is optional.

```json
{
  "emails": ["me@example.com"],
  "roots": ["/home/me/code"],
  "configDirs": ["/home/me/.claude-second"],
  "decisionsFile": "/home/me/exports/decisions.json",
  "tags": {
    "folders": { "/home/me/code/client-site": "work" },
    "repos": { "client-site": "work", "scratch-pad": "excluded" }
  },
  "defaultTag": "personal",
  "homes": {},
  "maskNames": true,
  "keepWorkNames": false
}
```

Paths in `roots`, `configDirs`, `decisionsFile`, `tags.folders` and `homes` may be full paths or start with `~/`, which means your home folder. A relative path is read from the folder that holds `config.json`, not from where you run the command, and `sources` prints a warning naming it. A key in `tags.repos` is a repo name, or a path when it has a slash in it (same rules). A tag is `personal`, `work` or `excluded`; any other value stops the run with a message naming the entry. `code-wrap sources` prints what it found and where to edit.

## Employer work

Tag it so it never mixes with your own year. Tags are `personal` (the default), `work` and `excluded`, and the strongest wins: excluded, then work, then personal.

```json
{ "tags": { "folders": { "/work/client-site": "work" }, "repos": { "client-site": "work" } } }
```

- A `work` project counts in the totals but is always named "a work project" in a combined or personal report.
- An `excluded` project is dropped before anything is written. It never becomes an event.
- On a work machine, `--work-surface` (or `"defaultTag": "work"`) makes every untagged project work. Explicit tags still win. `sources` prints how many projects had no tag, and `sources --untagged` lists them by name.
- A folder or repo tag in config also beats the tag of the agent home a session came from. A personal repo you once opened from a work home stays personal if you tag it `personal`. Untagged, it turns work everywhere (the strongest tag wins). `excluded` always wins.

### Tenant wall and split reports

If you want one report for your own year and another for work, tell it which agent config folders belong to whom. `homes` tags each agent folder (Claude, Codex, Gemini) as `personal`, `work` or `excluded`:

```json
{ "homes": { "/home/me/.claude": "personal", "/home/me/.claude-work": "work", "/home/me/.codex": "personal" } }
```

- A machine is walled when it has at least one agent folder and every agent folder on it is tagged. `sources` says which are untagged.
- An excluded folder is never read. Once any home is excluded, the Sanduhr vault is read only for roots matched to a home that is not excluded: a root that belongs to an excluded home or matches no home is skipped, and `sources` counts both.
- The wall covers agent sessions. Repos you commit to outside any agent session still need folder or repo tags; `sources` shows how many projects defaulted.
- `crunch --scope personal` and `crunch --scope work` need a wall in every input file. Without one the command stops and says how to fix it. The default is `--scope all`.
- Split reports leave out Sanduhr vault usage, because the vault has no tenant. A personal report loses the long-memory card.
- Split coverage starts at the earliest kept event.
- Decisions are tagged by repo name only. A project that is work only because of a work folder keeps its decisions personal.

Split reports write `wrapped-<year>-personal.json` and `wrapped-<year>-work.json`.

## Names are masked

- Personal project names travel in events files as stand-ins ("Project Amber Falcon").
- Real names stay on the machine that saw them, in `~/.code-wrap/names.json`, and come back at crunch on that machine. The report crunch writes, `wrapped-<year>.json`, holds them, and crunch says so. `~/.code-wrap/icons.json` holds the paths of your repos.
- To show another machine's real names, carry its `names.json` and pass `--names <file>` to `crunch` (repeatable).
- `collect --keep-names` (or `"maskNames": false`) turns masking off, for personal projects only.
- Work projects read "a work project" in combined and personal reports, always.
- Caveat: a fallback id for a project outside any repo is built from its folder name, so it can be guessed from a candidate name.

### Work names, opt-in

`collect --keep-work-names` (or `"keepWorkNames": true`) writes real work names to `~/.code-wrap/work-names.json`, on that machine only. They show only in a `--scope work` report, and the export review still hides them by default. Carry the file to another machine with `crunch --work-names <file>`.

## Project icons

For unmasked personal projects only, a card can show the project's own icon, taken from files in the repo such as `icon.png`, `logo.svg` or `public/favicon.svg`. Icons are never fetched over the network, work projects never get one, and icons follow names: hidden name, hidden icon. `--no-icons` turns them off.

## Several machines

1. Run `code-wrap collect` on each machine. It writes `events-<host>-<year>.json`. Change the label with `--host`.
2. Move the files to one machine yourself. They hold times and masked names, so treat them as private.
3. Either merge, then crunch and open:

```
code-wrap merge events-laptop-2026.json events-desktop-2026.json --out events-all-2026.json
code-wrap crunch events-all-2026.json
code-wrap open wrapped-2026.json
```

or do it in one go: `code-wrap run --with events-desktop-2026.json` collects here, merges the files you name (a folder works too, `--with` is repeatable) and opens the report. `run` keeps its files in `~/.code-wrap/<year>/`.

Two things to know. A hostname change gives the Sanduhr vault new ids on that machine, so a renamed machine counts its vault days again; keep the label stable. And Sanduhr vault backfill days carry no cache-write counts, so tokens for days that only the vault remembers run lower than for days the agents logged.

## Reach: Store installs and search traffic

`code-wrap reach` fetches what the year's work did out in the world, and writes `reach-<year>.json`. `crunch --reach <file>` (or `run --reach <file>`) adds an "Out in the world" card before the archetype.

```
code-wrap reach --out reach-2026.json
code-wrap crunch events-all-2026.json --reach reach-2026.json
```

- **Microsoft Store**: installs for every app on the Partner Center account, by month and by country. This is the installs report, the number the Partner Center dashboard shows, not acquisitions (which count each account once and read about half). Set `STORE_TENANT_ID`, `STORE_CLIENT_ID` and `STORE_CLIENT_SECRET` for an Azure AD application linked to the account.
- **Google Search Console**: clicks and impressions for every verified property, by month. A domain property covers its URL-prefix and subdomain properties, so those are skipped rather than counted twice. `--site <property>` (repeatable) reads only the ones you name. Sign in once:

```
gcloud auth application-default login --scopes=https://www.googleapis.com/auth/webmasters.readonly,https://www.googleapis.com/auth/cloud-platform
gcloud services enable searchconsole.googleapis.com --project <your-project>
gcloud auth application-default set-quota-project <your-project>
```

Without the quota project, Search Console answers 403 to a personal login.

A missing credential is reported as not found and the rest still runs. Tokens are held in memory and never written. The file holds counts, app names and site names only.

A reach file is not per machine: run it on the one machine that holds the credentials, and keep it there. It is never merged and never goes in a shared folder. App and site names are listed in the export review and can be hidden like project names, the narration carries counts only, and a work report gets no reach card.

## Why your year might look short

Claude Code deletes transcripts after `cleanupPeriodDays`, which is 30 by default. If you never changed it, your Claude history may only reach back a month, and the agent cards will say so.

Set it today so next year's Wrapped has the whole year. In `~/.claude/settings.json`:

```json
{ "cleanupPeriodDays": 3650 }
```

Every agent-derived card prints a coverage line ("Claude Code since Nov 6") so the cards never imply a year they do not have. Git cards still carry the full year. `code-wrap sources` shows the earliest date per source.

## Exports

In the page, Export opens "Before you share", a review of what is about to leave the report:

- Project names are hidden by default and shown as "Project A", "Project B". Tick a name to show it. Icons follow names.
- Model names that are not public ones, such as a deployment named after a client, are never shown. They read "a custom model".
- Pick one decision title to show, or none.
- Then choose the output: every card as PNGs in one zip, the card on screen as one PNG, or a video.
- The video is recorded in the page: an mp4 when the browser can encode one. If you add your own music file, or the browser cannot, it records a webm instead, and the music is mixed into the webm only.
- A video opens with your archetype, then plays the cards in order.
- With ffmpeg and ffprobe on your PATH and an ElevenLabs voice set, there is also a narrated video.

Exports use the theme you are looking at. Cards are 1080 by 1920.

### Export without the page

```
code-wrap export wrapped-2026.json
```

This saves every card as a PNG and the video as an mp4, with nobody at the screen. Use it in a scheduled job. It needs Chrome or Edge on the machine and runs it hidden, in a throwaway profile, so it never touches your tabs or logins.

- Files go to `code-wrap-<year>` in the current folder. Choose another with `--out <folder>`. Cards from an earlier export in that folder are replaced.
- Project names are hidden. `--show-names` shows all of them, so look at the cards before you share them. Decision titles are never shown.
- `--theme light` uses the light look. `--no-video` saves cards only. `--browser <path>` uses another browser.
- It exits with 0 only when every file was saved.

### Narrated video, and what leaves the machine

Set `ELEVENLABS_API_KEY` and `ELEVENLABS_VOICE_ID` before you start, and each card's narration line is sent to ElevenLabs to be spoken. A line holds stats only ("140 commits, 12 pull requests merged, 9 releases tagged."), never a project name. Nothing else is sent. Audio is cached in `~/.code-wrap/voice/`, so a second render needs no network.

Without a key there is no narrated video. **Export video** makes one with no voice.

## Fonts

Inter, JetBrains Mono and Space Grotesk, self-hosted in `page/fonts` under the SIL Open Font License. The license files sit beside the fonts.

## Archetypes

**Hide names** under the cards swaps project names for "Project A", "Project B" on your own screen too, for when you share it.

The close of the report names an archetype, such as Night Shift Architect or Steady Hand. A thin year gets none.

## Trademarks

"Claude" and "Claude Code" are trademarks of Anthropic PBC, "Codex" of OpenAI, "Antigravity" of Google LLC. They are used here nominatively to name the tools whose logs are read. This project is not affiliated with or endorsed by any of them.

## License

MIT. Copyright 2026 626Labs LLC. See `LICENSE`.
