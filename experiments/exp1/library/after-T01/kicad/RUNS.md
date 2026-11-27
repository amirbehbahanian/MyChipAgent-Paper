# Runs with kicad

One row per recorded run, newest last. The outcome word is what a later run reads first:
`success`, `success (re-scoped)` (built, but one asked-for thing was dropped and the note
says which), `failure` (did not get there; the write-up says why), or `partial`.

| # | Date | What was asked | Outcome | Write-up | Note |
|---|---|---|---|---|---|
| 001 | 2026-11-27 | ATmega32U4 Arduino-Micro-style board, micro-USB, crystal, reset, 0.6" headers, full KiCAD flow + exports | success (re-scoped) | [001](runs/001-atmega32u4-usb-board-success-re-scoped.md) | Hand-routed (no Java 21 for Freerouting); 16 I/O on 2x12 instead of Micro's ~20 on 2x17, L LED dropped; DRC 0 errors, 9 silk warnings |
