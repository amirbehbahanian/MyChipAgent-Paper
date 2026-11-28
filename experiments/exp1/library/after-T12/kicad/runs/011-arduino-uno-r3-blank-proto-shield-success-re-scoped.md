# 011 — Arduino Uno R3 blank proto shield — success (re-scoped)

## The prompt

> a blank shield for an arduino uno r3. all four header positions in the right places including the odd offset one, screw terminals along one edge, a prototyping grid in the middle, and clearance for the usb and barrel connectors underneath.

(Run headless: no questions allowed; assumptions listed below.)

## What it became

- Project `kicad/output/uno-shield/`, 68.58 x 53.34 mm (2.70" x 2.10") two-layer rectangle, KiCad origin at (100, 100) top-left; Uno coordinates converted as X = 100 + x, Y = 153.34 − y (Uno origin lower-left, mm).
- Headers (all PinHeader_1x0N_P2.54mm_Vertical, rotation 90, pins run +x from pin 1):
  - J1 1x10 SCL, SDA, AREF, GND, D13..D8 at x = 0.84"–1.74", y = 2.0" (KiCad 121.336..144.196, 102.54).
  - J2 1x08 D7..D0 at x = 1.90"–2.60", y = 2.0" — the 0.16" odd gap between D8 (1.74") and D7 (1.90").
  - J3 1x08 NC, IOREF, RESET, 3V3, 5V, GND, GND, VIN at x = 1.1"–1.8", y = 0.1".
  - J4 1x06 A0..A5 at x = 2.0"–2.5", y = 0.1".
- Mounting holes H1..H4, 3.2 mm NPTH (custom footprint, ±2.5 mm courtyard) at (0.55", 0.1"), (0.60", 2.0"), (2.60", 1.4"), (2.60", 0.3").
- J5 Phoenix MKDS 1,5-4-5.08 horizontal screw terminal on the right edge between H3 and H4, wire side to the edge (rotation 270), pins top→bottom GND, 5V, VIN, 3V3.
- PG1 14 x 14 isolated plated-hole grid (2.54 mm, 1.7/1.0 mm pads), x = 20.32–53.34 mm, y = 12.7–45.72 mm (Uno coords), carried through the schematic on a pinless Mechanical:MountingHole symbol.
- J8 5V rail and J9 GND rail: 1x14 courtyard-less rows directly under the grid (y = 10.16 and 7.62 mm), same column pitch.
- Routing (hand, Freerouting not ready): 5V rail F.Cu 0.5 mm, 5V jumper J3.5→rail 0.3 mm F.Cu threaded between GND-rail pads; GND rail B.Cu; VIN F.Cu, 3V3 B.Cu along the channel between J3/J4 and the rails up to J5; J1's GND pin on F.Cu down the left of the grid to the GND rail.
- USB-B / barrel jack: no parts, pads or grid in x < 18 mm; F.SilkS "KEEP CLEAR" notes over both. No copper pour (blank shield; avoids starved thermals entirely).
- ERC 0 errors, 25 warnings (single-pin labels on pass-through header pins, intended). DRC 0 errors, 3 warnings (2 silk overlaps, 1 non-mirrored back text).
- Exports in the project folder: `gerbers/` (F/B Cu, Mask, Silk, Edge.Cuts, job), PTH + NPTH Excellon with PDF maps, `uno-shield-bom.csv`, `uno-shield-pos.csv`, `uno-shield-schematic.pdf`.

Re-scoped / to verify:
- Header and hole coordinates were taken from memory of the Arduino Uno R3 drawing (well-known values) and not checked against the official DXF/Eagle file — verify before fab.
- Outline is a plain rectangle, not the Uno's notched/chamfered outline.
- One 4-way terminal (power breakout) instead of a longer row: the edge between the two right-hand holes only fits 4 x 5.08 mm.
- No keepout zones (no tool); USB/DC clearance is by placement and silk only.

## What we learned

1. Pin headers at rotation 90 put pin 1 leftmost and pins along +x; an MKDS horizontal terminal at rotation 270 puts pin 1 on top, pins along +y, wire side to +x (consistent with R30). **Do read get_component_pads after the first move of each connector and swap the schematic net order rather than the rotation when the wire side must stay at the edge.**
2. place_component could not find a footprint in a project-local `.pretty` (both `Lib:Name` and bare name), while sync_schematic_to_board placed it at once from the same library. Putting the board-only part (proto grid) on a pinless Mechanical:MountingHole symbol with the custom footprint made sync add it; its pads stay net-less. **Do carry board-only footprints through the schematic on a pinless symbol instead of place_component.**
3. Stock 1x14 pin headers 2.54 mm apart would have overlapping courtyards (each about 3.5 mm wide); create_footprint rows with no courtyard gave rails right under the grid with 0 courtyard errors, and a custom NPTH hole with a ±2.5 mm square courtyard let a 5.08 mm 4-way terminal fit between two Uno holes 27.9 mm apart. **Do make proto rails and mounting holes as create_footprint parts with no or screw-head-size courtyards when stock courtyards make the board's mechanical grid impossible.**
4. On a 2.54 mm grid of 1.7 mm pads the gap is 0.84 mm; a 0.3 mm track down the middle clears both at 0.27 mm (> 0.2), so a power jumper could pass between rail pads with the other rail on the other layer. **Do give the two proto rails different layers so each can be crossed between pads on the other.**
5. Run 003 had built an Uno outline and was not read first. **Do read the write-up of any earlier run that used the same board form factor before placing.**

## The detailed record

Process: set_plan → create_project → batch_add_components (J1–J5, J8, J9) → batch_connect → no-connect on J3.1 → ERC (library warnings) → registered Connector_Generic, Connector, Mechanical symbols and Connector_PinHeader_2.54mm, TerminalBlock_Phoenix, MountingHole, project UnoShield.pretty footprints (R1) → create_footprint rail, grid, hole → footprint fields set before first sync (R13) → sync, save force (R5) each time → moves → J5 order swap via batch_connect replace → H1–H4 and PG1 added to schematic and synced → outline once (R11) → courtyard check 0 overlaps → placement DRC 0 errors → 24 hand-planned segments (R38) → DRC 0 errors → exports.

Key coordinates (KiCad mm): J5 pads x 161, Y 124.13 GND / 129.21 5V / 134.29 VIN / 139.37 3V3. Verticals: 5V F.Cu x 155.5, VIN F.Cu x 156.5, GND B.Cu x 155.5, 3V3 B.Cu x 156.5. Bottom buses: VIN F.Cu Y 148.26, 3V3 B.Cu Y 148.89. 5V jumper: (138.1,150.8)→(138.1,148.26)→(139.37,146.99)→(139.37,144.45)→(138.1,143.18). J1 GND: (128.956,102.54)→(128.956,105.08)→(118.5,105.08)→(118.5,145.72)→(120.32,145.72).

Freerouting: Java 1.8, no Docker → not ready (R2).
