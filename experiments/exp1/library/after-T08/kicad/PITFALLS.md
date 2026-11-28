# PITFALLS: carry-forward rules for kicad

**Read this file before your first kicad tool call.** It is what survives from one run to
the next. Rules are numbered in the order they were learned; the bolded line in each entry is
the rule, the text before it is the evidence. Keep rules general: tool behaviour, ordering and
arithmetic belong here, one run's part numbers and sizes do not. Merge, do not append: when a
run sharpens a rule, edit that rule in place and keep both pieces of evidence.

There are **38 rules** below.

---

**R1** Run 001: search_symbols/search_footprints returned nothing, the first sync skipped every footprint ("library not in fp-lib-table") and ERC warned on every symbol library; registering the needed `.pretty` / `.kicad_sym` from the KiCad install's `share/kicad/footprints` and `share/kicad/symbols` in the project tables fixed all three. **Do register the project's symbol and footprint libraries from the KiCad install before placing parts when search finds nothing.**

**R2** Run 001: check_freerouting found Java 1.8 (Freerouting needs 21) and no Docker, so autoroute refused and ~150 segments were routed by hand. **Do run check_freerouting before layout and, when it is not ready, plan placement and connector pinout for manual routing from the start.**

**R3** Run 001: hand routing had zero crossings once header pins were assigned per MCU side in pad order and each side fanned out in parallel columns, with the lowest pad on the innermost column going to the farthest pin. **Do assign connector pins to match the MCU's pin order per side before routing by hand.**

**R4** Run 001: a TQFP-44 is 12.9 mm over its pads, but header rows 0.6" apart leave 13.5 mm between pads; a QFN-44 7x7 fits with about 2.9 mm of routing channel per side. **Don't place a TQFP-44 between 0.6" header rows; use the QFN package.**

**R5** Run 001: after sync_schematic_to_board and refill_zones the SWIG backend refused to auto-save ("changed externally") although only this session had written the file. **Do call save_project with force after a sync or refill when no other program edits the board.**

**R6** Run 001: run_drc's summary left out an unconnected pad, and starved-thermal items gave only the zone corner as their location; the full report written to `reportPath` named every pad. Run 002: no tool in the session could read that report file, so 4 starved thermals stayed unlocated; one guessed fix worked, one guess added a new starved pad and was reverted. Run 003: the report was again unreadable, and get_board_2d_view returned ~166 k characters at every size and format, too large to view; 1 of 2 starved thermals was found by geometry, 2 more guesses missed. Run 005: three more geometry guesses missed; moving groups of suspect footprints off the board (x = 200), refill, save, DRC, then moving them back, found the pad (a micro-USB GND pin) in three DRC runs. **Do pass reportPath to run_drc and read the report for item names; when it cannot be read, keep pour-reliant pads clear (R7) while routing, and bisect a remaining one by moving suspect footprints off the board and back instead of guessing.**

**R7** Run 001: SMD GND pads boxed in by same-net pads or traces closer than about 0.9 mm on all but one side were flagged starved_thermal (1 of 2 spokes); a track-connected pad with no possible spoke was not flagged, and a bottom pad with no spoke and no track was unconnected. Run 003: a 0.5 mm module GND pad with a trace 0.45 mm above it and same-net pads 0.3 mm to each side was starved; moving the trace to 1.05 mm cleared it, which suggests the spoke needs about 0.5 mm thermal gap plus 0.25 mm clearance plus fill width. Run 005: a micro-USB GND pin between the ID pad, the shield pads and the USB pair had one spoke; a track to the shield pad plus an other-net via placed where the spoke would form (so it had none) cleared it. Run 008: two pour-reliant GND pads sat in F.Cu pockets that joined the main pour only through necks about 0.2 mm wide, which DRC would not flag if they became islands (R27); a short track from each pad to its own GND via made the connection certain. **Do leave about 1 mm clear on two sides of every pad that relies on the pour, or tie it by track and give it no spoke, and give it its own GND via when the tracks around it leave only narrow necks to the main pour.**

**R8** Run 001: bottom-side footprints mirror their pads, and once `rotation 180` on B.Cu left the pad order unchanged while `rotation 0` gave it. Run 003: two B.Cu caps gave identical pad positions at rotation 0 and 180, so the via was moved to the pin instead. Run 005: the same again, and a later plain move at rotation 0 flipped the pad order of an already-flipped cap. **Do read get_component_pads after every move or rotation of a bottom-side part, and move the via rather than fight the rotation.**

**R9** Run 001: check_courtyard_overlaps reported front-versus-back overlaps (a THT header against bottom caps, QFN against bottom caps) that DRC does not flag. **Don't move parts for cross-side overlaps from check_courtyard_overlaps; only same-side ones are DRC errors.**

**R10** Run 001: add_via failed without `position.unit`, add_zone and export_position_file answered "Unknown command", no tool deletes a zone, and export_pos wrote the position file. **Do give add_via a unit, use add_copper_pour for pours and export_pos for the position file, and get pour settings right before relying on them.**

