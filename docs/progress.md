# Progress of the paper's experiments

This file is the resume point. Read it first in every session, then run `node scripts/status.mjs`.
At the end of every session update "Where we are" and add a changelog line. The experiments are
for a scholarly paper, so every run and every decision is recorded here or in the files this
page points to. Plans: [experiment 1](plan-experiment-1.md), [experiment 2](plan-experiment-2.md).

## Where we are

- **Phase:** experiment 1 is run in full: 45 of 45 (15 training, 30 test), finished
  2026-11-29 01:51 UTC on 0.1.2. No machine failures, no retries. A second pass of the 30 test
  runs (`E01-2` to `B15-2`, plan line of 2026-12-09) ran 2026-12-09 20:56 to 2026-12-10 15:45
  UTC on 0.1.2, also with no machine failures.
- **Result, both passes:** with experience 16 full of 30 (96.2% of checks), without 8 full of 30
  (85.9%). Per case, the share of full runs was higher with experience in 8 cases and lower in 1
  (matter-radio-board). Planned exact Wilcoxon signed-rank on those shares: one-sided p = 0.018,
  two-sided p = 0.035. On the share of checks passed: 11 cases better, 2 worse, two-sided
  p = 0.002. Pass 2 alone: 8 full against 5, 4 discordant pairs for experience and 1 against
  (two-sided p = 0.375). Details in `results/exp1-repeat-summary.md`.
- **Result, first pass:** with experience 8 full of 15 (96% of checks passed), without 3 full of
  15 (88%). In 5 cases only the experience run was full; in no case only the base run. Exact
  sign test on those 5 discordant pairs: one-sided p = 0.031, two-sided p = 0.0625. Details in
  `results/exp1-summary.md`.
- **Experiment 2 is run in full:** 16 tasks, 12 pass (part A 4 of 5, B 7 of 9, C 1 of 2).
  Run on 0.1.2 on 2026-12-09; four tasks (A4, B5, B8, B9) rerun on 0.1.3 the same day after their
  failures were traced to IDE defects and fixed on Amir's ask (A4r3, B5r1, B8r1 pass; B9r1 fails
  on accuracy: absorption 54 % above the closed form, Elmer balance 0.896). Still failing on the
  plan's strict margins: A5 (dipole resonance 8.2 % against 5 %), B6 (no −3 dB S21 crossing),
  C2 (called a read-only openEMS tool before skipping). Details in `results/exp2-summary.md`.
- **Source of 0.1.3:** the private repo's commit `1b00929` (the installers were built from its
  code before the commit; the commit adds only the docs).
- **Next action:** the paper's sections, from `results/` (both reviews done, figures and board
  renders made; index in `results/README.md`).
- **Spent so far:** experiment 1 $821.99 (plus T14, B12 and B12-2, no cost reported), 2,826 minutes;
  experiment 2 $26.97, 137 minutes (all 22 ledger rows).
- **Last session:** 2026-12-09 to 2026-12-10, Claude with Amir. Experiment 2 built and run; the
  review and figures; the second pass of experiment 1's test runs.
- **Installed app:** 0.1.3 (restored 2026-12-10 after the second pass ran on 0.1.2).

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
- [x] `experiments/exp2/tasks.json` and `prompts.md`
- [x] Make-runs for exp2; the runner's empty-folders rule for all five tools (`scripts/exp2/`)
- [x] Part A runs (5)
- [x] Part B runs (9)
- [x] Part C runs (2)
- [x] `results/exp2-summary.md`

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
- **2026-12-09** Experiment 2 built and started. Amir's rules for it: nothing of experiment 1
  changes, and the IDE is used as installed (0.1.2), unchanged. New files only:
  `experiments/exp2/tasks.json` (16 tasks with named pass rules), `prompts.md`, the run files and
  `schedule.json`; `scripts/exp2/` holds its own runner (`run.mjs`, which deletes all five
  experience folders before each run), `make-runs.mjs` and the checker `check-task.mjs`.
  `scripts/status.mjs` now calls the exp2 runner for exp2's line; its exp1 line is unchanged. The
  plan's closed forms for A2, B5 and B9 did not fit their geometry and were fixed before the
  first run, with the other clarifications, under "Changes before the first run" in the plan.
