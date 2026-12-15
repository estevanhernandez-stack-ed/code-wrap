---
name: review-board
description: Convene the Code-Wrap review board - gather outside signal and the exported cards, seat seven reviewers (prose, archetypes and five outsiders with their own agendas), verify what they claim and write one ranked report. Use when the user says "/review-board", "convene the board", "review Code-Wrap", "what does the board think", or on a scheduled unattended run. Read-only on source; never files issues, posts or fixes by itself.
---

# The Code-Wrap review board

You are the chair. You gather evidence once, seat the reviewers, check their claims and write the report. The seats give opinions. You decide what is true.

Arguments: `--seats a,b` runs only those seats. `--cards <dir>`, `--report <file>` and `--events <file>` pass through to the evidence script. With none, it finds them.

This must finish without a person. Never stop to ask. When something is missing, record it as missing and carry on.

## 1. Gather

1. Work from the repo root. Build first if `dist/` is missing or older than `src/`: `npm install && npm run build`.
2. Make the run folder `docs/review-board/runs/<YYYY-MM-DD-HHMM>-<hostname>/`. Git ignores it, because real cards and traffic are private and this repo is public.
3. Run `node .claude/skills/review-board/evidence.mjs --out <run folder>` with any pass-through flags.
4. If an earlier run folder holds a `findings.json`, read it. You compare against it in step 4. Do not show it to the seats.

## 2. Seat

Dispatch all seats in one message so they run at the same time. Each is a project agent in `.claude/agents/`. If this session does not list them as agent types, use a general-purpose agent and tell it to read its seat file and become that seat.

| Seat | Question it answers | Dispatch tier |
|---|---|---|
| `board-wordsmith` | Are the words true, clear and worth saying? | judgment |
| `board-archetype-judge` | Does each builder get a profile they would recognise? | judgment |
| `board-stranger` | Can someone go from the link to a card with no help? | bulk |
| `board-skeptic` | Do the numbers survive a hostile reader? | judgment |
| `board-scroller` | Does a card stop a thumb? | creative-divergent |
| `board-work-laptop` | Is this safe to run where an employer's code lives? | judgment |
| `board-quiet-year` | How does it treat someone with a small year? | creative-divergent |

Give each seat only this: the repo path, the run folder, its seat file and `.claude/skills/review-board/seat-contract.md`. Do not pass on your own suspicions. A seat that finds the same thing unprompted is evidence, and one you coached is not.

If a seat fails, run it once more. If it fails again, the report says that seat was empty.

## 3. Verify

For every blocker and should-fix, open the cited file or card, or run the cited command. Mark it:

- **confirmed**: you saw it yourself.
- **opinion**: taste, not checkable. Keep it, and name the seat.
- **rejected**: wrong. Keep it in `findings.json` with the reason, and leave it out of the ranked list.

A seat that says a number is wrong has usually shown it with made-up data. When this machine has the real events file, measure the size of the error on it. The direction can surprise you. Reproduce privacy claims in a throwaway home with made-up repo names.

Merge duplicates and list every seat that raised them. Where two seats disagree, say so. Do not average them.

## 4. Report

Write two files in the run folder.

`findings.json`, for whatever collects runs across machines:

```json
{ "version": 1, "package": "@626labs/code-wrap", "packageVersion": "", "commit": "", "host": "", "ranAt": "",
  "evidence": { "cards": "real export | test snapshots", "unavailable": [] },
  "seats": [{ "seat": "", "score": 0, "verdict": "" }],
  "findings": [{ "id": "kebab-slug", "severity": "", "status": "confirmed | opinion | rejected", "seats": [], "where": "", "claim": "", "evidence": "", "fix": "", "seenBefore": false }] }
```

Keep the same `id` for the same defect between runs, so runs can be compared.

`report.md`, for a person, one page:

1. The board's answer in one sentence, then the scores.
2. Outside signal: issues, stars, views and downloads, with the caveats in `signal.json`. Never present clones or launch-week downloads as people.
3. Confirmed findings, worst first, each with its fix.
4. Where the seats disagreed.
5. What to keep.
6. Since the last run: fixed, still open, new.

Finish by printing the one-sentence answer, the top three findings and the path to `report.md`.

## Limits

- Change no source. A fix is a separate piece of work that a person starts.
- File no GitHub issues and no dashboard tasks, unless the user asked for that in this run.
- Never commit a run folder.
- Never read a `--scope work` report, and never run this against an employer's data.
