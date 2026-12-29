# Device settings: blinds, safe values, outputs, sensors, readers

What the settings on a device's service page mean, by property key. Compiled from the Core's source (2025.2) and the app's (2026.1); **not tested live** unless a line says so. Tested on TEST objects (virtual blinds, a Modbus emulator): small changes, the window and sun settings, periodic write, change thresholds and `NegateState`. Anything that needs real bus hardware is not. Settings of virtual devices are in `writing.md`, Modbus and Packet Parser scripts in `interfaces.md`.

## Reading and changing a setting

- **Read:** every setting is a string in the device's properties: `out/config/` after `export.mjs`, or `DeviceProperties` in `out/reconnect.json`. A key that is missing has its default.
- **Change:** `MessageUpdateDevicePropertiesRequest` with only the changed keys (`writing.md`, "Device properties"). The request itself is tested, the keys below are not: on a real device each one needs a plan with the old value kept for undo.
- **Numbers and booleans** are strings: `"60000"`, `"0.5"` (decimal point), `"True"` / `"False"`.
- **The Core stops and starts the device again after every property change,** even for a harmless key. A TapHome Bus device then sends its settings to the module again.
- **The Core checks little.** The ranges below are the app's; the Core stores what it gets and only corrects a few values, as noted.

## Blinds

The movement keys are the same for all timed TapHome Bus blinds (`TapHomeBusBlind`, `…BlindOnUO`, `…CurrentLimitedBlind`); slides have those that don't concern the slats. The window and sun keys also exist on virtual, KNX, Packet Parser and ZigBee blinds.

> **A changed blind can move by itself.** `CalibrateOnInit` ("Start calibration when module is initialized") is on by default, and the Core sends the blind's whole setup to the module when the device starts, which it does after any property change. Whether the module then runs a calibration is decided in its firmware and was not tested. Treat every property change on a real bus blind as something that may move it: tell the user and get a yes.

### Movement

| Key | Default | Range | Meaning |
|---|---|---|---|
| `DurationLevelUp`, `DurationLevelDown` | 60000 | 20–1200000 ms | full travel. Below 20 the Core uses the other direction's value and logs a warning |
| `DurationAngleUp`, `DurationAngleDown` | 1100 | 20–60000 ms | full slat tilt; the app suggests 1.14 s for 90° and 1.5 s for 180° slats |
| `StartDelayUp`, `StartDelayDown` | 155 | 10–30000 ms | time until the motor starts moving. Too low: a full 0 → 100 % tilt is right, but a tilt in 10 % steps doesn't reach the end |
| `DirectionChangeDelay` | 500 | 10–5000 ms | pause when the motor reverses. The Core replaces a value outside 20–5000 with 500 |
| `TerminalUp`, `TerminalDown` | – | | the two outputs; set by the module's terminal configuration (`bus-modules.md`), don't edit them here |
| `EnableTransaction` | False | | "synchronized actions" (switches have it too): devices with it on act at the same moment. Many motors starting at once draw a high inrush current |
| `EnableBackupPosition` | True | | the module keeps the last position when the power goes off |
| `StartupValueSource` | | | `ReadFromDevice` makes the Core read the position back from the module after a start |

**Calibration** means driving to an end stop so that the module knows the position again:

| Key | Default | Meaning |
|---|---|---|
| `CanCalibrateUp`, `CanCalibrateDown` | True | allowed at the top (level 0 %) / at the bottom (level 100 %) |
| `CalibrateOnInit` | True | calibrate when the module is initialized |
| `CalibrateOnMovingToBorders` | True | calibrate whenever the blind is sent to 0 % or 100 % |
| `CalibrateOnly20PercentWhenMovingToBorders` | True | then run only 20 % longer instead of a full travel |
| `CalibrationCurrent`, `NormalOperationCurrent`, `NormalOperationCurrentDown` | 9 | 0–100 %, motor current on modules that measure it (current-limited blinds) |

Current-limited blinds also have `MaxMulCurrentDown` (0–250 %). Encoder blinds use `NumerOfImpulsesTotal` (spelled so), `NumberOfImpulsesForAngle`, `ImpulsesPerSecond`, `MaxTimeForEncoderSignalUp/Down`, `ReverseDirection`, `CalibrationFromControlUnit` and `MinPWMValue` instead of the durations.

