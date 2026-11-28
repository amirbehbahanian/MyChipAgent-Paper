# 009: ESP32-S3 + MLX90640 handheld thermal camera (success (re-scoped))

## The prompt

> make me a thermal camera. an esp32 driving one of those 32 by 24 pixel infrared array sensors over i2c, and a small colour screen to show the image on. it should read temperatures from about minus 40 up to 300 degrees, and show the hottest spot as a number. battery powered and handheld.

(Headless run: build end to end with the KiCAD tools as project `thermal-camera`, ERC, place, route, DRC, export gerbers, drill, BOM, position file and schematic PDF; record the run.)

## What it became

- **Parts (34 + 4 holes):** U1 ESP32-S3-WROOM-1 (native USB, no USB-serial chip); U2 MLX90640ESF-BAA (32x24 thermopile array, -40..300 °C object range, I2C, TO39) on the **back** side, so it looks away from the user; J3 1x08 2.54 mm header for a common ST7789 SPI TFT module (GND VCC SCL SDA RES DC CS BLK) on the front; J1 USB-C (HRO TYPE-C-31-M-12) with 5.1k CC pull-downs; U4 MCP73831-2 LiPo charger (2k PROG = 500 mA) with a charge LED; Q1 AO3401A + D1 B5819W load-sharing power path (VBUS to VSYS through the diode, battery to VSYS through the PMOS, gate on VBUS with 100k pull-down); U3 AP2112K-3.3 LDO whose EN is driven by SW1 (PCM12 slide switch, SPDT to VSYS/GND); J2 JST-PH 2-pin battery; R8/R9 220k/220k + C9 battery divider to IO4 (ADC1); SW2 RESET (EN, 10k/1µF RC), SW3 BOOT (IO0), SW4 HOLD (IO38); 2.2k I2C pull-ups, decoupling at the module and the sensor.
- **Pin plan:** display SPI on the module's bottom row IO9..IO14 in header order (fan-out with no crossing); I2C on IO47/IO48 beside them, running straight down to the sensor; USB D-/D+ on pins 13/14 facing J1 on the left edge.
- **Board:** 50 x 70.5 mm, 2 layers, rounded corners, 4 M2.5 holes (2.7 mm NPTH). Antenna strip at the top edge kept copper-free (both GND pours are polygons starting below it). Hand-routed (Freerouting needs Java 21; Java 1.8 here). Signals 0.25 mm, USB 0.2 mm, power 0.4-0.5 mm. B.Cu carries a VBUS spine, a 3V3 trunk to the module, the battery-sense line and the sensor's 3V3 feed; everything else is on F.Cu.
- **Checks:** ERC 0 errors / 0 warnings. Pre-pour DRC 0 errors (dangling GND vias only). After the pours: 4 starved thermals, all J1 GND pads, fixed. Final DRC **0 errors**, 40 warnings (silkscreen overlaps and the 4 mounting-hole library mismatches). Each net was audited against the schematic from the routing plan (the tool's DRC does not report unconnected items, R27).
- **Files:** `kicad/output/thermal-camera/`: `.kicad_pro/.kicad_sch/.kicad_pcb`, `thermal-camera.kicad_sym` (MLX90640 symbol), `thermal-camera.pretty` (WROOM-1 copy without pad vias), `gerbers/` (9 layers, job file, PTH and NPTH `.drl`, drill maps), `thermal-camera-bom.csv`, `thermal-camera-pos.csv`, `thermal-camera-schematic.pdf`, `drc_report.json`.
- **Re-scoped / not done:** the screen is a plug-in module on a header, not a bare panel on the board; the -40..300 °C range and the hottest-spot readout are firmware (the MLX90640 itself covers that range); no firmware written. ngspice skipped (digital design; the only analog part is a divider). **To verify:** the MLX90640 pin mapping (1 SDA, 2 VDD, 3 VSS, 4 SCL on KiCad's TO-39-4) against the Melexis datasheet, with the part on the back; the battery connector polarity; the display module's pin order.

## What we learned

1. A virtual check_courtyard_overlaps with `[x, y, 90]` showed the 1x08 header extending to -x, but the real move to rotation 90 put the pins along +x, as get_component_pads confirmed. **Do confirm rotations with a real move and get_component_pads; use the virtual check for positions, not for the direction a rotated part extends.** (merged into R36)
2. The KiCad ESP32-S3-WROOM-1 footprint carries twelve 0.2 mm vias in its GND pad (below the fixed 0.3 mm minimum). A create_footprint copy with the same 41 pads and no vias, swapped in by schematic field, delete and re-sync, plus four 0.3 mm vias added in the pad, gave 0 drill errors. **Do copy a module footprint without its sub-minimum pad vias and add your own vias.** (merged into R16)
3. After the pours, 4 starved thermals were located in two bisect DRC runs (U3/U4/SW1 off: still 4; J1 off: 0). They were the HRO USB-C's stacked GND pads, each with one spoke toward the board interior. A VBUS via placed where that spoke forms, joined to the existing VBUS via, left the pad tied only by its track to the shield pad, and DRC went to 0. **Do bisect starved thermals by groups and block a USB-C GND pad's lone spoke with an other-net via.** (merged into R6 and R7)
4. The load-sharing PMOS (gate VBUS, source VSYS, drain VBAT) plus the Schottky and the charger could not be routed on one layer without enclosing one net. Taking the gate to a via on a B.Cu VBUS spine solved it with one via. **Do give a power-path PMOS gate its own via to a B.Cu supply spine.** (merged into R33)
5. Drawing both GND pours as polygons that start below the module's antenna strip kept copper away from the antenna. The module's top GND pins at the pour edge were not starved. **Do draw pours as an explicit polygon that stops short of a module antenna.** (new R39)

## The detailed record

- Libraries registered (R1): symbols RF_Module, Sensor_Temperature, Regulator_Linear, Battery_Management, Connector, Connector_Generic, Device, Switch, power, Transistor_FET, Diode, plus project lib `thermal-camera`; footprints RF_Module, Package_TO_SOT_SMD/THT, Connector_USB, Connector_JST, Connector_PinHeader_2.54mm, Button_Switch_SMD, LED_SMD, Resistor_SMD, Capacitor_SMD, Diode_SMD, MountingHole, `thermal-camera`.
- MLX90640 is in no KiCad library: the symbol was made with create_symbol on the standard TO-39-4 footprint.
- Schematic: 34 parts + 3 PWR_FLAG, 115 labels in one batch_connect, 0 failures. First ERC had 23 errors, all spare ESP32 pins. They were flagged no-connect only after syncing and reading the module's pad order (R28). ERC then 0/0.
- Placement (mm): U1 (125, 112.75); J1 (103.5, 123.48) rot 270 on the left edge; J3 pin 1 (112.3, 133) rot 90; U2 back (131.845, 152) rot 180; charger/power path at x 102-118, y 137-147; LDO, C1, C2 and SW1 (lever at the bottom edge) at x 118-126, y 156-168; J2 (106, 160).
- USB: DN joined on the pads' inner side (x 108.8), DP on the outer side (x 106.3), as in R15. CC lines are parallel to the pair, and the VBUS pads go by via to the B.Cu spine.
- DRC history: placement 0 errors; mid-route 0; pre-pour 0 (27 dangling GND vias); post-pour 4 starved_thermal (J1); final 0 errors / 40 warnings.
