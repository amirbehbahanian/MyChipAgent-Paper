# MyChipAgent-Paper

The companion repo for a scholarly paper: the experiments, the Windows build of the Pallas14
IDE they ran on, and a copy of the IDE's source code in `source/`. The IDE is still developed
in the private repo (`MyChipAgent`, one folder up on Amir's machine); `source/` is a snapshot.

## Decisions, and why

- **Two repos, source copied in (2026-12-10).** The IDE is developed in the private repo. Amir
  chose to put its source code here too, so readers can see and build what ran. `source/` holds
  only code: the private repo's tracked files under `IDE/` (no README, probes or `.env`), and the
  two MIT-licensed MCP servers the build needs under `mcps/` (no docs, tests or examples). It is
  the private repo's commit `1b00929` (0.1.3). Refresh it only when Amir asks, by copying
  tracked files again, never notes, docs, trials or the experience case studies. Amir chose
  the MIT licence and "open source" (2026-12-10); the root `LICENSE` covers it. The two
  third-party servers keep their own MIT licences.
- **This repo holds** what a reader needs to check the paper: the run files, the reports, the
  produced files, the figure scripts, the installer's hash and the source snapshot.
- **The installer is a GitHub Release asset, not a git file.** It is about 700 MB; git's limit
  is 100 MB per file. `installer/` is ignored and holds local copies only.
- **Two builds from one source commit.** The research build offers both vendor sign-ins and
  is what Amir runs the experiments through, on his own sign-ins. The public build keeps the
  Codex (ChatGPT) sign-in and drops the Claude one, because Anthropic has not approved
  third-party sign-in; Claude works by API key there. Nothing else differs. The README says so,
  so readers know the numbers came from a build that differs only in sign-in buttons.
- **Experiments run headless on the installed app**, with `Pallas14.exe --run <run.json>`.
  The run goes through the window's own backend, so the prompt, the live tools and the saved
  conversation are the same as a person typing in the window. Each experiment has its own
  workspace folder beside its run file.
- **Every number in the paper traces to a report file** in this repo. Agent runs vary. Amir
  chose one pass per condition for experiment 1 (2026-11-07) for cost and time; the ledger
  rows carry tokens and dollars so the paper can report the spend, and repeats can be added
  later as new runs.
- **Experiment 1 regenerates the experience library inside the IDE.** The cases come from the
  private repo's whole prompt bank (161 prompts, 142 eligible), chosen and split by clustering.
  The August case studies' rules are never imported and their results are not used. Three
  conditions: train (the folder grows), base (empty folder), experience (the frozen library). No IDE change: the runner swaps
  `%APPDATA%\pallas14-ide\experience\kicad` before each run and hashes it before and after.
- **The work is done in sessions over weeks.** `docs/progress.md` is the resume point and is
  updated at the end of every session. The schedule and the ledger are the machine state.

## Where things live

| Path | What |
|---|---|
| `docs/plan-experiment-1.md`, `docs/plan-experiment-2.md` | The pre-registered plans, for the paper |
| `docs/progress.md` | Where we are, how to pick up, the changelog. Read first |
| `docs/doe-review.md` | The review of Amir's proposed design and the decisions it led to |
| `experiments/exp1/cases.json`, `split.json`, `split.md` | The case pool with features and checks; the clustered split |
| `experiments/exp1/prompts.md`, `schedule.json` | The prompt pieces; the 45 runs in order with their state |
| `experiments/exp1/runs/<id>/` | `run.json`, `<id>.report.json`, `check.json`, `run.log`, `spec.json`, `trace.jsonl` (the full LLM trace, home path scrubbed), `workspace/` |
| `experiments/exp1/ledger.jsonl`, `ledger.md` | One row per run: outcome, checks, tokens, dollars, hashes. Written by the runner |
| `experiments/exp1/library/` | The experience library after each training run and frozen after the last, with `SHA256SUMS` |
| `experiments/00-smoke*/` | The two proof runs from the build day |
| `scripts/run-next.mjs`, `scripts/status.mjs` | The runner and the status screen |
| `scripts/exp1/` | `cluster.mjs`, `make-runs.mjs`, `check-board.mjs`, `summarise.mjs` |
| `scripts/scrub.mjs`, `scripts/checksum.ps1` | The scrub check, the installer hashes |
| `results/` | Summaries and figures made from the ledgers |
| `installer/` | Local copies of the installers (ignored) |
| `source/` | The IDE's source code (0.1.3, private repo commit `1b00929`) and the two third-party MCP servers it bundles |
| `docs/paper/latex/`, `docs/paper/build/` | The paper's LaTeX sources; the built PDF |

## Every session, in this order

The experiments are for a scholarly paper and run over weeks. The record must let anyone see
what was done and continue from it.

**On arrival**
1. Read `docs/progress.md` ("Where we are", then the changelog). It is the resume point.
2. Run `node scripts/status.mjs` for the counts, the next run id and the experience folder's
   hash. The schedule and the ledger are the machine truth; `progress.md` is the human truth.
3. Read `docs/plan-experiment-1.md` or `plan-experiment-2.md` before touching anything they fix.

**Running**
- A run costs money on Amir's Claude sign-in and 5 to 90 minutes. Start one only when Amir
  asks in that session. The IDE window must be closed; the runner refuses otherwise.
- One run at a time: `node scripts/run-next.mjs --exp exp1`. Unattended: `--all`, stopped by a
  `STOP` file in the experiment folder.
- A run that wrote no report is outcome `machine`: find the cause in its `run.log`, fix the
  machine, then `--retry <id>`. Never rerun under the same id.
- Never edit a run folder, a ledger row or the schedule. Never change `split.json`, the prompts
  or the run files after the first run without a dated line in the plan's "Changes after the
  first run".

**Before leaving**
1. `node scripts/exp1/summarise.mjs` if runs happened.
2. Update `docs/progress.md`: "Where we are" (phase, next run, runs done, spend, date) and one
   changelog line saying what happened and why, including anything odd about a run.
3. `node scripts/scrub.mjs`. Commit only if Amir asks in that message.

## Rules

- **Never commit** keys, sign-in files, the IDE's conversation files, or anything from
  `%APPDATA%\pallas14-ide\`. Run `node scripts/scrub.mjs` before every commit; it fails if the
  user name or email appears in the experiment folders.
- **Commit only when Amir asks in that message.** No Co-Authored-By line.
- **Plain English, short sentences, executive bullets** in every file a person reads. No em
  dashes. Expand an acronym the first time or drop it.
- **Do not edit a report file by hand.** Rerun the experiment instead.
- **Never edit or delete a run folder, a ledger row or the schedule by hand.** A wrong run stays
  with a note; a retry is a new id (`node scripts/run-next.mjs --exp exp1 --retry <id>`).
- **Nothing in `split.json`, `prompts.md` or the run files changes after the first run** without
  a dated line in the plan's "Changes after the first run".
- **Close the IDE window before a run.** The runner refuses to start while Pallas14.exe runs.
