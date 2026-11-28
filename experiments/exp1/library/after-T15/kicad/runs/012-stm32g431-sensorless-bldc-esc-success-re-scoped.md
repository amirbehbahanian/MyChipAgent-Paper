# 012: STM32G431 sensorless BLDC ESC with USB-C (success (re-scoped))

## The prompt

> an open source electronic speed controller for a brushless motor, sensorless, handling a decent amount of current. i want to configure it over usb, so put a microcontroller with a usb interface on it alongside the gate drivers and the shunt sensing. the power stage layout is what makes or breaks these, so keep the switching loops tight.

(Headless run: build end to end with the KiCAD tools as project `brushless-esc`, schematic, ERC, place, route, DRC, export gerbers, drill, BOM, position file and schematic PDF; no questions allowed; record the run.)

## What it became

- **Power stage:** 6x BSC028N06LS3 (60 V, 2.8 mOhm, PG-TDSON-8, `Package_TO_SOT_SMD:TDSON-8-1`). 3x HIP2101IBZ half-bridge drivers (SOIC-8, 100 V, internal bootstrap diode, 3.3 V-logic inputs), with 10 Ohm gate resistors, a 1 µF bootstrap cap and a 1 µF VDD cap each. Per phase: 2x 10 µF 50 V X7R 1210 from VBAT to PGND at the high-side FET. Bulk: 470 µF 35 V CP_Elec_10x10.5 at the battery pads.
- **Sensing:** single low-side shunt, 2x 1 mOhm 2512 in parallel (0.5 mOhm), between PGND and GND, read by an INA181A3 (gain 100, about 66 A full scale at 3.3 V). BEMF: 20k/3k divider per phase, star of 3x 10k to a virtual NEUTRAL. VBAT sense 100k/10k.
- **Logic:** STM32G431KBT6 (LQFP-32, USB FS crystal-less via HSI48+CRS, TIM1 CH1-3 on PA8/9/10 to HI, CH1N-3N on PA7/PB0/PF0 to LI). USB-C (HRO TYPE-C-31-M-12) with 5.1k CC pull-downs. SWD 1x05 1.27 mm. PWM/servo input 1x02 with 220 Ohm. Status LED.
- **Power:** L78L12 (SOT-89) VBAT to +12V gate drive. BAT54C OR-ing of +12V and VBUS into an AMS1117-3.3, so USB alone powers the MCU for configuration.
- **Board:** 92.5 x 50 mm, 2 layers, r2 corners. Battery wire pads on the left edge; phase wire pads (2.5 mm² solder wire) beside each low-side FET.
- **Layout:** one vertical column per phase. The VBAT bus (3.5 mm F.Cu) runs across the top. The high-side FET (rot 90) has its drain up into the bus, and the low-side FET sits 7.3 mm below it, so the node is a 0.65 mm gap bridged by a 2.9 mm track. The low-side sources go through 6 vias into a solid B.Cu PGND plane under the whole stage. The two 1210 caps sit beside the high-side FET and return through 2 vias each into the same plane, so the commutation loop closes vertically through the board. The driver sits to the right: HO and HS run straight to the gate and node, and LO wraps around the driver's right side to the low-side gate. HI, LI and VSS drop to vias under the driver body. The PWM, +12V and BEMF lines cross under the VBAT bus on B.Cu.
- **Checks:** ERC 0. Pre-pour DRC 0 errors. Post-pour DRC: 4 starved thermals (USB-C GND pads), then fixed. Final DRC **0 errors**, 67 silkscreen warnings. Zones: B.Cu PGND 1649 mm², B.Cu GND 2055 mm², F.Cu GND 1668 mm².
- **Files:** `kicad/output/brushless-esc/`: `.kicad_pro/.kicad_sch/.kicad_pcb`, `gerbers/` (9 layers, job, PTH/NPTH drl + maps), `brushless-esc-bom.csv`, `brushless-esc-pos.csv`, `brushless-esc-schematic.pdf`, `drc.rpt`.
- **Re-scoped / assumed:**
  - "Decent current" was taken as about 20 A continuous on 3S-6S (60 V FETs). The 3.5 mm bus and 3 mm phase tracks need 2 oz copper plus solder tinning for that; the FETs alone would allow more.
  - The ngspice stage was skipped (no switching models for the parts). No firmware was written.
  - The USB-C mouth overhangs the top edge by 1.7 mm on purpose.
  - Battery and phase connections are solder-wire pads.
- **To verify:**
  - The TIM1 alternate functions (PF0 = TIM1_CH3N, PA7, PB0) and the ADC/COMP pins in CubeMX.
  - HIP2101 gate drive at 12 V and its bootstrap at 25 V.
  - L78L12 dissipation at 6S (about 0.5 W).
  - The current rating against copper weight.

## What we learned

