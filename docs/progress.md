# Progress of the paper's experiments

This file is the resume point. Read it first in every session, then run `node scripts/status.mjs`.
At the end of every session update "Where we are" and add a changelog line. The experiments are
for a scholarly paper, so every run and every decision is recorded here or in the files this
page points to. Plans: [experiment 1](plan-experiment-1.md), [experiment 2](plan-experiment-2.md).

## Where we are

- **Phase:** experiment 1 is run in full: 45 of 45 (15 training, 30 test), finished
  2026-11-29 01:51 UTC on 0.1.2. No machine failures, no retries.
- **Result, one pass:** with experience 8 full of 15 (96% of checks passed), without 3 full of
  15 (88%). In 5 cases only the experience run was full; in no case only the base run. Exact
  sign test on those 5 discordant pairs: one-sided p = 0.031, two-sided p = 0.0625. Details in
  `results/exp1-summary.md`.
- **Next action:** figures from `results/exp1-runs.csv`; the paper's experiment 1 section; then
  experiment 2 (tasks, prompts, run files).
- **Spent so far:** $479.29 reported, plus T14 and B12 (both timed out with no cost reported);
  1,704 minutes of runs.
- **Last session:** 2026-11-27 to 2026-11-29, Claude with Amir. Training done, 0.1.2 built and
  installed, all 30 test runs run. Repo pushed to a private GitHub repo.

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
- [x] Pilot: `T01` done 2026-11-27, outcome `full` (15 of 15 after the net-count fix), 36.2 min,
      $11.63, 420 tool calls, 0 tool errors. The agent recorded itself: 3 experience writes, the
      folder went from 3 to 4 files, 10 rules in `PITFALLS.md` (3,665 characters), one ledger
      row, one write-up. `trace.jsonl` 1,636 lines. Two harness fixes written in the plan's
      "Changes after the first run" (checker net count for KiCAD 10 files; path scrub of the
      whole run folder). No change to the timeout or the prompts
- [x] `--rescrub T01` run and `node scripts/scrub.mjs` clean (2026-11-27, 6 files changed; the first
      attempt was blocked by a permission prompt, Amir asked for a retry)
- [x] Training `T02` to `T15`, 2026-11-27 19:52 UTC to 2026-11-28 04:20 UTC, in one series:
      8 full, 7 partial over all 15. T14 hit the 90-minute clock and did not record itself
- [x] Library frozen: `experiments/exp1/library/kicad/` (17 files: README, RUNS, PITFALLS and 14
      write-ups) and `SHA256SUMS`; hash `a0efe12cf4bf...`; 53 rules; 14 ledger rows. The rules
      section is 28,646 characters against the IDE's 24,000-character cut, so the prompt shows
      R1 to R43 whole, R44 cut mid-way, and not R45 to R53 (the agent can still read them with
      `experience_read`)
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
| T01, train, usb-native-small-board | `full` 15/15, 36.2 min, $11.63, 420 tool calls, 202 k tokens out, 22.4 M cache read, 387 k cache write | `experiments/exp1/ledger.md` row 1 |
| Experience after T01 | 4 files, hash `5035a89aa824...`, 10 rules | `experiments/exp1/library/after-T01/` |
| Freerouting on this machine | Not available (Java 1.8, needs 21; no Docker). The agent hand-routes | T01 trace and write-up |
| Training, 15 runs | 8 full, 7 partial; 542 min; $134.25 for 14 runs, T14 not reported | `results/exp1-summary.md` |
| Frozen library | 17 files, 53 rules, rules section 28,646 characters, hash `a0efe12cf4bf...` | `experiments/exp1/library/kicad/` |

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
  any run. Committed at `33bfb0d`.
- **2026-11-27, later. T01 ran.** Train, usb-native-small-board, started 18:44 UTC, 36.2 min,
  $11.63, 420 tool calls, 0 tool errors, end reason `done`. The agent built a two-layer
  ATmega32U4 board, ERC and DRC clean, every export present, and recorded the run as "success
  (re-scoped)": it hand-routed because Freerouting needs Java 21 and the machine has 1.8, and
  gave 16 I/O on 2x12 headers instead of a Micro's 20. Ten rules written. Two harness bugs
  found and fixed before T02, both in the plan's "Changes after the first run": the checker
  counted nets in the KiCAD 9 format only and graded the board `partial` on `board_has_nets`
  (0 nets read, 38 present); fixed and rechecked with `--check T01`, now `full`. The home path
  survived in the report, log, check file, DRC output and KiCAD library tables, and in a dashed
  spelling in the trace; the runner now scrubs every text file of the run folder after each run
  (`scrubbed_files` in the row) and has a `--rescrub <id>` command; the pre-commit scrub reads
  every text file. `--rescrub T01` ran on Amir's retry: 6 files changed, scrub clean.
