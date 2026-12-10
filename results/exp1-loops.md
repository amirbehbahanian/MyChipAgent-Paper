# Experiment 1: circular work in the test runs (exploratory)

Made 2026-12-10T17:18:14.664Z by scripts/exp1/loops.mjs from the 60 test-run traces. Not in the pre-registered plan.

- A repeated call is a tool call with the same tool and the same input as an earlier call in the same run.
- The longest streak is the longest run of identical calls back to back.

| Condition | Runs | Mean tool calls | Mean repeated calls | Repeated share | Mean tool errors | Mean longest streak |
|---|---|---|---|---|---|---|
| With experience | 30 | 399 | 42.7 | 10.7 % | 2.0 | 1.4 |
| Without | 30 | 451 | 52.8 | 11.7 % | 6.1 | 1.2 |

## Paired by case (mean of both passes, experience minus base)

| Measure | Cases that differ | Experience lower | Two-sided p |
|---|---|---|---|
| Repeated calls | 15 | 9 | 0.4799 |
| Repeated share | 15 | 9 | 0.6788 |
| Tool calls | 15 | 12 | 0.0302 |
| Tool errors | 11 | 9 | 0.0791 |