The app's calibration wizard measures the times by moving the blind (`MessageTapHomeBusBlindStartSoftwareCalibrationRequest`). It wants a local connection and no smart rule active on the blind. The skill never starts it.

### Why a small change does nothing

The Core doesn't send a blind request from a rule to the hardware when the difference is too small to drive exactly. A direct change by the user is not filtered.
- **The new value is stored and shown anyway.** On a virtual blind a script rule's 0.54 → 0.56 → 0.52 and level 0.508 → 0.512 all appeared as the blind's value. The filter sits behind it (`Device.SendCoreValuesToDevice`, from the source) and compares with the last value *sent*, so small steps add up until one is large enough. A blind can therefore show a slightly different position than the motor has.
- **Slope:** the change must be more than 0.05, or go to exactly 0 or 1.
- **Level:** the change must be more than `(DurationAngleUp / (DurationLevelUp + StartDelayUp) + StartDelayUp / DurationLevelUp) × 1.12`, or go to exactly 0 or 1. With the default times that is about 2.3 % (a virtual blind has no times: 1.12 %).

### Window and sun

Used only by the rule "Prispôsobovanie žalúzií podľa slnka" (BlindsAccordingToSun, type 3 in `rule-types.md`). Wrong values here are the usual reason why that rule closes the blinds at the wrong time.

| Key | Default | Meaning |
|---|---|---|
| `WindowHorizontalAngle` | 0 | azimuth of the window, 0–360°: 0 north, 90 east, 180 south, 270 west |
| `OffsetLeft`, `OffsetRight` | 0 | 0–90°, angle between the window's plane and an obstacle on that side (a wall, another building) |
| `OffsetTop` | 0 | 0–90°, the same from above (a balcony) |
| `OffsetBottom` | 0 | 0–90°, angle between the horizon and an obstacle below (a hill, another building) |
| `WindowHeight` | 2.0 | m |
| `DistanceFromFloorToWindow` | 1.0 | m |
| `Type180` | False | True = 180° slats, False = 90° |
| `CoolingAngleSunElevation0` / `15` / `30` / `45` / `60` / `75` / `90` | 80 / 60 / 40 / 20 / 10 / 0 / 0 | slope in % at that sun elevation, for keeping heat out |
| `HeatingAngleSunElevation0` … `90` | 0 | the same for letting heat in |

**How the rule uses them:**
1. **Is the sun on the window?** The sun's azimuth must be between `WindowHorizontalAngle − (90 − OffsetLeft)` and `WindowHorizontalAngle + (90 − OffsetRight)`, and its elevation between `OffsetBottom` and `90 − OffsetTop`. Otherwise the rule asks for nothing.
2. **Cooling or heating table?** With a thermostat: room above the set point + hysteresis → cooling table, below the set point − hysteresis → heating table, in between the last choice stays. The set point is first shifted by `TemperatureOffset`: minus in Cooling mode, plus in Heating mode. Without a thermostat, Heating mode uses the heating table and every other mode the cooling one.
3. **Slope:** interpolated between the two nearest elevations, for the sun's position half a `ChangeInterval` ahead. The interpolation always **subtracts** the difference, so it is right only for tables that fall or stay level as the sun rises. In a table that rises with elevation, the slope drops between two points and jumps at the next one. Tested: a table of 30 % at 15° and 70 % at 30° gave 21 % at 18.3° instead of 39 %.
4. **Level:** with both `LevelCooling` and `LevelHeating` set on the rule, it is one of these two. With them empty it is computed so that the sun reaches at most `SunrayDepth` metres into the room: `1 − (tan(elevation) × SunrayDepth − DistanceFromFloorToWindow) / WindowHeight`, limited to 0–1.

Tested with virtual blinds and the virtual sun variables: the slope (0.556 computed, 0.56 set) and level (0.177, set 0.18) match these formulas and are rounded to 2 decimals. A window facing away, `OffsetBottom` above the sun, both thermostat tables with the hysteresis band, and fixed `LevelCooling`/`LevelHeating` behaved as described. When the rule asks for nothing, the blind keeps its last position.

