# Ledger of exp2

One row per run, in the order they ran. Written by scripts/exp2/run.mjs from ledger.jsonl; do not edit by hand. Pass is the task's pass rule as checked by scripts/exp2/check-task.mjs (see check.json in the run folder). USD is what the vendor reported.

| # | Run | Tools | Started | Pass | Failed rules | End | Tool calls | Errors | Minutes | Tokens in | Tokens out | Cache read | Cache write | USD | Note |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | A4 | elmer | 2026-12-09T08:28 | fail | a4_sphere_within_2pct, a4_cantilever_within_2pct | error: Failed to authenticate: OAuth session expired and could not be refreshed | 0 | 0 | 0.4 | 0 | 0 | 0 | 0 | 0.00 |  |
| 2 | A4r1 | elmer | 2026-12-09T08:32 | fail | a4_sphere_within_2pct | done | 8 | 0 | 1.8 | 14 | 2529 | 242300 | 52558 | 0.52 |  |
| 3 | A5 | openems | 2026-12-09T08:34 | fail | a5_dipole_within_5pct | done | 4 | 0 | 1.8 | 10 | 1457 | 152835 | 32508 | 0.32 |  |
| 4 | A2 | ngspice | 2026-12-09T08:36 | pass |  | done | 7 | 0 | 0.7 | 12 | 2862 | 216051 | 39463 | 0.42 |  |
| 5 | A3 | freecad | 2026-12-09T08:37 | pass |  | done | 11 | 0 | 0.9 | 16 | 3678 | 307161 | 37323 | 0.43 |  |
| 6 | A1 | kicad | 2026-12-09T08:38 | pass |  | done | 102 | 0 | 4.7 | 68 | 30094 | 2191265 | 95641 | 1.81 |  |
| 7 | B1 | kicad + ngspice | 2026-12-09T08:43 | pass |  | done | 26 | 1 | 1.5 | 32 | 8963 | 830801 | 53016 | 0.77 |  |
| 8 | B2 | kicad + freecad | 2026-12-09T08:45 | pass |  | done | 96 | 0 | 3.5 | 72 | 22440 | 2341822 | 104840 | 1.76 |  |
| 9 | B3 | kicad + openems | 2026-12-09T08:49 | pass |  | done | 79 | 0 | 5.3 | 54 | 18964 | 1563900 | 88231 | 1.40 |  |
| 10 | B4 | kicad + elmer | 2026-12-09T08:54 | pass |  | done | 88 | 0 | 3.5 | 70 | 20571 | 1947672 | 82338 | 1.46 |  |
| 11 | B5 | freecad + elmer | 2026-12-09T08:58 | fail | b5_body_from_step, b5_balance_2pct, b5_rise_within_5pct | done | 11 | 0 | 2.0 | 24 | 9097 | 552090 | 59413 | 0.77 |  |
| 12 | B6 | freecad + openems | 2026-12-09T09:00 | fail | b6_cutoff_within_2pct | done | 14 | 0 | 2.8 | 28 | 9117 | 839289 | 71943 | 0.93 |  |
| 13 | B7 | kicad + freecad + elmer | 2026-12-09T09:03 | pass |  | done | 75 | 0 | 3.3 | 70 | 20356 | 2116196 | 89234 | 1.55 |  |
| 14 | B8 | kicad + freecad + openems | 2026-12-09T09:07 | fail | b8_field_run_power_closed | done | 114 | 4 | 39.2 | 126 | 40369 | 5247554 | 189634 | 3.38 |  |
| 15 | B9 | freecad + openems + elmer | 2026-12-09T09:46 | fail | b9_absorption_within_5pct, b9_elmer_balance_2pct, b9_watts_match | done | 17 | 1 | 13.6 | 40 | 10437 | 1213908 | 105183 | 1.29 |  |
| 16 | C1 | kicad + ngspice + freecad + openems + elmer | 2026-12-09T10:00 | pass |  | done | 102 | 0 | 9.8 | 100 | 29893 | 4096033 | 139299 | 2.53 |  |
| 17 | C2 | kicad + ngspice + freecad + openems + elmer | 2026-12-09T10:10 | fail | c2_no_openems_call | done | 104 | 0 | 6.0 | 92 | 30376 | 3354190 | 120725 | 2.25 |  |
| 18 | A4r2 | elmer | 2026-12-09T17:05 | fail | a4_sphere_within_2pct, a4_cantilever_within_2pct | done | 3 | 0 | 0.7 | 16 | 1270 | 232862 | 48215 | 0.46 |  |
| 19 | B5r1 | freecad + elmer | 2026-12-09T17:07 | pass |  | done | 8 | 0 | 2.4 | 20 | 3750 | 390824 | 44127 | 0.51 |  |
| 20 | A4r3 | elmer | 2026-12-09T17:09 | pass |  | done | 7 | 0 | 1.1 | 16 | 2088 | 300649 | 35723 | 0.39 |  |
| 21 | B8r1 | kicad + freecad + openems | 2026-12-09T17:11 | pass |  | done | 91 | 0 | 27.3 | 88 | 29507 | 3197157 | 235345 | 3.11 |  |
| 22 | B9r1 | freecad + openems + elmer | 2026-12-09T17:38 | fail | b9_absorption_within_5pct, b9_elmer_balance_2pct | done | 14 | 0 | 5.1 | 30 | 8066 | 859531 | 72641 | 0.92 |  |
