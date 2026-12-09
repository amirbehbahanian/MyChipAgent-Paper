# Experiment 2: summary

Made 2026-12-09T10:16:39.156Z from experiments/exp2/ledger.jsonl (17 rows, 16 tasks after retries). Written by scripts/exp2/summarise.mjs.

- Part A: 3 of 5 run tasks pass.
- Part B: 5 of 9 run tasks pass.
- Part C: 1 of 2 run tasks pass.
- Spend: $21.58 reported over 100 minutes.

| Task | Tools | Pass | Rules passed | Failed rules | Minutes | Tool calls | Tool errors | Tokens out | USD |
|---|---|---|---|---|---|---|---|---|---|
| A4r1 | elmer | fail | 1/2 | a4_sphere_within_2pct | 1.8 | 8 | 0 | 2529 | 0.52 |
| A5 | openems | fail | 1/2 | a5_dipole_within_5pct | 1.8 | 4 | 0 | 1457 | 0.32 |
| A2 | ngspice | pass | 1/1 |  | 0.7 | 7 | 0 | 2862 | 0.42 |
| A3 | freecad | pass | 2/2 |  | 0.9 | 11 | 0 | 3678 | 0.43 |
| A1 | kicad | pass | 1/1 |  | 4.7 | 102 | 0 | 30094 | 1.81 |
| B1 | kicad + ngspice | pass | 2/2 |  | 1.5 | 26 | 1 | 8963 | 0.77 |
| B2 | kicad + freecad | pass | 1/1 |  | 3.5 | 96 | 0 | 22440 | 1.76 |
| B3 | kicad + openems | pass | 2/2 |  | 5.3 | 79 | 0 | 18964 | 1.40 |
| B4 | kicad + elmer | pass | 2/2 |  | 3.5 | 88 | 0 | 20571 | 1.46 |
| B5 | freecad + elmer | fail | 0/3 | b5_body_from_step, b5_balance_2pct, b5_rise_within_5pct | 2.0 | 11 | 0 | 9097 | 0.77 |
| B6 | freecad + openems | fail | 1/2 | b6_cutoff_within_2pct | 2.8 | 14 | 0 | 9117 | 0.93 |
| B7 | kicad + freecad + elmer | pass | 3/3 |  | 3.3 | 75 | 0 | 20356 | 1.55 |
| B8 | kicad + freecad + openems | fail | 1/2 | b8_field_run_power_closed | 39.2 | 114 | 4 | 40369 | 3.38 |
| B9 | freecad + openems + elmer | fail | 0/3 | b9_absorption_within_5pct, b9_elmer_balance_2pct, b9_watts_match | 13.6 | 17 | 1 | 10437 | 1.29 |
| C1 | kicad + ngspice + freecad + openems + elmer | pass | 9/9 |  | 9.8 | 102 | 0 | 29893 | 2.53 |
| C2 | kicad + ngspice + freecad + openems + elmer | fail | 3/4 | c2_no_openems_call | 6.0 | 104 | 0 | 30376 | 2.25 |