**Two Core bugs to avoid (both seen live on 2025.2):**
- **Blinds with different window settings need their own rule each** (fixed in Core 2026.1, tested there)**.** The rule remembers one last slope and level for all its blinds. A blind gets its own values only at the planned change times (multiples of `ChangeInterval` from `TimeBegin`). In between, and right after the rule is stored, every blind gets the values calculated last, usually another blind's. In the test (`ChangeInterval` 3, own slopes 0.56 and 0.13) the second blind stood at 0.56 until the planned minute, then got its 0.13, and one minute later the first blind moved to 0.13 too. Blinds with the same direction, obstacles, size and tables can share a rule.
- **Never store a rule with `Sensitivity` Immediate and no `BrightnessSensorId`** (fixed in Core 2026.1, tested there)**.** It breaks the minute tick for other rules too.
  - **Cause:** Immediate reads the newest entry of the rule's brightness history (`History.First.Value` in `UpdateTriggerState`) without checking that there is one. Only a sensor with a value fills the history, so the evaluation throws. Low, Medium and High loop over the history and accept an empty one.
  - **Effect:** the exception ends the whole evaluation pass, and the Core only writes it to its own log. The minute tick is one pass for all rules with a clock input, so none of them gets it: other sun rules, week plans, limiting conditions with a time, the once-a-minute run of Equation rules. The same happens to any other change that wakes the broken rule, and to every rule that writes the same blind.
  - **Not affected** (from the source): rules woken by a button or a value change, and the exact moments that daily plans, countdown and lighting timers and sequences schedule for themselves, because those wake one rule only.
  - **When:** only from half an hour before `TimeBegin` to `TimeEnd`; outside these hours the check is skipped.
  - **Seen live:** three other sun rules stood still for three ticks and went on at the first tick after the broken rule was deleted. The other rule types are from the source.
  - **How to recognise it:** the rule reports no error; `rule.mjs` shows its status as `NoInfo`. Deleting or disabling it ends the problem at the next tick.
  - **It can come from the app** (from the source): choose a sensor, set Immediate, remove the sensor again. The app hides the sensitivity but keeps it. A rule that had a sensor before keeps its old history and works until that is lost; the Core saves it only when it stops normally, so a power cut can start the fault later. A sensor that was deleted or has no value yet has the same effect while the history is empty.

**When the rule is active at all** (its own parameters):
- From half an hour before `TimeBegin` to `TimeEnd` for the brightness check, and only between `TimeBegin` and `TimeEnd` for the calculation (whole hours, local time).
- With a brightness sensor: `Sensitivity` Immediate compares the current minute with `BrightnessThreshold` (%). Low, Medium and High look at the last 20, 10 and 5 minutes, and at least half of them must be above it. After it drops, the rule holds for `BackToNormalTime`, and even with 0 lets go only at the next evaluation (a minute tick or a sensor change).
- `LowBrightnessActive` keeps the rule going for the rest of the day once it has been active that day. Without a sensor the brightness doesn't matter.
- A thermostat in error or without a temperature stops the changes.

### Commands besides level and slope

Values: `BlindsLevel` (0 up, 1 down), `BlindsSlope`, `BlindsIsMoving`, `BlindCommandState`. The action keys for stop, forced movement and calibration are in `writing.md`, "All action keys".

## Safe values (`SafeValues`)

