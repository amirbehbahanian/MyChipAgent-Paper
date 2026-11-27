# Progress of the paper's experiments

This file is the resume point. Read it first in every session, then run `node scripts/status.mjs`.
At the end of every session update "Where we are" and add a changelog line. The experiments are
for a scholarly paper, so every run and every decision is recorded here or in the files this
page points to. Plans: [experiment 1](plan-experiment-1.md), [experiment 2](plan-experiment-2.md).

## Where we are

- **Phase:** experiment 1 is pre-registered and scheduled. No run has happened.
- **Next action:** the pilot run `T01` (train, usb-native-small-board). Close the IDE window,
  then `node scripts/run-next.mjs --exp exp1`. Read the result as described in step 5.
- **Runs done:** 0 of 45 (experiment 1). Experiment 2 not scheduled.
- **Spent so far:** $0, 0 minutes of runs.
- **Last session:** 2026-11-27, Claude with Amir. Trace copy added to the runner. Before that,
  2026-11-07: docs, scripts, cases, split and schedule
  written and committed at `acf768e`.

## How to pick up

1. Read this file. Then `node scripts/status.mjs` for the counts and the next run id.
2. Check the machine: the IDE window is closed; the Claude sign-in is live (open the IDE,
   Settings, if unsure, then close it); nothing else heavy is running.
3. Run the next run: `node scripts/run-next.mjs --exp exp1`. One run is 5 to 90 minutes. To
   keep going unattended: `node scripts/run-next.mjs --exp exp1 --all`, and create the file
   `experiments/exp1/STOP` to stop after the current run.
4. After each session: `node scripts/exp1/summarise.mjs`, `node scripts/scrub.mjs`, update
   "Where we are" above, add a changelog line, and commit if Amir says so.
5. If a run ended with outcome `machine` (no report), find out why in `runs/<id>/run.log`, fix
   the machine (sign in again, close a stuck app), then `node scripts/run-next.mjs --exp exp1
   --retry <id>` and write the reason in the changelog.
6. Never edit or delete a run folder, a ledger row or the schedule by hand. A wrong run stays
   in the record with a note; a retry is a new id.

## Experiment 1 checklist

- [x] Decisions taken and recorded (2026-11-07): regenerate the library inside the IDE, no
      August rules; one pass per condition; local embeddings; no IDE change, the runner swaps
      the experience folder; Claude Opus 5.5 only
- [x] `docs/plan-experiment-1.md`, the pre-registration
- [x] `experiments/exp1/cases.json`: the whole prompt bank, 161 cases, 142 eligible after the
      wall rule, engineering features hand-filled from the prompts, checks for every chosen case
- [x] `scripts/exp1/cluster.mjs` run on the 142: `split.json` and `split.md`, 20 clusters, 15
      same-tag pairs (5 easy, 7 medium, 3 hard per side), two twins skipped, reproduced with `--check`
- [x] `experiments/exp1/prompts.md`, `schedule.json`, 45 run folders with `run.json` and `spec.json`
- [x] `scripts/exp1/check-board.mjs` dry-run on the smoke board: `partial`, as expected
- [x] Design figures: `results/figures/fig1` to `fig9` from `scripts/exp1/figures.py` (cluster map,
      heatmap, dendrogram, pair components, balance, features, August proxies, component
      correlation, schedule); the Python environment is `.venv/` (ignored), see `results/README.md`
- [x] The runner copies the IDE's conversation file into `runs/<id>/trace.jsonl` (the full LLM
      trace, home path scrubbed) and records its line count and hash in the ledger (2026-11-27)
- [ ] Pilot: `T01` done; the agent recorded itself (experience writes in the ledger row); the
      checker's verdict read; `trace.jsonl` present and clean; time and cost noted here. Any adjustment to the timeout or the
      preamble is made now, before `T02`, and written in the plan's "Changes after the first run"
