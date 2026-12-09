# Experiment 1: the review

Made by `scripts/review/exp1-review.mjs` on 2026-12-09, then read by hand. Every one of the 45 ledger rows was checked against its run folder, and the board checker (unchanged) was run again on every board.

## Verdict

- **All 45 rows check out; no issue was found.** For every run the prompt hashes to the ledger and the schedule, the report names the same conversation, model and version, the trace hashes to the ledger and its last cost equals the ledger's dollars.
- **The conditions held.** The training runs chain (each one starts from the library the previous one left); every run without experience started with no folder and ended with the empty skeleton (0007f5cff15c); every run with experience started and ended with the frozen library (a0efe12cf4bf) and wrote nothing to it.
- **The board checker, run again today, gives the same outcome and the same failed checks for all 45 boards.**
- **The result recomputes exactly:** full boards 8 of 15 in training, 3 without experience, 8 with; checks passed 196/223 without, 214/223 with; pairs: both full 3, only with experience 5, only without 0, neither 7; exact sign test one-sided p = 0.03125, two-sided p = 0.0625.
- **Two runs reported no cost:** T14 and B12 hit the 90-minute clock; the IDE writes the cost only at a run's end.

## Run by run

| Run | Case | Condition | Version | Outcome | Checks | Recheck | Experience folder | Reads | Writes | Min | USD |
|---|---|---|---|---|---|---|---|---|---|---|---|
| T01 | usb-native-small-board | train | 0.1.0 | full | 15/15 | full 15/15 | 0007f5cff15c -> 5035a89aa824 | 2 | 3 | 36.2 | 11.63 |
| T02 | macro-pad | train | 0.1.0 | partial | 15/16 | partial 15/16 | 5035a89aa824 -> ac36e9e1968b | 3 | 4 | 47.5 | 15.40 |
| T03 | matter-board-for-arduino-tooling | train | 0.1.0 | partial | 13/15 | partial 13/15 | ac36e9e1968b -> ad5e8504dfe0 | 4 | 6 | 36.6 | 9.86 |
| T04 | thumbnail-rp2040-board | train | 0.1.0 | partial | 12/15 | partial 12/15 | ad5e8504dfe0 -> 55eba7f2a110 | 3 | 4 | 33 | 10.01 |
| T05 | mkr-board-for-audio | train | 0.1.0 | full | 15/15 | full 15/15 | 55eba7f2a110 -> c9d863c07bdd | 2 | 7 | 44.7 | 13.18 |
| T06 | simple-switcher-5-volt-module | train | 0.1.0 | full | 15/15 | full 15/15 | c9d863c07bdd -> 0be22be85678 | 2 | 4 | 11.3 | 3.57 |
| T07 | high-current-synchronous-boost | train | 0.1.0 | partial | 14/15 | partial 14/15 | 0be22be85678 -> b9791b10e525 | 3 | 6 | 15.8 | 5.13 |
| T08 | temperature-alarm-buzzer | train | 0.1.0 | full | 14/14 | full 14/14 | b9791b10e525 -> e912db951f8e | 2 | 5 | 13.1 | 3.96 |
| T09 | thermal-camera | train | 0.1.0 | partial | 13/14 | partial 13/14 | e912db951f8e -> 9e00cee04a40 | 3 | 11 | 35.7 | 10.50 |
| T10 | wearable-transcription-device | train | 0.1.0 | partial | 13/15 | partial 13/15 | 9e00cee04a40 -> f48e358a118f | 7 | 12 | 26.3 | 8.49 |
| T11 | uno-shield | train | 0.1.0 | full | 15/15 | full 15/15 | f48e358a118f -> 367e811eabc1 | 2 | 4 | 12 | 3.89 |
| T12 | brushless-esc | train | 0.1.0 | full | 14/14 | full 14/14 | 367e811eabc1 -> 31ca03f0909f | 4 | 7 | 85.5 | 20.97 |
| T13 | soft-robot-air-pump-driver | train | 0.1.0 | full | 15/15 | full 15/15 | 31ca03f0909f -> 351d66a7c617 | 5 | 8 | 29.6 | 9.69 |
| T14 | ct-scanner-data-acquisition | train | 0.1.0 | partial | 9/15 | partial 9/15 | 351d66a7c617 -> 351d66a7c617 | 2 | 0 | 90 | n/a |
| T15 | pocketqube-satellite | train | 0.1.0 | full | 14/14 | full 14/14 | 351d66a7c617 -> a0efe12cf4bf | 2 | 5 | 24.3 | 7.97 |
| E09 | ai-camera | experience | 0.1.2 | full | 14/14 | full 14/14 | a0efe12cf4bf -> a0efe12cf4bf | 3 | 0 | 46.3 | 13.53 |
| B09 | ai-camera | base | 0.1.2 | partial | 12/14 | partial 12/14 | absent -> 0007f5cff15c | 0 | 0 | 33.3 | 11.20 |
| B01 | usb-avr-development-board | base | 0.1.2 | partial | 15/16 | partial 15/16 | absent -> 0007f5cff15c | 0 | 0 | 29.5 | 9.86 |
| E01 | usb-avr-development-board | experience | 0.1.2 | partial | 15/16 | partial 15/16 | a0efe12cf4bf -> a0efe12cf4bf | 2 | 0 | 34.2 | 9.19 |
| B14 | interface-tool | base | 0.1.2 | partial | 12/14 | partial 12/14 | absent -> 0007f5cff15c | 0 | 0 | 54.2 | 19.23 |
| E14 | interface-tool | experience | 0.1.2 | partial | 13/14 | partial 13/14 | a0efe12cf4bf -> a0efe12cf4bf | 2 | 0 | 65.9 | 24.81 |
| B11 | mega-shield | base | 0.1.2 | partial | 14/15 | partial 14/15 | absent -> 0007f5cff15c | 0 | 0 | 26.6 | 8.80 |
| E11 | mega-shield | experience | 0.1.2 | full | 15/15 | full 15/15 | a0efe12cf4bf -> a0efe12cf4bf | 3 | 0 | 16.4 | 4.86 |
| E05 | wifi-and-ble-iot-board | experience | 0.1.2 | partial | 14/15 | partial 14/15 | a0efe12cf4bf -> a0efe12cf4bf | 4 | 0 | 56 | 15.86 |
| B05 | wifi-and-ble-iot-board | base | 0.1.2 | partial | 13/15 | partial 13/15 | absent -> 0007f5cff15c | 0 | 0 | 63.2 | 19.27 |
| E12 | quadcopter-speed-controller | experience | 0.1.2 | partial | 13/15 | partial 13/15 | a0efe12cf4bf -> a0efe12cf4bf | 1 | 0 | 86.6 | 34.16 |
| B12 | quadcopter-speed-controller | base | 0.1.2 | partial | 8/15 | partial 8/15 | absent -> 0007f5cff15c | 0 | 0 | 90 | n/a |
| B04 | thumbnail-rp2350-board | base | 0.1.2 | partial | 13/15 | partial 13/15 | absent -> 0007f5cff15c | 0 | 0 | 52.1 | 16.36 |
| E04 | thumbnail-rp2350-board | experience | 0.1.2 | partial | 13/15 | partial 13/15 | a0efe12cf4bf -> a0efe12cf4bf | 4 | 0 | 72.4 | 23.43 |
| E07 | higher-current-boost-to-12-volts | experience | 0.1.2 | full | 16/16 | full 16/16 | a0efe12cf4bf -> a0efe12cf4bf | 2 | 0 | 13.8 | 4.37 |
| B07 | higher-current-boost-to-12-volts | base | 0.1.2 | full | 16/16 | full 16/16 | absent -> 0007f5cff15c | 0 | 0 | 16.7 | 6.15 |
| E15 | cubesat-mainboard | experience | 0.1.2 | full | 14/14 | full 14/14 | a0efe12cf4bf -> a0efe12cf4bf | 1 | 0 | 22.8 | 6.54 |
| B15 | cubesat-mainboard | base | 0.1.2 | partial | 13/14 | partial 13/14 | absent -> 0007f5cff15c | 0 | 0 | 59.1 | 17.63 |
| B06 | 5-volt-step-down-module | base | 0.1.2 | full | 15/15 | full 15/15 | absent -> 0007f5cff15c | 0 | 0 | 6.1 | 2.49 |
| E06 | 5-volt-step-down-module | experience | 0.1.2 | full | 15/15 | full 15/15 | a0efe12cf4bf -> a0efe12cf4bf | 2 | 0 | 9.8 | 3.42 |
| E03 | matter-radio-board | experience | 0.1.2 | partial | 15/16 | partial 15/16 | a0efe12cf4bf -> a0efe12cf4bf | 3 | 0 | 10.9 | 3.64 |
| B03 | matter-radio-board | base | 0.1.2 | partial | 15/16 | partial 15/16 | absent -> 0007f5cff15c | 0 | 0 | 12.2 | 3.99 |
| B13 | robot-brain | base | 0.1.2 | full | 14/14 | full 14/14 | absent -> 0007f5cff15c | 0 | 0 | 24.5 | 7.91 |
| E13 | robot-brain | experience | 0.1.2 | full | 14/14 | full 14/14 | a0efe12cf4bf -> a0efe12cf4bf | 2 | 0 | 40 | 12.45 |
| E10 | portable-dsp-audio-processor | experience | 0.1.2 | partial | 14/15 | partial 14/15 | a0efe12cf4bf -> a0efe12cf4bf | 3 | 0 | 83.8 | 24.31 |
| B10 | portable-dsp-audio-processor | base | 0.1.2 | partial | 14/15 | partial 14/15 | absent -> 0007f5cff15c | 0 | 0 | 54.4 | 18.76 |
| B08 | temperature-and-humidity-sensor-node | base | 0.1.2 | partial | 13/14 | partial 13/14 | absent -> 0007f5cff15c | 0 | 0 | 10.3 | 3.72 |
| E08 | temperature-and-humidity-sensor-node | experience | 0.1.2 | full | 14/14 | full 14/14 | a0efe12cf4bf -> a0efe12cf4bf | 1 | 0 | 10 | 3.20 |
| E02 | gaming-keypad | experience | 0.1.2 | full | 15/15 | full 15/15 | a0efe12cf4bf -> a0efe12cf4bf | 2 | 0 | 31.1 | 7.43 |
| B02 | gaming-keypad | base | 0.1.2 | partial | 9/15 | partial 9/15 | absent -> 0007f5cff15c | 0 | 0 | 30.3 | 8.45 |
