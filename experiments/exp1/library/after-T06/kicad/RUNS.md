# Runs with kicad

One row per recorded run, newest last. The outcome word is what a later run reads first:
`success`, `success (re-scoped)` (built, but one asked-for thing was dropped and the note
says which), `failure` (did not get there; the write-up says why), or `partial`.

| # | Date | What was asked | Outcome | Write-up | Note |
|---|---|---|---|---|---|
| 001 | 2026-11-27 | ATmega32U4 Arduino-Micro-style board, micro-USB, crystal, reset, 0.6" headers, full KiCAD flow + exports | success (re-scoped) | [001](runs/001-atmega32u4-usb-board-success-re-scoped.md) | Hand-routed (no Java 21 for Freerouting); 16 I/O on 2x12 instead of Micro's ~20 on 2x17, L LED dropped; DRC 0 errors, 9 silk warnings |
| 002 | 2026-11-27 | Pico 2 macro pad: 12 MX keys + diodes, EC11 encoder, per-key SK6812MINI, USB-C, corner M3 holes, full KiCAD flow + exports | partial | [002](runs/002-pico2-macropad-partial.md) | All nets routed by hand, all exports written; DRC left 8 errors (4 USB4105 footprint hole clearances, 4 unlocatable starved thermals) |
| 003 | 2026-11-27 | MGM240 Matter board for Arduino tools: USB-serial (CH340C), regulator, BOOT button, Uno headers, full KiCAD flow + exports | partial | [003](runs/003-mgm240-arduino-uno-board-partial.md) | Uno outline, all nets hand-routed, all exports written; MGM240P footprint/pinout is a placeholder (no library part, no datasheet); DRC left 1 unlocatable starved thermal |
| 004 | 2026-11-27 | Tiny RP2040 board: USB-C, castellated pads, QSPI flash, 12 MHz crystal, careful QSPI routing, full KiCAD flow + exports | partial | [004](runs/004-rp2040-thumbnail-castellated-partial.md) | 21x38 mm, hand-routed, QSPI on F.Cu with no vias over solid GND; DRC left 21 edge errors (one per castellated pad; property not settable); 3 decoupling caps dropped for space |
| 005 | 2026-11-27 | MKR-size SAMD21 audio board: microSD (SPI), I2S out to a DAC, LiPo charger, full KiCAD flow + exports | success (re-scoped) | [005](runs/005-mkr-samd21-audio-board-success-re-scoped.md) | 61.5x25 mm, hand-routed, ERC 0, DRC 0 errors / 29 silk warnings; MKR header rows dropped, DAC off-board on an I2S header; connectivity not checked by DRC (tool omits unconnected items) |
| 006 | 2026-11-27 | 5 V / 5 A SIMPLE SWITCHER buck module, screw terminals in/out, decent inductor, heat copper under the chip, full KiCAD flow + exports | success | [006](runs/006-lm22678-5v-5a-buck-module-success.md) | LM22678TJ-5, 10 µH SRP1245A, 80x44 mm, hand-routed, 16 tab vias to B.Cu GND; ERC 0, DRC 0 errors / 14 warnings; no ngspice (no model); EN left open on internal pull-up, to verify |
