# 007: TPS61089 4 A synchronous boost module (success (re-scoped))

## The prompt

> a synchronous boost module rated at 4 amps, and i care about efficiency, so it should be around 96 percent. that means a synchronous part with no diode drop, a low resistance inductor, and copper wide enough that the board is not the loss.

(Run headless: build end to end with the KiCAD tools, create project `high-current-synchronous-boost`, schematic, ERC, place, route, DRC, export gerbers, drill, BOM, position file, schematic PDF; no questions allowed.)

## What it became

- **Re-scoped operating point (assumed):** VIN 7-8.4 V (2S Li-ion) to VOUT 9 V at 4 A (36 W). The TPS61089 switch is 7 A, so 4 A out is only honest at a modest step-up ratio: about 5.4 A average and about 6.1 A peak inductor current at 7 V in.
- **U1** TPS61089 (TI synchronous boost with integrated low- and high-side FETs, no diode), `Package_DFN_QFN:Texas_VQFN-RNR0011A-11`.
- **L1** 2.2 µH Bourns SRP1245A-2R2M class (DCR a few mΩ, Isat far above 7 A), `Inductor_SMD:L_Bourns_SRP1245A`.
- Input: C1-C3 22 µF 25 V X7R 1210, C4 100 nF at the VIN pin. Output: C7-C10 22 µF 25 V X7R 1210, C11 100 nF straight across the VOUT/GND pins.
- C5 100 nF BOOT, C6 2.2 µF VCC. R1 301 k FSW (to SW), R2 100 k ILIM, R3/R4 280 k / 43.2 k FB (9.07 V at a 1.212 V reference), R5 33 k + C12 4.7 nF + C13 22 pF compensation. R6 100 k EN pull-up to VIN.
- J1/J2 Phoenix MKDS 1,5/2-5,08 horizontal terminals, both on the left edge, wire side -x (rotation 90). 2x M3 NPTH on the right edge. Board 45 x 38 mm, 2 layers.
- Copper: VIN bus 4 mm, VOUT bus 4 mm with a 2.5/1.5 mm trunk, SW 1.1 to 2 to 3 mm, all on F.Cu. F.Cu GND pour (1158 mm²) and a full B.Cu GND pour (1570 mm²), with 13 GND vias.
- ERC 0. DRC 1 error: drill_out_of_range on the 0.2 mm hole that the TI footprint itself puts in the SW pad (the project minimum is 0.3 mm). It is intended, but the fab must drill 0.2 mm. Also 26 warnings (silk, plus 2 mounting-hole library warnings, R31).
- Files are in `kicad/output/high-current-synchronous-boost/`: `gerbers/` (layers, job, PTH/NPTH drill + PDF maps), `-bom.csv`, `-pos.csv`, `-schematic.pdf`, `drc.rpt`.
- **Not done / to verify:** the 96 % efficiency is not verified: no ngspice run, because there is no TPS61089 model and an invented one would fake the number. My own loss arithmetic says about 0.9 W, about 97.5 %, but it is not a measurement. Check R1 (FSW), R2 (ILIM) and the compensation against the TPS61089 datasheet or WEBENCH. They were chosen from memory of the TPS6108x family. The nearest 22 µF output cap is about 6 mm from the VOUT pin; only the 100 nF sits at the pins.

## What we learned

1. set_design_rules echoed minThroughDrill 0.2, yet run_drc still flagged the 0.2 mm hole against 0.3 mm. This extends R22 from width and clearance to hole size. **Don't rely on set_design_rules for hole size either; report a footprint's intrinsic small hole as intended.**
2. The TI VQFN-RNR footprint carries its own 0.2 mm via in the SW pad, below the project's 0.3 mm minimum. That is one drill_out_of_range error that no routing can fix. **Do DRC-check a power IC's library footprint for intrinsic holes and clearances before routing (as R16 says for connectors).**
3. The VOUT and GND pins sit 0.7 mm apart. Both left the pads as 0.45 mm stubs and then turned into 0.6 mm diagonals. At the bend the two 0.6 mm round ends were 0.1 mm apart, and a 0.6 mm end sat 0.175 mm from the other pin's stub. Also, a 2.5 mm segment's round end came within 0.17 mm of a via. Keeping the diagonals at 0.45 mm (pad width) until they diverged, and starting the 2.5 mm segment further from the via, cleared all four. **Do count a track's round end (radius = half width) at every bend and end when checking clearance, and keep exit tracks at pad width until neighbouring nets have diverged.**
4. On the TPS61089, VIN (pin 9) and EN (pin 7) straddle ILIM (pin 8), so EN tied straight to VIN would have needed a crossing. Giving EN its own net through a 100 k pull-up let each pin fan out on its own. **Do look for same-net pins separated by another pin on a fine-pitch IC before finishing the schematic, and give one of them its own net (a pull-up or a 0 Ω) so that each escapes separately.**
5. A thin sense track ended 2.05 mm from the centre of a 4 mm track's round end (radius 2). It was only touching by its own width, so a joining segment to the wide track's centreline was added. **Do end a track at another track's centreline, not near its edge (sharpens R27).**

## The detailed record

- Libraries registered per R1: symbols Regulator_Switching, Device, Connector, Connector_Generic, power. Footprints Package_DFN_QFN, Capacitor_SMD, Resistor_SMD, Inductor_SMD, TerminalBlock_Phoenix, MountingHole. search_symbols "TPS61088"/"boost" found nothing; listing Regulator_Switching.kicad_sym found TPS61089 (no TPS61088 in KiCad 10's library).
- Freerouting not ready (Java 1.8), so everything was routed by hand (R2). About 45 segments.
- U1 at (130,100), rotation 180. That puts VOUT/GND up, SW down, and EN/ILIM/VIN/BOOT on the left (x 128.825), with COMP/FB/VCC/FSW on the right (x 131.175, 0.5 mm pitch). All four right-side signals leave in parallel 0.25 mm tracks: COMP turns up first, FSW down first, VCC down at x 133.9, and FB runs straight to R4/R3.
- SW: a 1.1 mm stub, then 2 mm, then a 3 mm diagonal to L1 pad 2 at (132.55,112). C5 (BOOT) and R1 (FSW) tie into it with 0.6 mm stubs.
- VIN: a 4 mm bus at y 112 from J1 to L1 pad 1. A 0.5 mm tap at x 121.6 feeds C4 and pin 9, and a 0.3 mm branch feeds R6 (EN pull-up).
- VOUT: pin 6 to C11, then a 1.5 mm trunk, a 2.5 mm trunk and a 4 mm bus at y 91 to J2, with C7-C10 hanging below (pad 1 up, rotation 270). The FB sense tap runs from R3 around the right side.
- Rotations per R25: 0603 and 1210 at 90 put pad 1 at +y, so 270 was used wherever pad 1 had to face up.
- Pre-pour DRC: 4 clearance errors (lesson 3) plus the drill error; after the fix only the drill error was left. Post-pour: no starved thermals, no new errors.
- Simulation stage skipped (no controller model). No FreeCAD, openEMS or Elmer stages: not asked for.