- **2026-12-09** A4, the first experiment 2 run, never reached the model: the Claude sign-in
  had expired ("OAuth session expired and could not be refreshed"), 0 tool calls, $0. The
  runner then still scored it as a failed task, so its ledger row reads `fail`; read it as a
  machine failure. The runner now records such a run as `machine` and stops. A4r1 was added to
  the schedule to run once Amir signs in again through the IDE window.
- **2026-12-09** A4r1 ran: the cantilever passed (tip and reaction 0.26 %, stress 1.87 %), the
  heated sphere failed at every mesh size with error 100 % and energy ratio 0. Cause, read from
  the run's own `thermal3d.sif`: the solver input that 0.1.2's `elmer_thermal_3d` writes has no
  Body Force section, so the 1 W never enters the solve (the report's power in is 0.838 W, the
  heat out 0). A defect in the installed app, not the run. Per Amir's rule the IDE is not
  changed; B5 and B9, which use the same tool, are expected to show it too.
- **2026-12-09** B1 was first scored `fail` by a checker bug: `ngspice_netlist_from_schematic`
  reports ok false whenever the export still needs a source and an analysis, which every
  schematic export does. The export did happen; the agent added a 12 V source to it and ran the
  operating point: 4.99985 V on the 5 V rail. The checker now counts a call that wrote a netlist;
  B1 rechecked with `--check` (the ledger row carries the recheck time).
- **2026-12-09** Experiment 2 ran in one `--all` loop, 08:33 to 10:16 UTC: 9 of 16 pass, $21.58.
  The hand review, run by run: A2 1,024.31 Hz against 1,024.3; A3 margins 8, 8, 3 mm and the
  5 mm check names z; A1 full (14 of 14); B1 and C1 rail 4.99985 V; B3 and C1 trace 117 and
  118 Ω against 134.7 Ω closed form (13 % and 12 %; the tool's own reference, with copper
  thickness, is 129 Ω); B4, B7 and C1 hotspot on U1, balance 1.00. B5's agent solved the sphere
  itself through `elmer_raw_run` after `elmer_thermal_3d` dropped the heat; that is not the
  pass rule's path, so B5 stays a fail. C1 was first scored `fail` by the same checker bug as B1
  (the loop had loaded the old checker) and rechecked to `pass`. The scrub found the user name
  in B4, B7 and B8's traces, split across streamed reply chunks; the exp2 scrub now also
  replaces the user folder after "Users" alone, and the three were rescrubbed (`--rescrub`,
  ledger hashes updated).
- **2026-12-09** On Amir's ask the four defects were fixed in the IDE's source, 0.1.3 built
  (hashes in README) and installed, and the four tasks rerun (plan, "Changes after the first
  run"). A4r2 was a machine failure: the app found no Elmer at startup that one time (the smoke
  test before and B5r1 after found it), so the agent skipped both checks; its ledger row reads
  `fail`, read it as `machine`; retried as A4r3. Results on 0.1.3: A4r3 pass (sphere 1.4 % at
  2 mm, 0.5 % at 1 mm; cantilever 0.26 %); B5r1 pass (balance 1.004; rise 0.020 K against
  0.0199 K, but the tool rounds temperatures to 0.01 °C, so that agreement is good to about
  ±25 %, not 0.4 %); B8r1 pass (the last field run took 875 s, past the old 600 s cap; power
  sum 0.988); B9r1 fail: the STEP sphere now absorbs (6.8e-10 W, Elmer took exactly that) but
  54 % above the quasi-static closed form, and Elmer's balance is 0.896. The excess matches the
  bench run made while fixing (the solver's mean internal field 1.28 times the closed form's on
  1 mm cells in a tight box, unsettled); the balance stays at 0.896 when Elmer's mesh is refined,
  so the coarse absorption grid handed over loses about a tenth. Both are accuracy limits of the
  run's settings and the hand-off, not the defects fixed. Experiment 2 now: 12 of 16 pass.
