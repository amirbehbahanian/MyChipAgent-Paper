# Ledger of exp1

One row per run, in the order they ran. Written by scripts/run-next.mjs from ledger.jsonl; do not edit by hand. Tokens are the vendor's totals for the run; USD is what the vendor reported (Anthropic reports it, OpenAI does not).

| # | Run | Case | Condition | Started | Outcome | End | Failed checks | Tool calls | Errors | Exp reads | Exp writes | Trace lines | Minutes | Tokens in | Tokens out | Cache read | Cache write | USD | Note |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | T01 | usb-native-small-board | train | 2026-11-27T18:44 | full | done |  | 420 | 0 | 2 | 3 | 1636 | 36.2 | 236 | 202356 | 22442784 | 386878 | 11.63 |  |
| 2 | T02 | macro-pad | train | 2026-11-27T19:52 | partial | done | drc_no_violations | 547 | 1 | 3 | 4 | 2061 | 47.5 | 284 | 245925 | 33152329 | 480857 | 15.40 |  |
| 3 | T03 | matter-board-for-arduino-tooling | train | 2026-11-27T20:40 | partial | done | drc_no_violations, drc_no_unconnected | 361 | 1 | 4 | 6 | 1316 | 36.6 | 132 | 209256 | 13451139 | 372535 | 9.86 |  |
| 4 | T04 | thumbnail-rp2040-board | train | 2026-11-27T21:16 | partial | done | erc_no_errors, drc_no_violations, spec_outline_max_mm | 479 | 3 | 3 | 4 | 1501 | 33.0 | 142 | 206111 | 13836772 | 389842 | 10.01 |  |
| 5 | T05 | mkr-board-for-audio | train | 2026-11-27T21:50 | full | done |  | 465 | 2 | 2 | 7 | 1643 | 44.7 | 196 | 247547 | 23670333 | 436554 | 13.18 |  |
| 6 | T06 | simple-switcher-5-volt-module | train | 2026-11-27T22:34 | full | done |  | 174 | 0 | 2 | 4 | 802 | 11.3 | 108 | 63388 | 5002890 | 162893 | 3.57 |  |
| 7 | T07 | high-current-synchronous-boost | train | 2026-11-27T22:46 | partial | done | drc_no_violations | 223 | 0 | 3 | 6 | 970 | 15.8 | 96 | 93720 | 7148800 | 228249 | 5.13 |  |
| 8 | T08 | temperature-alarm-buzzer | train | 2026-11-27T23:02 | full | done |  | 151 | 0 | 2 | 5 | 750 | 13.1 | 96 | 76851 | 4947641 | 179306 | 3.96 |  |
| 9 | T09 | thermal-camera | train | 2026-11-27T23:15 | partial | done | drc_no_unconnected | 370 | 2 | 3 | 11 | 1335 | 35.7 | 144 | 219933 | 15199713 | 383038 | 10.50 |  |
| 10 | T10 | wearable-transcription-device | train | 2026-11-27T23:51 | partial | done | export_gerbers | 338 | 2 | 7 | 12 | 1308 | 26.3 | 144 | 160616 | 13103318 | 331506 | 8.49 |  |
| 11 | T11 | uno-shield | train | 2026-11-28T00:18 | full | done |  | 114 | 0 | 2 | 4 | 648 | 12.0 | 98 | 72258 | 5541811 | 166282 | 3.89 |  |
| 12 | T12 | brushless-esc | train | 2026-11-28T00:30 | full | done |  | 690 | 11 | 4 | 7 | 2142 | 85.5 | 286 | 384975 | 41504524 | 620688 | 20.97 |  |
| 13 | T13 | soft-robot-air-pump-driver | train | 2026-11-28T01:55 | full | done |  | 401 | 0 | 5 | 8 | 1362 | 29.6 | 170 | 186277 | 15606165 | 355072 | 9.69 |  |
| 14 | T14 | ct-scanner-data-acquisition | train | 2026-11-28T02:25 | partial | stopped: The time budget ran out. | drc_no_unconnected, export_gerbers, export_drill, export_schematic_pdf | 534 | 22 | 2 | 0 | 1762 | 90.0 |  |  |  |  |  |  |
| 15 | T15 | pocketqube-satellite | train | 2026-11-28T03:55 | full | done |  | 283 | 0 | 2 | 5 | 1114 | 24.3 | 182 | 143524 | 13523326 | 299229 | 7.97 |  |