**R11** Run 002: add_board_outline added a second outline instead of replacing the first, set_board_size added a third, no tool deletes Edge.Cuts graphics, save_project with `path` saved to the open file anyway, and re-running create_project on the folder blanked the board but also wiped the schematic. **Do call add_board_outline exactly once, with the final size, after placement has settled the dimensions.**

**R12** Run 002: search_footprints, list_library_footprints and get_footprint_info returned nothing even with the libraries registered and the project open, while sync found every standard footprint name. Run 008: list_library_footprints again returned 0, but ERC, run before the sync, warned "Footprint '...' not found in library" for one wrong trimmer name, and a corrected name cleared it. **Do take footprint names from the symbol default or KiCad's standard names, run ERC after assigning them and treat its footprint-not-found warning (then sync's footprints_skipped) as the check.**

**R13** Run 002: edit_component with a new footprint only renamed the FPID (lib_footprint_mismatch, old geometry kept) and replace_component was "Unknown command"; editing the schematic footprint field, delete_component, sync and move back swapped the geometry and kept the traces. **Do swap a placed footprint by schematic field, delete, sync and move back, and set custom footprints before the first sync.**

**R14** Run 002: the KiCad Cherry MX footprint's origin is pin 1, with the switch centre at (-2.54, +5.08) from it, and an LED in the switch's LED window overlaps the switch courtyard (one DRC error per key) until the LED uses a courtyard-less footprint copy. **Do place MX switches from the centre offset and give under-switch LEDs a courtyard-less footprint.**

**R15** Run 002: a single-row USB-C 16P receptacle placed 0.35 mm from a module's pad row had no fan-out room; at the board edge, the interleaved D+ pair joined by a short loop on the pads' inner side and the D- pair on the outer side needed no via. **Do give a USB-C receptacle 3 mm of clear board in front of its pads and join one data pair on the inner side.**

**R16** Run 002: the GCT USB4105 library footprint's GND pads sit 0.194 mm from its own NPTH pegs, giving 4 hole_clearance errors at the 0.25 mm default, and no tool sets hole clearance. Run 007: the TI VQFN-RNR (TPS61089) footprint carries its own 0.2 mm via in the SW pad, one drill_out_of_range against the 0.3 mm project minimum that no routing can fix. **Do DRC-check each connector and power-IC footprint for its own hole sizes and clearances before routing around it, and pick another footprint when it fails on its own or report the error as intended with the fab capability it needs.**

**R17** Run 003: batch_connect answered "Command timeout after 30s", yet the labels were written and list_schematic_nets showed every net complete. **Do check list_schematic_nets after a batch_connect timeout before running it again.**

**R18** Run 003: delete_trace with net + layer removed every segment of that net on that layer, including pad-to-via stubs at the other end of the board that were not meant to change. **Do re-route all of a net's segments on that layer after a net-wide delete_trace, not only the part being changed.**

**R19** Run 003: a connector at the board edge and the IC it fed had their differential pins in opposite order on the facing sides, which cost a via pair to swap them. **Do compare the pin order on the facing sides of a connector and its IC before placement, and rotate or mirror one when they are reversed.**

**R20** Run 003: no KiCad library had the requested module, so its symbol and footprint were drawn from memory as a placeholder; the flow finished but the board is not fit to fabricate. **Don't record a board as success when a key part's footprint was drawn without its datasheet; name the part Placeholder and say what must be verified.**

**R21** Run 003: a DRC run after routing and before the pours showed 0 clearance errors, so every later error was known to come from the pour. **Do run DRC once before adding copper pours, to separate routing errors from pour errors such as starved thermals.**

**R22** Run 004: set_design_rules reported min track and clearance 0.15 and get_design_rules echoed them, but run_drc still judged against 0.2 mm min width and 0.2 mm clearance from the project file after a save (19 track_width errors on 0.15 mm traces). Run 007: set_design_rules echoed minThroughDrill 0.2, yet run_drc still judged a 0.2 mm hole against 0.3 mm. **Don't rely on set_design_rules to lower min width, clearance or hole size; route at the project's 0.2 mm / 0.2 mm (which fits a 0.4 mm-pitch QFN exactly) and treat the 0.3 mm minimum hole as fixed.**

**R23** Run 004: at 0.2/0.2 a 45-degree fan-out from a 0.4 mm-pitch QFN row passed 0.15 mm from the next (unused) pin's pad corner; turning every diagonal 0.25 mm lower, with the diagonal lines at least 0.57 apart in (y - x), cleared it. **Do check each QFN fan-out diagonal against the neighbouring pad corner as well as the neighbouring trace.**

**R24** Run 004: a castellated footprint from create_footprint (hole centred on the edge) gave one copper_edge_clearance error per pad, because no tool sets the castellated pad property. Traces run to those pads' centres added one more each (cleared by ending them 0.7 mm inside the edge), and the GND castellations were starved thermals on both layers (cleared by a short track into the pour on each layer). **Do end traces into edge pads at least 0.6 mm inside the edge, tie edge GND pads into the pour by track on each layer, and report the one-per-pad edge errors as intended.**