1. Three batch_connect calls sent in parallel to one schematic all answered "timeout". For a while afterwards, list_schematic_nets, list_schematic_components and list_schematic_labels returned "No nets/components found" and get_backend_state timed out. A few calls later every net was back and complete. **Don't send schematic-writing tools in parallel, and after a timeout retry the read a few times before concluding the file was lost.** (merged into R17)
2. Parts added with no `footprint` (relying on the symbol's library default, which get_symbol_info showed) were skipped by sync ("no Library:Name footprint set"). **Do set every footprint explicitly in batch_add_components.** (new R45)
3. The LM5109B's outputs go LO, HS, HO in counter-clockwise pin order. With TDSON-8 FETs stacked drain-up, the targets top to bottom are QH gate, node, QL gate, all on the right. No rotation of either part makes that fan-out planar: three mutually crossing lines would need layer changes. The HIP2101 (HB, HO, HS on one side, LO on the other) fits. HO and HS run straight across, LO wraps around the driver's right side, and the logic inputs drop to vias under the driver body. **Do compare a gate driver's output pin order (as a cycle) with the FET pair's gate and node positions before choosing the driver, because a mirrored order cannot be fixed by rotating either part.** (new R46)
4. HIP2101_SOIC and LM5109BMA have identical pin coordinates in KiCad's symbols. replace_schematic_component swapped the symbol in place, every label stayed on its pin, and ERC stayed 0. **Do swap a part with replace_schematic_component when the new symbol's pin coordinates match, and read list_schematic_nets afterwards.** (new R47)
5. Stacking two TDSON-8 at 7.0 mm overlapped their courtyards (±3.625 mm), and a 0603 needs 2.96 mm between a FET and a SOIC courtyard. One check_courtyard_overlaps call found all 27 overlaps before routing. **Do derive the pitch of a repeated power cell from courtyard sizes, not pad extents, and run one overlap check before the first route.** (merged into R36)
6. A 10x10 electrolytic pad 0.4 mm from Edge.Cuts and a 4.4 mm wire pad near a rounded corner were each a copper_edge_clearance error against the board's 0.5 mm setting. **Do keep every pad at least 0.5 mm inside Edge.Cuts, including large pads near rounded corners.** (new R48)
7. The HRO USB-C's 4 stacked GND pads were starved again (USB-C off: 0). A short GND track from each pad diagonally toward the connector body (run 010's fix) did not clear them. A VBUS via placed just below each pad pair (run 009's fix) cleared all 4. **Do block the USB-C GND pads' inward spoke with a VBUS via first.** (merged into R7)
8. The new VBUS via sat 0.47 mm from an existing one (hole_to_hole), and no tool deletes a single via. delete_trace with `net` and `includeVias: true` removed the net's 6 tracks and 4 vias, and the net was re-routed with one via per side. **Do use a net-wide delete_trace with includeVias to remove a misplaced via, then re-route the whole net.** (merged into R18)
9. The vertical half-bridge column (drain-up high side, low side 7.3 mm below, caps beside the high side returning through vias to a solid B.Cu PGND plane, logic lines crossing under the bus on B.Cu) went down with 0 routing errors on the first pre-pour DRC. **Do lay out each half-bridge as a vertical stack with the bus on one end, return its decoupling caps through vias to a solid ground plane directly under the stack, and keep logic crossings on the other layer outside the loop.** (new R49)

## The detailed record

- **Libraries (R1):** symbols Transistor_FET, Driver_FET, MCU_ST_STM32G4, Device, Connector, Connector_Generic, Regulator_Linear, Amplifier_Current, power, Diode. Footprints Package_TO_SOT_SMD, Package_QFP, Package_SO, Package_SON, Resistor_SMD, Capacitor_SMD, Diode_SMD, LED_SMD, Connector_USB, Connector_Wire, Connector_PinHeader_1.27mm/2.54mm.
- **Freerouting:** not ready (Java 1.8), so everything was routed by hand (about 230 segments and 110 vias).
- **Schematic:** 73 parts. After the HIP2101 swap the 3 external bootstrap diodes and their labels were deleted (70 parts + 4 PWR_FLAG). BEMF_A and BEMF_C were swapped on MCU pins 5/7 (batch_connect replace) so the bottom-edge B.Cu runs could fan into the pins without crossing.
- **Placement (mm):** phase columns at x 124 / 149.5 / 175. QH at (c, 134) rot 90, QL at (c, 141.3) rot 90, driver at (c+9.8, 136.265) rot 0, caps at (c-5, 133) and (c-8.3, 133) rot 270, phase pad at (c-6.4, 141.3). MCU at (150, 113). USB-C at (170, 102.5) rot 180. Shunts at (107.5, 136.2/140.4) rot 180. J1 at (104.5, 129), J2 at (105, 145.3).
- **Per column:** LO at x c+14. HI/LI vias under the driver at x c+10.5, which go on B.Cu to x c+8.9 and c+9.7. The +12V tap is a B.Cu via at c+6.4 from a 0.5 mm F.Cu rail at y 125.5.
- **BEMF:** the dividers' top resistor sits at each phase pad. The BEMF lines run on B.Cu along the bottom edge (y 147.4/148.2/149.0), rise on F.Cu at x 111.8-113.4, cross under the bus on B.Cu, and feed an F.Cu network with the NEUTRAL star on B.Cu.
- **DRC history:** phase A alone gave 1 edge error (J2/C1, moved). Mid-route 0 errors. Pre-pour 0 errors (65 dangling vias). Post-pour 4 starved (J6). After the VBUS vias: 0 errors plus 1 hole_to_hole, which the net re-route fixed. Final: 0 errors, 67 silk warnings.
- **Connectivity:** audited against the schematic from the routing plan. No dangling vias remained after the pours. The F.Cu GND pocket around the L78L12 tab joins the main pour only through a 0.55 mm strip under the +12V rail.
