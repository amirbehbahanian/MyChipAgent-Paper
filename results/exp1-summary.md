# Experiment 1: summary

Made 2026-11-27T19:30:13.529Z from experiments/exp1/ledger.jsonl (1 rows, 1 runs after retries). Written by scripts/exp1/summarise.mjs.

## Outcomes per condition

| Condition | Runs | full | partial | failure | asked | budget | machine | Full success rate |
|---|---|---|---|---|---|---|---|---|
| train | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 100 % |
| base | 0 | 0 | 0 | 0 | 0 | 0 | 0 |  |
| experience | 0 | 0 | 0 | 0 | 0 | 0 | 0 |  |

## Cost and effort per condition

| Condition | Runs | Mean min | Median min | Mean tool calls | Mean tool errors | Mean tokens in | Mean tokens out | Mean cache read | Mean cache write | Mean USD | Total USD |
|---|---|---|---|---|---|---|---|---|---|---|---|
| train | 1 | 36.2 | 36.2 | 420 | 0.0 | 236 | 202356 | 22442784 | 386878 | 11.63 | 11.63 |
| base | 0 |  |  |  |  |  |  |  |  |  | 0.00 |
| experience | 0 |  |  |  |  |  |  |  |  |  | 0.00 |

## Paired outcomes per test case

| Case | Base | Experience | Base full | Experience full | Difference | Experience reads | Base min | Experience min | Base USD | Experience USD |
|---|---|---|---|---|---|---|---|---|---|---|

## Training runs

| Run | Case | Outcome | Recorded itself (experience writes) | Min | USD |
|---|---|---|---|---|---|
| T01 | usb-native-small-board | full | 3 | 36.2 | 11.63 |
