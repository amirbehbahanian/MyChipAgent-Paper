# 014 — PocketQube 1P main board (STM32L031 + RFM95W + solar charger) — success (re-scoped)

## The prompt

> design the board for a 5 centimetre cube satellite. solar cells on the outer faces feeding a charger, a small lithium battery, a microcontroller running the whole thing, and a radio to talk to a ground station. mass and volume are hard limits, and it has to survive launch vibration and vacuum.

(Headless run: no questions allowed, assumptions listed; build end to end in `kicad/output/pocketqube-satellite`, exports into the project folder.)

## What it became

- **Board:** 42 x 42 mm, 2 layers, 1.6 mm assumed. Four M2 (2.2 mm NPTH) corner holes at 3.5 mm inset as stack rods. GND pours on both layers. The 42 mm square and the hole pattern are an assumption to check against the chosen PocketQube structure.
- **Power:**
  - J1 SOLAR_IN (JST-PH 2-pin, locking) feeds D1, a PMEG4010 Schottky in SOD-123, then U1, an MCP73831-2 linear charger (SOT-23-5). R1 is 10 k, so I_chg = 100 mA, about 0.13 W at 5 V in (R40).
  - VBAT goes to J2 (LiPo, JST-PH) and to J3 (kill / deployment switch in series, JST-PH), which gives VSYS.
  - U2 is an AP2112K-3.3 LDO with EN tied to VIN by a track between its pad rows (R29). It makes +3V3.
  - R3/R4 (1 M / 1 M) plus C5 divide VSYS for the ADC (PA1). Sensing after the kill switch means the divider draws nothing while stowed.
- **MCU:** U3 STM32L031K6T6, LQFP-32, rotated 90°. 100n on each VDD, 1u on VDDA, 100n on NRST, 10 k BOOT0 pull-down. SWD on J5, a 1x05 1.27 mm header (3V3, SWDIO, SWCLK, NRST, GND).
- **Radio:** U4 RFM95W-868S2 LoRa module (KiCad `RF_Module:HOPERF_RFM9XW_SMD`) on SPI1, with RESET, DIO0 and DIO1. ANT goes to J4, a U.FL on a 3.9 mm 0.5 mm trace, with GND vias beside both shield pads. 10u + 100n sit at the radio's 3V3 pin.
- **Space choices:** all ceramic capacitors (no electrolytics, nothing that outgasses or vents in vacuum). Locking JST-PH connectors. No tall parts. Battery off-board. 29 footprints, BOM 17 grouped lines.
- **Results:** ERC 0. First pre-pour DRC 0 errors (20 via_dangling warnings that the pour then tied). Final DRC 0 errors and 16 silkscreen warnings. Both pours filled (F 1205 mm², B 1501 mm²).
- **Files:** in `kicad/output/pocketqube-satellite/`: `gerbers/` (9 layers + job, PTH/NPTH drill + maps), `pocketqube-satellite_bom.csv`, `pocketqube-satellite_pos.csv`, `pocketqube-satellite_schematic.pdf`, `drc_final.rpt`.
- **Re-scoped / not done:**
  - Vibration and vacuum were met by part choice only. No structural (modal/random-vibration) or vacuum thermal analysis was run, and no conformal coat or staking callout was drawn.
  - Solar input is one 2-pin connector with a single diode. Per-face panel diodes are assumed to be on the panel boards, and there is no MPPT.
  - The charger's 4.2 V float is fixed by the part.
  - No firmware, and no link-budget check.
  - The 868 MHz variant was assumed; it must match the licensed band.

## What we learned

