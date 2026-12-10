# Experiment 1: both passes of the test runs

Made 2026-12-10T15:46:44.647Z from experiments/exp1/ledger.jsonl by scripts/exp1/summarise-repeat.mjs.

- Pass 1 is the 30 test runs of the frozen design. Pass 2 repeats them with the same build (0.1.2), library, prompts and run files; see the plan line of 2026-12-09.
- "Full" means every mandatory check passed. That is the primary outcome.
- A run that hit the 90 minute limit keeps the outcome its board reached; its cost was not reported, so it counts as unpriced.

## Outcomes per condition

| Pass | Condition | Runs | Full | Partial | Other | Full rate | Checks passed | Mean min | USD (priced runs) | Unpriced runs |
|---|---|---|---|---|---|---|---|---|---|---|
| Pass 1 | With experience | 15 | 8 | 7 | 0 | 53 % | 214/223 (96.0 %) | 40.0 | 191.21 | 0 |
| Pass 1 | Without | 15 | 3 | 12 | 0 | 20 % | 196/223 (87.9 %) | 37.5 | 153.83 | 1 |
| Pass 2 | With experience | 15 | 8 | 7 | 0 | 53 % | 215/223 (96.4 %) | 36.6 | 183.64 | 0 |
| Pass 2 | Without | 15 | 5 | 10 | 0 | 33 % | 187/223 (83.9 %) | 38.2 | 159.07 | 1 |
| Both passes | With experience | 30 | 16 | 14 | 0 | 53 % | 429/446 (96.2 %) | 38.3 | 374.84 | 0 |
| Both passes | Without | 30 | 8 | 22 | 0 | 27 % | 383/446 (85.9 %) | 37.8 | 312.89 | 2 |

## Per case

| # | Case | Experience pass 1 | Experience pass 2 | Base pass 1 | Base pass 2 | Experience full share | Base full share | Difference | Experience checks share | Base checks share |
|---|---|---|---|---|---|---|---|---|---|---|
| 01 | usb-avr-development-board | partial 15/16 | partial 15/16 | partial 15/16 | partial 14/16 | 0.00 | 0.00 | 0.00 | 0.938 | 0.906 |
| 02 | gaming-keypad | full 15/15 | full 15/15 | partial 9/15 | full 15/15 | 1.00 | 0.50 | 0.50 | 1.000 | 0.800 |
| 03 | matter-radio-board | partial 15/16 | partial 15/16 | partial 15/16 | full 16/16 | 0.00 | 0.50 | -0.50 | 0.938 | 0.969 |
| 04 | thumbnail-rp2350-board | partial 13/15 | partial 13/15 | partial 13/15 | partial 14/15 | 0.00 | 0.00 | 0.00 | 0.867 | 0.900 |
| 05 | wifi-and-ble-iot-board | partial 14/15 | partial 14/15 | partial 13/15 | partial 8/15 | 0.00 | 0.00 | 0.00 | 0.933 | 0.700 |
| 06 | 5-volt-step-down-module | full 15/15 | full 15/15 | full 15/15 | full 15/15 | 1.00 | 1.00 | 0.00 | 1.000 | 1.000 |
| 07 | higher-current-boost-to-12-volts | full 16/16 | full 16/16 | full 16/16 | full 16/16 | 1.00 | 1.00 | 0.00 | 1.000 | 1.000 |
| 08 | temperature-and-humidity-sensor-node | full 14/14 | full 14/14 | partial 13/14 | partial 12/14 | 1.00 | 0.00 | 1.00 | 1.000 | 0.893 |
| 09 | ai-camera | full 14/14 | partial 13/14 | partial 12/14 | partial 13/14 | 0.50 | 0.00 | 0.50 | 0.964 | 0.893 |
| 10 | portable-dsp-audio-processor | partial 14/15 | partial 14/15 | partial 14/15 | partial 8/15 | 0.00 | 0.00 | 0.00 | 0.933 | 0.733 |
| 11 | mega-shield | full 15/15 | full 15/15 | partial 14/15 | full 15/15 | 1.00 | 0.50 | 0.50 | 1.000 | 0.967 |
| 12 | quadcopter-speed-controller | partial 13/15 | full 15/15 | partial 8/15 | partial 8/15 | 0.50 | 0.00 | 0.50 | 0.933 | 0.533 |
| 13 | robot-brain | full 14/14 | full 14/14 | full 14/14 | partial 12/14 | 1.00 | 0.50 | 0.50 | 1.000 | 0.929 |
| 14 | interface-tool | partial 13/14 | full 14/14 | partial 12/14 | partial 12/14 | 0.50 | 0.00 | 0.50 | 0.964 | 0.857 |
| 15 | cubesat-mainboard | full 14/14 | partial 13/14 | partial 13/14 | partial 9/14 | 0.50 | 0.00 | 0.50 | 0.964 | 0.786 |

## Tests (experience minus base, paired by case)

| Measure | Test | Cases that differ | Experience better | Base better | Statistic | One-sided p | Two-sided p |
|---|---|---|---|---|---|---|---|
| Full success, pass 1 | Exact sign test | 5 | 5 | 0 | 5 of 5 | 0.0313 | 0.0625 |
| Full success, pass 2 | Exact sign test | 5 | 4 | 1 | 4 of 5 | 0.1875 | 0.3750 |
| Full-success share, both passes | Exact Wilcoxon signed-rank (planned test) | 9 | 8 | 1 | W+ = 40.5 | 0.0176 | 0.0352 |
| Full-success share, both passes | Exact sign test | 9 | 8 | 1 | 8 of 9 | 0.0195 | 0.0391 |
| Checks-passed share, both passes | Exact Wilcoxon signed-rank | 13 | 11 | 2 | W+ = 86 | 0.0012 | 0.0024 |
