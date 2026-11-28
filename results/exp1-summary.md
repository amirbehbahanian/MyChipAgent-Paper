# Experiment 1: summary

Made 2026-11-28T04:21:50.823Z from experiments/exp1/ledger.jsonl (15 rows, 15 runs after retries). Written by scripts/exp1/summarise.mjs.

## Outcomes per condition

| Condition | Runs | full | partial | failure | asked | budget | machine | Full success rate |
|---|---|---|---|---|---|---|---|---|
| train | 15 | 8 | 7 | 0 | 0 | 0 | 0 | 53 % |
| base | 0 | 0 | 0 | 0 | 0 | 0 | 0 |  |
| experience | 0 | 0 | 0 | 0 | 0 | 0 | 0 |  |

## Cost and effort per condition

| Condition | Runs | Mean min | Median min | Mean tool calls | Mean tool errors | Mean tokens in | Mean tokens out | Mean cache read | Mean cache write | Mean USD | Total USD |
|---|---|---|---|---|---|---|---|---|---|---|---|
| train | 15 | 36.1 | 33.0 | 370 | 2.9 | 154 | 167516 | 15208770 | 319529 | 8.95 | 134.25 |
| base | 0 |  |  |  |  |  |  |  |  |  | 0.00 |
| experience | 0 |  |  |  |  |  |  |  |  |  | 0.00 |

## Paired outcomes per test case

| Case | Base | Experience | Base full | Experience full | Difference | Experience reads | Base min | Experience min | Base USD | Experience USD |
|---|---|---|---|---|---|---|---|---|---|---|

## Training runs

| Run | Case | Outcome | Recorded itself (experience writes) | Min | USD |
|---|---|---|---|---|---|
| T01 | usb-native-small-board | full | 3 | 36.2 | 11.63 |
| T02 | macro-pad | partial | 4 | 47.5 | 15.40 |
| T03 | matter-board-for-arduino-tooling | partial | 6 | 36.6 | 9.86 |
| T04 | thumbnail-rp2040-board | partial | 4 | 33.0 | 10.01 |
| T05 | mkr-board-for-audio | full | 7 | 44.7 | 13.18 |
| T06 | simple-switcher-5-volt-module | full | 4 | 11.3 | 3.57 |
| T07 | high-current-synchronous-boost | partial | 6 | 15.8 | 5.13 |
| T08 | temperature-alarm-buzzer | full | 5 | 13.1 | 3.96 |
| T09 | thermal-camera | partial | 11 | 35.7 | 10.50 |
| T10 | wearable-transcription-device | partial | 12 | 26.3 | 8.49 |
| T11 | uno-shield | full | 4 | 12.0 | 3.89 |
| T12 | brushless-esc | full | 7 | 85.5 | 20.97 |
| T13 | soft-robot-air-pump-driver | full | 8 | 29.6 | 9.69 |
| T14 | ct-scanner-data-acquisition | partial | 0 | 90.0 |  |
| T15 | pocketqube-satellite | full | 5 | 24.3 | 7.97 |
