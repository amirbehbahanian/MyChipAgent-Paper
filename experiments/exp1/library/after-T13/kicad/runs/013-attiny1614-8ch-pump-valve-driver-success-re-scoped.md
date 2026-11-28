# 013: ATtiny1614 8-channel pump/valve driver with 1S boost (success (re-scoped))

## The prompt

> a board that drives four small air pumps and four solenoid valves for a soft robot. each one individually controlled with flyback protection, running off a lithium battery through a boost converter because the pumps want more voltage than the cell gives. a microcontroller sequences them.

(Run headless: build end to end with the KiCAD tools, create project `soft-robot-air-pump-driver`, schematic, ERC, place, route, DRC, export gerbers, drill, BOM, position file, schematic PDF; no questions allowed.)

## What it became

- **Assumed:** 1S Li-ion (3.0-4.2 V, protected cell) in on a Phoenix MKDS 2-way terminal; pumps and valves are 6 V parts, each ≤ 0.5 A, total load ≈ 2 A continuous. The 6 V rail ("VM") is set by the FB divider and can be changed with R3.
- **Boost:** U2 TPS61089 (synchronous, 7 A switch) 1S → 6 V. L1 2.2 µH SRP1245A, C1/C2 22 µF 1210 + C3 100 nF in, C6-C8 22 µF 1210 + C9 100 nF out, C4 BOOT, C5 VCC, R1 301 k FSW, R2 150 k ILIM, R3/R4 200 k/49.9 k (6.07 V at 1.212 V ref), R5 33 k + C10 4.7 nF + C11 22 pF comp. EN from the MCU (PB1) with R6 100 k pull-down, so the boost stays off until firmware enables it.
- **MCU:** U1 ATtiny1614-SS (SOIC-14) straight off VBAT, C12 100 nF. 8 outputs (pumps PA7/PA6/PA5/PA4, valves PB0/PA1/PA2/PA3), PB2/PB3 UART, UPDI. J10 1x05 header: GND, VBAT, TXD, RXD, UPDI.
- **Channels (x8):** AO3400A low-side (SOT-23), 100 Ω gate R, 100 k gate pull-down, SS14 flyback across each JST-PH 2-pin load connector (pin 1 VM, pin 2 drain). Pumps J2-J5 on the top edge, valves J6-J9 on the bottom edge.
- **Board:** 86 x 54 mm, 2 layers, 4x M3 (one moved off the corner to clear the battery terminal). Footprint `pump_driver:Texas_VQFN-RNR0011A-11_NoVia` (library copy without the 0.2 mm SW via).
- **Results:** ERC 0/0. Pre-pour DRC 0 errors. Final DRC 0 errors, 43 silk warnings. ngspice: drain peak 6.32 V at turn-off of a 0.5 A R+L load (clamped 0.32 V above VM), on-drop 5.7 mV (generic models).
- **Files** in `kicad/output/soft-robot-air-pump-driver/`: `gerbers/` (9 layers, job, PTH/NPTH drill + PDF maps), `-bom.csv`, `-pos.csv`, `-schematic.pdf`, `drc.rpt`.
- **To verify:** the FSW, ILIM and compensation values come from memory of the TPS6108x family; check them against the datasheet or WEBENCH. The no-via footprint copy keeps the numbered pads exactly but drops the library's unnumbered sub-pads (likely paste or shape pads); check the copy against TI's land pattern. Firmware is not written. Load voltage and current are assumptions.

## What we learned

1. The TI VQFN-RNR footprint again carried a 0.2 mm via in the SW pad (Run 007 shipped it as one intended drill error). This time, before placement, its numbered pads were read with get_component_pads and copied with create_footprint into a project `.pretty`. The copy was registered and set in the schematic field, U2 was deleted and re-synced (R13), and the final DRC had 0 drill errors. **Do copy a power IC's footprint without its sub-minimum via before placing, rather than shipping the drill error.**
2. A virtual check_courtyard_overlaps with every part in `positions` reported 21 overlaps; after fixing them, a second virtual call reported 0. Even so, the real check run after the moves found one more overlap, an M3 hole against the battery terminal. **Do run check_courtyard_overlaps once more without `positions` after all the moves.**
3. The 8 channels were laid out as two mirrored rows (pumps above and valves below the MCU). The SOIC-14 was rotated 270 so that one pin row faced each bank, and the channels were mapped to pins in x order. Each side used two lane heights, with the outer columns on the lane nearer the MCU and the inner columns on the lane nearer the gate resistors. This gave zero crossings. UART, UPDI and EN dropped to vias inside the SOIC body or just past the pad row ends, with B.Cu lanes ordered to match the header's pin order. **Do rotate a SOIC MCU so each pad row faces one bank of repeated channels, assign pins in column order with two lane heights, and send the leftover pins down through the body.**
4. The 6 V load rail ran as a 1.5 mm B.Cu bus 2.3 mm inside each row of THT JST connectors and tapped each pin 1 through the THT pad. All per-channel F.Cu tracks (VM to diode, drain to pin 2) then stayed on the top layer without crossing the bus. A single 1 mm F.Cu trunk joined the two buses. **Do run a shared supply bus on the back layer just inside a row of THT connectors and tap each connector by its THT pin.**
5. The J10 header's pin order was changed after the first sync by batch_connect with replace, then a re-sync. The re-sync updated the pad nets in place (get_component_pads confirmed it), with no delete needed. (Consistent with R30.)

## The detailed record

- Libraries registered per R1: symbols Device, Connector_Generic, Mechanical, MCU_Microchip_ATtiny, Regulator_Switching, Transistor_FET, Diode, power; footprints Capacitor_SMD, Resistor_SMD, Inductor_SMD, Package_SO, Package_DFN_QFN, Package_TO_SOT_SMD, Diode_SMD, Connector_JST, Connector_PinHeader_2.54mm, TerminalBlock_Phoenix, MountingHole, plus project `pump_driver.pretty`. First ERC showed 137 library warnings; after registering, it was 0.
- Freerouting not ready (Java 1.8), so the board was hand-routed. About 200 segments and about 45 vias, all coordinates planned first (R38).
- Column pitch 8 mm at x = 153/161/169/177. Top row: J (y 104), D rot 270 (K up), Q rot 90 (drain up), Rpd rot 180 to the left of the gate, Rg rot 90 below the gate. Bottom row mirrored about y 126.7: D rot 90, Q rot 270, Rpd rot 0 to the right, Rg rot 270. Courtyards measured by the virtual check: SOT-23 at ±1.745 x ±1.975 (rot 90), D_SMA at ±1.795 x ±3.545 (rot 90/270), 0603 R at ±1.525 in x.
- U1 at (165.4,126.7) rot 270: pins 1-7 on top running right to left, pins 8-14 on the bottom running left to right. CTRL lanes at y 121.7/122.4 (top) and 131.0/131.7 (bottom).
- U2 at (135.5,111) rot 90: SW faces L1 (horizontal, 2 mm SW track); VOUT/GND exit right to C9, then C6-C8 in a row at 3.3 mm pitch. The FB divider sits beside the pin; R3's VM comes by a two-via B.Cu hop (R33). EN comes from the MCU on B.Cu around the J10 area.
- DRC: pre-pour 0 errors (29 dangling GND vias), post-pour 0 errors / 43 silk warnings. No starved thermals, because every GND pad was track-tied to a via (R7).
- ngspice stage: see the ngspice run 001. No FreeCAD, Elmer or openEMS: not asked for.