1. Sync did not clear the old nets from U3 pads 14/15 after their labels were deleted and the pins were flagged no-connect. The re-sync reported nothing wrong, but get_component_pads still showed RF_RST and RF_DIO0 on them. Deleting U3 from the board, syncing, and moving it back gave clean pads. No tracks existed yet, so this cost nothing. **Do read get_component_pads after any schematic pin swap and, when a pad keeps a stale net, delete the footprint and re-sync before routing.**
2. `RF_Module:HopeRF_RFM9XW_SMD` was skipped by sync ("not in 'RF_Module'"). get_symbol_info gave no footprint field and list_library_footprints returned 0 (R12). The upper-case `HOPERF_RFM9XW_SMD` synced. **Do read sync's footprints_skipped as the footprint-name check; names are case-sensitive.** (Merged into R12.)
3. An LQFP-32 has no exposed pad, so its body interior (about 6.8 mm square) took four vias for NRST, 3V3, CHG_STAT and VSYS_SENSE, each pin stubbing inward. That freed the bottom pad row for the 3V3 lane and the decoupling caps and gave 0 clearance errors. **Do use the body of a QFP without a thermal pad as a via field, as with SOIC (R37).** (Merged into R37.)
4. The LQFP's SPI order (SCK, MISO, MOSI) cannot meet the RFM95W's (MISO, MOSI, SCK) planar at any rotation. Moving RST and DIO0 to other pins and giving MISO one via pair left one hop. The two DIO lines went around the top of the module as F.Cu lanes 0.8 mm apart. **Do give one SPI line the via hop when a module's SPI order is a permutation of the MCU's, and move the free GPIOs (reset, IRQ) to the pins that face the module.**
5. A vertical 0603 (courtyard 2.96 mm) between a SOT-23-5 courtyard and a JST-PH courtyard 3.01 mm apart overlapped both by 0.02 mm. Turned horizontal, it fit. This is evidence for R36: courtyards, not pads, set the gaps.
6. About 120 segments were planned on paper (R38), and the first pre-pour DRC had 0 errors. The pour added no starved thermals, because every pour-reliant pad had two free sides or its own GND via.

## The detailed record

- **Plan:** schematic, ERC, simulate (skipped: nothing analog to check), layout, route, DRC, export.
- **Libraries:** check_freerouting found Java 1.8, so the board was hand-routed. Search was empty, so 9 symbol and 10 footprint libraries were registered from the install (R1).
- **ERC:** the first ERC had 18 unconnected-pin errors. The 4 radio DIOs were flagged first. The 14 MCU spares were flagged only after the fan-out plan fixed the pin swaps (R28: RST to pin 9, DIO0 to pin 19, CHG_STAT to PA0, VSENSE to PA1), and ERC then read 0.
- **Placement** (mm, board 100..142): U3 (109,115) r90; U4 (128,116); J4 (138.5,126.9); J5 (101.8,107.3); R5 (101.8,117.5) r270; C6 (105.425,121.5) r180; C8 (110.175,121.5); C9 (107.8,123) r90; C7 (113.6,108.9); C11 (139.1,115); C10 (139.3,118.2); J1/J2/J3 at y 138, x 108.5/116/123.5; D1 (110.15,132) r180; C1 (112.75,128); U1 (114.8,131) r180; R1 (114.4875,134.25); C2 (119,130.05); R3 (124.1,132) r180; R4 (123.275,129.6) r90; C5 (121.6,129.6) r90; C3 (126.275,129.2); U2 (130,132); C4 (133.7,131.05); holes (103.5/138.5, 103.5/138.5).
- **Routing:**
  - SPI fan-out at 0.2 mm on F.Cu, MISO via pair. DIO0/DIO1 lanes at y 106.8/107.6.
  - 3V3: an F.Cu lane at y 125.8 from the MCU's bottom pins to U2 VOUT, plus a right-edge F.Cu trunk (x 140.8) from C4 to the radio. A B.Cu link runs from a body via to pin 17 and to J5 pin 1.
  - NRST, CHG_STAT and VSENSE run on B.Cu between body vias and parts below. VBAT/SOLAR are 0.5 mm, VSYS/VCHG 0.4 mm.
- **Checks:** pre-pour DRC 0 errors. Final DRC 0 errors, 16 silk warnings.
