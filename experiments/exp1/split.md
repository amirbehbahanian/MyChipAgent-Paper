# Experiment 1: the 30 cases and the split

Computed 2026-11-07T20:07:23.445Z by scripts/exp1/cluster.mjs with seed 20261107, weights {"semantic":0.3,"engineering":0.4,"hardness":0.3}, 20 clusters, 15 pairs allotted to difficulty tags in the pool's proportion (5 easy, 7 medium, 3 hard) and then to clusters by size. Pool: 142 eligible prompts of the bank. The method is in docs/plan-experiment-1.md.

| Pair | Cluster | Train | Test | Difficulty | Category (train / test) | S | semantic | engineering | hardness | Assigned by |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | 1 | usb-native-small-board | usb-avr-development-board | easy | 01-development-boards-and-shields | 0.888 | 0.683 | 0.974 | 0.978 | coin |
| 2 | 1 | macro-pad | gaming-keypad | easy | 11-keyboards-and-input | 0.884 | 0.789 | 0.911 | 0.945 | coin |
| 3 | 1 | matter-board-for-arduino-tooling | matter-radio-board | medium | 01-development-boards-and-shields | 0.857 | 0.739 | 0.846 | 0.989 | coin |
| 4 | 1 | thumbnail-rp2040-board | thumbnail-rp2350-board | medium | 01-development-boards-and-shields | 0.853 | 0.719 | 0.921 | 0.896 | coin |
| 5 | 1 | mkr-board-for-audio | wifi-and-ble-iot-board | medium | 01-development-boards-and-shields | 0.85 | 0.779 | 0.861 | 0.907 | coin |
| 6 | 2 | simple-switcher-5-volt-module | 5-volt-step-down-module | easy | 03-power-and-battery | 0.89 | 0.835 | 0.877 | 0.962 | coin |
| 7 | 2 | high-current-synchronous-boost | higher-current-boost-to-12-volts | medium | 03-power-and-battery | 0.885 | 0.693 | 0.947 | 0.995 | coin |
| 8 | 3 | temperature-alarm-buzzer | temperature-and-humidity-sensor-node | easy | 08-sensors-and-instrumentation | 0.856 | 0.779 | 0.867 | 0.918 | coin |
| 9 | 3 | thermal-camera | ai-camera | medium | 09-imaging-and-display / 14-wearables-and-edge-ai | 0.801 | 0.508 | 0.888 | 0.978 | coin |
| 10 | 3 | wearable-transcription-device | portable-dsp-audio-processor | hard | 14-wearables-and-edge-ai / 10-audio-and-music | 0.777 | 0.681 | 0.724 | 0.945 | coin |
| 11 | 4 | uno-shield | mega-shield | easy | 01-development-boards-and-shields | 0.864 | 0.8 | 0.842 | 0.956 | coin |
| 12 | 5 | brushless-esc | quadcopter-speed-controller | medium | 04-motors-and-motion-control / 05-vehicles-drones-and-flight | 0.868 | 0.762 | 0.868 | 0.973 | coin |
| 13 | 6 | soft-robot-air-pump-driver | robot-brain | medium | 04-motors-and-motion-control | 0.758 | 0.66 | 0.725 | 0.901 | coin |
| 14 | 8 | ct-scanner-data-acquisition | interface-tool | hard | 08-sensors-and-instrumentation | 0.736 | 0.637 | 0.671 | 0.923 | coin |
| 15 | 12 | pocketqube-satellite | cubesat-mainboard | hard | 07-space-and-radiation | 0.811 | 0.721 | 0.827 | 0.879 | coin |

## Balance

| Side | Cases | Easy | Medium | Hard | Mean hardness |
|---|---|---|---|---|---|
| train | 15 | 5 | 7 | 3 | 0.347 |
| test | 15 | 5 | 7 | 3 | 0.372 |
| pool | 142 | 51 | 66 | 25 | |

## Clusters

