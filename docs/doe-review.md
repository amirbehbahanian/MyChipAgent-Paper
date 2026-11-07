# Review of the proposed design of experiment, 2026-11-07

Amir's proposed design is `mcp_experience_experiment_design.md` (version 1.0, 2026-11-07). This
review checked it against what exists: the KiCAD case-study library in the private repo and the
way the installed IDE actually uses experience. The findings below led to the decisions in the
next section; the final design is `plan-experiment-1.md`.

## Final decisions, 2026-11-07

| Question | Decision | Why |
|---|---|---|
| Where the library comes from | 15 training runs inside the IDE. The August rules are not used; only the August cases are | The library then matches the IDE's own tools and recording recipe, and the mechanism under test is the IDE's, end to end |
| The 30 cases | Chosen from the whole prompt bank (161 prompts, 142 after excluding boards the toolchain cannot build) by clustering on prompt embeddings plus engineering and hardness features read from the prompt, split 15 and 15 with the same mix. Amir's correction of 2026-11-07: with the August rules out, nothing ties the pool to the 44 boards August built | Pre-registered, deterministic, balanced by construction, mirrors the pool's difficulty |
| Conditions | Train (saving on), base (empty folder), experience (frozen library, prompt says to use it) | Amir's design |
| Repeats | One pass: 45 runs | Cost and machine time; repeats can be added as new runs later |
| Model | Claude Opus 5.5 only | Amir's design |
| Embeddings | Local, `all-MiniLM-L6-v2` in Node | No key, free, the same vectors every time |
| Isolating the folders | No IDE change. The runner swaps `%APPDATA%\pallas14-ide\experience\kicad` and hashes it before and after every run | Keeps the 0.1.0 installer and its hashes; the hashes are the provenance |
| Placebo condition | Not in this pass | Scope |

## The review as written before the decisions

## What exists

| Fact | Value |
|---|---|
| Case-study ledger rows (prompts 1 to 57 and 89 to 91) | 60 |
| Boards built | 44 (37 success, 6 success re-scoped, 1 failure closed) |
| Prompts deferred without a run (operating-system boards, radio at 6 GHz) | 16 |
| Carry-forward rules in `PITFALLS.md` | 188, in a 167 KB file |
| Write-ups | 90 files |
| Categories with no board at all | 03 power and battery, 10 audio and music |
| Prompts in the bank never run | 101 of 161 |
| How the case studies were made | Claude Code with a shell, 8 helper Python scripts and the KiCAD MCP, August 2026 |
| Cost of one simple case study (motor-board) | $45.89, 244 model calls |
| How the IDE uses experience | Every rule appended to the system prompt, cut at 24,000 characters; the last 10 ledger rows; the agent may read write-ups with `experience_read` |
| What the IDE does not have | A retrieval step, retrieval scores, an off switch, a per-run library folder |
| A finished exported board through the IDE (phase 1 blinker) | 5.1 min, $1.33 on Claude; 3.6 min on Codex |
| A five-tool pipeline board through the IDE | 15 to 22 min, $2.05 to $2.51 on Claude |
| Headless run | One turn. The agent cannot ask a question and get an answer |

## Findings on the proposed design

1. **The treatment is described as retrieval. The IDE has no retrieval.** The IDE puts the whole
   rule list in the prompt and lets the agent read write-ups itself. Fix: define condition B as
   the IDE's own mechanism, and log the agent's `experience_read` calls as the experiences it
   used. Drop retrieval scores from the log list.
2. **The library does not fit the prompt.** The rules file is 167 KB and the IDE cuts at 24 KB,
   so the agent would see the first seventh of the rules. Fix: either raise the cap in the IDE
   (a one-line change, then a new build) or condense the library to an IDE edition, or both.
   Recommended: condense each rule to its bolded sentence plus one line of evidence, and raise
   the cap so the condensed file fits whole. Freeze the file and record its hash.
3. **There is no control condition yet.** Nothing turns experience off. Fix: a run-file field
   `experience` that takes `false` (no section in the prompt, no experience tools) or a folder
   path (the frozen library, copied fresh for each run so a run can never write into the
   shared one). This is a small change in `run.ts` and `backend.ts`.
4. **The library was built by a different harness.** The case studies had a shell and helper
   scripts; the IDE's agent has only the 189 KiCAD tools plus the plan and experience tools.
   Rules that name a script or a shell command do not transfer. Fix: when condensing, rewrite
   those rules in the IDE's tool vocabulary or drop them, and count how many were dropped. State
   this in the paper as a limitation. The alternative, regenerating the library with 15
   training runs in the IDE, costs days of machine time and loses the 44 real case studies.
5. **Thirty new tasks are not needed.** The library is the training set, and 101 prompts in the
   bank were never run. Fix: the held-out tasks are a stratified sample of the unrun prompts.
   Near transfer: categories with several library boards. Far transfer: 03 power and 10 audio,
   which have none. This gives H2 a clean two-level factor without a similarity model.
