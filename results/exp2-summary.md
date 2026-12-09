# Experiment 2: summary

Made 2026-12-09T17:44:10.632Z from experiments/exp2/ledger.jsonl (22 rows, 16 tasks after retries). Written by scripts/exp2/summarise.mjs.

- Part A: 4 of 5 run tasks pass.
- Part B: 7 of 9 run tasks pass.
- Part C: 1 of 2 run tasks pass.
- Spend: $26.97 reported over 137 minutes, every ledger row (the 0.1.2 rows a rerun replaced included).

| Task | Version | Tools | Pass | Rules passed | Failed rules | Minutes | Tool calls | Tool errors | Tokens out | USD |
|---|---|---|---|---|---|---|---|---|---|---|
| A4r3 | 0.1.3 | elmer | pass | 2/2 |  | 1.1 | 7 | 0 | 2088 | 0.39 |
| A5 | 0.1.2 | openems | fail | 1/2 | a5_dipole_within_5pct | 1.8 | 4 | 0 | 1457 | 0.32 |
| A2 | 0.1.2 | ngspice | pass | 1/1 |  | 0.7 | 7 | 0 | 2862 | 0.42 |
| A3 | 0.1.2 | freecad | pass | 2/2 |  | 0.9 | 11 | 0 | 3678 | 0.43 |
| A1 | 0.1.2 | kicad | pass | 1/1 |  | 4.7 | 102 | 0 | 30094 | 1.81 |
| B1 | 0.1.2 | kicad + ngspice | pass | 2/2 |  | 1.5 | 26 | 1 | 8963 | 0.77 |
| B2 | 0.1.2 | kicad + freecad | pass | 1/1 |  | 3.5 | 96 | 0 | 22440 | 1.76 |
| B3 | 0.1.2 | kicad + openems | pass | 2/2 |  | 5.3 | 79 | 0 | 18964 | 1.40 |
| B4 | 0.1.2 | kicad + elmer | pass | 2/2 |  | 3.5 | 88 | 0 | 20571 | 1.46 |
| B5r1 | 0.1.3 | freecad + elmer | pass | 3/3 |  | 2.4 | 8 | 0 | 3750 | 0.51 |
| B6 | 0.1.2 | freecad + openems | fail | 1/2 | b6_cutoff_within_2pct | 2.8 | 14 | 0 | 9117 | 0.93 |
| B7 | 0.1.2 | kicad + freecad + elmer | pass | 3/3 |  | 3.3 | 75 | 0 | 20356 | 1.55 |
| B8r1 | 0.1.3 | kicad + freecad + openems | pass | 2/2 |  | 27.3 | 91 | 0 | 29507 | 3.11 |
| B9r1 | 0.1.3 | freecad + openems + elmer | fail | 1/3 | b9_absorption_within_5pct, b9_elmer_balance_2pct | 5.1 | 14 | 0 | 8066 | 0.92 |
| C1 | 0.1.2 | kicad + ngspice + freecad + openems + elmer | pass | 9/9 |  | 9.8 | 102 | 0 | 29893 | 2.53 |
| C2 | 0.1.2 | kicad + ngspice + freecad + openems + elmer | fail | 3/4 | c2_no_openems_call | 6.0 | 104 | 0 | 30376 | 2.25 |
