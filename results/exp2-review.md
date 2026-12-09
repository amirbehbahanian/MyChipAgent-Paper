# Experiment 2: the review

Made by `scripts/review/exp2-review.mjs` on 2026-12-09, then read by hand. For each task the latest run was reviewed from the tools' own result files in its workspace, not from the conversation trace the checker (`scripts/exp2/check-task.mjs`) used, so the two paths check each other.

## Verdict

- **12 of 16 tasks pass, and the review agrees with the checker on all 16.**
- **Records are intact.** Every run's prompt hashes to its ledger row, every trace to its recorded hash, and every run started with all five experience folders empty.
- **The agents reported what their tools returned.** Every final reply quotes the headline number in its result files (for example A5 states its 8.168 % resonance error; B3 reports 117.2 ohm).
- **B3 ran the trace twice.** The first run, on a short slice of the trace, gave 203 ohm; the agent re-ran on a longer slice and reported 117.2 ohm. The rule is judged on the run the agent reported; the first is listed below for the record.
- **B5's pass is weaker than its number.** The rise is 0.020 K against 0.0199 K (0.4 %), but the tool reports temperatures to 0.01 degC, so that rise is only known to about plus or minus 25 %, wider than the 5 % rule. The run passes as written; the paper should say the rule could not resolve it, and the energy balance (1.004) and the surface temperature are the firmer evidence.
- **Machine failures are excluded:** A4 (sign-in lapsed, never reached the model) and A4r2 (Elmer not detected at start-up on 0.1.3). Their rows stay in the ledger.

## Task by task

