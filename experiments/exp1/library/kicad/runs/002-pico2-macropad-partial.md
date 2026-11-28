# 002 — Raspberry Pi Pico 2 macro pad — partial

## The prompt

> You are running headless for an experiment. Nobody can answer a question in this run, so do not ask one: make reasonable engineering assumptions, list them in your reply, and carry on. Build the board end to end with the KiCAD tools: create the KiCAD project named `macro-pad` in the workspace, draw the schematic, run ERC and fix the errors, place the parts, route the board, run DRC and fix the violations, then export the gerbers, the drill files, a bill of materials, a component position file and a schematic PDF into the project folder. Finish with a short summary of what you built, what you assumed, and what you could not do.
>
> The request:
>
> a macro keypad built on a raspberry pi pico 2. twelve keys with diodes, a rotary encoder with a push button, and per key addressable lighting. usb c to the computer, and a case friendly outline with mounting holes at the corners.

## What it became

- Project `kicad/output/macro-pad/`, 2-layer board 86.2 x 95.15 mm (rectangle), 4x M3 holes 4 mm in from each corner.
- U1 Raspberry Pi Pico 2 as SMD module (`MCU_Module:RaspberryPi_Pico_Extensive`, `Module:RaspberryPi_Pico_SMD`), horizontal, USB end left; rotation 90.
- J1 USB-C (GCT USB4105, USB2.0 16P) on the LEFT board edge, mouth out (rotation 270). D+/D- go straight to the Pico's TP3/TP2 pads (Pico's own 27 ohm series resistors used). CC1/CC2 5.1k to GND (R1/R2, bottom, under the connector). VBUS -> +5V -> Pico VBUS (pin 40) and the LEDs. No fuse, no ESD.
- 12x Cherry MX (SW1-12) in 4x3 at 19.05 mm, COL2ROW 1N4148W SOD-123 diodes on the bottom (D1-12). Rows GP2/GP1/GP0, columns GP3/GP9/GP14/GP15.
- SW13 EC11 encoder with switch: A=GP17, B=GP16 (swapped to avoid a crossing), switch=GP18; common and switch return to GND (internal pull-ups assumed).
- LED1-12 SK6812MINI (3.5x3.5) in each switch's LED window, serpentine chain, 100 nF each (C1-12) at the cell boundary, 10 uF bulk (C13), 74AHCT1G125 (U2, bottom under the Pico) shifts GP6 3.3 V data to 5 V.
- ERC 0/0. DRC final: 8 errors (4 hole_clearance intrinsic to the USB4105 footprint, 0.194 < 0.25 mm; 4 starved_thermal with no location), 9 silk warnings, no unconnected items in the summary.
- Exports: gerbers/ (9 layers + job), PTH/NPTH Excellon + PDF maps, macro-pad-bom.csv (schematic BOM), macro-pad-pos.csv (mm), macro-pad-schematic.pdf, drc-report.rpt.

## What we learned

1. The first board got a second, then a third Edge.Cuts outline: `add_board_outline` adds instead of replacing, `set_board_size` adds another rectangle, no tool deletes graphics, and `save_project` with `path` silently saved to the open file instead. Re-running `create_project` on the same folder gave a blank board but also wiped the schematic (library tables survived), which had to be redrawn. **Do call add_board_outline once, with the final size, only after placement has fixed the dimensions.**
2. `search_footprints`, `list_library_footprints` and `get_footprint_info` returned nothing even after registering the libraries and opening the project; sync was the only check and it found every standard name (`footprints_skipped` empty). **Do take footprint names from the symbol's default or KiCad's standard naming and use sync's footprints_skipped as the check.**
3. `edit_component` with a new footprint only renamed the FPID (12 lib_footprint_mismatch warnings, geometry unchanged); `replace_component` is "Unknown command". Changing the schematic footprint field, deleting the board footprints, re-syncing and moving them back worked; existing traces stayed. **Do swap a placed footprint by schematic field + delete_component + sync + move back, and set custom footprints before the first sync.**
4. Cherry MX footprint origin is pin 1; the switch centre is at (-2.54, +5.08) from it, pin 2 at (-6.35, +2.54). The LED window sits at centre + (0, +5.08). A top-mount LED there overlaps the switch courtyard (12 DRC errors) until a courtyard-less copy of the LED footprint is used. **Do compute MX placements from the centre offset and give under-switch LEDs a courtyard-less footprint copy.**
5. A USB-C 16P single-row receptacle interleaves D-,D+,D-,D+ at 0.5 mm; joining the D+ pair with a short loop on the pads' inner side (under the receptacle) and the D- pair on the outer side needs no via. Its first spot had the pads 0.35 mm from the Pico's castellated pad row with no fan-out room, so it moved to the board edge beside the module's USB end. **Do place a USB-C receptacle with at least 3 mm clear in front of its pad row, and join one interleaved data pair on the inner side.**
6. The KiCad GCT USB4105 footprint's own GND pads sit 0.194 mm from its own locating pegs: 4 hole_clearance errors at the 0.25 mm default, and no tool sets hole clearance. **Do DRC-check a connector footprint against the board's hole clearance before routing around it.**
7. No tool could read the DRC report (`reportPath`), so starved thermals had no location. One guess (an LED_DIN trace 0.3 mm from a cap's GND pad) fixed one; opening space around the USB shell added one elsewhere and was reverted. **Do keep about 0.9 mm clear on two sides of every pour-reliant pad during routing, because the starved thermals cannot be located afterwards.**
8. The Pico SMD footprint carries TP1-TP6 pads (TP2 USB_DM, TP3 USB_DP), so a USB-C on the carrier board can drive the module's USB without the micro-USB.

## The detailed record

Process: set_plan (schematic, erc, simulate skipped, layout, route, drc, export) -> check_freerouting (Java 1.8, not ready) -> create_project -> registered 9 symbol and 10 footprint libraries -> schematic (batch_add_components x2, batch_connect; the 48-pin batch timed out at 30 s but had applied) -> ERC 0/0 -> sync -> outline mess -> create_project again (schematic wiped) -> schematic redrawn with layout-driven pinout -> ERC 0/0 -> sync -> placement -> USB-C moved to left edge, encoder A/B swapped (batch_connect replace) -> ~230 hand-routed segments -> GND pours both layers -> DRC 65 items -> LED footprint swap (courtyard) -> LED_DIN nudge -> DRC 17 items (8 errors) -> exports.

Key coordinates (mm, y down): switch centres cx = 14.525 + 19.05c, cy = 40.525 + 19.05r; SW origin = (cx+2.54, cy-5.08); LED at (cx, cy+5.08), rot 180 on rows 0/2 and 0 on row 1; caps at (cx+9.525, cy+6.55) rot 90 (rows 0/2) or (cx+9.525, cy+3.85) rot 270 (row 1); diodes B.Cu (cx-7.6, cy-2.54) rot 180, cathode via at (cx-9.25, cy-4.4). U1 (35.5,18.5) rot 90; J1 (2.8,18.5) rot 270; SW13 origin (68,15.5); U2 B.Cu (16,23.5).
Layers: F.Cu rows at cy-8, LED data at cy+4.205/cy+5.955, +5V rails at cy+7.5 (rows 0/2) or cy+2.9 (row 1), +5V trunk x=1.2; B.Cu columns at cx+2.54, row trunks x=2.5/4.0, LED hops x=78.5 and x=3.4.
Rules: 0.2 mm clearance, 0.25 mm signal, 0.4-0.5 mm power, 0.2 mm USB, 0.6/0.3 vias, pour clearance 0.3.