- [ ] Training `T02` to `T15`
- [ ] Library frozen: `experiments/exp1/library/kicad/` and `SHA256SUMS` exist; rule count and
      ledger rows noted here; size against the 24,000-character cut noted
- [ ] Test runs, 30, in schedule order (`E09 B09 B01 E01 ...`)
- [ ] `results/exp1-summary.md` and `results/exp1-runs.csv`
- [ ] Figure script and figures
- [ ] Commit the records; push; the Release

## Experiment 2 checklist

- [x] `docs/plan-experiment-2.md`: the sixteen tasks and their pass rules
- [ ] `experiments/exp2/tasks.json` and `prompts.md`
- [ ] Make-runs for exp2; the runner's empty-folders rule for all five tools
- [ ] Part A runs (5)
- [ ] Part B runs (9)
- [ ] Part C runs (2)
- [ ] `results/exp2-summary.md`

## Measured so far

| What | Value | Source |
|---|---|---|
| Smoke run through the installed app, Claude | 38 s, $0.14, 5 tool calls | `experiments/00-smoke/` |
| Smoke run through the installed app, Codex | 39 s | `experiments/00-smoke-codex/` |
| Empty experience skeleton | 3 files, hash `0007f5cff15c...` | `node scripts/run-next.mjs --exp exp1 --status` |

## Changelog

- **2026-11-07** Amir's DOE reviewed (`doe-review.md`). Decisions: cases from the August case
  studies only, no August rules; the library grows inside the IDE over 15 training runs; 15
  base runs from an empty folder; 15 experience runs against the frozen library; one pass; one
  model. Clustering on local embeddings plus engineering and hardness features. No IDE change;
  the runner swaps the experience folder and hashes it. Plans, scripts, cases, split, schedule
  and this file written. The first clustering pass crossed difficulty tags in four pairs and
  trimmed the dev-board cluster hardest; the rules were tightened before freezing (pair by tag
  first, trim in proportion to the pool, balance cross-tag pairs). Final balance train 4/6/5,
  test 3/8/4. Nine design figures made with seaborn in `results/figures/`.
- **2026-11-07, later.** Amir: the pool must be the whole prompt bank, not the 44 boards August
  built, since the August rules are not used and nothing else depends on those runs. Redone:
  `cases.json` now holds all 161 prompts with hand-filled features; 19 are excluded by a text
  rule (soldered memory bus, length matching, controlled impedance on a stated dielectric),
  142 remain. Hardness now comes from the prompt alone (tag, interfaces, special demands,
  current, compute, length); the August proxies are kept as reference only. Clustering redone
  with 20 clusters; the 15 pairs are allotted to difficulty tags in the pool's proportion
  (5/7/3) and then to clusters by size, so both sides are 5 easy, 7 medium, 3 hard. A pair at
  hybrid similarity 0.9 or more is skipped as a twin (two were: the ESP32 thumbnails, the 12 V
  boosts). Checks written for the 22 newly chosen cases. Schedule and 45 run folders
  regenerated; T01 is now usb-native-small-board. Plan, review, CLAUDE.md, README and the
  figures rewritten for the full pool. Still no run.
- **2026-11-27.** Amir asked whether the first 15 runs will give token count, cost, time, status
  and the LLM trace. The first four were already in the ledger; the trace was not, since the
  IDE's report holds only the final reply and one line per tool call. The runner now copies the
  IDE's conversation file for each run into `runs/<id>/trace.jsonl` (prompt, agent text, tool
  calls with inputs, tool results, cost, end reason), replaces the home path with
  `%USERPROFILE%` in every spelling (plain, JSON-escaped, JSON inside JSON, forward slashes), and
  records its line count and SHA256 in the ledger row and a "Trace lines" column in `ledger.md`.
  Tested on the smoke run's conversation: 68 lines, no user name left. Runner change only, before
  any run, so the plan's "Changes after the first run" stays empty. Still no run.
