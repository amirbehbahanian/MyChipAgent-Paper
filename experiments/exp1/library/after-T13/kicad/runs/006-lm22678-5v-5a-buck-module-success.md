# 006: LM22678 5 V / 5 A buck module (success)

## The prompt

> a 5 volt buck module using one of those simple switcher chips, good for up to 5 amps. screw terminals in and out, a decent inductor, and enough copper under the chip to get the heat out.

(Run headless: build end to end with the KiCAD tools, create project `simple-switcher-5-volt-module`, schematic, ERC, place, route, DRC, export gerbers, drill, BOM, position file, schematic PDF; no questions allowed.)

## What it became

- **U1** LM22678TJ-5 (TI SIMPLE SWITCHER, 5 A, fixed 5 V, 500 kHz, 4.5-42 V in), `Package_TO_SOT_SMD:TO-263-7_TabPin8`.
- **L1** 10 µH, Bourns SRP1245A-100M class (≈9 A sat), `Inductor_SMD:L_Bourns_SRP1245A`. Ripple ≈0.8 A p-p at 24 V in.
- **D1** B560C 5 A 60 V Schottky, `Diode_SMD:D_SMC`.
- Input: C1, C2 10 µF 50 V X7R 1210, C4 100 nF 0603, C3 100 µF 50 V electrolytic (CP_Elec_10x10).
- Output: C6, C7 47 µF 10 V X7R 1210, C8 220 µF 10 V polymer (CP_Elec_8x10).
- C5 10 nF bootstrap. R1 1 k + D2 green 0603 power LED.
- J1, J2 Phoenix MKDS 1,5/2-5,08 horizontal screw terminals, wire entry facing the board edges.
- 4x M3 NPTH holes. Board 80 x 44 mm, 2 layers.
- EN (pin 7) and NC (pin 5) are no-connect. EN relies on the part's internal pull-up, **which must be checked against the datasheet**.
- Heat: the 9.4 x 10.8 mm tab pad holds 16 GND vias (4x4, 2 mm pitch) into a full B.Cu GND pour. F.Cu is a GND pour around everything, with 5 more vias beside the tab.
- Routing: SW, VIN and VOUT as 2.5-3 mm tracks on F.Cu. FB is sensed at J2 by a 0.5 mm track around the bottom edge. BOOT makes the board's only layer change: two vias and a short B.Cu hop under the VIN line.
- ERC 0. DRC 0 errors, 14 warnings (silk, plus "MountingHole_3.2mm not found" on each hole).
- Files are in `kicad/output/simple-switcher-5-volt-module/`: `gerbers/` (9 layers + job, PTH/NPTH drill + PDF maps), `-bom.csv`, `-pos.csv`, `-schematic.pdf`, `drc.rpt`.
- Not done: no ngspice run (no LM22678 switching model available), no thermal run (not requested).

## What we learned

1. A DRC run after routing and before the pours, with every GND pad still unconnected, reported no unconnected items at all. **Don't expect run_drc to report unconnected pads; audit every net by geometry (R27).**
2. Phoenix MKDS horizontal terminals have an asymmetric courtyard (−5.755/+5.145 mm across the pin row). Calling check_courtyard_overlaps with a trial `board_outline` showed which way each rotation faces: rot 90 puts the wire side to −x, rot 270 to +x. **Do probe a connector's body extent with check_courtyard_overlaps and a trial outline before fixing the board outline.**
3. add_mounting_hole writes `MountingHole:MountingHole_3.2mm`, which is not in the library (one lib_footprint_issues warning per hole). In check_courtyard_overlaps its bbox spans about 20 mm of text, which gave false overlaps; DRC flagged none. **Don't move parts for overlaps against add_mounting_hole holes from check_courtyard_overlaps; let DRC judge.**
4. get_component_pads reports pad size in footprint orientation. A 1210 at 270 still read 1.15 x 2.7, but on the board it is 2.7 wide. **Do swap the reported pad x/y for parts rotated 90/270 when checking clearances.**
5. The TO-263-7 pin order (SW, VIN, BOOT, GND, NC, FB, EN) forces one crossing between BOOT/SW and VIN. Giving the via hop to the low-current BOOT net kept every power path on one layer. **Do give the via hop to the low-current net when a regulator's pin order forces a crossing.**

## The detailed record

- Libraries registered per R1: symbols Regulator_Switching, Device, Connector, Connector_Generic, power. Footprints Package_TO_SOT_SMD, Capacitor_SMD, Resistor_SMD, Diode_SMD, Inductor_SMD, TerminalBlock_Phoenix, LED_SMD, MountingHole.
- search_symbols "LM2678" found nothing. "LM2" in Regulator_Switching listed LM22678TJ-5 (5 A).
- Freerouting not ready (Java 1.8), so everything was routed by hand (R2).
- batch_add_components + batch_connect (36 labels) and 2 no-connects gave ERC 0. list_schematic_nets showed 6 nets, all as intended.
- Sync: 15 footprints, none skipped. The auto-save was refused, so save_project force was used (R5).
- Key coordinates: U1 at (130,125), leads at x 122.35, tab (131.5,125). SW runs up x 122.35 to y 108, then along y 108 to L1 pin 1 (141.45,108). D1 cathode sits on the SW vertical, and its anode runs a 2.5 mm track into the tab. The VIN line along y 122.46 picks up C2/C4/C1 stubs and drops to C3 at x 107.3. The VOUT bus runs along y 108 from L1 pin 2 to J2 pin 1 (170,108).
- Pre-pour DRC: 0 errors. Post-pour DRC: 0 errors, 14 warnings, no starved thermals.
- Zones: F.Cu GND filled 2680 mm², B.Cu GND 3311 mm².
- To verify before fabricating: the EN pin behaviour when left open, output-cap ESR/stability against the LM22678 datasheet, the inductor part number, and the electrolytic voltage ratings against the real input range (7-36 V assumed).
