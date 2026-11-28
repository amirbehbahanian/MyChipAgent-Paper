# 004 — RP2040 thumbnail board, USB-C, castellated edges, QSPI flash, crystal — partial

## The prompt

> You are running headless for an experiment. Nobody can answer a question in this run, so do not ask one: make reasonable engineering assumptions, list them in your reply, and carry on. Build the board end to end with the KiCAD tools: create the KiCAD project named `thumbnail-rp2040-board` in the workspace, draw the schematic, run ERC and fix the errors, place the parts, route the board, run DRC and fix the violations, then export the gerbers, the drill files, a bill of materials, a component position file and a schematic PDF into the project folder. Finish with a short summary of what you built, what you assumed, and what you could not do.
>
> The request:
>
> the same tiny board but with an rp2040, dual core at 133 megahertz. usb c, castellated pads, external qspi flash and a crystal. the qspi flash traces are short and fast, so they need care despite the board being simple.

## What it became

- Project `kicad/output/thumbnail-rp2040-board/`, 2 layers, 21 x 38 mm (100..121 x 100..138 in board coords). "The same tiny board" matched no earlier run, so this size was an assumption.
- U1 RP2040 (KiCad `MCU_RaspberryPi:RP2040`, QFN-56 7x7) at (110.5,122.5), rotation 0. U2 W25Q32JVZP 4 MB QSPI flash (WSON-8 6x5) at (106,113.3) rot 90, just above the QSPI corner. Y1 12 MHz 3225 crystal with 15 pF caps and 1k XOUT resistor. U3 AP2112K-3.3 LDO. J1 HRO TYPE-C-31-M-12 at the top edge, rot 180, with 5.1k CC pull-downs and 27R series resistors on D+/D-. SW1 BOOTSEL (PTS810) with 1k to QSPI_SS.
- Castellations: own footprints `thumbnail.pretty/Castellated_1x09_P2.54mm` and `_1x03_` (1.0 mm plated holes, 2.4 x 1.6 pads, centred on the edge). Left J2: GP0-GP7, GND. Right J3: VBUS, GND, 3V3, GP29-GP24. Bottom J4: SWCLK, SWDIO, RUN.
- QSPI: all six nets on F.Cu, no vias, 0.2 mm, 5-16 mm long, over solid B.Cu GND (no B.Cu trace crosses under them). The near flash row (SS, SD1, SD2) drops straight to U1 pins 56-54; the far row (SD0, SCLK, SD3) wraps round the flash's right side in nested L's to pins 53-51. No crossings.
- Decoupling cut to fit: 3 x 100 nF IOVDD (pins 10, 22, 33), 1 uF + 100 nF on DVDD, 10 uF on the LDO output, 100 nF on the flash. Three caps (C6, C7, C10) were deleted from the schematic for space; that is below Raspberry Pi's minimal design.
- ERC 0/0 first time. Final DRC: 0 clearance, 0 unconnected in the summary, 0 starved thermals; 21 copper_edge_clearance errors, one per castellated pad (intended; no tool sets KiCad's castellated pad property); 35 silk warnings.
- Exports: gerbers/ (9 layers + job), PTH/NPTH Excellon + PDF maps, BOM CSV, position CSV (mm), schematic PDF.
- Partial because DRC is not clean (the 21 castellation items need the pad property or a waiver, and the fab must be told the edge holes are castellated) and decoupling is below the reference design.

## What we learned

1. set_design_rules reported min track 0.15 / clearance 0.15 and get_design_rules echoed them, but run_drc kept reporting "board setup constraints min width 0.2000" and "clearance 0.2000" after saving. The DRC reads the project file's rules, and no tool writes them. **Don't rely on set_design_rules to lower min width or clearance; route at 0.2 mm / 0.2 mm, which still fits a 0.4 mm-pitch QFN exactly.**
2. With 0.2/0.2, 45-degree fan-outs from 0.4 mm-pitch pins need their diagonal lines (y - x = c) at least 0.57 apart in c, and the first diagonal must also clear the next pin's pad corner: the RUN fan-out came 0.15 mm from unused pin 27 until every bottom fan-out turned 0.25 mm lower. **Do check a QFN fan-out diagonal against the neighbouring pad corner, not only against the neighbouring trace.**
3. Traces routed to a castellated pad's centre on the edge added one copper_edge_clearance error each (19 extra). Ending them 0.7 mm inside the edge, still inside the pad, cleared them. **Do end every trace into an edge pad at least 0.6 mm inside the board edge.**
4. The two GND castellations (half the pad off-board) were starved thermals on both layers (1 of 2 spokes), with the location given only as the zone corner. A short track from each pad into the pour on each layer cleared both. **Do tie edge GND pads into the pour with a track on each layer.**
5. A custom castellated footprint made with create_footprint gives one copper_edge_clearance error per pad, because the tool cannot set the castellated property. **Do expect one edge-clearance error per castellated pad, and list them as intended in the report and to the fab.**
6. 0402/0603 parts at rotation 90 put pad 1 at +y (below); at 270 pad 1 is above. A 4-pad 3225 crystal at 270 puts pin 1 top-left and pin 3 bottom-right. **Do read get_component_pads after the first rotation of each footprint type, and choose 90 or 270 by where pad 1 must face.**
7. batch_connect timed out again yet every net was there (R17 held).

## The detailed record

Process: set_plan (schematic, erc, simulate [skipped: nothing analog], layout, route, drc, export) → create_project → search (RP2040 not found until libs registered) → check_freerouting (Java 1.8, not ready) → registered 8 symbol libs + 8 footprint libs + own `thumbnail.pretty` → batch_add_components (30) → batch_connect (timeout, nets complete) → 19 no-connects → ERC 0/0 → sync (28 footprints, 0 skipped), save force → placement with pad readbacks → deleted C6/C7/C10 from schematic and board → outline once → placement DRC (9 courtyards, 1 clearance → fixed by moves) → QSPI first at 0.15 (19 track_width errors, rules not applied) → rerouted at 0.2 → GPIO fans, USB, power, SWD, crystal, ~45 vias → pre-pour DRC (1 clearance at pin 27, 19 edge traces) → fixed → GND pours both layers, refill, save force → DRC 2 starved → edge GND ties → DRC 21 (castellations only) → exports.

Key coordinates (mm): U1 (110.5,122.5); U2 (106,113.3) r90; J1 (113,103.5) r180, pads y 107.545; U3 (117,112.2) r180; Y1 (107.5,131) r270; J2 pad1 (100,112.8) step 2.54; J3 pad1 (121,107.33) step 2.54; J4 pad1 (112.7,138) r90 step 2.54 in x. Power topology: +3V3 trunk on B.Cu around the right, bottom and left edges (x 116.6, y 134.8, x 105.0), with a branch under U1 (x 110.9) for pins 48/49/22; +1V1 on B.Cu under U1 (x 112.1); VBUS bridge on B.Cu at y 109.2; B.Cu otherwise GND, solid under the QSPI region (x 104-110, y 108.9-119).

Unverified: the DRC summary showed no unconnected items, but R6 says it can omit them and the report file could not be read. The castellated property, the trimmed decoupling, and the WSON exposed-pad orientation (traces end inside the EP in either orientation) should be checked in the KiCad GUI before fab.
