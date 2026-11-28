# 003 — MGM240P Matter board in Arduino Uno form, CH340C USB-serial — partial

## The prompt

> You are running headless for an experiment. Nobody can answer a question in this run, so do not ask one: make reasonable engineering assumptions, list them in your reply, and carry on. Build the board end to end with the KiCAD tools: create the KiCAD project named `matter-board-for-arduino-tooling` in the workspace, draw the schematic, run ERC and fix the errors, place the parts, route the board, run DRC and fix the violations, then export the gerbers, the drill files, a bill of materials, a component position file and a schematic PDF into the project folder. Finish with a short summary of what you built, what you assumed, and what you could not do.
>
> The request:
>
> an mgm240 module board set up so i can program it from the arduino tools. usb with a serial converter, the regulator, a bootloader button and the standard headers. it should look familiar to someone who has only ever used an arduino.

## What it became

- Project `kicad/output/matter-board-for-arduino-tooling/`, 2 layers, Arduino Uno outline 68.58 x 53.34 mm, Uno header positions: POWER 1x8 (NC, IOREF=3V3, RESET, 3V3, 5V, GND, GND, VIN=NC), ANALOG 1x6 (A0-A5), DIGITAL 1x8 (D0-D7) and 1x10 (D8-D13, GND, AREF=NC, SDA, SCL). Three M3 holes (two at Uno spots, one moved).
- U1 MGM240P on a **placeholder** symbol and footprint drawn in this run (`matter.kicad_sym`, `matter.pretty/MGM240P_Placeholder_15x12.9mm`): 36 perimeter pads at 0.8 mm, antenna end at +x by the board edge, GND pour notched under the antenna. The pin numbering and land pattern are not the Silicon Labs datasheet's; there was no library part and no datasheet in the session.
- U2 CH340C (SOIC-16) run at 3.3 V (V3 tied to 3V3 through R4 0R to avoid a power_out vs power_out ERC clash), TXD/RXD to D0/D1 like an Uno, DTR → 100 nF → RESET auto-reset with a 10k pull-up. J1 micro-B (Molex 105017), F1 500 mA polyfuse, U3 AMS1117-3.3 with 10 uF / 22 uF, SW1 RESET, SW2 BOOT (PA03 to GND), power LED, L LED on D13, J6 1x5 SWD header for the first Gecko bootloader flash.
- ERC 0/0 at the first run. Placement DRC: 14 errors (courtyards, a USB shield 0.31 mm from the edge), all fixed by moving parts. Hand routing (Freerouting not ready), GND pours on both layers.
- Final DRC: 1 error (starved thermal on an F.Cu GND pad that could not be located), 12 silkscreen warnings. The DRC reported no clearance, short or unconnected errors, but per R6 the summary may not show every unconnected item.
- Exports: gerbers/ (9 layers + job), PTH/NPTH Excellon + PDF maps, BOM CSV, position CSV (mm), schematic PDF.
- Partial because the module footprint and pinout are placeholders that must be replaced before fabrication, and one DRC error remains.

## What we learned

1. batch_connect timed out after 30 s, yet the next call's result said 117 labels were placed, and list_schematic_nets showed all 36 nets complete. **Do check list_schematic_nets after a batch_connect timeout before redoing it; the labels may already be written.**
2. On B.Cu, a 0805 cap gave identical pad positions at rotation 0 and 180 (pin 1 stayed on the same side). Moving the via to the pin was cheaper than fighting the rotation. This sharpens R8.
3. The first starved thermal was a 0.5 mm module GND pad with a signal trace 0.45 mm above it, same-net neighbour pads 0.3 mm away and the antenna keep-out beside it. Moving the trace to 1.05 mm from the pad edge cleared it. The fix that cleared it gave the pad a fill strip at least 0.5 mm past the pad edge plus clearance, which suggests a thermal gap of about 0.5 mm. This sharpens R7.
4. delete_trace with net + layer also removed that net's short pad-to-via stubs at the far end of the board, which this run had not meant to touch. **Do re-route every segment of a net on that layer after a net-wide delete_trace, not only the part being changed.**
5. get_board_2d_view returned about 166 k characters whatever width, height or format was asked for, so it could never be viewed inline, and the saved file could not be read. **Don't plan on get_board_2d_view to locate a DRC item; it cannot be read back in this IDE.**
6. A micro-B on the left edge (rot 270) gives D- above D+, while a SOIC-16 CH340 on its right has UD+ above UD-. The crossing cost one via pair. **Do compare the pin order of a connector and the IC it feeds on the facing sides before placement; a reversed pair costs a via swap or a rotation.**
7. No library had the module (search_symbols "MGM240" empty, RF_Module has none). Drawing a placeholder let the flow finish, but the result is not fab-ready. **Don't call a board done when a key part's footprint was drawn without its datasheet; name it Placeholder and record the run as partial.**
8. A DRC before the pour (traces only) found 0 clearance errors, so every error after that came from the pour. **Do run DRC once before adding pours, so pour problems (starved thermals) are separated from routing errors.**

## The detailed record

Process: set_plan (schematic, erc, simulate [skipped: nothing analog to check], layout, route, drc, export) → create_project → check_freerouting (Java 1.8, not ready) → registered 8 symbol libs + 11 footprint libs (R1) → create_footprint/create_symbol for the MGM240P placeholder and registered `matter` libs → batch_add_components (28) → batch_connect (timed out, labels present) + no-connects → ERC 0/0 → sync (27 footprints, none skipped), save force → design rules 0.15 clearance / 0.2 track / 0.6-0.3 via → placement with pad readbacks → outline once (R11) → placement DRC fixes → hand routing (~120 segments, ~20 vias) → pre-pour DRC (0 errors, 4 dangling GND vias) → add_copper_pour F.Cu + B.Cu with antenna notch, clearance 0.25 → DRC 2 starved → D0/D1 turns moved up (→1) → D+ via moved, A2-A5 turns moved down + GND via under pads 34-36 (still 1) → exports.

Key coordinates (mm, KiCad y down, board 100..168.58 x 100..153.34): U1 (159,126); U2 CH340C (112.5,116); J1 (102.7,117.5) rot 270; F1 on B.Cu (106,111.8); U3 (107,105) rot 90; J4 pin1 (163.5,102.54) rot 270, J5 pin1 (141.656,102.54) rot 270, J2 pin1 (127.94,150.8) rot 90, J3 pin1 (150.8,150.8) rot 90, J6 pin1 (148,140) rot 270. Layer plan: F.Cu for the module fan-out (nested L's), RESET and 3V3 trunk (y 127.6); B.Cu for the UART runs to D0/D1 (y 106/107), +5V (x 117.2, then y 152.4 under the POWER header), 3V3 to the J2 and J6 pins, DTR.

Unresolved: one starved_thermal on F.Cu, location given only as the zone corner (100,100). Suspects not yet ruled out: the J1 micro-B shield SMD pads (each boxed by sibling pads and the board edge) and pads boxed by close same-net pads.
