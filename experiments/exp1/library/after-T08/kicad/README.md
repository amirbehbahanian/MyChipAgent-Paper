# Experience with kicad

What the agent learned driving kicad on this machine, kept here so the next run, in any
project, starts from it. The agent reads `PITFALLS.md` and the end of `RUNS.md` before its
first kicad call.

- `RUNS.md` is the ledger: one row per recorded run, with what was asked, how it ended
  (`success`, `success (re-scoped)`, `failure`, `partial`) and where the write-up is.
- `PITFALLS.md` holds the rules, numbered R1, R2, ... in the order they were learned. Each
  rule has its evidence and one bolded line that is the rule. Rules are merged, not appended:
  a lesson that sharpens a rule edits that rule in place and keeps both pieces of evidence.
- `runs/` holds one write-up per recorded run, named `NNN-<slug>-<outcome>.md`: the prompt
  as typed, what it became, the numbered lessons, and the detailed record.

To add to it, tell the agent to record the run as a success or a failure. The agent writes the
write-up, the ledger row and the rules itself. The Keep buttons in the kicad tab add single
rules. Every file here is plain Markdown and can be edited by hand.