- **2026-12-09** The review before the paper, on Amir's ask, and the result figures. Experiment 1
  (`scripts/review/exp1-review.mjs`): all 45 rows check against their run folders (prompt, report,
  trace and cost, experience hashes per condition) and the board checker run again gives the same
  outcome and failed checks for every board; the result recomputes exactly. Experiment 2
  (`scripts/review/exp2-review.mjs`): each rule re-derived from the tools' own result files agrees
  with the checker on all 16 tasks (12 pass); every final reply quotes its files' numbers. Two
  notes for the paper: B3's agent ran the trace twice (203 ohm on a short slice, then 117.2 ohm,
  the one it reported); B5's 0.4 % rise is below the tool's 0.01 °C rounding, so the rule cannot
  resolve it. Figures: `scripts/figures/exp1_results.py` (e1-1 to e1-5) and
  `scripts/figures/exp2_figures.py` (e2-1 to e2-6), 300 dpi PNG and SVG; KiCAD 3D renders of nine
  boards by `scripts/figures/board_renders.mjs`; 14 screenshots of the IDE showing the runs' conversations and the tools' views (`scripts/figures/ide_screenshots.mjs`, Amir asked for them to have on hand). One more IDE defect found doing it: opening B6's field report crashes the view (S21 undefined below cutoff); not fixed.
  Index in `results/README.md`.
- **2026-12-10** The second pass of experiment 1's 30 test runs, on Amir's ask, to firm up the
  first pass's borderline result. Same 0.1.2 build (reinstalled, exe hash `fe0a1516` as in pass 1),
  same frozen library, prompts and run files; new run ids with the suffix `-2`
  (`scripts/exp1/add-repeat.mjs`). Figures e1-1, e1-2, e1-4 and e1-5 redrawn over both passes. One `--all` loop, 2026-12-09 20:56 to 2026-12-10 15:45 UTC,
  $342.71. All 30 ended full or partial; B12-2 hit the 90 minute limit like B12 did (partial, no
  cost reported). With experience 8 full, without 5. Cases that flipped between passes: E09 and
  E15 full to partial; E12 and E14 partial to full; B02, B03 and B11 partial to full; B13 full to
  partial. Why so many partials: the IDE's own DRC does not report unconnected pads (the agent
  says so and checks by hand), while the checker's `kicad-cli` DRC does, so a single missed pad
  makes a run partial in either condition; and every run routes by hand because Freerouting needs
  Java 21 (the machine has 1.8), as in pass 1. Without experience, runs also stopped with DRC
  errors they could not clear (footprint hole clearance, starved thermals). New
  `scripts/exp1/summarise-repeat.mjs` writes `results/exp1-repeat-summary.md` (per pass and
  pooled tests); `summarise.mjs` now limits its paired table to the first pass and says so.
  0.1.3 reinstalled afterwards (exe hash `cc05896b`).
- **2026-12-10** The paper started in `docs/paper/` (sources in `latex/`, the built PDF in
  `build/`; MiKTeX, `latexmk`). Introduction, Results and Discussion written; the other sections
  have headings only. New exploratory measure of circular work, not in the plan:
  `scripts/exp1/loops.mjs` writes `results/exp1-loops.md` (repeated identical tool calls per run;
  experience cut tool calls in 12 of 15 cases, p = 0.03, but not exact repeats, p = 0.48).
  Figure e1-3's caption corrected to say the 30 test runs with experience read the library.
  Methods written. The figure scripts take `--paper`, which draws the same figures without the
  title and caption text into `results/figures/paper/`; the paper uses those.
- **2026-12-10** All figures redrawn in the IDE's colours on a light page (Amir's choice): one
  shared module, `scripts/figures/theme.py` (indigo for training, amber for without experience,
  green for with experience, red for failures, navy text), used by `exp1_results.py`,
  `exp2_figures.py` and `scripts/exp1/figures.py`. Every figure is now also saved as a vector PDF;
  the paper uses the PDFs, so nothing pixelates. With `--paper` the figures are drawn close to the
  paper's text width (PNG at 600 dpi), so their text prints at about 7 to 8 pt.
