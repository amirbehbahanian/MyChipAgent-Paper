# Experiment 1: which failures experience reduced (exploratory)

Made 2026-12-10T19:49:17.161Z by scripts/exp1/failure-fdr.mjs from experiments/exp1/ledger.jsonl. Not in the pre-registered plan.

- For each mandatory check that failed in any test run: runs failing it with and without experience (of 30 each), the boards whose failing share differed, how many of those failed less with experience, the exact two-sided Wilcoxon p, and the Benjamini-Hochberg adjusted q over all checks listed.

| Check | With experience | Without | Boards that differ | Fewer failures with experience | p | q (BH) |
|---|---|---|---|---|---|---|
| unconnected pads | 14 | 14 | 8 | 4 | 1.0000 | 1.0000 |
| design rule violations | 3 | 18 | 10 | 10 | 0.0020 | 0.0098 |
| no drill file | 0 | 6 | 5 | 5 | 0.0625 | 0.0781 |
| no Gerber files | 0 | 7 | 6 | 6 | 0.0313 | 0.0781 |
| no schematic PDF | 0 | 6 | 5 | 5 | 0.0625 | 0.0781 |
