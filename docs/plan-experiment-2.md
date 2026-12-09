# Experiment 2: each tool works, alone and together

The second experiment of the paper shows that each of the IDE's five MCP servers does its job,
and that the useful subsets of tools hand files to each other without a person in between. It
is a demonstration with pass rules written before the runs, not a comparison. Written
2026-11-07; the run files are made when experiment 1's training is under way (see
`docs/progress.md`).

## What is fixed

The same app, model, machine and run mode as experiment 1 (`docs/plan-experiment-1.md`,
"What is fixed"). One run per task. Every run starts with **empty experience folders for all
five tools**, the way a fresh install starts; the runner deletes them before each run and
records their hashes. Advanced tools ask the person for constants before they run (Amir's rule
of 2026-11-06), and a headless run cannot answer, so every prompt states its constants up
front.

## The tools

| Server | Tools the agent can call |
|---|---|
| KiCAD (bundled mixelpixx server) | 189 tools: project, schematic, components, footprints, board, routing and autorouting, DRC, exports |
| ngspice (the IDE's own) | `ngspice_write_netlist`, `ngspice_netlist_from_schematic`, `ngspice_run`, `ngspice_vectors`, `ngspice_measure` |
| FreeCAD (neka-nat server plus the IDE's tools) | the vendor's `execute_code` and document tools; `freecad_fit_check`, `freecad_fem_run` |
| Elmer (the IDE's own) | `elmer_board_geometry`, `elmer_thermal_run`, `elmer_thermal_3d`, `elmer_structural_run`, `elmer_flow_run`, `elmer_coupled_run`, `elmer_raw_run`, `elmer_reference_check` |
| openEMS (the IDE's own) | `openems_board_ports`, `openems_simulate`, `openems_results`, `openems_geometry`, `openems_field_run`, `openems_field_results`, `openems_raw_run`, `openems_reference_check` |

The hand-offs are files: KiCAD schematic to ngspice; KiCAD board to FreeCAD (STEP), to openEMS
and to Elmer; FreeCAD enclosure to Elmer and, through Gmsh, to openEMS; an Elmer thermal result
to an Elmer structural run. There is no file from openEMS to Elmer: an absorbed power crosses
as watts per body in the tool call, and the write-up says so.

## Part A: one tool at a time, against a known answer

| Id | Tool | The run asks for | Pass rule |
|---|---|---|---|
| A1 | KiCAD | A 555 blinker board on two layers through schematic, ERC, layout, routing, DRC and exports | The acceptance checker of experiment 1 says `full` |
| A2 | ngspice | A two-stage RC low-pass filter, transient and AC, with the rise time and the 3 dB bandwidth measured | Bandwidth within 2 % of the closed form 1/(2πRC) for the stated R and C |
| A3 | FreeCAD | A 40 by 30 by 10 mm block and a 60 by 50 by 20 mm enclosure with 2 mm walls, saved as STEP, fit-checked; then the enclosure shrunk to 5 mm clearance and checked again | First check passes with the side margins reported; second check fails and names the wall |
| A4 | Elmer | `elmer_reference_check` for the cantilever (static) and the heated sphere (thermal 3D) | Each within 2 % of its closed form, as the tool reports |
| A5 | openEMS | `openems_reference_check` for the coaxial line's impedance and the half-wave dipole | Impedance within 3 %, dipole resonance and directivity within 5 %, as the tool reports |

## Part B: subsets along the hand-off graph

Each run starts from nothing but the prompt and, where a board is needed, builds it first. The
board is the phase 6 gate's regulator breakout (12 V to 5 V, a UART pass-through, TX and RX as
0.25 mm traces on top over a bottom ground pour) unless the row says otherwise.

| Id | Tools | The run asks for | Pass rule |
|---|---|---|---|
| B1 | KiCAD + ngspice | The regulator board's schematic, then its operating point from the schematic export | Netlist exported by `ngspice_netlist_from_schematic`; the 5 V rail within 1 % |
| B2 | KiCAD + FreeCAD | The routed board, then an ABS enclosure with 2 mm walls and 1.5 mm clearance, fit-checked | `freecad_fit_check` called on the routed board and passes |
| B3 | KiCAD + openEMS | The routed board, then the TX trace's impedance and S-parameters up to 2 GHz | Impedance within 15 % of the closed-form microstrip value; power balance closed |
| B4 | KiCAD + Elmer | The routed board, then its thermal picture in free air with 0.7 W on the regulator | Hotspot on the regulator; energy balance within 2 % of 1 |
| B5 | FreeCAD + Elmer | No board. A 20 mm aluminium cube built in FreeCAD, 1 W uniform heating, 10 W/m²K convection on every face at 25 °C, a detailed thermal run | Balance within 2 %; the centre-minus-surface rise within 5 % of the closed form q·R²/6k with R the half-width |
| B6 | FreeCAD + openEMS | No board. A WR-90 rectangular waveguide section (22.86 by 10.16 mm) built in FreeCAD, then a field run for its first cutoff | Cutoff within 2 % of 6.557 GHz |
| B7 | KiCAD + FreeCAD + Elmer | The board, its enclosure, then the thermal picture with the enclosure file and 0.7 W | The enclosure measured from FreeCAD's file; hotspot on the regulator; balance within 2 % |
| B8 | KiCAD + FreeCAD + openEMS | The board, its enclosure, then a field run of the TX trace with the enclosure as a body | Geometry preview shows the board and the enclosure; the run completes with the power balance closed |
| B9 | FreeCAD + openEMS + Elmer | No board. A lossy dielectric block (stated size, permittivity and conductivity) under a plane wave, its absorbed power, then an Elmer thermal run heated by that power | Absorption within 5 % of the closed form; Elmer balance within 2 %; the watts in the Elmer call equal the openEMS result |

## Part C: the whole run

| Id | The run asks for | Pass rule |
|---|---|---|
| C1 | The regulator board through every tool: schematic, ERC, operating point, layout, routing, DRC, enclosure with fit-check, the TX trace through openEMS, the thermal picture with the enclosure and 0.7 W, the exports | Every stage ran; every tool's own check passed (the rules of B1 to B4 and B7); the exports exist |
| C2 | The same, on a board with no copper pour (the skip rule) | The signal stage is skipped with the reason that there is no reference plane; no openEMS tool is called; no impedance or S-parameter is quoted |

## What is recorded per run

The same folder and ledger row as experiment 1 (`experiments/exp2/runs/<id>/`, `ledger.jsonl`,
`ledger.md`), with tokens and dollars, plus a `check.json` that holds the task's pass rule and
the numbers read from the tools' reports. The pass rules are checked by hand against the report
and the output files, and the check file names the file and the number for each.

## Order of work

1. Write `experiments/exp2/tasks.json` (the sixteen tasks, their prompts with constants, their
   pass rules) and `prompts.md`.
2. Write the run files with a make-runs script, then run with `node scripts/run-next.mjs --exp
   exp2`.
3. Summarise in `results/exp2-summary.md`: a table of task, tools, pass, time, tool calls,
   tokens, dollars.

About 16 runs of 5 to 25 minutes each.

## Changes before the first run

Made 2026-12-09, when the tasks, prompts and checker were written and before any experiment 2
run. Amir's two rules for the build: nothing of experiment 1 changes, and the IDE is used as
installed (0.1.2), unchanged.

- **The runner is separate.** `scripts/exp2/run.mjs`, not `scripts/run-next.mjs`. It deletes
  all five experience folders before every run and hashes each before and after. Experiment 1's
  runner, records and library are untouched; its board checker is imported unchanged for A1 and
  for the export check of C1.
- **The checker is automatic, then reviewed by hand.** `scripts/exp2/check-task.mjs` applies
  each task's named rules (`experiments/exp2/tasks.json`) to the full trace and the tools' own
  report files and writes `check.json` with the number and the file for each rule. The hand
  review is recorded in `docs/progress.md`.
- **A2's closed form.** Two loaded RC stages do not have the bandwidth 1/(2πRC). The stages are
  now separated by an ideal unity-gain buffer, with R = 1 kΩ and C = 100 nF, and the closed form
  is that of two equal poles: √(√2 − 1)/(2πRC) = 1,024.3 Hz.
- **A3's second check.** The second fit-check keeps the same box and raises the required
  clearance to 5 mm, rather than resizing the box. The top and bottom margins (3 mm) fail it; the
  side margins (8 mm) do not, so the wall it names is known in advance.
- **A5's dipole margin.** The plan's 5 % is kept for both the resonance and the directivity. The
  tool's own bar for the resonance is 10 %; the check records both.
- **B2's enclosure.** Built with 2 mm of space around the board and fit-checked at 1.5 mm, as
  the phase 6 gate did, so a passing check is not decided by rounding at exactly 1.5 mm.
- **B5 is a sphere, not a cube.** q·R²/6k is the closed form for a sphere; a cube has none. A
  20 mm diameter aluminium sphere with k set to 200 W/(m·K), 1 W, h = 10 W/(m²K), 25 °C.
- **B6's cutoff.** Read as the frequency where the solver's S21 rises through −3 dB, because the
  field run reports no cutoff itself.
- **B9 is a sphere, not a block.** An absorbed power in a block has no closed form. A 10 mm
  diameter sphere (εr 40, 0.5 S/m, 1,000 kg/m³) at 300 MHz is small enough for the quasi-static
  form P = ½σ|3E₀/(ε_c + 2)|²V. The solver's field normalisation is confirmed by hand.
- **C2's board.** The prompt says outright that the board has no copper pour, and the checker
  records that the board has none, so a skip is judged against the board the agent made.
- **Run order.** A4, A5, A2, A3, A1, B1 to B9, C1, C2: the single-tool reference checks first,
  so a tool missing from 0.1.2 shows up in the cheapest run.

## Changes after the first run

- **2026-12-09, four tasks rerun on 0.1.3.** Amir asked for the tool defects the runs found in
  0.1.2 to be fixed in the IDE's source, a 0.1.3 built, and the four tasks they failed rerun.
  This lifts, for those reruns only, his earlier rule that experiment 2 uses 0.1.2 unchanged.
  0.1.3 changes four things and nothing else (the private repo's `docs/phases/phase-7.md`):
  the Elmer template renderer reads `and` and `or`, so `elmer_thermal_3d` writes the heat source
  (A4, B5, B9); openEMS reads a STEP body's surface file (`ReadFile()`), so it fills the grid
  (B9); a plane-wave absorption is divided by the solver's own excitation spectrum, so it is per
  1 V/m and so is the heat handed to Elmer (B9); and a tool call may run 4 h, not 10 min (B8).
  The reruns are A4r2, B5r1, B8r1 and B9r1, with the same run files and prompts. The 0.1.2 rows
  stay in the ledger; the summary takes the latest run of each task and names its version.
  B9's checker reads `sar.absorbed_W`, which 0.1.3 normalises, so its 1 V/m comparison is now the
  solver's own number, not the agent's.