- **2026-12-10** One colour rule for every figure, after Amir noticed mixed schemes: deep indigo
  (the IDE's `--indigo`) for with experience and for pass; slate grey for without experience;
  light indigo for training and for a pass after the 0.1.3 fixes; red for fail only. Set in
  `scripts/figures/theme.py`; this replaces the amber and green of the entry above.
- **2026-12-10** The paper's Results now show both ideas with evidence. Experiment 1: a figure of
  the library rules the runs cited (`e1-6-rules-cited`; all 30 runs with experience cited rules,
  9.1 on average, none of the 30 without), and KiCad renders of the cubesat board with and without
  experience (E15 full; B15 one starved thermal). Experiment 2: a step-by-step account of C1 with a
  four-panel figure (board render, the agent's plan, Elmer, openEMS; cut from the run's own render
  and IDE views by `scripts/figures/crops.py`), a figure of tool calls per program for every
  multi-program task and C1 call by call (`e2-7-multi-tool`), and the free-air against enclosure
  heat maps (`e2-6`). Overlaps removed: four separated rows in e1-1, a swarm instead of jitter in
  e1-2, the e2-4 legend moved below, stacked stage labels in e2-7. The Discussion adds rule R27
  (the library knew the connectivity blind spot) and the low cost of each hand-off.
- **2026-12-10** Methods now explain the dataset and the split. The bank's origin comes from the
  private repo's `docs/board_ideas/initial-prompts.md`: 161 public board projects collected by
  Amir (67 from KiCad's "Made with KiCad" gallery, 94 from Flux), read 2026-08-14, each turned
  into a plain request that leaves the hard choices unstated. New figure `fig0-prompt-bank`
  (category, difficulty, excluded); `fig1-cluster-map` redrawn for the paper (pairs numbered as
  their test runs, a list of the pairs beside the map; the cluster shading was tried and dropped
  because the 2-D map overlaps the clusters). `scripts/exp1/figures.py` now sets `theme.PAPER`.
- **2026-12-10** The review round's fixes, on Amir's ask. New title stating the two claims apart.
  Exploratory failure-type test with Benjamini-Hochberg FDR (`scripts/exp1/failure-fdr.mjs`,
  `results/exp1-failure-fdr.md`): design rule violations fell with experience, q = 0.010; missing
  files q = 0.078; unconnected pads q = 1.0. New C1 file-flow figure (`e2-8-c1-flow`); the task
  matrix caption no longer says its lines are files. B15's failing pad circled on its render (J4 pad
  1, +3V3_OBC, starved thermal; found by KiCad's DRC on a copy of the board); it is a 3.3 V pad, not
  a ground pad as the text first said. Text: T14 (not the fifteenth run) timed out; experiment 2 as
  9 of 16 first, 12 after the fixes; E15's second pass missed one check; the second pass's late
  addition stated in Results; B4 and B7 are separate layouts; temperatures and impedances called
  simulated; call counts instead of "cheap". Two verified board-design references added (PCB-Bench,
  ICLR 2026; PCBWorld, arXiv 2607.05915) and Benjamini-Hochberg 1995. Abstract (197 words), data and
  code availability written; author contributions and competing interests left for the authors.
- **2026-12-10** The IDE's source code copied into `source/` at Amir's request: the private repo's tracked files under `IDE/` at commit `1b00929` (0.1.3), without the README, probes or `.env`, and the two MIT-licensed MCP servers the build needs under `source/mcps/`, without docs, tests or examples (340 files, scanned for keys and names first). CLAUDE.md, the README and the paper's Introduction and Code availability now say the source is in this repo. No licence is chosen yet, so the paper does not say "open source".
- **2026-12-10** Amir chose the MIT licence for the source. The root `LICENSE` (MIT, already there) now covers `source/`; the README, CLAUDE.md, Introduction and Code availability say Pallas14 is open source under MIT.
- **2026-12-12** arXiv: the PDF upload was rejected (arXiv compiles TeX itself). `scripts/paper/make-arxiv.mjs` now makes `docs/paper/build/arxiv.zip` (ignored): main.tex with paths inside the bundle and `\pdfoutput=1`, the sections, the built `main.bbl`, the 18 figures, whole-line comments stripped. Tested by compiling the unzipped bundle in an empty folder (27 pages, no errors). Submitted as submit/8520082 (primary cs.SE, cross-list cs.AI, CC BY 4.0); on hold for moderation. Four empty drafts and an unfinished journal-reference update deleted at Amir's request. Release: tag `v0.1.3` pushed; the release with the public installer is for Amir to create on GitHub.
