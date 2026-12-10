# Experiment 1: summary

Made 2026-12-10T15:46:44.572Z from experiments/exp1/ledger.jsonl (75 rows, 75 runs after retries). Written by scripts/exp1/summarise.mjs.

## Outcomes per condition

| Condition | Runs | full | partial | failure | asked | budget | machine | Full success rate |
|---|---|---|---|---|---|---|---|---|
| train | 15 | 8 | 7 | 0 | 0 | 0 | 0 | 53 % |
| base | 30 | 8 | 22 | 0 | 0 | 0 | 0 | 27 % |
| experience | 30 | 16 | 14 | 0 | 0 | 0 | 0 | 53 % |

## Cost and effort per condition

| Condition | Runs | Mean min | Median min | Mean tool calls | Mean tool errors | Mean tokens in | Mean tokens out | Mean cache read | Mean cache write | Mean USD | Total USD |
|---|---|---|---|---|---|---|---|---|---|---|---|
| train | 15 | 36.1 | 33.0 | 370 | 2.9 | 154 | 167516 | 15208770 | 319529 | 8.95 | 134.25 |
| base | 30 | 37.8 | 31.8 | 451 | 6.1 | 193 | 178911 | 18939756 | 382720 | 10.43 | 312.89 |
| experience | 30 | 38.3 | 35.0 | 399 | 2.0 | 178 | 219926 | 22550379 | 448036 | 12.49 | 374.84 |

## Paired outcomes per test case, first pass

Both passes, with the pooled test, are in `exp1-repeat-summary.md` (scripts/exp1/summarise-repeat.mjs).

| Case | Base | Experience | Base full | Experience full | Difference | Experience reads | Base min | Experience min | Base USD | Experience USD |
|---|---|---|---|---|---|---|---|---|---|---|
| 5-volt-step-down-module | full | full | 1 | 1 | 0 | 2 | 6.1 | 9.8 | 2.49 | 3.42 |
| ai-camera | partial | full | 0 | 1 | 1 | 3 | 33.3 | 46.3 | 11.20 | 13.53 |
| cubesat-mainboard | partial | full | 0 | 1 | 1 | 1 | 59.1 | 22.8 | 17.63 | 6.54 |
| gaming-keypad | partial | full | 0 | 1 | 1 | 2 | 30.3 | 31.1 | 8.45 | 7.43 |
| higher-current-boost-to-12-volts | full | full | 1 | 1 | 0 | 2 | 16.7 | 13.8 | 6.15 | 4.37 |
| interface-tool | partial | partial | 0 | 0 | 0 | 2 | 54.2 | 65.9 | 19.23 | 24.81 |
| matter-radio-board | partial | partial | 0 | 0 | 0 | 3 | 12.2 | 10.9 | 3.99 | 3.64 |
| mega-shield | partial | full | 0 | 1 | 1 | 3 | 26.6 | 16.4 | 8.80 | 4.86 |
| portable-dsp-audio-processor | partial | partial | 0 | 0 | 0 | 3 | 54.4 | 83.8 | 18.76 | 24.31 |
| quadcopter-speed-controller | partial | partial | 0 | 0 | 0 | 1 | 90.0 | 86.6 |  | 34.16 |
| robot-brain | full | full | 1 | 1 | 0 | 2 | 24.5 | 40.0 | 7.91 | 12.45 |
| temperature-and-humidity-sensor-node | partial | full | 0 | 1 | 1 | 1 | 10.3 | 10.0 | 3.72 | 3.20 |
| thumbnail-rp2350-board | partial | partial | 0 | 0 | 0 | 4 | 52.1 | 72.4 | 16.36 | 23.43 |
| usb-avr-development-board | partial | partial | 0 | 0 | 0 | 2 | 29.5 | 34.2 | 9.86 | 9.19 |
| wifi-and-ble-iot-board | partial | partial | 0 | 0 | 0 | 4 | 63.2 | 56.0 | 19.27 | 15.86 |

**Mean paired difference in full success (experience minus base): 33.3 percentage points over 15 cases**, standard error 12.6 points, approximate 95 % interval 8.6 to 58.0 points. Wins 5, ties 10, losses 0. With one run per case this is descriptive; see the plan's analysis section.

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
