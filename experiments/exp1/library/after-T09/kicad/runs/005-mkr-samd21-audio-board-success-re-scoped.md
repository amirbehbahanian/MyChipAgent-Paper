# 005 — MKR-size SAMD21 audio board (success, re-scoped)

## The prompt

> You are running headless for an experiment. Nobody can answer a question in this run, so do not ask one: make reasonable engineering assumptions, list them in your reply, and carry on. Build the board end to end with the KiCAD tools: create the KiCAD project named `mkr-board-for-audio` in the workspace, draw the schematic, run ERC and fix the errors, place the parts, route the board, run DRC and fix the violations, then export the gerbers, the drill files, a bill of materials, a component position file and a schematic PDF into the project folder. Finish with a short summary of what you built, what you assumed, and what you could not do.
>
> The request:
>
> an mkr sized board aimed at audio work. a samd21, an sd card slot for wav files, an i2s output to a dac, and a lipo charger. the sd card and the i2s bus both want clean clocks, so keep them tidy.

## What it became

- 61.5 x 25 mm (MKR outline), 2 layers, GND pour on both layers, project `kicad/output/mkr-board-for-audio/`.
- U1 ATSAMD21G18A-MU (QFN-48 7x7, rotated 90), Y1 32.768 kHz + 2x15 pF, decoupling on every supply pin (C2 and C4 on B.Cu under vias), RESET 10k + B3U button, SWD 1x05 header (3V3, RESET, SWCLK, SWDIO, GND).
- J1 micro-USB (Molex 105017) at the left edge, D+/D- straight across the top to U1.
- Power: MCP73831-2 LiPo charger (2k PROG = 500 mA, CHG LED), JST-PH 2-pin battery, load sharing with B5819W from VBUS and DMG2301L P-FET from VBAT (gate on VBUS, 100k pull-down) into VSYS, AP2112K-3.3 LDO.
- J3 Hirose DM3AT microSD at the right edge on SERCOM2 SPI: MOSI PA15 (PAD3), SCK PA13 (PAD1), MISO PA12 (PAD0) => DOPO=2, DIPO=0; CS PA14 (GPIO, 10k pull-up); card detect PA27. 33 ohm series resistor on SCK at the MCU.
- J4 1x06 I2S header to an external DAC: 3V3, GND, SD (PA07), MCLK (PA09), BCLK (PA10), LRCLK (PA11); 33 ohm series resistors on all three clocks. Clock runs are single-layer F.Cu L-shapes over unbroken B.Cu GND, 1.6 mm apart with GND fill and stitching vias between them.
- ERC 0. DRC 0 errors, 29 warnings (silkscreen overlap/clipping only).
- Exports in the project folder: `gerbers/` (9 layers + job), PTH/NPTH Excellon + maps, `mkr-board-for-audio-bom.csv`, `mkr-board-for-audio-pos.csv`, `mkr-board-for-audio-schematic.pdf`.
- Re-scoped: MKR size only, no MKR 2x14 header rows (they would have blocked hand routing on 25 mm width); the DAC is off-board on J4, not on the board. ngspice skipped (nothing analogue to check).

## What we learned

1. Three geometry guesses at the one starved thermal (QFN centre pin, SOT-23-5 GND pin, moving a header 0.3 mm) all missed; moving groups of suspect footprints off the board (x = 200), refill, save, DRC found it in three runs: the micro-USB GND pin 5, boxed by the ID pad, the shield pads and the USB pair, with one spoke to the right. A short track to the shield pad plus a VBUS via placed right of the pad (so no spoke can form) cleared it. **Do bisect an unlocatable starved thermal by moving suspect footprints off the board and back, instead of guessing from geometry.**
2. run_drc reads the board file on disk; a refill whose auto-save was refused gave a DRC of the previous state. **Do save_project with force after every refill or move and before run_drc.**
3. Deleting the under-body bridge that joined U3 EN/VIN to VSYS split the net, and run_drc still reported 0 errors and no unconnected item. **Don't take run_drc's 0 errors as proof of connectivity; end every track inside a pad or on another track so track_dangling catches gaps, and audit each net against the schematic.**
4. No tool removes a no-connect flag, and every spare SAMD21 pin had one, so the later SPI pin swap was limited to the labelled pins and cost one B.Cu hop on CS. **Don't flag spare MCU pins no-connect until the pin map has been checked against the layout.**
5. A SOT-23-5 LDO rotated 90 puts VIN, GND, EN in one row; a 0.2 mm bridge between the pad rows (0.375 mm to each row) tied VIN to EN without blocking the GND pin. **Do tie SOT-23-5 VIN to EN with a bridge between the pad rows when the part is rotated so the pins share a row.**
6. B.Cu 0603 caps: rotation 180 gave the same pad order as 0, but a later move at rotation 0 flipped the order; only get_component_pads after each move was reliable (R8 confirmed).

## The detailed record

- Libraries registered per R1 (symbols: MCU_Microchip_SAMD, Connector, Connector_Generic, Device, Battery_Management, Regulator_Linear, Switch, power, Transistor_FET; footprints: Package_DFN_QFN, Connector_USB, Connector_Card, Connector_JST, Connector_PinHeader_2.54mm, Resistor_SMD, Capacitor_SMD, Diode_SMD, LED_SMD, Package_TO_SOT_SMD, Crystal, Button_Switch_SMD). Device:Q_PMOS has letter pins; Transistor_FET:DMG2301L has numbered pins and was used.
- batch_connect timed out (R17) but list_schematic_nets showed every net; ERC 0 first time and after the pin swap.
- check_freerouting: Java 1.8, no Docker → all hand routed (R2).
- First placement DRC: 11 errors (Q1/C11 pad short, 9 same-side courtyard overlaps); re-placed the power section with check_courtyard_overlaps `positions` until only cross-side overlaps (R9) remained.
- Pre-pour DRC (R21): 0 errors. Post-pour: 1 starved_thermal located at the zone corner (R6) — fixed as in lesson 1.
- One clearance found by arithmetic before DRC: the LDO output trace at y 105.6 passed 0.05 mm from U3's NC pin; moved to 105.45 at 0.25 mm.
- One XIN segment ended between C7's pads (track_dangling); shortened to the pad centre.
- Final: 6 extra GND stitching vias (between clock lines, by the SD socket), DRC 0 errors / 29 silk warnings, all exports written.
- To verify before fabrication: the DM3AT orientation (card opening at the right edge), USB connector overhang, and full net connectivity in the KiCad GUI (the tool DRC does not report unconnected items).