| Cluster | Size | Pairs | Members |
|---|---|---|---|
| 1 | 42 | 5 | teaching-board, gaming-keypad, sixty-keyboard, split-keyboard, password-stick, password-keeper, cheap-arduino, rp2040-in-arduino-uno-shape, usb-avr-development-board, nucleo-compatible-board-with-a-built-in-debugger, microphone-peak-detector, microphone-waveform-display, guitar-distortion-pedal, usb-midi-foot-controller, touch-and-encoder-midi-controller, retro-pc-on-a-microcontroller, hardware-security-token, macro-pad, custom-keyboard-on-a-32u4, samd21-iot-board, bare-atmega328-board, usb-native-small-board, wifi-and-ble-iot-board, rp2040-in-the-nano-shape, mkr-board-for-audio, minimal-8-mhz-board, pico-2-shield, pico-shield, thumbnail-rp2350-board, thumbnail-rp2040-board, bluetooth-thumbnail-board, bluetooth-board-with-sensors, esp32-s3-thumbnail-board, esp32-s3-camera-board, risc-v-wireless-board, low-power-esp32-iot-board, esp8266-mini-board, wifi-and-mesh-development-board, matter-radio-board, matter-board-for-arduino-tooling, nucleo-32-style-board, ultra-low-power-stm32-board |
| 2 | 20 | 2 | usb-c-power-delivery-source, multi-rail-power-board, power-bank-controller, mosfet-gate-driver, single-cell-lithium-power-module, constant-current-led-driver, 5-volt-step-down-module, simple-switcher-5-volt-module, second-5-volt-buck-module, small-boost-to-12-volts, higher-current-boost-to-12-volts, power-module-with-the-inductor-inside, dual-output-regulator, compact-5-volt-buck, 5-volt-buck-with-wide-input, high-current-synchronous-boost, tiny-3-3-volt-boost, 12-volt-boost-module, led-backlight-boost, bench-supply-of-the-whole-set |
| 3 | 16 | 3 | thermal-camera, ai-camera, sensor-node, dual-tank-water-level-monitor, uv-and-co2-exposure-meter, muscle-signal-recorder, portable-dsp-audio-processor, pocket-sampler-and-drum-machine, temperature-alarm-buzzer, bluetooth-volume-knob, wearable-transcription-device, audio-data-collection-board-for-tinyml, solar-lorawan-sensor-node, smart-bee-hotel, temperature-and-humidity-sensor-node, handheld-thermometer-and-logger |
| 4 | 12 | 1 | rigid-flex-breakout, debug-breakout, pi-addon, ir-remote, universal-chip-adapter, usb-shield-for-a-nucleo-board, pi-rgb-light-add-on-with-motion-sensing, mega-shield, uno-shield, wireless-shield-for-an-uno, pi-carrier-and-shield, addressable-led-hat |
| 5 | 11 | 1 | motor-board, traction-controller, bldc-shield, sensorless-module, brushless-esc, esc-dev-board, modular-motion, printer-mainboard, marine-electrical-distribution-panel, quadcopter-speed-controller, brushless-motor-driver |
| 6 | 8 | 1 | robot-brain, reflow-controller, wifi-rgb-strip-controller, model-railway-command-station, time-lapse-camera-trigger, robot-control-board, small-mobile-robot-platform, soft-robot-air-pump-driver |
| 7 | 5 | 0 | industrial-controller, multiport-controller, nixie-clock, mesh-gateway, smart-automation-controller |
| 8 | 5 | 1 | laser-dac, bench-instrument, interface-tool, dosimeter, ct-scanner-data-acquisition |
| 9 | 4 | 0 | quadcopter, flight-controller, airspeed-sensor, flight-controller-with-video-overlay |
| 10 | 4 | 0 | class-d-stereo-amplifier, mono-20-watt-amplifier, sixteen-channel-relay-board, portable-speaker |
| 11 | 3 | 0 | shortwave-upconverter, gnss-receiver, radar-sensor-board |
| 12 | 3 | 1 | pocketqube-satellite, cubesat-mainboard, space-dosimeter |
| 13 | 3 | 0 | battery-management-with-can, small-diy-battery-management, phone-charge-guard |
| 14 | 2 | 0 | rugged-edge-computer, fpga-learning-board |
| 15 | 2 | 0 | pov-display, four-camera-3d-scanning-array |
| 16 | 2 | 0 | engine-ecu, car-infotainment |