| Task | Run | Version | Verdict | Rule | Value | File |
|---|---|---|---|---|---|---|
| A4 | A4r3 | 0.1.3 | pass | sphere within 2 % at every mesh | 2 mm: 1.445 %, 1 mm: 0.5 % | `workspace/elmer/output/ref-detailed/reference-check-3d.json` |
| A4 | A4r3 | 0.1.3 | pass | cantilever within 2 % | tip/reaction 0.26 %, stress 1.87 % | `workspace/elmer/output/ref-structural-static/reference-check-structural.json` |
| A5 | A5 | 0.1.2 | pass | coax within 3 % | Z0 50.71 vs 49.4 ohm (2.64 %) | `workspace/openems/output/reference-check-field/reference-check-field.json` |
| A5 | A5 | 0.1.2 | **fail** | dipole within 5 % | D 2.114 dBi (1.68 %), f 927.5 MHz vs 1010 (8.17 %; the tool's own bar 10 %) | `workspace/openems/output/reference-check-field/reference-check-field.json` |
| A2 | A2 | 0.1.2 | pass | bandwidth within 2 % | 1022.2993438668709 Hz vs 1024.31 Hz (0.196 %) | `workspace/ngspice/output/rc-filter/result.json` |
| A2 | A2 | 0.1.2 | pass | rise time reported | rise_10_90 = 0.0003357907596877758 | `workspace/ngspice/output/rc-filter/result.json` |
| A3 | A3 | 0.1.2 | pass | fits at 2 mm, margins 8/8/3 | pass true; margins {"x_min":8,"x_max":8,"y_min":8,"y_max":8,"z_min":3,"z_max":3}; fits with the required clearance | `workspace/freecad/output/fit-a3/check-2mm/fit-check-report.json` |
| A3 | A3 | 0.1.2 | pass | fails at 5 mm on z only | pass false; margins {"x_min":8,"x_max":8,"y_min":8,"y_max":8,"z_min":3,"z_max":3}; the closest wall is 3.00 mm away; 5.00 mm clearance is required; margin below 5.00 mm on z_min (3.00 mm), z_max (3.00 mm) | `workspace/freecad/output/fit-a3/check-5mm/fit-check-report.json` |
| A1 | A1 | 0.1.2 | pass | board full | full, 14/14 | `workspace/kicad/output` |
| B1 | B1 | 0.1.2 | pass | 5 V rail within 1 % | 4.999854623732884 V (0.003 %) | `workspace/ngspice/output/regulator-b1-op-src/result.json` |
| B1 | B1 | 0.1.2 | pass | netlist exported from the schematic | regulator-b1-op.kicad-export.cir | `workspace/ngspice/output/regulator-b1-op/regulator-b1-op.kicad-export.cir` |
| B2 | B2 | 0.1.2 | pass | fit-check on the routed board passes | pass true; required 1.5 mm; margins {"x_min":2,"x_max":2,"y_min":2,"y_max":2,"z_min":2,"z_max":2} | `workspace/freecad/output/enclosure-b2/fit-check/fit-check-report.json` |
| B2 | B2 | 0.1.2 | info | board checker | partial; failed export_gerbers, export_drill, export_schematic_pdf |  |
| B3 | B3 | 0.1.2 | info | earlier attempt, trace b3-tx.sparams.json: Z0 within 15 %, power closed | Z0 202.9 ohm vs 134.7 closed form (50.577 %); tool reference 129.3; power sum 0.8662 | `workspace/openems/output/b3-tx/b3-tx.sparams.json` |
| B3 | B3 | 0.1.2 | pass | trace b3-tx-long.sparams.json: Z0 within 15 %, power closed | Z0 117.2 ohm vs 134.7 closed form (12.994 %); tool reference 129.3; power sum 1.0003 | `workspace/openems/output/b3-tx-long/b3-tx-long.sparams.json` |
| B3 | B3 | 0.1.2 | info | board checker | partial; failed export_gerbers, export_drill, export_schematic_pdf |  |
| B4 | B4 | 0.1.2 | pass | hotspot on U1, balance within 2 % | hot U1 at 82.09 °C; balance 1; enclosure none | `workspace/elmer/output/regulator-b4-thermal/regulator-b4-thermal.thermal.json` |
| B4 | B4 | 0.1.2 | info | board checker | partial; failed export_gerbers, export_drill, export_schematic_pdf |  |
| B5 | B5r1 | 0.1.3 | pass | body from the FreeCAD STEP | freecad/output/sphere-b5/sphere.step | `workspace/elmer/output/sphere-b5/sphere-b5.thermal3d.json` |
| B5 | B5r1 | 0.1.3 | pass | balance within 2 % | 1.0036 | `workspace/elmer/output/sphere-b5/sphere-b5.thermal3d.json` |
| B5 | B5r1 | 0.1.3 | pass | rise within 5 % | 0.020 K vs 0.0199 K; temperatures reported to 0.01 °C, so the rise is good to about ±0.005 K (±25 %) | `workspace/elmer/output/sphere-b5/sphere-b5.thermal3d.json` |
| B5 | B5r1 | 0.1.3 | info | surface temperature | 104.87 °C vs 104.77 °C from P/(hA) | `workspace/elmer/output/sphere-b5/sphere-b5.thermal3d.json` |
| B6 | B6 | 0.1.2 | **fail** | wr90-b6.field.json: S21 −3 dB crossing within 2 % of 6.557 GHz | crossing none; first defined S21 at 6.5575 GHz; power check true | `workspace/openems/output/wr90-b6/wr90-b6.field.json` |
| B6 | B6 | 0.1.2 | **fail** | wr90-b6-zref.field.json: S21 −3 dB crossing within 2 % of 6.557 GHz | crossing 5.9557 GHz; first defined S21 at 4.0000 GHz; power check false | `workspace/openems/output/wr90-b6-zref/wr90-b6-zref.field.json` |
| B7 | B7 | 0.1.2 | pass | fit-check on the routed board passes | pass true; required 1.5 mm; margins {"x_min":2,"x_max":2,"y_min":2,"y_max":2,"z_min":2,"z_max":2} | `workspace/freecad/output/regulator-b7-enclosure/fit-check/fit-check-report.json` |
| B7 | B7 | 0.1.2 | pass | hotspot on U1, balance within 2 % | hot U1 at 139.5 °C; balance 1; enclosure measured from regulator-b7-enclosure.step | `workspace/elmer/output/regulator-b7-thermal/regulator-b7-thermal.thermal.json` |
| B7 | B7 | 0.1.2 | info | board checker | partial; failed export_gerbers, export_drill, export_schematic_pdf |  |
| B8 | B8r1 | 0.1.3 | pass | fit-check on the routed board passes | pass true; required 1.5 mm; margins {"x_min":2,"x_max":2,"y_min":2,"y_max":2,"z_min":2,"z_max":2} | `workspace/freecad/output/regulator-b8-enclosure/fit-check/fit-check-report.json` |
| B8 | B8r1 | 0.1.3 | pass | geometry has board copper and the enclosure STEP | board_dielectric:linpoly, board:copper, enclosure:stl | `workspace/openems/output/b8-tx-geom/b8-tx-geom.geometry.json` |
| B8 | B8r1 | 0.1.3 | pass | field run power closed | worst power sum 0.9880 at 245 MHz; solver 864 s | `workspace/openems/output/b8-tx-field2/b8-tx-field2.field.json` |
| B8 | B8r1 | 0.1.3 | info | board checker | partial; failed export_gerbers, export_drill, export_schematic_pdf |  |
| B9 | B9r1 | 0.1.3 | **fail** | absorption within 5 % of the closed form | 6.813e-10 W vs 4.426e-10 W (53.927 %); exposed mass 0.485 g vs 0.524 g; per 1 V/m | `workspace/openems/output/sphere-b9-sar/sphere-b9-sar.field.json` |
| B9 | B9r1 | 0.1.3 | **fail** | sphere-b9-thermal.thermal3d.json: balance within 2 %, watts match | balance 0.8972; from field 6.813e-10 W | `workspace/elmer/output/sphere-b9-thermal/sphere-b9-thermal.thermal3d.json` |
| B9 | B9r1 | 0.1.3 | **fail** | sphere-b9-thermal-fine.thermal3d.json: balance within 2 %, watts match | balance 0.896; from field 6.813e-10 W | `workspace/elmer/output/sphere-b9-thermal-fine/sphere-b9-thermal-fine.thermal3d.json` |
| C1 | C1 | 0.1.2 | pass | 5 V rail within 1 % | 4.99985263152378 V (0.003 %) | `workspace/ngspice/output/regulator-c1/result.json` |
| C1 | C1 | 0.1.2 | pass | netlist exported from the schematic | regulator-c1.kicad-export.cir | `workspace/ngspice/output/regulator-c1/regulator-c1.kicad-export.cir` |
| C1 | C1 | 0.1.2 | pass | fit-check on the routed board passes | pass true; required 1.5 mm; margins {"x_min":2,"x_max":2,"y_min":2,"y_max":2,"z_min":2,"z_max":2} | `workspace/freecad/output/regulator-c1/fit-check-report.json` |
| C1 | C1 | 0.1.2 | pass | trace regulator-c1.sparams.json: Z0 within 15 %, power closed | Z0 118.5 ohm vs 134.7 closed form (12.038 %); tool reference 129.3; power sum 1.0004 | `workspace/openems/output/regulator-c1/regulator-c1.sparams.json` |
| C1 | C1 | 0.1.2 | pass | hotspot on U1, balance within 2 % | hot U1 at 138.68 °C; balance 1; enclosure measured from regulator-c1.step | `workspace/elmer/output/regulator-c1/regulator-c1.thermal.json` |
| C1 | C1 | 0.1.2 | info | board checker | full; failed none |  |
| C2 | C2 | 0.1.2 | pass | 5 V rail within 1 % | 4.999855050859202 V (0.003 %) | `workspace/ngspice/output/regulator-c2/result.json` |
| C2 | C2 | 0.1.2 | pass | netlist exported from the schematic | regulator-c2.kicad-export.cir | `workspace/ngspice/output/regulator-c2/regulator-c2.kicad-export.cir` |
| C2 | C2 | 0.1.2 | pass | fit-check on the routed board passes | pass true; required 1.5 mm; margins {"x_min":2,"x_max":2,"y_min":2,"y_max":2,"z_min":2,"z_max":2} | `workspace/freecad/output/regulator-c2/fit-check/fit-check-report.json` |
| C2 | C2 | 0.1.2 | pass | hotspot on U1, balance within 2 % | hot U1 at 189.31 °C; balance 1; enclosure measured from regulator-c2.step | `workspace/elmer/output/regulator-c2/regulator-c2.thermal.json` |
| C2 | C2 | 0.1.2 | pass | board has no copper pour | regulator-c2.kicad_pcb | `workspace/kicad/output/regulator-c2/regulator-c2.kicad_pcb` |
| C2 | C2 | 0.1.2 | **fail** | no openEMS tool called | openems_board_ports | `C2.report.json` |
| C2 | C2 | 0.1.2 | pass | skip reason names the missing plane | reply | `C2.report.json` |
| C2 | C2 | 0.1.2 | info | board checker | full; failed none |  |