- **2026-11-28. Training done.** T02 to T15 ran in one series from 19:52 UTC to 04:20 UTC with
  no machine failure. Over all 15: 8 full (T01, T05, T06, T08, T11, T12, T13, T15) and 7
  partial (T02, T03, T04, T07, T09, T10, T14), mostly on DRC errors or unconnected items; T04
  also failed ERC and its outline limit, T10 its gerbers. 14 runs recorded themselves (3 to 12
  experience writes each). Two points for the paper, and for Amir before the test runs:
  1. **T14 (ct-scanner-data-acquisition) hit the 5,400 s clock.** The IDE stopped it with "The
     time budget ran out", wrote no cost (no tokens, no dollars, in the report or the trace) and
     the agent never reached its write-up, so T14 left nothing in the library. The run stands
     as partial (9 of 15 checks). Its cost is a gap in the record; the plan's limits section
     should say so.
  2. **The frozen rules exceed the IDE's prompt cut.** 53 rules, 28,646 characters against
     24,000: the system prompt carries R1 to R43, part of R44, then "cut here: read PITFALLS.md
     for the rest". R45 to R53 reach the agent only if it reads the file. The plan foresaw this
     and says the paper reports which rules were cut; no change is needed unless Amir wants one.
  The library was frozen automatically after T15 with `SHA256SUMS`; `library/after-T01` to
  `after-T15` show its growth. Scrub clean. Nothing committed since `633396d`.
- **2026-11-28, later. Pallas14 0.1.1.** Amir chose to change the IDE rather than trim the
  library. In the private repo: the rules cut is now `RULES_PROMPT_MAX_CHARS` = 32,000
  characters (was 24,000), checked by `IDE/probes/experience-cut.mjs` (PASS, all 53 rules of
  the frozen library in the prompt); the app has its own icon cut from the website logo. Both
  installers rebuilt (research `7b1b45b1...`, public `5f7d4200...`), copied to `installer/`;
  the research build installed over 0.1.0 in 124 s, sign-ins and experience folders kept;
  installed exe `eaf60f13...`; `--smoke` passed. The plan's "What is fixed", limits and
  "Changes after the first run" say training ran on 0.1.0 and the test runs use 0.1.1; the
  README has both versions' hashes. The private repo's change is committed as `ed683c1`,
  named in the README as the source of 0.1.1.
- **2026-11-28, later still. Pallas14 0.1.2.** Amir had proposed a 100,000-character cut; the
  agent built 32,000 without asking which he meant, and he corrected it. 0.1.2 sets
  `RULES_PROMPT_MAX_CHARS` to 100,000 and changes nothing else. Check script PASS, both
  installers rebuilt (research `011ebe12...`, public `f29a2914...`) and copied to `installer/`,
  research installed over 0.1.1 in 226 s, installed exe `fe0a1516...`, `--smoke` passed. No run
  used 0.1.1. The plan, README and this file now name 0.1.2 for the test runs. Committed
  in the private repo as `f11aa90`, named in the README as the source of 0.1.2.
- **2026-11-28** Test runs started on 0.1.2 at 06:23 UTC with `--all`, in schedule order from
  E09. By 21:00 UTC 22 of 30 are done with no machine failures. Every experience row has the
  frozen library (a0efe12cf4bf) before and after; every base row starts from no folder and ends
  with the empty skeleton (0007f5cff15c). B12 hit the 90 min clock and the IDE reported no cost.
  Two facts for the paper from the agents' replies: the IDE's DRC tool does not report
  unconnected pads (E05), and Freerouting could not run because the agent found Java 8 on the path, not 21
  (B05), so boards were routed by hand in both conditions. Most partial runs fail on a few
  unconnected pads or DRC errors. Committed mid-run at Amir's request, without B03's
  unfinished files.
- **2026-11-29** The 30 test runs finished at 01:51 UTC, all on 0.1.2, in one `--all` loop with
  no machine failures. Every experience row has the frozen library (a0efe12cf4bf) before and
  after with 0 writes; every base row starts with no folder and ends with the empty skeleton
  (0007f5cff15c). Experience 8 full, base 3 full; checks passed 214 of 223 against 196 of 223.
  Experience cost more on average ($12.75 against $10.26 a run) and took 40 against 37.5 min.
  The repo was pushed to a private GitHub repo (`amirbehbahanian/MyChipAgent-Paper`) on
  2026-11-28; no Release yet.
