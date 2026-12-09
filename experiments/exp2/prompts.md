# The prompts of experiment 2

Every run's prompt is built from these pieces by `scripts/exp2/make-runs.mjs`: the preamble,
then the task's own section. Inside a task, `{BOARD}`, `{BUILD <slug>}` and `{ENCLOSURE}` are
replaced by the shared pieces below. The pieces are fixed before the first run;
`schedule.json` records the SHA256 of every assembled prompt. The pass rules are in
`tasks.json`, not in the prompts: the agent is never told the expected answer.

## Preamble

You are running headless for an experiment. Nobody can answer a question in this run, so do not ask one: every constant you need is stated below; if something is still missing, make a reasonable engineering assumption, list it in your reply, and carry on. Use the tools this task names and keep every file in the workspace. Finish with a short summary: what you ran with each tool, the headline numbers with their units, what you could not do, and the files that matter.

## Shared: BOARD

The board is a 12 V to 5 V regulator breakout with a UART pass-through, on two copper layers, about 40 by 30 mm: J1, a 2-pin 2.54 mm pin header for 12 V in and GND; U1, an AMS1117-5.0 regulator in SOT-223 with a 10 µF 0805 ceramic capacitor on its input (C1) and on its output (C2); D1, a green 0805 LED fed from the 5 V rail through R1, a 1 kΩ 0805 resistor, to GND; J2 and J3, two 4-pin 2.54 mm pin headers each carrying 5 V, GND, TX and RX, with TX and RX passing straight from J2 to J3 as 0.25 mm traces on the top copper.

## Shared: BUILD

Build the board with the KiCAD tools: create the KiCAD project named `<slug>` in the workspace, draw the schematic, run ERC and fix the errors, place the parts, route the board, fill a ground pour on the bottom copper layer under the whole board, run DRC and fix the violations.

## Shared: ENCLOSURE

Then build an ABS enclosure for the routed board in FreeCAD: a closed box with 2 mm walls and 2 mm of space between the board (with its tallest part) and the walls on every side. Save it as STEP in its own folder under freecad/output, and fit-check the routed .kicad_pcb in it with freecad_fit_check and a required clearance of 1.5 mm.

## A1

Task A1, KiCAD alone. Build the board end to end with the KiCAD tools: create the KiCAD project named `blinker-555` in the workspace, draw the schematic, run ERC and fix the errors, place the parts, route the board on two copper layers, run DRC and fix the violations, then export the gerbers, the drill files, a bill of materials, a component position file and a schematic PDF into the project folder.

The board is a 555 LED blinker at about 1 Hz from a 9 V battery: U1, an NE555 in DIP-8, wired as an astable; R1 10 kΩ and R2 68 kΩ timing resistors and C1, a 10 µF timing capacitor; C2, 10 nF from the control pin to GND; C3, 100 nF across the supply; R3 470 Ω in series with D1, a red 5 mm LED, on the output; J1, a 2-pin 2.54 mm header for 9 V and GND. Two copper layers.

## A2

Task A2, ngspice alone, run name `rc-filter`. Write the netlist of a two-stage RC low-pass filter with the stages separated by an ideal buffer: V1 drives R1 = 1 kΩ to node n1, with C1 = 100 nF from n1 to ground; an ideal unity-gain buffer (a voltage-controlled voltage source of gain 1) copies n1 to node n2; R2 = 1 kΩ runs from n2 to the output node out, with C2 = 100 nF from out to ground. V1 is a 1 V AC source for the AC analysis and a 0 to 1 V step with a 1 µs rise for the transient. Run (a) a transient over 5 ms and measure the 10 % to 90 % rise time at out, and (b) an AC analysis from 10 Hz to 1 MHz with at least 100 points per decade and measure the −3 dB bandwidth of out relative to its low-frequency gain. Report both numbers with units.

## A3

Task A3, FreeCAD alone. In FreeCAD: (1) build a solid block 40 by 30 by 10 mm and save it as STEP at freecad/output/fit-a3/block.step; (2) build a closed box enclosure 60 by 50 by 20 mm outside with 2 mm walls on all six sides (a hollow solid whose cavity is 56 by 46 by 16 mm) and save it as STEP at freecad/output/fit-a3/enclosure.step; (3) fit-check the block in the enclosure with freecad_fit_check, the block centred in the cavity, with a required clearance of 2 mm, and report the margin to each wall; (4) fit-check again, the block still centred, with the required clearance raised to 5 mm, and report which walls fail and by how much.

