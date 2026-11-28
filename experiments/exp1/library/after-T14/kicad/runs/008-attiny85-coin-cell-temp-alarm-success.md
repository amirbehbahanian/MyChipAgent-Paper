# 008: ATtiny85 coin-cell temperature alarm (success)

## The prompt

> a tiny attiny board with a temperature sensor and a buzzer that goes off above a threshold i set with a trimmer. it runs off a coin cell, so it should sleep between readings and only wake up once a second.

(Headless run: build end to end with the KiCAD tools as project `temperature-alarm-buzzer`, ERC, place, route, DRC, export gerbers, drill, BOM, position file and schematic PDF; record the run.)

## What it became

- **Parts (10):** U1 ATtiny85-20S (SOIC-8 5.3 mm), BT1 CR2032 in Keystone 3034 SMD holder, TH1 10k B3950 NTC 0603, R2 10k 0603 divider, RV1 10k Bourns 3296W trimmer, BZ1 TDK PS1240 piezo transducer (driven directly, no transistor), C1 100 nF 0603, C2 10 µF 0805, R1 10k reset pull-up, J1 2x03 ISP header.
- **Pin plan:** PB0/PB1 (pins 5/6) drive the piezo in antiphase (Timer1 OC1A and its complement, 6 V p-p from 3 V); PB2/ADC1 (pin 7) reads the NTC divider; PB3/ADC3 (pin 2) reads the trimmer wiper; PB4 (pin 3) is SENSE_PWR, which powers the divider and the trimmer only while a reading is taken, so they draw nothing during sleep. The NTC divider sits on SCK and the piezo on MOSI/MISO, so the ISP header shares them. The trimmer wiper was kept off SCK because at its end stop it would short SCK to GND.
- **Wake once a second:** this is firmware. The watchdog interrupt at its 1 s prescaler, power-down sleep, ADC off between reads. No firmware was written (out of scope for the KiCAD tools).
- **Board:** 51 x 27.5 mm, 2 layers, rounded corners. The holder is on the left and the logic on the right. GND pours on both layers, a 0.3 mm VBAT trunk along the top edge, 0.25 mm signals, 5 signal/GND vias plus 4 stitching vias.
- **Checks:** ERC 0 errors / 0 warnings, after fixing one wrong footprint name. DRC 0 errors, 5 silkscreen warnings (reference text against U1's outline), left as cosmetic. A pre-pour DRC was also 0 errors. Every net was audited against the schematic.
- **Files:** `kicad/output/temperature-alarm-buzzer/`: `.kicad_pro/.kicad_sch/.kicad_pcb`, `gerbers/` (9 layers, job file, `.drl`, drill map PDF), `temperature-alarm-buzzer-bom.csv`, `temperature-alarm-buzzer-pos.csv`, `temperature-alarm-buzzer-schematic.pdf`, `drc_report.json`.
- **Not run:** ngspice (the behaviour is firmware and the ATtiny has no model; the only analog part is a divider). FreeCAD, openEMS and Elmer were not requested.

## What we learned

1. ERC warned "Footprint 'Potentiometer_Bourns_3362P_Vertical' not found in library" before any sync, while list_library_footprints still returned 0 footprints (as in R12). Changing the name to `Potentiometer_Bourns_3296W_Vertical` cleared it. **Do run ERC after assigning footprints and treat its footprint-not-found warning as the first check of a footprint name.** (merged into R12)
2. One check_courtyard_overlaps call with a `positions` map for all 10 parts plus a trial outline found 3 overlaps (cap vs header, resistor vs trimmer, resistor vs NTC). A second call found 0, and the moves then needed no rework. **Do validate the whole placement with one virtual check_courtyard_overlaps call before any move_component.**
3. A SOIC-8 has no centre pad, so the 5.5 mm between its pad rows is free copper. Three nets (NTC, SENSE_PWR, RESET via) escaped through the body to parts below it, which avoided two crossings. **Do use the space under a SOIC/SOP body between the pad rows as a routing channel and a via site when a pin's net must leave on the other side.**
4. Every segment's coordinates and clearances were worked out on paper, with a round-end allowance (R34), before the first route_trace. 56 segments went down with 0 DRC errors on the first try. **Do plan every segment's coordinates and clearances before the first route_trace on a hand-routed board.**
5. Two pour-reliant GND pads sat in F.Cu pockets bounded by tracks that joined the main pour only through necks about 0.2 mm wide, and the tool's DRC would not flag an island (R27). A short track from each pad to its own GND via made the connection certain. **Do give a pour-reliant GND pad its own via when the tracks around it leave only narrow necks to the main pour.** (merged into R7)

## The detailed record

- Freerouting was not ready (Java 1.8, no Docker), so the board was routed by hand (R2).
- Libraries registered from the KiCad 10 install (R1): MCU_Microchip_ATtiny, Device, Connector_Generic, power; Package_SO, Resistor_SMD, Capacitor_SMD, Battery, Buzzer_Beeper, Potentiometer_THT, Connector_PinHeader_2.54mm.
- Schematic: batch_add_components (10 parts + 2 PWR_FLAG), batch_connect with 33 labels, 8 nets; list_schematic_nets confirmed every pin.
- Sync placed 10 footprints with none skipped. The auto-save was refused, so save_project was called with force (R5). Sync also created an empty "PWR_FLAG" net; harmless.
- Placement (mm): BT1 (113,113); U1 (138,107); J1 pin 1 (145.5,104.5); C1 (139.6,103.2) rot 180; C2 (127.8,103.2); R1 (132,103.2); R2 (136,111.8); TH1 (139.1,111.8); RV1 pin 1 (134,116); BZ1 pad 1 (140.5,120). The outline was added once, after placement (R11).
- Crossings resolved on B.Cu: NTC to the ISP SCK pin, RESET from the ISP pin under U1 to a via inside the body, and BUZ_B from the ISP MISO pin to the piezo, run between the header columns (0.295 mm each side).
- The holder's two "+" pads were joined by an F.Cu trunk along the top edge, outside the coin's 20 mm circle, so no F.Cu runs under the coin's negative face.
- DRC: pre-pour 0 errors (1 dangling GND via + 5 silk). After pours and refill, 0 errors / 5 silk warnings. After the extra GND vias, still 0 / 5.