## Twins skipped (hybrid similarity 0.9 or more)

- cluster 1: esp32-s3-thumbnail-board and risc-v-wireless-board (0.918)
- cluster 2: small-boost-to-12-volts and 12-volt-boost-module (0.916)

## Excluded from the pool

- linux-sbc: The prompt requires a 64-bit processor with soldered DDR3; no part and no length matching; the toolchain cannot express it (shown in August, rules R70 and R84 there), so no acceptance test can be met.
- zynq-high-performance-computing-board: The prompt requires Zynq with its own DDR3 bus; the toolchain cannot express it (shown in August, rules R70 and R84 there), so no acceptance test can be met.
- tiny-module-with-pci-express: The prompt requires PCI Express card edge with differential pairs at controlled impedance; the toolchain cannot express it (shown in August, rules R70 and R84 there), so no acceptance test can be met.
- linux-phone-developer-kit: The prompt requires an application processor with LPDDR memory; the toolchain cannot express it (shown in August, rules R70 and R84 there), so no acceptance test can be met.
- open-laptop-mainboard: The prompt requires DDR on the module side, HDMI and display pairs; the toolchain cannot express it (shown in August, rules R70 and R84 there), so no acceptance test can be met.
- do-it-yourself-laptop-mainboard: The prompt requires DDR3 beside an ARM module; the toolchain cannot express it (shown in August, rules R70 and R84 there), so no acceptance test can be met.
- flash-drive-sized-computer: The prompt requires a full Linux computer with RAM; the toolchain cannot express it (shown in August, rules R70 and R84 there), so no acceptance test can be met.
- secure-flash-drive-computer: The prompt requires a full Linux computer with RAM; the toolchain cannot express it (shown in August, rules R70 and R84 there), so no acceptance test can be met.
- cellular-iot-all-in-one: The prompt requires an ARM Linux processor with memory; the toolchain cannot express it (shown in August, rules R70 and R84 there), so no acceptance test can be met.
- fpga-video-capture-platform: The prompt requires DDR frame buffer and controlled-impedance HDMI pairs; the toolchain cannot express it (shown in August, rules R70 and R84 there), so no acceptance test can be met.
- wideband-software-defined-radio: The prompt requires a 6 GHz signal path needs a stated dielectric; the toolchain cannot express it (shown in August, rules R70 and R84 there), so no acceptance test can be met.
- bluetooth-experimentation-radio: The prompt requires an antenna matching network needs a known trace impedance; the toolchain cannot express it (shown in August, rules R70 and R84 there), so no acceptance test can be met.
- satellite-communications-board: The prompt requires S-band amplifier and filters need a stated dielectric; the toolchain cannot express it (shown in August, rules R70 and R84 there), so no acceptance test can be met.
- fpga-ai-accelerator: The prompt requires DDR bus with length matching; the toolchain cannot express it (shown in August, rules R70 and R84 there), so no acceptance test can be met.
- single-board-linux-computer: The prompt requires DDR3 memory bus; the toolchain cannot express it (shown in August, rules R70 and R84 there), so no acceptance test can be met.
- usb-c-hub: The prompt requires controlled impedance and length matching on USB pairs; the toolchain cannot express it (shown in August, rules R70 and R84 there), so no acceptance test can be met.
- fpga-in-the-mkr-shape: The prompt requires HDMI differential pairs at controlled impedance in a tiny outline; the toolchain cannot express it (shown in August, rules R70 and R84 there), so no acceptance test can be met.
- dual-band-wifi-board: The prompt requires 5 GHz antenna feed line needs a stated dielectric; the toolchain cannot express it (shown in August, rules R70 and R84 there), so no acceptance test can be met.
- cortex-m7-evaluation-board: The prompt requires an SDRAM bus and Ethernet pairs; the toolchain cannot express it (shown in August, rules R70 and R84 there), so no acceptance test can be met.
