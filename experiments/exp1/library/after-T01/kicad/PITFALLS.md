# PITFALLS: carry-forward rules for kicad

**Read this file before your first kicad tool call.** It is what survives from one run to
the next. Rules are numbered in the order they were learned; the bolded line in each entry is
the rule, the text before it is the evidence. Keep rules general: tool behaviour, ordering and
arithmetic belong here, one run's part numbers and sizes do not. Merge, do not append: when a
run sharpens a rule, edit that rule in place and keep both pieces of evidence.

There are **10 rules** below.

---

**R1** Run 001: search_symbols/search_footprints returned nothing, the first sync skipped every footprint ("library not in fp-lib-table") and ERC warned on every symbol library; registering the needed `.pretty` / `.kicad_sym` from the KiCad install's `share/kicad/footprints` and `share/kicad/symbols` in the project tables fixed all three. **Do register the project's symbol and footprint libraries from the KiCad install before placing parts when search finds nothing.**

**R2** Run 001: check_freerouting found Java 1.8 (Freerouting needs 21) and no Docker, so autoroute refused and ~150 segments were routed by hand. **Do run check_freerouting before layout and, when it is not ready, plan placement and connector pinout for manual routing from the start.**

**R3** Run 001: hand routing had zero crossings once header pins were assigned per MCU side in pad order and each side fanned out in parallel columns, with the lowest pad on the innermost column going to the farthest pin. **Do assign connector pins to match the MCU's pin order per side before routing by hand.**

**R4** Run 001: a TQFP-44 is 12.9 mm over its pads, but header rows 0.6" apart leave 13.5 mm between pads; a QFN-44 7x7 fits with about 2.9 mm of routing channel per side. **Don't place a TQFP-44 between 0.6" header rows; use the QFN package.**

**R5** Run 001: after sync_schematic_to_board and refill_zones the SWIG backend refused to auto-save ("changed externally") although only this session had written the file. **Do call save_project with force after a sync or refill when no other program edits the board.**

**R6** Run 001: run_drc's summary left out an unconnected pad, and starved-thermal items gave only the zone corner as their location; the full report written to `reportPath` named every pad. **Do pass reportPath to run_drc and read the report file for the item names and the unconnected count.**

**R7** Run 001: SMD GND pads boxed in by same-net pads or traces closer than about 0.9 mm on all but one side were flagged starved_thermal (1 of 2 spokes); a track-connected pad with no possible spoke was not flagged, and a bottom pad with no spoke and no track was unconnected. **Do leave about 0.9 mm clear on two sides of every pad that relies on the pour, or tie it by track and give it no spoke.**

**R8** Run 001: bottom-side footprints mirror their pads, and once `rotation 180` on B.Cu left the pad order unchanged while `rotation 0` gave it. **Do read get_component_pads after every move or rotation of a bottom-side part.**

**R9** Run 001: check_courtyard_overlaps reported front-versus-back overlaps (a THT header against bottom caps, QFN against bottom caps) that DRC does not flag. **Don't move parts for cross-side overlaps from check_courtyard_overlaps; only same-side ones are DRC errors.**

**R10** Run 001: add_via failed without `position.unit`, add_zone and export_position_file answered "Unknown command", no tool deletes a zone, and export_pos wrote the position file. **Do give add_via a unit, use add_copper_pour for pours and export_pos for the position file, and get pour settings right before relying on them.**