**R25** Run 004: 0402/0603 parts at rotation 90 put pad 1 at +y (below) and at 270 above; a 4-pad 3225 crystal at 270 put pin 1 top-left and pin 3 bottom-right. **Do read get_component_pads after the first rotation of each footprint type and pick 90 or 270 by where pad 1 must face.**

**R26** Run 005: run_drc reads the board file on disk; after a refill whose auto-save was refused, DRC reported the previous state and an experiment looked like it had failed. **Do call save_project with force after every refill or move and before every run_drc.**

**R27** Run 005: deleting the bridge that joined two halves of a power net left the net split, and run_drc still reported 0 errors and no unconnected item (Run 001 had already seen an unconnected pad missing from the summary). Run 006: a pre-pour DRC with every GND pad still unconnected reported no unconnected item at all, so the tool's DRC does not report unconnected items. Run 007: a sense track ended 2.05 mm from the centre of a 4 mm track's round end (radius 2), touching only by its own width; a joining segment to the wide track's centreline made the connection certain. **Don't take run_drc's 0 errors as proof of connectivity; end every track inside a pad or on another track's centreline so track_dangling flags gaps, and audit each net against the schematic before calling the board done.**

**R28** Run 005: no tool removes a no-connect flag, and every spare MCU pin had been flagged at the schematic stage, so a later pin swap to untangle the layout could only use pins that already had labels and cost a via hop. **Don't flag spare MCU pins no-connect until the pin assignment has been checked against the planned fan-out.**

**R29** Run 005: a SOT-23-5 rotated 90 puts pins 1, 2, 3 in one row; a 0.2 mm track between the two pad rows (0.375 mm to each) joined pins 1 and 3 without blocking pin 2's own exit. **Do join the outer pins of a SOT-23-5 row with a track between the pad rows when the middle pin needs its own exit.**

**R30** Run 006: a Phoenix MKDS horizontal terminal has an asymmetric courtyard (-5.755/+5.145 mm across the pin row). check_courtyard_overlaps with a deliberately tight trial `board_outline` reported the overhang per side, which showed that rotation 90 puts the wire side to -x and 270 to +x. **Do probe a connector's body extent per rotation with check_courtyard_overlaps and a trial outline before fixing the board outline.**

**R31** Run 006: add_mounting_hole writes the footprint `MountingHole:MountingHole_3.2mm`, which is not in the library (one lib_footprint_issues warning per hole). check_courtyard_overlaps gave its bbox as about 20 mm wide (text included), which produced false overlaps that DRC did not flag. **Don't move parts for overlaps against add_mounting_hole holes from check_courtyard_overlaps; let DRC judge, and report the per-hole library warning as expected.**

**R32** Run 006: get_component_pads reports pad size in footprint orientation; a 1210 at rotation 270 still read 1.15 x 2.7 although it is 2.7 wide on the board. **Do swap the reported pad x/y for parts rotated 90 or 270 when computing clearances.**

**R33** Run 006: a TO-263-7 regulator's pin order (SW, VIN, BOOT, ...) forced one crossing between the bootstrap net and VIN. Giving the low-current BOOT net a two-via hop on B.Cu kept SW, VIN and VOUT as wide single-layer tracks and left the B.Cu pour almost whole. **Do give the via hop to the low-current net when a regulator's pin order forces a crossing, and keep the power paths on one layer.**

**R34** Run 007: two pins of different nets 0.7 mm apart left as 0.45 mm stubs, then 0.6 mm diagonals. At the bend the two round ends were 0.1 mm apart, and one end sat 0.175 mm from the other pin's stub. Separately, a via sat 0.17 mm from the round end of a 2.5 mm segment. Keeping the exits at pad width until they diverged, and starting the wide segment away from the via, cleared all four. **Do count a track's round end (radius = half its width) at every bend and end when checking clearance, and keep exit tracks at pad width until neighbouring nets have diverged.**

**R35** Run 007: on a fine-pitch regulator, VIN and EN straddled ILIM on one side, so EN tied directly to VIN would have needed a crossing at 0.5 mm pitch. Giving EN its own net through a pull-up resistor let each pin fan out on its own with no via. **Do check a fine-pitch IC for same-net pins separated by another pin before finishing the schematic, and give one of them its own net (a pull-up or 0 Ω) so each escapes separately.**

**R36** Run 008: one check_courtyard_overlaps call with a `positions` map for every part and a trial `board_outline` found 3 same-side overlaps before anything moved, and a second call after adjusting found 0, so no placed part had to be moved twice. **Do validate the whole proposed placement with one virtual check_courtyard_overlaps call before the first move_component.**

**R37** Run 008: a SOIC-8 has no centre pad, so its 5.5 mm between pad rows is free copper; three nets left through the body (one to a via inside it) to parts on the other side, which saved two crossings and gave 0 clearance errors. **Do use the space under a SOIC/SOP body between the pad rows as a routing channel and via site when a pin's net must leave on the far side.**

**R38** Run 008: every segment's coordinates were worked out with pad edges and round ends (R34) before the first route_trace; 56 segments went down with 0 DRC errors on the first pre-pour run and no rework. **Do plan every segment's coordinates and clearances on paper before the first route_trace of a hand-routed board.**

