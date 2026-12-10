# Experiment 1: does the experience repo help?

This is the pre-registration of experiment 1 for a scholarly paper on the Pallas14 IDE. It was
written on 2026-11-07, before any run, and it fixes the cases, the split, the conditions, the
prompts, the acceptance tests, the budgets and the analysis. Every run leaves its files in this
repo so the paper can report exactly what was done. Anything changed after the first run is
listed under "Changes after the first run" at the end, with its date and reason.

## The question

The IDE keeps an experience repo per tool: a ledger of runs, a rules file, and one write-up per
run. The agent reads it before its first call to the tool and writes to it when asked. The
question is whether that memory helps the agent build a board it has not seen.

**Hypothesis.** An agent with the experience repo filled by 15 earlier boards succeeds on a new
board more often than the same agent with an empty experience repo.

## What is fixed

| Item | Value |
|---|---|
| The app | Pallas14 research build, installed at `%LOCALAPPDATA%\Programs\Pallas14\`. Training ran on 0.1.0 (the private repo's commit `6ff453d`); the test runs on 0.1.2 (see "Changes after the first run", 2026-11-28) |
| How a run goes | `Pallas14.exe --run <run.json>`, headless, through the window's own backend. One turn: the agent cannot ask and be answered |
| Model | `claude-opus-5-5` through Amir's Claude sign-in. One model for the whole experiment |
| KiCAD | 10.0.7, installed by the IDE; `kicad-cli` 10.0.7 runs the acceptance tests |
| Budgets | 5,400 s of wall clock per run, then the runner stops it. The Claude backend allows 200 turns per message; a run that hits it ends with reason `max_turns`. No token or dollar cap; both are recorded. One attempt per run |
| Machine | One Windows laptop. Runs go one at a time. The IDE window stays closed while a run is on |
| The empty experience folder | The IDE writes a three-file skeleton (README, RUNS, PITFALLS with 0 rules) when the folder is missing. Its hash is `0007f5cff15c...` (the runner prints the full hash before every run) |

## The cases

- **The pool is the whole prompt bank** of the private repo: 161 board prompts written the way
  a person asks for a board, each with a difficulty tag (easy, medium, hard) and filed under one
  of 14 categories. Nothing from any earlier run is used: not the August 2026 case studies'
  rules, not their results. Where August built a prompt, `cases.json` records that as
  reference only.
- **Nineteen prompts are excluded** by one rule, read off the prompt text: a board that needs a
  soldered memory bus (DDR, LPDDR, SDRAM), length matching, or controlled impedance on a stated
  dielectric. The August runs showed the toolchain cannot express those (no length tuner, no
  stackup dielectric), so such a board fails every acceptance test in every condition and
  would only add ties. Each exclusion and its reason is in `cases.json` and `split.md`.
  **142 prompts remain**: 51 easy, 66 medium, 25 hard.
- `experiments/exp1/cases.json` holds, per prompt: the exact text (without its Reference line),
  the category, the tag, the engineering features, the task-specific acceptance checks, and
  the August reference.

### Features, all from the prompt text

Engineering features use a fixed vocabulary, with `unknown` where the prompt is silent: role,
microcontroller family, compute class, power source, supply voltage, current class, high
voltage present, isolation required, radio section, analog front end, interfaces named, form
factor fixed or free, size hint, parts on both sides, flex, layer count.

Hardness features, six, each scaled to 0 to 1 over the pool: the difficulty tag, the number of
interfaces named, the number of special demands (high voltage, isolation, radio, precision
analog, both sides, flex, fixed outline), the current class, the compute class, and the
prompt's length in words. Their mean is a case's hardness score.

### The split, by clustering

`scripts/exp1/cluster.mjs` did this, deterministically, with seed 20261107:

1. Three similarities between every two eligible prompts, each in 0 to 1. Semantic: cosine of
   local sentence embeddings of the prompts (`all-MiniLM-L6-v2`), min-max scaled over the pool.
   Engineering: weighted agreement over the features, `unknown` counting half, interfaces by
   Jaccard. Hardness: one minus the mean distance over the six scaled hardness features.
2. Hybrid similarity: 0.3 semantic + 0.4 engineering + 0.3 hardness. The weights were fixed
   before the script ran and were not tuned on any outcome.
3. Average-linkage clustering cut at 20 clusters. A singleton joins its nearest cluster; four
   did, leaving 16 clusters of 2 to 42 prompts.
4. Allotment of the 15 pairs: first to difficulty tags in the pool's proportion by largest
   remainder (5 easy, 7 medium, 3 hard), then inside each tag to clusters by how many members
   of that tag they hold. The 30 therefore mirror the pool's difficulty, and every pair shares
   its tag.
5. Pairs inside a cluster and tag: taken greedily by similarity, each member used once. A pair
   with hybrid similarity 0.9 or more is the same board described twice and is skipped; the
   next pair is taken. Two were skipped and are named in `split.md`.
6. A seeded coin sends one member of each pair to train and the other to test.

The result is `experiments/exp1/split.json` and the table in `experiments/exp1/split.md`: 15
pairs from 8 of the 16 clusters, 15 train and 15 test, each side 5 easy, 7 medium and 3 hard,
mean hardness scores 0.347 and 0.372 against a pool mean near 0.35. Pair similarities run from
0.74 to 0.89. The script's `--check` flag reproduces the split from the saved embeddings.

## The three conditions

| Condition | Runs | Experience folder before the run | What the agent is told |
|---|---|---|---|
| **Train** | T01 to T15, the 15 train cases in pair order | Left as it is, so the library grows run by run | Build the board, then record the run in the experience repo: the write-up, the ledger row, the rules |
| **Base** | B01 to B15, the 15 test cases | Deleted; the IDE rewrites the empty skeleton at start | Build the board |
| **Experience** | E01 to E15, the same 15 test cases | Deleted and replaced by the frozen library copied out after T15 | Read the rules and the write-ups that look like this request, follow them, build the board |

- The IDE's own mechanism is the treatment: it pastes every rule into the system prompt (cut at
  24,000 characters) with the last 10 ledger rows, and the agent reads write-ups with
  `experience_read`. There is no retrieval step and no retrieval score. The report records
  which experience files the agent read.
- Base runs keep the feature and the tools; only the content is empty. The two test conditions
  therefore differ in the library's content and in the one sentence that tells the agent to use
  it. That sentence is part of the treatment and is reported as such.
- The library is frozen after T15 in `experiments/exp1/library/kicad/` with `SHA256SUMS`. A copy
  after every training run sits in `library/after-Txx/` to show its growth. Base and experience
  runs never write into the shared folder: the runner resets it before each run and hashes it
  before and after, so any write by the agent is visible and discarded.
- Base and experience runs interleave. For each test pair, in a seeded order, the two runs of
  its test case go back to back, alternating which comes first. Drift in the vendor's model or
  the machine falls on both conditions.

The prompts are in `experiments/exp1/prompts.md`. Every run's assembled prompt is in its
`run.json`, and its SHA256 is in `schedule.json`. The preamble tells the agent nobody can
answer, to assume and carry on, to name the project after the case, and to go through
schematic, ERC, layout, routing, DRC and the exports.

## Acceptance tests and outcomes

`scripts/exp1/check-board.mjs` runs after each run, outside the agent, the same for every
condition. It uses `kicad-cli` on the files the run left.

Generic mandatory checks: the project, schematic and board files exist; at least 3 footprints,
2 nets and 1 track; ERC reports no errors; DRC reports no violations and no unconnected items;
gerbers, a drill file and a schematic PDF were exported. Generic graded checks: a bill of
materials and a position file were exported; schematic parity.

Task-specific checks come from the prompt and sit in `cases.json` for every chosen case: a
layer count the prompt states, an outline the prompt fixes (an Uno or Mega shield, an MKR
board, a 21 by 17 mm thumbnail), a count of connectors, switches, diodes or transistors the
prompt names, a reset or boot button, mounting holes, two boards for a backplane and a card.
Each is mandatory when the prompt makes it a requirement, graded when it is a hint. They were
written before any run and are frozen with the split.

| Outcome | Meaning |
|---|---|
| `full` | Every mandatory check passes. The primary outcome |
| `partial` | A board file exists and at least one mandatory check fails. The failed checks are listed |
| `asked` | No board, and the reply ends with a question |
| `budget` | No board, and the run hit the turn budget or the clock |
| `failure` | No board, another reason |
| `machine` | The app wrote no report (a crash, a sign-in lapse). The run is retried as a new id and both rows stay |

## What is recorded per run

Every run has a folder `experiments/exp1/runs/<id>/` with `run.json` (the prompt and settings),
`<id>.report.json` (what the IDE wrote back), `check.json` (the acceptance test), `run.log`
(the app's progress lines), `spec.json` (the case's checks), `trace.jsonl` (the full LLM trace)
and `workspace/` (the KiCAD files the agent made).

The trace is the IDE's own conversation file for the run, copied out by the runner: the prompt,
every piece of agent text, every tool call with its full input, every tool result, the cost and
the end reason, one JSON line each. The only edit, to the trace and to every other text file in
the run folder (the report, the log, the check file, the tools' outputs), is that the machine's
home path is replaced by `%USERPROFILE%` in every spelling it takes. The trace's line count and
SHA256 and the number of files the scrub changed are in the ledger row, and the scrub check runs
over the whole experiment folder before every commit.

The ledger, `experiments/exp1/ledger.jsonl` and its table `ledger.md`, has one row per run with:

run id, case, condition, order, start and end time, exit code, exe SHA256, build and version,
model, provider, prompt SHA256, the experience folder's hash and file count before and after,
timed out, end reason, outcome, the mandatory checks that failed, checks passed and total, tool
calls, tool errors, experience reads and the files read, experience writes, run time, setup
time, **tokens in, out, cache read, cache write and reasoning, and the dollars the vendor
reported**, the conversation id, the trace's line count and SHA256, the kicad-cli version, and a
note.

## Analysis

1. **Primary.** For each test case, full success in the experience run minus full success in
   the base run (1 or 0 each). Report the mean paired difference in percentage points, the
   count of wins, ties and losses, and a two-sided exact sign test on wins against losses, ties
   dropped, at the 5 % level. With 15 cases and one run each, the result is a pilot estimate,
   and the paper says so.
2. **Secondary.** Outcomes of every kind per condition. The requirement pass rate (checks passed
   over total). Time, tool calls, tool errors, tokens and dollars per condition, as means and
   totals. Whether the experience runs read any write-up, and which.
3. **Training.** How many of the 15 training runs recorded themselves (experience writes in the
   report), how the rule count and ledger grew run by run (`library/after-Txx/`), and the size
   of the frozen rules file against the 24,000-character cut.
4. **Exploratory.** The paired difference against the pair's hybrid similarity and against the
   difficulty tag. With 15 pairs this is a picture, not a test.

`scripts/exp1/summarise.mjs` writes `results/exp1-summary.md` and `results/exp1-runs.csv`
from the ledger. The figure script reads the same files. The design figures (the pool, the
clusters, the split) are in `results/figures/` from `scripts/exp1/figures.py`.

## Limits, stated up front

- One model, one pass per condition, 15 test cases. Agent runs vary, so single runs are noisy.
  Amir chose this scope on 2026-11-07 for cost and time; repeats can be added later as new runs
  without changing anything else.
- Near transfer only: every test case is the cluster mate of a training case, with a hybrid
  similarity between 0.74 and 0.89. Whether the benefit falls with distance is not tested here.
- The experience condition's prompt carries one extra sentence. The treatment is the library
  plus that sentence.
- Training depends on the agent recording its own run when asked. A run that does not record
  is kept and counted; the library is whatever the 15 runs left.
- The IDE cuts the pasted rules at a fixed length: 24,000 characters in 0.1.0, which the
  training runs used, and 100,000 in 0.1.2, which the test runs use. The frozen library is
  28,646 characters, so under 0.1.0 the last 9 of its 53 rules were not in the prompt; under
  0.1.2 all are. Training and test therefore ran on two builds; see "Changes after the first run".
- T14 hit the 5,400-second clock. The IDE wrote no cost for it, so its tokens and dollars are
  missing from the record, and it left no write-up in the library.
- The 200-turn budget per message is the IDE's, not the experiment's. If it binds, it binds
  equally in all conditions and is reported.
- The engineering and hardness features were read from the prompts by one reader (Claude,
  reviewed by Amir) with a fixed vocabulary. Another reader might code a few prompts
  differently; the vocabulary and every value are in `cases.json`.
- The runner swaps the experience folder under the installed app. The hashes before and after
  every run are the proof of what the agent saw.

## Records kept for the paper

`cases.json`, `embeddings.json`, `split.json`, `split.md`, `prompts.md`, `schedule.json`, the
45 run folders, `ledger.jsonl` and `ledger.md`, `library/` with its sums, `results/`, this file
and `docs/progress.md`. The installer's hash and source commit are in the README.

## Changes after the first run

Any change is recorded here with the date, what changed, and why. None touches the cases, the
split, the prompts or the run files.

- **2026-11-27, after T01. The checker's net count.** `check-board.mjs` counted nets as KiCAD 9
  writes them, a numbered net table. KiCAD 10 (file version 20260206) has no table and names the
  net on each pad and segment. The checker read 0 nets on a routed 38-net board and graded T01
  `partial` on the one check `board_has_nets`. The count now takes distinct net names in either
  form. T01 was rechecked with `--check T01`; the ledger row carries the recheck time and reads
  `full`, 15 of 15. This is a correction of the harness, decided before T02 as the pilot step
  allows; the prompts and the agent's files are untouched.
- **2026-11-27, after T01. The scrub of personal paths.** The machine's home path appeared in
  the report, the log, the check file, a DRC output and the KiCAD library tables, and in a dashed
  spelling inside the trace. The runner now replaces the home path, in every spelling, in every
  text file of the run folder after each run, and records how many files it changed; the
  pre-commit scrub check reads every text file instead of an extension list. T01 was treated
  with `--rescrub T01`; its ledger row carries the time. Only the path string changes.
- **2026-11-28, after training, before any test run. The app is 0.1.1.** The frozen library's
  rules (53 rules, 28,646 characters) exceeded the 24,000-character cut of 0.1.0, so the system
  prompt would have carried R1 to R43 and part of R44 only. Amir chose to change the IDE rather
  than trim the library: 0.1.1 raises the cut to 32,000 characters and adds an app icon; nothing
  else differs (source commit, installer hashes and exe hash in the README; the change is in the
  private repo's `docs/phases/phase-7.md`, "0.1.1"). All 30 test runs, base and experience
  alike, run on 0.1.1, so the comparison between them is on one build. The training runs ran on
  0.1.0; while the library was under 24,000 characters (through T12) the two builds behave the
  same, and in T13 to T15 the training agents saw a cut rules list. Each ledger row records the
  version and exe hash it ran on.
- **2026-11-28, later, still before any test run. The app is 0.1.2.** 0.1.1's 32,000 was the
  agent's pick; Amir had proposed 100,000 and corrected it. 0.1.2 differs from 0.1.1 only in the
  cut, 100,000 characters. For this library the two give the same prompt, since 28,646
  characters fits both. No run used 0.1.1. The test runs use 0.1.2; everything said above about
  0.1.1 holds for 0.1.2.
- **2026-12-09, a second pass of the 30 test runs.** After the first pass (8 of 15 full with
  experience, 3 of 15 without; 5 discordant pairs, all favouring experience; one-sided sign test
  p = 0.031, two-sided 0.0625), Amir asked for the 30 test runs to be run once more, so that each
  case and condition has two runs. The training is not repeated: the frozen library (a0efe12cf4bf)
  is the treatment and is unchanged. The repeats are E09-2, B09-2 and so on, added by
  `scripts/exp1/add-repeat.mjs` in the first pass's order, with the first pass's run files and
  prompts unchanged (the same hashes). They run on 0.1.2, reinstalled for them, so both passes
  use the same build. The first pass's rows stay as they are. The analysis reports each pass and
  both together: per case, the share of the two runs that were full in each condition, and a
  paired test over the 15 cases (Wilcoxon signed-rank on those shares), beside the first pass's
  sign test.