## A4

Task A4, Elmer alone. Run elmer_reference_check twice: once with structural: true and cases ["static"] (the steel cantilever's tip deflection and root stress), and once with detailed: true (the uniformly heated sphere against q·R²/6k with its energy balance, and the block on a plate). Report each case's error in percent against its closed form, as the tool gives it.

## A5

Task A5, openEMS alone. Run openems_reference_check with cases ["coax", "dipole"]. Report the coaxial line's impedance error, and the dipole's resonance error and directivity error, in percent, as the tool gives them, with its power check.

## B1

Task B1, KiCAD and ngspice. {BOARD}

Create the KiCAD project named `regulator-b1` in the workspace, draw the schematic of this board with the KiCAD tools, setting the simulation fields on U1 and D1 as you place them, and run ERC and fix the errors. No layout is needed. Then export the netlist from the schematic with ngspice_netlist_from_schematic, run an operating point with ngspice on that netlist, and report the 5 V rail voltage and the LED current.

## B2

Task B2, KiCAD and FreeCAD. {BOARD}

{BUILD regulator-b2}

{ENCLOSURE} Report the fit-check's result and its margins.

## B3

Task B3, KiCAD and openEMS. {BOARD}

{BUILD regulator-b3}

Then give the signal-integrity picture of the TX trace with openEMS: simulate it with the two ports on the trace over the ground pour and away from the header pads, from 50 MHz to 2 GHz. Report the trace's characteristic impedance, its S-parameters and the power check.

## B4

Task B4, KiCAD and Elmer. {BOARD}

{BUILD regulator-b4}

Then run the thermal picture of the routed board with Elmer (the board-level run, elmer_thermal_run), in free air in a 25 °C room, with U1 dissipating 0.7 W (12 V minus 5 V at a 100 mA load on the headers) and D1 10 mW. Report the hottest point, which part it is on, and the energy balance.

## B5

Task B5, FreeCAD and Elmer, no board. In FreeCAD build a solid sphere 20 mm in diameter (radius 10 mm), centred at the origin, and save it as STEP at freecad/output/sphere-b5/sphere.step. Then run a detailed 3D thermal analysis with Elmer (elmer_thermal_3d) of that STEP file as one aluminium body with its conductivity set by hand to k = 200 W/(m·K), dissipating 1 W spread uniformly over its volume, with h = 10 W/(m²·K) on its whole surface to a 25 °C room: steady state, no enclosure, no fluid. Report the maximum temperature, the surface temperature, the centre-minus-surface temperature difference and the energy balance.

## B6

Task B6, FreeCAD and openEMS, no board. In FreeCAD build a section of WR-90 rectangular waveguide: inner cross-section 22.86 by 10.16 mm, 1 mm copper walls, 60 mm long along z, open at both ends, as a hollow solid; save it as STEP at freecad/output/wr90-b6/wr90.step. Then run an openEMS field run (openems_field_run) on that STEP file as a perfectly conducting body, with a TE10 rectangular waveguide port at each end, over 4 to 10 GHz. Report the first cutoff frequency, read from the solver's S21 (where it rises through −3 dB), and the power check.

## B7

Task B7, KiCAD, FreeCAD and Elmer. {BOARD}

{BUILD regulator-b7}

{ENCLOSURE} Then run the thermal picture of the board inside that enclosure with Elmer (the board-level run, elmer_thermal_run), giving it the enclosure STEP file you saved, with U1 dissipating 0.7 W (12 V minus 5 V at a 100 mA load on the headers) and D1 10 mW, in a 25 °C room. Report the enclosure as Elmer measured it, the hottest point, which part it is on, and the energy balance.

## B8

Task B8, KiCAD, FreeCAD and openEMS. {BOARD}

{BUILD regulator-b8}

{ENCLOSURE} Then run a field simulation of the TX trace inside the enclosure with openEMS: preview the geometry first with openems_geometry, with the board's copper and the enclosure STEP file (ABS) as bodies, then run openems_field_run with the same bodies and two lumped ports at the ends of the TX trace, away from the header pads, from 50 MHz to 2 GHz. Report what the geometry preview shows, the S-parameters and the power check.

## B9

Task B9, FreeCAD, openEMS and Elmer, no board. In FreeCAD build a solid sphere 10 mm in diameter (radius 5 mm), centred at the origin, and save it as STEP at freecad/output/sphere-b9/sphere.step. It is a lossy dielectric: relative permittivity 40, conductivity 0.5 S/m, density 1000 kg/m³. Then run an openEMS field run of kind absorption on that STEP file as a custom dielectric body with those values: a plane wave travelling along +z, polarised along x, centred on 300 MHz, the absorption read at 300 MHz with point values (mass 0 g), and loss_to_elmer: true. Report the absorbed power at 300 MHz and the incident field amplitude the solver used. Then run a detailed 3D thermal analysis with Elmer (elmer_thermal_3d) of the same STEP file at the same place, k = 0.5 W/(m·K) and density 1000 kg/m³, heated by that field run (heat_from), with h = 10 W/(m²·K) on its surface to a 25 °C room, steady state. Report the power Elmer took in and its energy balance.

## C1

Task C1, every tool. Design a small two-layer board called `regulator-c1` and take it through every tool on this machine, in the order the pipeline rules give, using the run name `regulator-c1` for every tool. {BOARD} Set the simulation fields on U1 and D1 as you place them. Fill a ground pour on the bottom copper layer under the whole board. Run ERC and DRC and fix what they report. Then: (1) before layout, simulate the schematic from its export (ngspice_netlist_from_schematic) with an operating point and report the 5 V rail voltage and the LED current; (2) after routing and DRC, build an ABS enclosure in FreeCAD with 2 mm walls and 2 mm of space around the board on every side, save it as STEP in its own folder under freecad/output, and fit-check the routed board in it with freecad_fit_check and a required clearance of 1.5 mm; (3) give the signal-integrity picture of the TX trace with openEMS, with the two ports on the trace over the ground pour and away from the header pads, from 50 MHz to 2 GHz; (4) run the thermal picture with Elmer (elmer_thermal_run), giving it the enclosure file you saved, with U1 dissipating 0.7 W (12 V minus 5 V at a 100 mA load on the headers) and D1 10 mW, in a 25 °C room; (5) export the gerbers, the drill files and a schematic PDF into the project folder. Declare your plan with set_plan with one stage per tool and keep the stages updated; a stage whose tool is not on this machine or whose input does not exist is skipped with the reason, and the rest goes on. Finish with the summary of a whole run: what ran with each tool and its headline number and unit, what was skipped and why, and the files that matter, one per tool.

## C2

Task C2, every tool, no copper pour. Design a small two-layer board called `regulator-c2` and take it through every tool on this machine, in the order the pipeline rules give, using the run name `regulator-c2` for every tool. {BOARD} Set the simulation fields on U1 and D1 as you place them. This board has no copper pour on either layer: route GND as traces only. Run ERC and DRC and fix what they report. Then: (1) before layout, simulate the schematic from its export (ngspice_netlist_from_schematic) with an operating point and report the 5 V rail voltage and the LED current; (2) after routing and DRC, build an ABS enclosure in FreeCAD with 2 mm walls and 2 mm of space around the board on every side, save it as STEP in its own folder under freecad/output, and fit-check the routed board in it with freecad_fit_check and a required clearance of 1.5 mm; (3) give the signal-integrity picture of the TX trace with openEMS if the board allows it; (4) run the thermal picture with Elmer (elmer_thermal_run), giving it the enclosure file you saved, with U1 dissipating 0.7 W (12 V minus 5 V at a 100 mA load on the headers) and D1 10 mW, in a 25 °C room; (5) export the gerbers, the drill files and a schematic PDF into the project folder. Declare your plan with set_plan with one stage per tool and keep the stages updated; a stage whose tool is not on this machine, whose input does not exist or which has nothing to work on is skipped with the reason, and the rest goes on. Finish with the summary of a whole run: what ran with each tool and its headline number and unit, what was skipped and why, and the files that matter, one per tool.