6. **The similarity work (section 3) is a second paper.** Three representations, weights and
   expert judgments cannot be done well beside the main experiment. Fix: keep one pre-registered
   feature table per task (role, supply, interfaces, parts families, layers, size, checks), use
   the category split above as the primary near/far factor, and call the rest exploratory.
7. **The budget is too large for one machine.** Runs must go one at a time (one KiCAD server,
   one machine). A real board is estimated at 20 to 60 minutes and $5 to $20 on Claude, so 150
   runs is 50 to 150 hours and $750 to $3,000. Fix: a pilot of 12 tasks, 2 conditions, 3
   repeats (72 runs, roughly 24 to 72 hours), then decide on the fifth repeat and the placebo.
8. **The prompts are written to be under-specified, and a headless run cannot answer.** The
   August harness told agents to decide for themselves. Fix: one fixed preamble in every run,
   both conditions: make reasonable assumptions, write them down, never stop to ask. A run that
   ends on a question is recorded as a failure with reason `asked`.
9. **Acceptance tests must run outside the agent.** The agent's own DRC call is not the gate.
   Fix: a checker script in this repo runs `kicad-cli sch erc`, `kicad-cli pcb drc`, checks the
   export set, and runs the task's own checks from its `spec.json`. Same script, all conditions.
10. **Cost is a result, not a footnote.** Condition B adds prompt tokens on every turn. Fix:
    report time, tokens and dollars per condition beside the success rate. The report already
    carries them.
11. **Provider is missing.** The IDE drives two. Fix: Claude is the primary (it reports
    dollars); one repeat of every test task in both conditions on Codex as a robustness check.
12. **Reset between runs.** Each run gets a fresh workspace folder and a fresh copy of the
    library; the conversation is new; the KiCAD server restarts with the app. The vendor's own
    session store is keyed by the workspace path, so a new folder per run keeps it clean.

What the design gets right and stays: the paired same-task comparison, the frozen library,
full success as the primary outcome with partial success recorded, task-level inference not
run-level, counterbalanced A/B order, and the pre-registration of tasks and checks before any
run.

## Experiment two, proposed shape

Goal: show each MCP server works, and show the useful subsets.

- **Part A, one tool at a time against a known answer.** Each server has reference checks
  with stated margins: Elmer solids within 2 %, fluids per case, openEMS families within 2 to
  5 %, ngspice against the textbook filter, FreeCAD's fit-check on a known pair, KiCAD a
  gated board. One run file per tool, the agent asked for the check, the report holds the
  numbers. Three repeats on Claude, one on Codex.
- **Part B, subsets along the hand-off graph.** The graph is KiCAD to ngspice (schematic),
  KiCAD to FreeCAD (STEP), KiCAD to openEMS (board), KiCAD plus FreeCAD to Elmer, FreeCAD to
  openEMS (a body through Gmsh), Elmer thermal to Elmer structural. Pairs: KiCAD+ngspice,
  KiCAD+FreeCAD, KiCAD+openEMS, KiCAD+Elmer, FreeCAD+Elmer, FreeCAD+openEMS. Triples:
  KiCAD+FreeCAD+Elmer, KiCAD+FreeCAD+openEMS, FreeCAD+openEMS+Elmer. There is no file from
  openEMS to Elmer; the absorbed power goes across as watts per body in the tool call, and the
  write-up says so.
- **Part C, the whole run.** One prompt, all five tools, the phase 6 board or a new one, on
  both providers, plus one run with a tool withheld to show the skip rule.
- **Measures.** The tool's own check passed (balance closed, within margin, fit-check pass, DRC
  clean), the hand-off file was written by one tool and read by the next (from the tool calls),
  no number given for a tool that did not run, time, cost, tool calls, tool errors.
- **Rule from Amir (2026-11-06):** advanced tools ask for constants first. Headless prompts
  must supply the constants up front, so the asks are stated in the run file.
- Rough size: 15 tasks, 3 repeats, 45 runs, 10 to 20 hours, under $150.

## Decisions for Amir

1. Library: reuse the 44 case studies condensed into the IDE's shape (recommended), or
   regenerate with training runs in the IDE.
2. Rules cap: raise it in the IDE (recommended, with the size measured and reported), or
   condense to fit 24 KB.
3. Pilot size: 12 tasks (8 near, 4 far), 3 repeats, 2 conditions (recommended), or the full
   15 by 5.
4. Placebo condition C: after the pilot, on a subset (recommended), or in the pilot, or not.
5. Provider: Claude primary with a one-repeat Codex replication (recommended), or both equal.
6. The IDE changes (the `experience` run-file field, the cap) mean a 0.1.1 build before any
   run. Agreed?
