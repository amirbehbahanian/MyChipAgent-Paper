# 001 — ATmega32U4 native-USB small board — success (re-scoped)

## The prompt

> You are running headless for an experiment. Nobody can answer a question in this run, so do not ask one: make reasonable engineering assumptions, list them in your reply, and carry on. Build the board end to end with the KiCAD tools: create the KiCAD project named `usb-native-small-board` in the workspace, draw the schematic, run ERC and fix the errors, place the parts, route the board, run DRC and fix the violations, then export the gerbers, the drill files, a bill of materials, a component position file and a schematic PDF into the project folder. Finish with a short summary of what you built, what you assumed, and what you could not do.
>
> The request:
>
> an arduino micro style board using an atmega32u4, so the usb is built into the chip and there is no separate serial converter. a micro usb connector, a crystal, a reset button and two rows of headers on a breadboard friendly spacing.

## What it became

- Project `kicad/output/usb-native-small-board/`, 2-layer board 20.32 x 41.91 mm.
- U1 ATmega32U4-MU (QFN-44 7x7, EP to GND with 4 thermal vias), J1 Molex 105017 micro-B, Y1 16 MHz 3225 crystal + 2x22 pF, SW1 PTS810 reset button, R3 10k reset pull-up, R4 10k HWB pull-down, R1/R2 22 ohm USB series, C3 1 uF UCAP, C4-C6/C8 100 nF, C7 10 uF bulk, D2/R6 power LED. VBUS feeds +5V directly (no regulator, no fuse).
- J2/J3: two 1x12 2.54 mm headers, rows 15.24 mm (0.6") apart. 16 I/O broken out (PF4-PF7, PC6, PB1-PB6, PD0-PD3, PD7) + RESET, AREF, +5V, GND.
- Decoupling, UCAP, AREF, reset/HWB resistors on the bottom side; B.Cu carries +5V, RESET, AREF, UCAP, HWB plus a GND pour; F.Cu signals plus a GND pour.
- ERC 0/0. DRC 0 errors, 0 unconnected, 9 silkscreen warnings (text overlap / clipped by mask) left.
- Exports: gerbers/ (9 layers + job), PTH/NPTH Excellon + maps, BOM CSV, position CSV (mm), schematic PDF.
- Re-scoped: the Arduino Micro exposes ~20 I/O on 2x17; this board exposes 16 on 2x12 and drops the L LED on PC7, because the board had to be routed by hand (Freerouting unavailable).

## What we learned

1. Symbol/footprint search returned nothing and the first board sync skipped every footprint ("library not in fp-lib-table"); ERC warned about every library. Registering the needed `.pretty` and `.kicad_sym` from `C:\...\KiCad\10.0\share\kicad\` in the project tables fixed both. **Do register the project's symbol and footprint libraries from the KiCad install before placing parts when search finds nothing.**
2. `check_freerouting` reported Java 1.8 (needs 21) and no Docker; autoroute refused. The whole board was routed by hand with `route_trace`/`add_via` (~150 segments). **Do run check_freerouting before layout, and when it is not ready plan placement and header pin assignment for manual routing from the start.**
3. Manual routing became tractable only after header pins were assigned by MCU pin geography: each package side fans out to the nearest header pins in parallel columns, lowest pad on the innermost column going to the farthest pin, which gives zero crossings. **Do assign connector pins to match the MCU's pin order per side before routing by hand.**
4. A TQFP-44 (12.9 mm over pads) does not fit between header rows 0.6" apart (13.5 mm between pads); the QFN-44 7x7 does, with ~2.9 mm routing channels each side. **Don't put a TQFP-44 between 0.6" header rows; use the QFN.**
5. After sync/refill the SWIG backend refused to auto-save ("changed externally") although only its own tools had written the file; `save_project force=true` was needed each time. **Do save with force after sync or refill when the only writer was this session.**
6. `run_drc`'s summary did not mention an unconnected pad, and starved-thermal items carried only the zone's corner as location. The full text report (pass `reportPath`, read it) named the pads (Y1 pad 4, J1 pad 5, C6 pad 2 unconnected). **Do read the full DRC report file for item names and the unconnected count; don't trust the summary alone.**
7. Starved thermal (min 2 spokes) hit SMD GND pads boxed in by same-net pads or nearby traces; a pad with only one possible spoke was flagged, a pad with none (connected by track) was not. Fixed by moving a trace to open a second spoke, and by moving a resistor to block the only spoke of a pad already tied by track. **Do leave about 0.9 mm on two sides of every SMD GND pad that relies on the pour, or tie it by track and leave it no spoke.**
8. A bottom-side GND pad enclosed by B.Cu traces got no pour and showed up as unconnected; fixed with an explicit trace to a GND header pin. **Do give enclosed pour-dependent pads an explicit GND track or via.**
9. Bottom-side footprints mirror pad positions; on one part `rotation 180` on B.Cu left the pads unchanged and `rotation 0` gave the wanted order. **Do read get_component_pads after every move or rotation of a bottom-side part.**
10. `check_courtyard_overlaps` reports front-vs-back overlaps that DRC does not. **Don't act on its cross-side overlaps; only same-side ones are DRC errors.**
11. Tool quirks: `add_via` needs `position.unit`; `add_zone` and `export_position_file` are "unknown command"; no tool deletes a zone (`delete_trace` by zone UUID fails); `export_pos` works for the position file. **Do use add_copper_pour, export_pos and units on every position.**

## The detailed record

Process: set_plan (schematic, erc, layout, route, drc, export; ngspice not run, nothing analog to check) → create_project → batch_add_components with TQFP symbol → batch_connect labels → ERC 0 errors / 44 library warnings → libraries registered → TQFP swapped for ATmega32U4-M (replace_schematic_component, footprint edited, EP pin 45 labelled GND) → ERC 0/0 → board sync → placement → autoroute refused (Java) → headers re-done as 2x Conn_01x12 with geography-based pinout, unused MCU pins no-connect, L LED removed → ERC 0/0 → full manual route → GND pours on both layers → DRC: 1 clearance (RESET stub 0.17 mm from NC pad 12, re-routed), 2 starved thermals (Y1 pad 4, J1 pad 5; fixed by XTAL2/C2 move and R1/R2 shift after J1 moved 0.6 mm in), 1 unconnected (C6 GND, explicit trace) → DRC 0 errors, 0 unconnected, 9 silk warnings → exports.

Key coordinates (mm, y down): U1 (10.16,14.5); J1 (10.16,3.6) rot 180; J2 x 2.54, J3 x 17.78, pin 1 at y 3.81; Y1 (8.2,22) rot 90; SW1 (8,37.2). Design rules: 0.15 mm clearance, 0.2 mm tracks, 0.6/0.3 vias; power 0.25-0.3 mm.

Files: `usb-native-small-board.kicad_pro/.kicad_sch/.kicad_pcb`, `gerbers/`, `usb-native-small-board-bom.csv`, `usb-native-small-board-pos.csv`, `usb-native-small-board-schematic.pdf`, `drc-report.rpt`, project `fp-lib-table` and `sym-lib-table`.