What a TapHome Bus module does on its own **after more than 10 minutes without the Core** (the app's "Bezpečné hodnoty" / "Safe values").

Format: `"<ValueLogType id>:<value>"` pairs separated by commas. `NaN`, the default, means none is set.

| Device | Default string | Value |
|---|---|---|
| Blind | `46:NaN,10:NaN` | level and slope 0–1 |
| Slide / slats | `46:NaN` / `10:NaN` | 0–1 |
| Dimmer | `42:NaN` | 0–1 |
| Switch | `48:NaN` | 0 or 1 |
| Colour light | `HueDegrees`, `Saturation` and `HueBrightness` | all three must be set, otherwise none applies |
| Tunable white | `CorrelatedColorTemperature` and `HueBrightness` | both must be set |

Example: `"46:0,10:NaN"` pulls a blind up when the Core is gone. An entry that can't be parsed counts as not set, without an error.

## Bus dimmers and analog outputs

| Key | Default | Meaning |
|---|---|---|
| `NegatedValue` | False | "negate output": 80 % sets the output to 20 % |
| `UseLightingLinearization` | False (True on LEDOC and DIM8) | "relative luminance", the CIE 1931 curve: dimming looks even to the eye |
| `UseLinearizationOfACPower` | False (True on DIM8) | "AC dimming": even electrical power on a phase-cut dimmer |
| `DimmerStepTime` | 0 | 0–10000 ms, fade time when the request has no `FadeTimeMs` of its own |
| `OutputType` | 255 | 0 none, 1 voltage, 2 current, 3 PWM, 4 DMX 8-bit, 5 DMX 16-bit, 6 push-pull, 7 leading edge, 8 trailing edge, 255 the module's default |
| `OnValue`, `OffValue` | | 0–10 V, for a switch or blind on an analog output (`…OnUO`) |
| `PWM1Freq` … `PWM3Freq` | | 1–25000 Hz (CORE20 module) |
| `PWMPeriod` | | 600–7200 s, slow PWM of a valve output |

- The Core applies them in the order negate → luminance → AC power, so the voltage measured on the output isn't the percentage in the app. That is not a fault.
- With a linearization on, the module can fade for at most 1.2 s by itself (300 s without); the Core drives a longer fade in steps.
- The wrong `OutputType` (leading or trailing edge) can damage a dimmer or a lamp. Never change it without the user confirming the load.

## Inputs and sensors

| Key | On | Meaning |
|---|---|---|
| `NegateState` | switches, reed contacts, push buttons | swaps 0 and 1 between the hardware and the Core, in both directions (tested on a Modbus switch and reed contact) |
| `TemperatureCalibration` | temperature sensors | °C **added** to the measured value |
| `HumidityCalibration` | humidity sensors | percentage points, integer, added |
| `CO2Calibration` | CO2 sensors | added to the measured value (ppm). Not the same as the sensor's own calibration (`calibrate-co2-sensor`), which needs fresh air |
| `MinimumTimeSpan` | bus analog input, brightness, CO2 | 1–300 s, default 15: shortest time between two updates. An input that changes too fast gets the warning `UniversalInputChangesTooOften` |
| `MinimumVoltage`, `MaximumVoltage`, `SignificantVoltageChange` | bus analog input | the measured range, and the change that counts (default 0.1 V) |
| `MinTemperature`, `MaxTemperature` | thermostats | limits of the set point, °C |

A calibration changes only new values. The history keeps the old ones, so note the date of the change.

## Modbus and Packet Parser devices

- **`ShouldDoPeriodicWrite`** ("Periodic write", default False): with True, the write script also runs on every regular poll, not only when a value waits to be written. For a slave that forgets its value or falls back without regular writes. It adds a write to every poll of the bus. Tested against an emulator: each poll wrote first and read after, so a restarted slave that had lost its value got it back on the first poll, while a normal switch took over the slave's 0. The other side of it: a change made on the slave itself is overwritten.
- **`VltEpsilons`**: how much a value must differ from the last one to count as a change (history, log, rules). JSON `[{"Key":<ValueLogType id>,"Value":<epsilon>}]`; empty = the defaults, which the Core then fills in. Raise it on a noisy value that fills the log. Tested on a variable with epsilon 10: 215 → 218 → 222 stayed at 215, 230 was taken, so the comparison is with the last accepted value. The defaults:

| Value type | Epsilon |
|---|---|
| most types | 0.005 |
| voltage, current | 0.001 |
| frequency, electricity consumption and demand, gas in kWh/kW, rain | 0.0001 |
| gas and water consumption and demand | 0.00001 |
| `SensorBrightness` | 0.000005 |

## Wiegand reader (`TapHomeBusWiegandInput`)

| Key | Default | Meaning |
|---|---|---|
| `UsePinCodeLength`, `PinCodeLength` | True, 4 | the PIN is complete after that many digits |
| `UseHashAsEnter` | True | `#` ends the PIN |
| `UseStarAsESC` | True | `*` clears it |
| `MaxKeyboardPinEnterTime` | 8 s | longest pause between two keys |
| `MinTimeBetweenCardSwiping` | 5 s | the same card is refused again within this time (result 5, `AccessInTooShortTime`); 0 = off |
| `MaxTimeBetweenCardSwipingAndPinEnter` | 10 s | time to enter the PIN after a card that has one; 0 = no limit |

The app allows a `PinCodeLength` of 4–8. With `UsePinCodeLength` on, a PIN of another length can't be entered, so changing the length can lock people out (inferred; the module does the counting). How the reader decides (card, PIN, week plan) and the result codes are in `access-control.md`. Its safety rules apply to a reader's settings too.
