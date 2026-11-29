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
| 16 | E09 | ai-camera | experience | 2026-11-28T06:22 | full | done |  | 458 | 3 | 3 | 0 | 1818 | 46.3 | 184 | 257460 | 22862768 | 475907 | 13.53 |  |
| 17 | B09 | ai-camera | base | 2026-11-28T07:09 | partial | done | drc_no_violations, drc_no_unconnected | 440 | 0 | 0 | 0 | 1657 | 33.3 | 196 | 202664 | 19632560 | 402486 | 11.20 |  |
| 18 | B01 | usb-avr-development-board | base | 2026-11-28T07:43 | partial | done | drc_no_unconnected | 391 | 1 | 0 | 0 | 1531 | 29.5 | 220 | 171375 | 17995106 | 353911 | 9.86 |  |
| 19 | E01 | usb-avr-development-board | experience | 2026-11-28T08:12 | partial | done | drc_no_unconnected | 292 | 0 | 2 | 0 | 1203 | 34.2 | 138 | 202213 | 12178644 | 338540 | 9.19 |  |
| 20 | B14 | interface-tool | base | 2026-11-28T08:47 | partial | done | drc_no_violations, drc_no_unconnected | 824 | 3 | 0 | 0 | 2469 | 54.2 | 290 | 333040 | 39130694 | 592040 | 19.23 |  |
| 21 | E14 | interface-tool | experience | 2026-11-28T09:41 | partial | done | drc_no_unconnected | 856 | 4 | 2 | 0 | 2917 | 65.9 | 334 | 369170 | 59604450 | 687636 | 24.81 |  |
| 22 | B11 | mega-shield | base | 2026-11-28T10:47 | partial | done | drc_no_violations | 403 | 2 | 0 | 0 | 1645 | 26.6 | 212 | 154077 | 16071706 | 312944 | 8.80 |  |
| 23 | E11 | mega-shield | experience | 2026-11-28T11:14 | full | done |  | 147 | 0 | 3 | 0 | 731 | 16.4 | 70 | 110821 | 4818343 | 210015 | 4.86 |  |
| 24 | E05 | wifi-and-ble-iot-board | experience | 2026-11-28T11:31 | partial | done | drc_no_unconnected | 449 | 4 | 4 | 0 | 1670 | 56.0 | 208 | 296536 | 29494452 | 503754 | 15.86 |  |
| 25 | B05 | wifi-and-ble-iot-board | base | 2026-11-28T12:27 | partial | done | drc_no_violations, drc_no_unconnected | 663 | 3 | 0 | 0 | 2420 | 63.2 | 290 | 368802 | 34906335 | 613371 | 19.27 |  |
| 26 | E12 | quadcopter-speed-controller | experience | 2026-11-28T13:30 | partial | done | drc_no_violations, drc_no_unconnected | 746 | 3 | 1 | 0 | 2582 | 86.6 | 322 | 510053 | 65628538 | 1353638 | 34.16 |  |
| 27 | B12 | quadcopter-speed-controller | base | 2026-11-28T14:57 | partial | stopped: The time budget ran out. | drc_no_violations, drc_no_unconnected, export_gerbers, export_drill, export_schematic_pdf | 808 | 1 | 0 | 0 | 2507 | 90.0 |  |  |  |  |  |  |
| 28 | B04 | thumbnail-rp2350-board | base | 2026-11-28T16:27 | partial | done | drc_no_violations, drc_no_unconnected | 508 | 4 | 0 | 0 | 1927 | 52.1 | 264 | 302209 | 30393729 | 528828 | 16.36 |  |
| 29 | E04 | thumbnail-rp2350-board | experience | 2026-11-28T17:20 | partial | done | drc_no_violations, drc_no_unconnected | 580 | 0 | 4 | 0 | 2260 | 72.4 | 262 | 412613 | 48805782 | 677004 | 23.43 |  |
| 30 | E07 | higher-current-boost-to-12-volts | experience | 2026-11-28T18:32 | full | done |  | 181 | 0 | 2 | 0 | 867 | 13.8 | 100 | 77969 | 5827639 | 205926 | 4.37 |  |
| 31 | B07 | higher-current-boost-to-12-volts | base | 2026-11-28T18:46 | full | done |  | 211 | 1 | 0 | 0 | 1106 | 16.7 | 188 | 92204 | 12063261 | 236381 | 6.15 |  |
| 32 | E15 | cubesat-mainboard | experience | 2026-11-28T19:03 | full | done |  | 308 | 0 | 1 | 0 | 1206 | 22.8 | 110 | 134591 | 7991340 | 280918 | 6.54 |  |
| 33 | B15 | cubesat-mainboard | base | 2026-11-28T19:26 | partial | done | drc_no_violations | 569 | 4 | 0 | 0 | 2025 | 59.1 | 220 | 360002 | 28899751 | 581318 | 17.63 |  |
| 34 | B06 | 5-volt-step-down-module | base | 2026-11-28T20:26 | full | done |  | 123 | 0 | 0 | 0 | 730 | 6.1 | 110 | 35068 | 3474408 | 136891 | 2.49 |  |
| 35 | E06 | 5-volt-step-down-module | experience | 2026-11-28T20:32 | full | done |  | 127 | 0 | 2 | 0 | 754 | 9.8 | 102 | 54120 | 5107584 | 164232 | 3.42 |  |
| 36 | E03 | matter-radio-board | experience | 2026-11-28T20:42 | partial | done | drc_no_unconnected | 142 | 0 | 3 | 0 | 695 | 10.9 | 88 | 65201 | 4754347 | 172336 | 3.64 |  |
| 37 | B03 | matter-radio-board | base | 2026-11-28T20:53 | partial | done | drc_no_unconnected | 180 | 0 | 0 | 0 | 918 | 12.2 | 134 | 69968 | 6216284 | 168690 | 3.99 |  |
| 38 | B13 | robot-brain | base | 2026-11-28T21:05 | full | done |  | 409 | 2 | 0 | 0 | 1409 | 24.5 | 172 | 145233 | 12492838 | 313672 | 7.91 |  |
| 39 | E13 | robot-brain | experience | 2026-11-28T21:30 | full | done |  | 492 | 3 | 2 | 0 | 1789 | 40.0 | 204 | 215734 | 23803358 | 421969 | 12.45 |  |
| 40 | E10 | portable-dsp-audio-processor | experience | 2026-11-28T22:10 | partial | done | drc_no_unconnected | 652 | 6 | 3 | 0 | 2589 | 83.8 | 304 | 427133 | 50352995 | 712060 | 24.31 |  |
| 41 | B10 | portable-dsp-audio-processor | base | 2026-11-28T23:34 | partial | done | drc_no_violations | 683 | 4 | 0 | 0 | 2422 | 54.4 | 330 | 307768 | 40451981 | 564036 | 18.76 |  |
| 42 | B08 | temperature-and-humidity-sensor-node | base | 2026-11-29T00:29 | partial | done | drc_no_violations | 190 | 0 | 0 | 0 | 923 | 10.3 | 132 | 58221 | 6297203 | 162013 | 3.72 |  |
| 43 | E08 | temperature-and-humidity-sensor-node | experience | 2026-11-29T00:39 | full | done |  | 139 | 0 | 1 | 0 | 787 | 10.0 | 84 | 59654 | 4048846 | 148897 | 3.20 |  |
| 44 | E02 | gaming-keypad | experience | 2026-11-29T00:49 | full | done |  | 402 | 4 | 2 | 0 | 1364 | 31.1 | 122 | 142836 | 10448110 | 310782 | 7.43 |  |
| 45 | B02 | gaming-keypad | base | 2026-11-29T01:21 | partial | done | drc_no_violations, export_gerbers, export_drill, export_schematic_pdf | 432 | 13 | 0 | 0 | 1558 | 30.3 | 204 | 145899 | 15627544 | 300709 | 8.45 |  |
