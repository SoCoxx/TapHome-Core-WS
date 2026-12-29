# Rule types, actions and manual override (from the app's code)

This file was compiled from the decompiled app (`TapHome.Core.Lib.Model`, `TapHome.Client.Desktop.Wpf`, `TapHome.Translations.sk`). It describes what the app writes and how its editors label each field. How the Core evaluates rules is in `core-engine.md`; what has been verified live is in `smart-rules.md`.

## Hold and one-time actions

Each action list of a rule type has an `ActionDuration` attribute in the model. The per-type catalog below lists it.

| Attribute | Meaning | Lists |
|---|---|---|
| hold only | the rule keeps requesting the value for as long as it is in that state ("Držiaca akcia") | LightingTimer `ActiveActions`, KeepDefaultValues `Actions`, wind protection `ActiveAction` |
| one-time only | the rule sends the value once when the event happens ("Jednorazová akcia") | PushButton press lists, Switch `ToggleActions`, Access lists, DeviceStatusNotification lists, light-scene button lists |
| hold or one-time | the action editor offers both ("Typ akcie") | Switch `OnActions`/`OffActions`, DailySchedule, MultiValueSwitch values, Evaluation true/false, WeekSchedule, Sequencer, DoorBell, AlarmState |

**How an action ends up one-time.** `ValueLogTypeValueRequest.IsOneTimeOnly()` is true in any of these cases:
- `ForceOneTimeOnly` is set. The app sets it when the user picks "Jednorazová akcia".
- The action type is one-time by nature: `Toggle`, `NextValue`, `PreviousValue`, `StopTimer`, `Stop`, the blind `Force…` commands.
- Its timing has `HoldAtTheEnd: false`.

Otherwise the action is a hold. In a "hold or one-time" list, an action without `ForceOneTimeOnly` is therefore a **hold**. Example: a Switch rule's `OnActions` "On" holds the output while the input is on.

**`OperationMode` on an action.** The app's action editor has a checkbox "Nastaviť operačný mód na A" (set the operation mode to Automatic). It is offered only for one-time actions and stored as `DeviceActionParameters.OperationMode: Automatic`. Hold actions can't set it ("Nie je možné meniť operačný mód, pokiaľ je typ akcie 'Držiaca akcia'"). Absent means `ManualOnlyOrNone`. Tested live 2026-12-13: a PushButton rule with a one-time Off and `OperationMode: Automatic` (the key goes first in `DeviceActionParametersV1`, before `ValueLogTypeValueRequests`) logged `OperationMode=2 [DontCare]` and then the Off on the output.

**Request action types (`DeviceActionType`):**
- `None`, `KeepOriginal`
- `SetValue`, `SetRange`
- `StopTimer`
- `NextValue`, `PreviousValue`
- `On`, `Off`, `Toggle`
- `ForceUpForTime`, `ForceDownForTime`, `Stop`
- `ForceUp/DownIndefinetelyStart/Stop`
- `StartHardwareCalibration`, `AlarmStop`, `CalibrateUp`, `CalibrateDown`
- `PerformClick`
- `CalibrateCO2Sensor`

**Request parameters (`DeviceActionParameterType`):**
- `Enabled`
- `Value`, `MinValue`, `MaxValue`
- `RotationEnabled`
- `TimeMs`
- `ClickKind`
- `PreciseAngle`
- `IgnoreBorders`
- `ResolvedValue`
- `OnlyOnValues`
- `SendToHw`
- `FadeTimeMs`

**Timing (`TimingParameters`, base `DeviceTimerParametersBase {1 DelayMs, 2 HoldAtTheEnd}`):**

| Type | Fields | App dialog |
|---|---|---|
| `DurationTimingParameters` (101) | `DurationMs` (default 10 000) | delay + duration: set the value after `DelayMs` for `DurationMs`. Tested: the request is released at the end and the value stays (an `On` did not switch off); for on-then-off use one PWM cycle (`smart-rules.md`) |
| `PWMTimingParameters` (100) | `PulseWidthMs`, `PWMValue` (0..1, the on share), `NumberOfCycles`, `OnParameters`, `OffParameters` | delay + on/off durations + cycles. A 400 ms single pulse is `PulseWidthMs` 400, `PWMValue` 0.5, `NumberOfCycles` 1 |
| `FadeTimingParameters` (102) | `ChangePerSecond` or `AnimationDurationMs` | dimmers |

## Manual override of a device (`ManualChangeTimeout`, on Core 2026.1 `ManualOverride`)

Every device has a manual-override setting: the app's "Ručné ovládanie / Manuálne ovládanie" dialog. It decides what happens when a user (app, wall button via a one-time action, API) changes a device that an automatic smart rule is holding. The setting is stored on the device as `ManualChangeTimeout` (in `MessageReconnectResponse.Devices`). The Core's default is -2 for every device type (`Device` constructor); a different value was set by the user or came with the device.

| Value | App option | Effect |
|---|---|---|
| `0` | "Nedovoliť manuálne zmeny" (manual changes not allowed) | a manual change does not put the device into manual mode, so a holding rule puts its value back at once |
| `-2` | "Udržať manuálnu zmenu po najbližšiu automatickú zmenu" | the device goes to manual mode (`OperationMode` 1) and keeps the manual value until a rule produces a new automatic value. Then it goes back to Automatic (2) |
| `-1` | "Udržať manuálnu zmenu pokiaľ užívateľ neprepne naspäť na automatiku" | manual until switched back to automatic, e.g. by an action with "set operation mode to A" |
| `> 0` | "Udržať manuálnu zmenu po dobu" | manual for that many seconds |

This table is for protocol 89 (Core 2025.2). From protocol 90 there are seven modes instead: 0 became 2 `OverridingAutomaticIsDisabled` (the change is refused at once), -2 is 1 `UntilNextAChange`; the others are under "Manual mode setting" in `new-core.md`. `device.mjs` shows the setting on both.

On protocol 89 the app writes it with `MessageSetDeviceManualOverrideSettingsRequest {DeviceId, DeviceName, Value, ValueInSeconds: true}`. Tested live 2026-12-13 (see "Manual override" in `writing.md`).

**This is the first thing to check when "a button press does nothing" while a rule holds the output.** If the output has `0` (Core 2026.1: `OverridingAutomaticIsDisabled` or `ManualActionIsDisabled`), the press loses against any holding rule, whatever its priority. If it has `-2` (`UntilNextAChange`), the press wins until the rule's value changes again.

## Priorities as the app manages them

- The rules on one output are listed by `Priorities[outputId]`, highest first. Reordering in the app rewrites the `Priorities` entry of the moved rule, raising the others when the levels collide. It then sends the changed rules with `MessageUpdateTriggerModelsRequest`. So a priority can be changed by editing `Priorities` in the `TriggerModel`. The Core normally fills it in for new outputs: a second rule stored on the same output got the next level up (40, then 41), so the newer rule wins. This is protocol 89; from protocol 90 the priorities are a list of their own, changed with `MessageEditDeviceAffectingObjects` (`new-core.md`). Tested live 2026-12-13: two Switch rules holding one TEST switch On and Off, both inputs on, the higher level won; sending both rules in one `MessageUpdateTriggerModelsRequest` with the two `Priorities` values swapped (41 ↔ 40) was stored as sent and the other rule took over at once.
- The app warns ("Opraviť / Neopravovať") when the order breaks these rules (`SmartRulePriorityChecker`):
  - KeepDefaultValues and WeekSchedule should be below every other rule type.
  - PushButton, PushButtonBlindControl and OnePushButtonBlindControl should be above BlindsAccordingToSun.
- Safety rules (type ids ≥ 10000: strong-wind protection, temperature limiter) stay on top and can't be dragged.

## Live status values

- **`AffectingTriggerStatus`** (from `MessageGetAffectingObjectsInfoRequest`): NoInfo, Disabled, ShouldNotEvaluate, LimitedByCondition, ReturnedNoAction, ReturnedAction, ReturnedActionAndActionAplied.
- **LightingTimer state:** Default, ActivatedByMotionSensor, LimitingCondition, ActivatedByControlButton.
- **Sequencer state:** InActions, FinishAction, Nothing, ShouldReset, Paused.

## Notes per type, from the editors' texts

- **LightingTimer (39).**
  - "Pohybový senzor" are the `MotionSensorIds`. The app also accepts reed contacts there. A virtual switch there is stored but not made a trigger input (tested 2026-12-13), so it has no effect.
  - `MotionSensorTimeout` is "Po určitú dobu", the time the light stays on after the sensor goes idle.
  - "Tlačidlami potlačiť pohybový senzor": buttons override the motion sensor.
  - `ControlButtonActiveTimeout` is "Ak sa svetlo zapne pomocou tlačidla, potlačiť snímač pohybu". The options are "Až kým nebude vypnuté tlačidlom" (MaxValue, the default) or "Na pevný čas".
  - `ControlButtonInactiveTimeout` is "Ak sa svetlo vypne pomocou tlačidla, potlačiť snímač pohybu". The options are "Až kým nebude zapnuté tlačidlom" (MaxValue) or a fixed time.
  - The button dictionaries map each button to None/On/Off/Toggle.
  - The rule's "Limit" page holds `ActiveTimeEnabled`/`ActiveTimeStart`/`ActiveTimeEnd`. These are offsets from midnight; 31 h means 07:00 the next day ("Pohybový senzor môže spustiť svetlá iba v časovom intervale…"). It also holds the brightness sensor and threshold ("Jas je menší ako").
- **Switch (32).** The lists are actions for "Zapnuté", for "Vypnuté", and for "Zapnúť / vypnúť" (`ToggleActions`, one-time on every change).
- **Script (45).** The script runs when a variable marked as trigger changes ("Spúšťač"), or when `PushButtonId` is pressed. Per the app: "Skript smart rule vráti držiacu akciu, pokiaľ nie je tlačidlo nastavené ako spúšťač alebo niektoré vstupné premenné nie sú spúšťačom": a script with no button and no trigger variable holds its outputs. Assignments use `:=`, and expressions are separated by `;`. The function list is in the app's `ScriptHelper.cs`.
- **Formula (12).** `EvaluationMode` is `OnAnyInputChanged`, or „on a button press“ with the button in `EventDeviceId`. The stored model calls the second one `OnUniversalTrigger`, the Core's source `OnCustomEvent`.
- **Evaluation (11), "Rovnica".**
  - `TrueActions`/`FalseActions`.
  - The optional `DurationMin`/`DurationMax`/`GracePeriod` are time settings for the TRUE result.
- **CountdownTimer (5), "Časovač".**
  - `TriggerDeviceIds` start it.
  - `TargetDeviceId` is set to `ActivatedSwitchState` for `Timeout`.
  - `StartupDelay` is "Oneskorené aktivovanie".
  - The extended deactivation ("Predĺžené deaktivovanie") follows.
- **DailySchedule (40).**
  - Start and end come from `StartTriggeredBy`/`EndTriggeredBy`: Time, Sunrise, Sunset, SunPositionUp or SunPositionDown, plus `…SunEventAdjustment`.
  - `InPeriodActions`/`OffPeriodActions`.
- **WeekSchedule (37).**
  - `InputMode` is Full ("Každý deň je iný"), WorkdaysWeekends or SingleDay.
  - `Minutes` maps a minute key to an index into `Actions`. WorkdaysWeekends: workdays 0–1439, weekend 1440–2879 (tested live 2026-12-13; the stored rule applies the current slot at once).
- **KeepDefaultValues (14), "Nastaviť predvolenú hodnotu".** Hold-only actions. Meant as the lowest-priority fallback on an output.
- **Link (18).** `MastersIds` control the `SlavesIds` and each other, but only when a person switches the master (see the catalog entry).
- **PushButtonBlindControl (25).** `PressType` is ShortPress, ShortAndLongPress or MoveWhileHeld. `OnlyAngle` restricts the buttons to the slat angle.
- **SimpleAlarm (30) / EmergencyAlarm (9).** Notify when `SensorsIds` trip while `AlarmStateSwitchId` is on.
- **Watchdog (36).** Toggles `TargetDeviceId` every minute.

## Virtual devices the app can add

`MessageAddDeviceRequest {DeviceName, Interface, Model, DeviceTypeId}`, from `AddVirtualDeviceDialog` / `AddVirtualVariableDialog`. `Interface` is the class name.

| Interface | Model | App name / note |
|---|---|---|
| Switch | VirtualSwitch | switch. The same model with `DeviceTypeId` HeatingDemand / CoolingDemand / HeatingCoolingDemand gives the demand devices |
| PushButton | VirtualPushButton | push button |
| MultiValueSwitch | VirtualMultiValueSwitch | multi-value switch. With a `DeviceTypeId` it becomes HeatingCooling, CurrentHeatingCoolingMode, Heating, Cooling, Alert, Fan3, Fan4, Presence or LightScene |
| Variable | VirtualVariableGeneral | general variable |
| Variable | VirtualVariableCurrentYear, …Quarter, …MonthOfTheYear, …WeekOfTheMonth, …WeekOfTheYear, …DayOfWeek, …DayOfMonth, …HourOfDay, …MinuteOfDay, …CurrentMinute, …SecondOfDay, …CurrentSecond, …DateRange | time variables |
| Variable | VirtualVariableSunUpDownState, …SunAzimuth, …SunElevation | sun variables |
| Thermostat | VirtualThermostatDummy | thermostat |
| Dimmer | VirtualAnalogOutput, DmxLight | analog output / dimmer |
| HueBulb | VirtualRgbLight, DmxRgbLight | RGB light |
| TunableWhiteBulb | VirtualTunableWhiteLight | dual white |
| Alarm | VirtualAlarm | alarm |
| ElectricityMeter | VirtualElectricityMeter, VirtualWrappingElectricityMeter, VirtualElectricityMeterGroup | impulse / linked to a switch / group |
| WaterMeter | VirtualImpulseWaterMeter, VirtualWrappingWaterMeter, VirtualWaterMeterGroup | |
| GasMeter | VirtualImpulseGasMeter | |
| RainCounterSensor | VirtualImpulseRainGauge, VirtualRainCounter | |
| ImpulseCounter | VirtualImpulseCounter | |
| TemperatureSensor | VirtualTemperatureSensor | |
| BrightnessSensor | VirtualBrightnessSensor | |
| Slide | VirtualSlide | |
| AdvancedBlinds | VirtualBlind | |
| MotionSensor | VirtualMotionSensor | |
| GenericSensor | VirtualReedContact | reed contact |
| Co2AndVocSensor | VirtualCo2Sensor | |
| WindSpeedSensor | VirtualWindSpeedSensor | wind speed from its property `WindSpeed` or a variable (`WindSpeedVariable`) |
| SmokeSensor | VirtualSmokeSensor | |
| FloodSensor | VirtualFloodSensor | |

Tried live: `Switch`/`VirtualSwitch`, `Variable`/`VirtualVariableGeneral`, `PushButton`/`VirtualPushButton`, `Thermostat`/`VirtualThermostatDummy`, `MultiValueSwitch`/`VirtualMultiValueSwitch`, `Dimmer`/`VirtualAnalogOutput`, `TemperatureSensor`/`VirtualTemperatureSensor`, `AdvancedBlinds`/`VirtualBlind`, `TunableWhiteBulb`/`VirtualTunableWhiteLight`, `Alarm`/`VirtualAlarm`, `MotionSensor`/`VirtualMotionSensor` (set by its property `Motion`, "True"/"False"), `GenericSensor`/`VirtualReedContact` (property `State`; on 2026.1 the values of virtual sensors are set differently, see `new-core.md`), `BrightnessSensor`/`VirtualBrightnessSensor` (property `Brightness` in %, or `BrightnessVariable`), the sun azimuth and elevation variables and `ElectricityMeter` with `VirtualElectricityMeter`, `VirtualWrappingElectricityMeter` and `VirtualElectricityMeterGroup` (see `writing.md`).

## Rule type catalog

Format: `TriggerTypeId` and enum name, the Slovak name the app shows for an unnamed rule, the parameters class, and its fields (protobuf field number, name, type, action duration, default from `FillDefaultValues`). Defaults are what a new rule starts with in the app. The parameter subtype tags (`ProtoInclude` 100 – 142, which a 2025.2 Core knows, and 143 – 165 from app 2026.1; see "Types 46–54") are in `schema/taphome-schema.json`. Types without an editor page are old or internal; the reconnect's `TriggerVersions` tells which ones the Core still supports.

### 1 AlarmStateTrigger — „Zmena stavu alarmu“
`AlarmStateTriggerParameters`

Core 2026.1 refuses to store this type (`ErrorCode` 16). Use a Condition (46) on the alarm's `AlarmState` there (`ValueEquals` with 2 for armed, 0 for disarmed; tested).

- 1 `ArmedActions`: List<ActionModel> (hold or one-time, default [])
- 2 `DisarmedActions`: List<ActionModel> (hold or one-time, default [])
- 3 `AlarmId`: int?

### 2 AlarmTrigger — „Alarm“
`AlarmTriggerParameters`

- 1 `AlarmDeviceId`: int?
- 2 `InputSensorsIds`: List<int>
- 3 `StartDelay`: TimeSpan (default 30 s)
- 4 `SensorReactivationDelay`: TimeSpan (default 5 min)
- 5 `BeepsOnDelay`: bool (default true)
- 6 `BeepClientDeviceId`: string
- 7 `DelayActions`: List<ActionModel> (hold or one-time)
- 8 `AlarmPhases`: List<AlarmPhase>
- 9 `PasswordOnArm`: bool (default true)
- 10 `PasswordOnDisarm`: bool (default true)
- 11 `Passcode`: string (default "")

How it runs (from the Core's source, tested live with a virtual alarm, motion sensor and reed contact; no passcode, no `BeepClientDeviceId`, notifications off):
- **Arming is the alarm device's mode.** A person or a rule sets `AlarmMode` (0 Home, 1 Away; action key `alarm`). This rule then sets the read-out values `AlarmState` (0 Disarmed, 1 Arming, 2 Armed, 3 Active) and `AlarmActiveDeviceCount`. Without this rule, Away does nothing and the state stays Disarmed.
- **Home → Away:** `DelayActions` run and the state is Arming for `StartDelay`, then Armed. With no delay it goes straight to Armed.
- **A sensor trips while armed:** the state turns Active and the `AlarmPhases` run one after another, each for its `Duration` with its `PhaseActions`. After the last one the actions are taken back, and the state stays Active until the mode goes back to Home. `PhaseActions` of an earlier phase stay on during the later ones. Sensors are read as Motion, IsWindowOpen, Tilt, ReedContact or ButtonPressed.
- **A sensor already active when the delay ends** (an open window) starts the first phase at once.
- **The same sensor** can start another alarm only `SensorReactivationDelay` after it has calmed down.
- **Away → Home** takes back the actions of the phases that ran and sets Disarmed.
- **`AlarmActiveDeviceCount`** is the number of sensors active right now, also while disarmed, so it shows an open window before arming.
- **`$SENSORS$`** in a phase's `InfoText` and in its notifications' title and message is replaced by the names of the sensors that tripped (not checked live).
- **The passcode protects only the app.** Neither Core checks it: over the protocol the alarm was armed and disarmed without it on 2026.1, and the rule's code has no such check on 2025.2. So a rule, a tool or another client can disarm the alarm without the code.
- `Passcode` (2026.1: `Password`) is in the rule's parameters in plain text, for every client that can read the rules. Never print it. `rule.mjs`, `why.mjs` and the plans of `change.mjs` show •••; `ask.mjs` and the exported files hold it as it is.

On 2026.1 (tested 2026-12-28 with virtual devices, parameters in `new-core.md`) it runs the same way. Also seen there:
- **A second sensor during the phases** changes nothing: they run on and don't start again. After the last phase a sensor that hasn't tripped yet starts them at once, a sensor that did only after `ReactivationDelay`.
- **After a restart of the Core** the alarm goes on: the exit delay ends on time and the phases continue. **After a power cut it can come back in an older state**, armed or disarmed, because the Core writes values to disk only every 10 minutes and after changes of the configuration. An alarm disarmed just before the cut came back armed, and one armed just before it came back disarmed. After a power cut check the alarm's mode.

### 3 BlindsAccordingToSunTrigger — „Prispôsobovanie žalúzií podľa slnka“
`BlindsAdjustmentAccordingToSunTriggerParameters`

- 1 `BlindIds`: List<int>
- 2 `ThermostatId`: int?
- 3 `HeatingCoolingModeId`: int?
- 4 `BrightnessSensorId`: int?
- 5 `TimeBegin`: int (default 5)
- 6 `TimeEnd`: int (default 20)
- 7 `ChangeInterval`: int (default 60)
- 8 `Hysteresis`: double (default 1.0)
- 9 `TemperatureOffset`: double (default 5.0)
- 10 `SunrayDepth`: double (default 3.0)
- 11 `SetLevel`: bool (default true)
- 12 `SetSlope`: bool (default true)
- 13 `FixedMode`: Mode (default Cooling)
- 14 `LevelCooling`: double? (default 1.0)
- 15 `LevelHeating`: double? (default 0.0)
- 16 `BrightnessThreshold`: int (default 30)
- 17 `LowBrightnessActive`: bool (default true)
- 18 `BackToNormalTime`: TimeSpan (default 0 min)
- 19 `Sensitivity`: SensitivityKind (default Medium)
- 20 `AllowNoneMode`: bool (default true)

**Two traps, both seen live:** `Sensitivity` Immediate without a `BrightnessSensorId` stops the minute tick for the Core's other rules, and blinds with different window settings in one rule get each other's values (`device-settings.md`, "Window and sun"). Both are from Core 2025.2; on 2026.1 both are gone (tested). The parameters above are those of 2025.2, for 2026.1 see `new-core.md`.

The window's direction, obstacles, size and the slope tables are settings of each **blind**, not of the rule. They, and how the rule computes level and slope, are in `device-settings.md`, "Window and sun".

### 4 BoilerPIDTrigger — „Výkon kotla podla teploty v zónach“
No editor page in the app (old or internal type).

### 5 CountdownTimerTrigger — „Časovač“
`CountdownTimerTriggerParameters`

- 1 `TargetDeviceId`: int?
- 2 `TriggerDeviceIds`: List<int>
- 3 `Timeout`: TimeSpan (default 60 s)
- 4 `StartupDelay`: TimeSpan
- 5 `ActivatedSwitchState`: bool (default true)

### 6 DelayedAirVentTrigger — „Oneskorený začiatok a koniec“
`DelayedAirVentTriggerParameters`

- 1 `TargetDeviceId`: int?
- 2 `InputSensorsIds`: List<int>
- 3 `Duration`: TimeSpan (default 60 s)
- 4 `StartupDelay`: TimeSpan
- 5 `ActivatedSwitchState`: bool (default true)

Tested live on protocol 89 (`DelayedAirVentSmartRuleParametersV10`, default priority 95) with `StartupDelay` 5 s and `Duration` 10 s:

- An input shorter than `StartupDelay` does nothing. A longer one switches the target on after 5 s, and the target goes off 10 s after the input went off.
- **The input coming back during the run-out keeps the target on without a gap**, also when the run-out ends before the new start delay does. A pulse shorter than `StartupDelay` during the run-out does not extend it.
- **Switched off by hand while the input is on**, the target stays off for the rest of that run (manual override -2).
- **Switched on by hand without the input, it stays on**: the rule only switches off what followed its own input. For a fan with a wall button that needs a limit, use another rule (e.g. a countdown timer).

### 7 DeviceStatusNotificationTrigger — „Notifikácia o chybe zariadenia“
`DeviceStatusNotificationTriggerParameters`

- 1 `TriggerDeviceIds`: List<int>
- 2 `TextStatusOk`: string
- 3 `TextStatusError`: string
- 4 `DisplayStatusOk`: bool
- 5 `DisplayStatusError`: bool (default true)
- 6 `OkActions`: List<ActionModel> (one-time only)
- 7 `ErrorActions`: List<ActionModel> (one-time only)

### 8 DisableBoilerTrigger — „Vypnúť kotol“
No editor page in the app (old or internal type).

### 9 EmergencyAlarmTrigger — „Núdzový alarm“
`EmergencyAlarmTriggerParameters`

- 1 `SensorsIds`: List<int>
- 2 `AlarmStateSwitchId`: int?

The app no longer offers this type for new rules, and Core 2026.1 refuses to store it (`ErrorCode` 16). Its notification works as in Simple alarm (30): fixed, audible, to everyone. It has no start delay. From the source, not tripped live.

### 10 EquithermicRegulationTrigger — „Ekvitermická regulácia“
`EquithermicRegulationTriggerParameters`

- 1 `ControllerThermostatId`: int?
- 2 `Mode`: ModeKind
- 3 `TemperatureSensorsIds`: List<int>
- 4 `HumiditySensorsIds`: List<int>
- 5 `ThermostatsIds`: List<int>
- 6 `Slope`: double (default 0.2)
- 7 `Shift`: double (default 5.0)
- 8 `TemperatureLimitMin`: double (default 15.0)
- 9 `TemperatureLimitMax`: double (default 40.0)
- 10 `Ratio`: double (default 1.2)
- 11 `DewPoint`: double

### 11 EvaluationTrigger — „Rovnica“
`EvaluationTriggerParameters`

- 1 `Variables`: List<FormulaDeviceVariable>
- 2 `TrueActions`: List<ActionModel> (hold or one-time)
- 3 `FalseActions`: List<ActionModel> (hold or one-time)
- 4 `EvaluationFormula`: string
- 5 `HasDurationMin`: bool
- 6 `HasDurationMax`: bool
- 7 `HasGracePeriod`: bool
- 8 `DurationMin`: TimeSpan (default 15 min)
- 9 `DurationMax`: TimeSpan (default 1 h)
- 10 `GracePeriod`: TimeSpan (default 2 h)

### 12 FormulaTrigger — „Vzorec“
`FormulaTriggerParameters`

- 1 `InputVariables`: List<FormulaDeviceVariable>
- 2 `OutputVariables`: List<FormulaDeviceVariable>
- 3 `EvaluationFormula`: string
- 4 `EvaluationMode`: EvaluationModeEnum
- 5 `EventDeviceId`: int?

Tested live on protocol 89 (`FormulaSmartRuleParametersV13`, Version 13, default priority 8):

- **On any input change** the rule holds its output. A value set by hand stays only until the next input change.
- **On a button press** (`EvaluationMode` `OnUniversalTrigger`, `EventDeviceId`) the output is written once and nothing is held. Short and long presses both count.
- **`IF` without an ELSE writes NaN** when the condition is false, and no rule error is shown. To keep the value, return `LastState`: `IF(Va > 5, Va, LastState)`.
- **A script error writes NaN too**, and shows as a rule error (`FormulaEvaluationException` or `FormulaParseException`) that clears itself with the next good result.
- **`LastState` is the script's previous result, not the output's current value.** A value set by hand is ignored: after a reset to 0 the counter went on from 56 to 66. It starts as NaN after the rule is stored.
- **In button mode the script also runs at every input change**, only without writing. A counter such as `LastState + 1` therefore also counts the input changes (4 changes and 1 press added 5). To count presses, add the output as an input variable and use it instead of `LastState` (not tried), or use a Script rule.

### 13 HysteresisControlTrigger — „Hysterézny regulátor teploty“
`HysteresisControlTriggerParameters`

- 1 `ThermostatId`: int?
- 2 `HeatingCoolingModeId`: int?
- 3 `FixedMode`: Mode (default Heating)
- 4 `CoolingTemperatureOffset`: double (default 2.0)
- 5 `HysteresisHeating`: double (default 0.2)
- 6 `HysteresisHeatingMode`: HysteresisRangeMode (default Plus)
- 7 `HysteresisCooling`: double (default 0.2)
- 8 `HysteresisCoolingMode`: HysteresisRangeMode (default Minus)
- 9 `OutputDevices`: Dictionary<int, HysteresisOutput>
- 10 `OutputDeltaTID`: int?
- 11 `OutputActualModeId`: int?
- 12 `NotificationEnabled`: bool (default true)
- 13 `NotificationMinTemperature`: double (default 12.0)
- 14 `NotificationMaxTemperature`: double (default 50.0)
- 15 `NotificationAction`: ActionModel (default preset action)

Stored on protocol 89 as `HysteresisControlSmartRuleParametersV14` (Version 14), default priority 20. Tested live with a TEST virtual thermostat and switch, `FixedMode` Heating, set point 22, `HysteresisHeating` 0.5 and mode Plus, notifications off:

- **Thresholds:** on at 22.0 and below, off above 22.5 (22.5 itself still keeps the state), unchanged in between. With Plus the range lies above the set point, with Minus below it, with Middle it reaches the full value to both sides.
- **No temperature = output off (2025.2 only).** A thermostat with NaN switched the heating off at once; when the temperature came back the rule went on normally. **On 2026.1 the output keeps its last state** (`new-core.md`).
- **Switched off by hand** (manual override -2) the output stayed off, also through a small temperature change, until the rule's own result changed (here a new set point); then the rule took it back. In a cold room that means heating switched off by hand stays off.
- **Fill in all four actions of every `OutputDevices` entry** (`StartHeatingAction`, `StopHeatingAction`, `StartCoolingAction`, `StopCoolingAction`), also for a heating-only output. Without the cooling pair the Core answered `ErrorCode` 1 (Ok) but stored nothing and sent no 300 broadcast. So for any new rule, take the broadcast as the proof that it was stored, not the reply.
- `NotificationEnabled` is on by default and goes to the service group (-3) below 12 °C and above 50 °C.

### 14 KeepDefaultValuesTrigger — „Nastaviť predvolenú hodnotu“
`KeepDefaultValuesTriggerParameters`

- 1 `Actions`: List<ActionModel> (hold only)

### 15 LightingTimerTrigger — „Časovač osvetlenia“
No editor page in the app (old or internal type).

### 16 LightSceneSequenceTrigger — „Sekvencia svetelných scén“
No editor page in the app (old or internal type).

### 17 LimitFloorTemperatureTrigger — „Obmedzovač teploty“
No editor page in the app (old or internal type).

### 18 LinkTrigger — „Prepojenie zariadení“
`LinkTriggerParameters`

- 1 `MastersIds`: List<int>
- 2 `SlavesIds`: List<int>

Tested live on protocol 89 (`LinkSmartRuleParametersV10`) with one master and two slaves, a switch and a dimmer:

- **The slaves follow only a person**: the app, or a button (also through a push-button rule). **When another smart rule switches the master, the slaves don't move** (a Switch rule changed the master, the slaves stayed). For outputs that must always go together, put both into the actions of the same rule.
- The link is one-way. A slave switched by hand stays different, also when the master is told to go to the state it already has, until the master really changes. For both directions list both devices in `MastersIds`.
- A dimmer slave goes on at its last level (40 % came back as 40 %).
- Nothing is held, and the slaves' log names the link rule and the user.

### 19 MultiValueSwitchTrigger — „Nastavte akcie na základe hodnoty Viac-hodnotový prepínač“
`MultiValueSwitchTriggerParameters`

- 1 `InputDeviceId`: int?
- 2 `Value0Actions`: List<ActionModel> (hold or one-time)
- 3 `Value1Actions`: List<ActionModel> (hold or one-time)
- 4 `Value2Actions`: List<ActionModel> (hold or one-time)
- 5 `Value3Actions`: List<ActionModel> (hold or one-time)
- 6 `Value4Actions`: List<ActionModel> (hold or one-time)
- 7 `Value5Actions`: List<ActionModel> (hold or one-time)
- 8 `Value6Actions`: List<ActionModel> (hold or one-time)
- 9 `Value7Actions`: List<ActionModel> (hold or one-time)
- 10 `Value8Actions`: List<ActionModel> (hold or one-time)
- 11 `Value9Actions`: List<ActionModel> (hold or one-time)

### 20 OnePushButtonBlindControlTrigger — „Ovládanie žalúzií jedným tlačidlom“
`OnePushButtonBlindControlTriggerParameters`

- 1 `PushButtonIds`: List<int>
- 2 `BlindIds`: List<int>

Tested live on protocol 89 (`OnePushButtonBlindControlSmartRuleParametersV11`, Version 11, default priority 100) with virtual blinds and slides:

- **Blind with slats, long press:** runs fully down with the slats closed, or fully up; each long press reverses the direction. From a middle position it goes the opposite way to the last run. There is no "move while held" and no way to choose a partial height other than stopping the run.
- **Blind with slats, short press:** turns the slats by 20 %. The direction turns round only at the end of the range, so after one step too many you have to go through the whole range. A short press never moves the height.
- **Slide or roller blind without slats:** a short press alternates fully down and fully up; a long press does nothing.
- **Stop:** a short press while the blind moves stops it (from the source; a virtual blind jumps at once, so this was not seen live). With slats, a short press within 1.5 s of the previous short one counts as another slat step, not as a stop.
- **Several blinds in one rule** go the same way on a long press, but each slat step starts from the blind's own angle, so different angles stay different until one reaches the end.
- **Don't mix blinds with slats and slides in one rule:** the slide then reacts only to the long press.
- Double and triple presses do nothing, so another rule can use them on the same button. The actions are one-time, and the log names the rule and the user.

### 21 OpenBlindsOnSensorTrigger — „Umožniť vstup“
`OpenBlindsOnSensorTriggerParameters`

- 1 `BlindsIds`: HashSet<int>
- 2 `SensorIds`: HashSet<int>
- 3 `RolldownDelay`: TimeSpan (default 2 h)
- 4 `HasRolldownDelay`: bool
- 5 `ForceAutomaticMode`: bool (default true)

Tested live on protocol 89 (`OpenBlindsOnSensorSmartRuleParametersV11`, Version 11, default priority 90) with a virtual blind and a reed contact. On 2026.1 the blind is not held up and a manual position is not restored (`new-core.md`):

- **Opening the door** moves the blind fully up (level 0, slope 0). **Closing it** returns the blind to its previous level and slope, at once or after `RolldownDelay` when `HasRolldownDelay` is set.
- While the door is open, a rule with a lower priority can't move the blind; its position is applied after closing.
- Reopened during the delay, the blind stays up and the delay starts again at the next closing.
- **Moved down by hand while the door is open, the blind goes down**: the rule does not protect an open door against a person. With `ForceAutomaticMode` the closing moved it up again, and after the delay it went to the position from before the opening, not to the one set by hand.
- By the source only a reed contact works as the sensor; anything else ends in "Unsupported sensor value log type" (not tried live).

### 22 PresenceSimulationTrigger — „Simulácia prítomnosti“
`PresenceSimulationTriggerParameters`

- 1 `WakeUpTime`: TimeSpan (default 7 h)
- 2 `SleepTime`: TimeSpan (default 23 h)
- 3 `Intensity`: SimulationIntensity (default Medium)
- 4 `LightIds`: List<int>
- 5 `MinTurnedOnLights`: int (default 1)
- 6 `MaxTurnedOnLights`: int (default 3)

Tested live on protocol 89 (`PresenceSimulationSmartRuleParameters`, Version 11, default priority 29) with three TEST switches and a dimmer, `Intensity` Testing (the app's „Režim testovania“, changes every 10–20 s and also outside the evening):

- **When it runs:** from sunset to `SleepTime`, and from `WakeUpTime` to sunrise (from the source). At other times it doesn't stay idle but holds all its lights **off**, so without a limiting condition it fights normal use. The app presets a condition on the presence device (Dovolenka).
- A light stays on for 10–20 min (Jemná), 5–10 min (Stredná) or 1–2 min (Silná), from the source; `MinTurnedOnLights`–`MaxTurnedOnLights` are on at a time.
- **Dimmers go to 100 %**, there is no setting for the level.
- **Switched by hand** (manual override -2) a light keeps that state only until the simulation next changes it.
- **When the condition stops the simulation, the lights stay as they are.** Two TEST lights stayed on. A separate action has to switch them off, e.g. a Switch or multi-value rule on the return home.

### 23 ProtectBlindsFromWindTrigger — „Ochrana {0} pred vetrom“
No editor page in the app (old or internal type).

### 24 ProtectFromOverheatTrigger — „{0} chránia pred prehrievaním“
No editor page in the app (old or internal type).

### 25 PushButtonBlindControlTrigger — „Ovládanie žalúzií tlačidlami Hore a Dole“
`PushButtonBlindControlTriggerParameters`

- 1 `DownButtonIds`: List<int>
- 2 `UpButtonIds`: List<int>
- 3 `BlindsIds`: List<int>
- 4 `OnlyAngle`: bool (default false)
- 5 `PressType`: PressTypeEnum (default ShortAndLongPress)

### 26 PushButtonDimmingTrigger — „Stmievanie pomocou tlačidla“
`PushButtonDimmingTriggerParameters`

- 1 `DimmerIds`: List<int>
- 2 `MasterDimmerId`: int?
- 3 `PushButtonIds`: List<int>
- 4 `CycleDuration`: TimeSpan (default 5 s)
- 5 `ShortPressValue`: double (default 1.0)
- 6 `ShortPressTimingParameters`: DeviceTimerParametersBase (default Fade 2.0 / 3.0 per s)
- 7 `PushUpButtonIds`: List<int>
- 8 `PushDownButtonIds`: List<int>
- 9 `MinFadeOutValue`: double (default 0.1)

### 27 PushButtonTrigger — „Akcia pri stlačení tlačidla“
`PushButtonTriggerParameters`

- 1 `PushButtonIds`: List<int>
- 2 `PushActions`: List<ActionModel> (one-time only)
- 3 `LongPushActions`: List<ActionModel> (one-time only)
- 4 `DoubleClickActions`: List<ActionModel> (one-time only)
- 5 `TrippleClickActions`: List<ActionModel> (one-time only)

**What the button reports (from the bus plugin, `TapHomeBusPushButton`).** The press is detected on the module, not timed by the rule. The device's `ButtonPressed` value carries the kind: **1 = click, 2 = long-press start, 3 = double-click, 4 = triple-click**; `ButtonHeldState` is `1` while the button is held and `0` on release. A rule's `PushActions`/`LongPushActions`/… fire off these. Long-press, double- and triple-click must each be enabled on the button (`SupportLongPress`/`SupportDoubleClick`/`SupportTrippleClick`), otherwise that event is never produced.

**Timing (configured per button, `PushButtonTimingExt`).** The module uses these thresholds, so they decide how long the user must hold or how fast they must click:
- **Long-press duration:** mechanical buttons — `Default` 400 ms, `Longer` 750 ms, `Longest` 1000 ms; touch buttons — 350 / 700 / 1000 ms.
- **Click speed** (min click length / max pause between multi-clicks): mechanical — `Default` 20/150 ms, `Slower` 20/275 ms, `Slowest` 25/400 ms; touch — 5/150, 5/275, 5/400 ms.

Both are device properties (`LongPressDuration`, `ClickSpeed`), not rule fields. A long-press that "does nothing" is often the button at `Default` 400 ms while the user expected longer, or long-press not enabled on that input.

### 28 ReduceHeatingTrigger — „Znížiť kúrenie / chladenie, keď je otvorené okno“
`ReduceHeatingTriggerParameters`

- 1 `ReedContactIds`: List<int>
- 2 `DesiredTemperature`: double (default 25.0)
- 3 `ThermostatIds`: List<int>

Tested live on protocol 89 (`ReduceHeatingSmartRuleParametersV10`, default priority 110) with a virtual thermostat and a reed contact:

- While any contact is open, the rule holds `DesiredTemperature` as the set point, with no delay.
- **The rule does not remember the original set point.** After closing, the thermostat goes back only if another rule with a lower priority holds a value (a week schedule, a Switch rule, …). Without one the set point stayed at the reduced 16 °C.
- **It also raises a lower set point** (12 → 16 °C). The default is 25 °C, meant for cooling; for heating set it well below the normal temperature.
- A set point changed by hand while the window is open applies, and heating runs with the window open. On closing, the other rule's value returns; without another rule the hand-set value stays.

### 29 SensorNotificationTrigger — „Notifikácia“
`SensorNotificationTriggerParameters`

- 1 `TriggerDeviceIds`: List<int>
- 2 `TextStateOn`: string
- 3 `TextStateOff`: string
- 4 `DisplayStateOn`: bool (default true)
- 5 `DisplayStateOff`: bool

### 30 SimpleAlarmTrigger — „Jednoduchý alarm“
`SimpleAlarmTriggerParameters`

- 1 `StartDelay`: TimeSpan (default 1 min)
- 2 `IgnoreInitialDevices`: bool (default false)
- 3 `SensorsIds`: List<int>
- 4 `AlarmStateSwitchId`: int?

**This is the rule of 2025.2; on 2026.1 it has its own actions (below).** From the source, not tripped live, because **every alarm notifies all users on all their phones, audibly**. The notification is fixed ("Alarm", tripped by …); receivers, sound and text can't be set in the rule. Don't test it without telling everybody first.

- `AlarmStateSwitchId` arms it. After `StartDelay` it also reports sensors that are already open, unless `IgnoreInitialDevices` is set.
- It only notifies, it switches nothing. For a siren or other actions use Alarm (2).
- Default priority 90.

On 2026.1 (tested 2026-12-28 with virtual devices, parameters in `new-core.md`):
- **`Actions` says what happens**, switching as well as notifications with their own receivers and texts. Without actions the rule does nothing.
- **Disarming doesn't take the actions back.** A siren that the rule switched on stays on after the arming switch is off. Either let it go off by itself with one PWM cycle, `TimerParameters` `{Type: "PWM", Parameters: {OnDurationMs, OffDurationMs, NumberOfCycles: 1, OnValue: true, OffValue: false, HoldAtTheEnd: false}}`; without `HoldAtTheEnd: false` the pulse repeats until disarming, and `Type` `Duration` doesn't switch off at all. Or use Alarm (2), which takes its actions back.
- **Every sensor trips separately,** and again only after it has calmed down.
- With `IgnoreInitialDevices` a window open at arming is left out until it is closed. Without it, it trips as soon as `StartDelay` is over.
- In a rule with several scripted notifications only the first one gets `SensorNames` (from the source).

### 31 SunEventTrigger — „Východ / západ slnka“
No editor page in the app (old or internal type).

**How sunrise/sunset is computed (Core, `NoaaAstronomicalAlgorithms`).** This drives this trigger, blinds-according-to-sun (type 3) and the sun virtual variables (sun up/down, azimuth, elevation). The Core uses the NOAA algorithm with the standard zenith **90.833°** (includes atmospheric refraction and the sun's radius), from the latitude/longitude in `CoreProperties`. "Sun up" means the current time is between that day's sunrise and sunset. There is no civil/nautical/astronomical twilight option — it is the ordinary visible sunrise/sunset. A wrong Core location or clock shifts every sun-based rule.

### 32 SwitchTrigger — „Vykonaj akcie pri zapnutí / vypnutí“
`SwitchTriggerParameters`

- 1 `InputDeviceId`: int?
- 2 `OnActions`: List<ActionModel> (hold or one-time)
- 3 `OffActions`: List<ActionModel> (hold or one-time)
- 4 `ToggleActions`: List<ActionModel> (one-time only)

### 33 TemperaturePID2Trigger — „PID regulátor teploty“
`TemperaturePIDTriggerParameters`

- 1 `ControllerThermostatId`: int?
- 2 `SwitchOutputMap`: Dictionary<int, TimeSpan>
- 3 `ThermostatOutputMap`: Dictionary<int, Tuple<double, double>>
- 4 `AnalogOutputDeviceIds`: List<int>
- 5 `LimitTemperatureSensorIds`: List<int>
- 6 `DefaultMode`: Mode (default Heating)
- 7 `HotColdMediumId`: int?
- 8 `HeatingCoolingModeId`: int?
- 9 `DefaultMedium`: bool (default true)
- 10 `Kp`: double (default 10.0)
- 11 `Ki`: double (default 0.5)
- 12 `Kd`: double (default 0.0)
- 13 `MaxTemperature`: double (default 28.0)
- 14 `SetPointChangeThreshold`: double (default 2.0)
- 15 `IntegratorMaximum`: int (default 100)
- 16 `NeedsUpdate`: bool (default true)
- 17 `MinUpdateRate`: TimeSpan (default 1 min)
- 18 `MaxUpdateRate`: TimeSpan (default 10 min)
- 19 `IsTriggerChangedFromApp`: bool

### 34 TimeoutTrigger
No editor page in the app (old or internal type).

### 35 TimerTrigger — „Časovač“
No editor page in the app (old or internal type).

### 36 WatchdogTrigger — „Strážny pes“
`WatchdogTriggerParameters`

- 1 `TargetDeviceId`: int

Tested live (`WatchdogSmartRuleParametersV10`, Version 10, default priority 7): it toggles the switch once when the rule is stored and then at every full minute, so the state changes each minute and one full on/off cycle takes two. It is an "I'm alive" signal for another device, which has to notice that the toggling stopped; the rule itself watches nothing. It also makes a good canary while testing other rules: it stops when the minute tick stops.

### 37 WeekScheduleTrigger — „Týždenný plán“
`WeekScheduleTriggerParameters`

- 1 `Actions`: List<ActionModel> (hold or one-time)
- 2 `Minutes`: Dictionary<int, int>
- 3 `InputMode`: WeekScheduleInputMode (default WorkdaysWeekends)
- 4 `DeviceIds`: List<int>

### 38 MultiValueSwitchLightSceneSequenceTrigger — „Prepínač pre svetelné scény“
`MultiValueSwitchLightSceneSequenceTriggerParameters`

- 1 `PushButtonDeviceIds`: List<int>
- 2 `MultiValueSwitchId`: int?
- 3 `Value0Actions`: List<ActionModel> (hold or one-time)
- 4 `Value1Actions`: List<ActionModel> (hold or one-time)
- 5 `Value2Actions`: List<ActionModel> (hold or one-time)
- 6 `Value3Actions`: List<ActionModel> (hold or one-time)
- 7 `Value4Actions`: List<ActionModel> (hold or one-time)
- 8 `Value5Actions`: List<ActionModel> (hold or one-time)
- 9 `Value6Actions`: List<ActionModel> (hold or one-time)
- 10 `Value7Actions`: List<ActionModel> (hold or one-time)
- 11 `Value8Actions`: List<ActionModel> (hold or one-time)
- 12 `Value9Actions`: List<ActionModel> (hold or one-time)
- 13 `ShortPressActions`: Dictionary<int, ActionModel> (one-time only)
- 14 `LongPressActions`: Dictionary<int, ActionModel> (one-time only)
- 15 `DoubleClickActions`: Dictionary<int, ActionModel> (one-time only)
- 16 `TrippleClickActions`: Dictionary<int, ActionModel> (one-time only)

### 39 LightingTimerTrigger2 — „Časovač osvetlenia“
`LightingTimerTriggerParameters`

- 1 `ActiveActions`: List<ActionModel> (hold only)
- 2 `MotionSensorIds`: List<int>
- 3 `BrightnessSensorId`: int?
- 4 `BrightnessThreshold`: int (default 30)
- 5 `MotionSensorTimeout`: TimeSpan (default 5 min)
- 6 `ControlButtonActiveTimeout`: TimeSpan (default MaxValue)
- 7 `ControlButtonInactiveTimeout`: TimeSpan (default 5 min)
- 8 `PushButtonIds`: List<int>
- 9 `ShortPressActions`: Dictionary<int, LightingTimerPushButtonActionType>
- 10 `LongPressActions`: Dictionary<int, LightingTimerPushButtonActionType>
- 11 `DoubleClickActions`: Dictionary<int, LightingTimerPushButtonActionType>
- 12 `TrippleClickActions`: Dictionary<int, LightingTimerPushButtonActionType>
- 13 `ActiveTimeEnabled`: bool (default false)
- 14 `ActiveTimeStart`: TimeSpan (default 20 h)
- 15 `ActiveTimeEnd`: TimeSpan (default 31 h)

### 40 DailyScheduleTrigger — „Denný plán“
`DailyScheduleTriggerParameters`

- 1 `InPeriodActions`: List<ActionModel> (hold or one-time)
- 2 `OffPeriodActions`: List<ActionModel> (hold or one-time)
- 3 `StartSunEventAdjustment`: TimeSpan (default 0)
- 4 `EndSunEventAdjustment`: TimeSpan (default 0)
- 5 `StartTime`: TimeSpan (default 07:00)
- 6 `EndTime`: TimeSpan (default 19:00)
- 7 `StartTriggeredBy`: TriggeredByEnum
- 8 `EndTriggeredBy`: TriggeredByEnum

### 41 SequencerTrigger — „Sekvencer“
`SequencerTriggerParameters`

- 1 `Actions`: Dictionary<int, SequencerAction> (hold or one-time)
- 2 `FinishActions`: List<ActionModel> (hold or one-time)
- 3 `TriggerDeviceIds`: List<int>
- 4 `StopDeviceIds`: List<int>
- 5 `KeepRotating`: bool (default false)
- 6 `SequencerMode`: SequencerMode (default ControlledByPushButton)
- 7 `PauseDeviceIds`: List<int>
- 8 `RestartDeviceIds`: List<int>

Tested live on protocol 89 (`SequencerSmartRuleParametersV13`, Version 13, default priority 40) with four TEST push buttons and three steps of 6 s. `Actions` is keyed 0, 1, 2 …, each `{Index, Actions, Duration}`:

- **Start** runs the steps at the exact times, then `FinishActions` once.
- **A step doesn't undo itself.** What step 1 switched on stayed on in step 2 and after the end. Put the Off into the next step or into the finish actions.
- **Stop** ends the sequence and runs the finish actions.
- **Restart** goes back to step 1, only while the sequence runs.
- **Pause** freezes the sequence and its outputs. **While paused, Stop and Restart do nothing**; only Start works, and it runs the interrupted step again for its full duration. To abort a paused sequence: Start, then Stop.
- `SequencerMode` AlwaysRunning needs no button; `KeepRotating` repeats a started sequence (both from the source).

### 42 ProtectBlindsFromMildWindTrigger — „Upraviť žalúzie pri veterných podmienkach“
`ProtectBlindsFromMildWindTriggerParameters`

- 1 `BlindIds`: List<int>
- 2 `Sensitivity`: SensitivityKind (default Medium)
- 3 `ActiveAction`: ActionModel (hold only, default preset action)
- 4 `WindSpeedThreshold`: double (default 55.0)
- 5 `BackToNormal`: TimeSpan (default 15 min)
- 6 `QuietDuringNight`: bool (default true)
- 7 `NightStart`: TimeSpan (default 22 h)
- 8 `NightEnd`: TimeSpan (default 7 h)
- 9 `WindSpeedSensorId`: int?

### 43 AccessTrigger
`AccessTriggerParameters`

- 1 `AccessDeviceIds`: List<int>
- 2 `AccessGrantedActions`: List<ActionModel> (one-time only)
- 3 `AccessWithLostCardActions`: List<ActionModel> (one-time only)
- 4 `AccessWithExpiredCardActions`: List<ActionModel> (one-time only)
- 5 `AccessInTooShortTimeActions`: List<ActionModel> (one-time only)
- 6 `SelectiveAccessGrantedActions`: List<SelectiveAccessAction> (one-time only)
- 7 `OtherAccessDeniedActions`: List<ActionModel> (one-time only)

How it runs (tested on 2026.1 on 2026-12-28 with a simulated reader, parameters in `new-core.md`; the results are explained in `access-control.md`):
- **Every read runs the actions again,** also the same result twice in a row.
- **`SelectiveAccessGrantedActions`** (for chosen cards) run together with `AccessGrantedActions`, not instead of them.
- **`OtherAccessDeniedActions`** ran for an unknown card, an unknown PIN and a disabled card. By the source a wrong PIN and a missing plan belong here too. A lost and an expired card have their own lists and don't run this one.

### 44 DoorBellTrigger
`DoorBellTriggerParameters`

Core 2026.1 refuses to store this type (`ErrorCode` 16). A Condition (46) on the door station should do the same (not tried).

- 1 `DoorBellDeviceIds`: List<int>
- 2 `DoorBellRingingActions`: List<ActionModel> (hold or one-time)
- 3 `DoorBellInCallActions`: List<ActionModel> (hold or one-time)
- 4 `DoorBellIdleActions`: List<ActionModel> (hold or one-time)

### 45 ScriptTrigger
`ScriptTriggerParameters`

- 1 `ReadOnlyVariables`: List<FormulaDeviceVariable>
- 2 `ReadWriteVariables`: List<FormulaDeviceVariable>
- 3 `Script`: string
- 4 `PushButtonId`: int?
- 5 `Triggers`: List<FormulaDeviceVariable>

### Types 46–54: Core 2026.1 only

App 2026.1 has nine more types. A 2025.2 Core (protocol 89) doesn't know them: its `TriggerType` ends at 45 and its parameter classes end at tag 142. The app's parameter base class is `SmartRuleParametersBase`, with tags 143–165. These include the classes of types 46–54 and **new versions of older types**: `EquationSmartRuleParameters` 143, `FormulaSmartRuleParameters` 144, `ScriptSmartRuleParameters` 145, `LightSceneSmartRuleParameters` 146, `SequencerSmartRuleParameters` 148, `LinkSmartRuleParameters` 151, `AccessSmartRuleParameters` 152, `OpenBlindsOnSensorSmartRuleParameters` 153, `BlindsAdjustmentAccordingToSunSmartRuleParameters` 155, `AlarmSmartRuleParameters` 156, `HysteresisControlSmartRuleParameters` 158, `EmergencyAlarmSmartRuleParameters` 159, `EquithermicRegulationSmartRuleParameters` 162, `SimpleAlarmSmartRuleParameters` 163. On protocol 89, write rules with the classes of tags 100–142 (the `…V10`–`V14` names), as the existing rules have them. A rule the Core can't take is refused with `ErrorCode` 16 (incompatible smart-rule version). The reconnect's `TriggerVersions` lists which types and versions the Core supports.

The common pieces:
- `DeviceTrigger {1 DeviceId, 2 Parameters: List<DeviceTriggerParameters>}`: an input device with its trigger settings.
- `UniversalDeviceValueTriggerParameters {1 UniversalTriggerType (DeviceValue = 1, Time), 2 DeviceTrigger: UniversalTriggerDevice, 3 TimeTrigger: UniversalTriggerTime, 4 Name}`.
- `UniversalTriggerDevice {1 ValueType, 2 Aggregation, 3 TriggerType, 4 Parameters: {ParameterType: DataType}}`. `TriggerType` is a state (`ValueEquals` 1, `IsGreaterThan` 3, `IsWithinInterval` 16, `HasError` 52, …: true as long as it holds) or an event (`Changed` 128, `ChangedTo` 129, `RoseAbove` 132, `FallBelow` 134, `GotError` 180, …: true at the moment of change). The parameter types are `Value`, `StartValue`, `EndValue`, `ValueCollection`, `Delay`, `DelayQueue`, `MinDuration`, `MaxDuration`, `MustBeAllDevices`, `HysteresisValue` and `HysteresisMode`.
- `UniversalTriggerTime {1 TimeStart, 2 TimeEnd: SchedulableTimeModel, 3 TimeFrame}`.
- `SchedulableTimeModel {1 Day, 2 TimeOffset (seconds), 3 OffsetFrom (TimeFrameStart, Sunrise, Sunset)}`. `Day` counts within the time frame. For a month, 0 means the last day and negative values count back from the end.
- `TimeFrame`: Minute, Hour, Day, Week, WorkdayWeekend, Month, Year.
- `TimeEventType`: Time, Sunrise, Sunset (start and end of an active time, each with an offset).

#### 46 GenericIftttSmartrule — „Podmienka“
`GenericIftttSmartRuleParameters`: „Vykonáva akcie, keď je splnená definovaná hodnota zariadenia alebo časová podmienka.“ Shapes and what the duration and hysteresis parameters do: `new-core.md`, "Rules in the new shape".

- 1 `DeviceIds`: List<int>
- 2 `Triggers`: List<UniversalTriggerWithAction> (`{1 Parameters: UniversalDeviceValueTriggerParameters, 2 Actions}`)
- 3 `UniversalTriggerType`: UniversalTriggerType (default Time)

#### 47 ProtectBlindsFromWindSmartRule — „Ochrana žalúzií pred vetrom“
`ProtectBlindsFromWindSmartRuleParameters`: the strong-wind (10000) and mild-wind (42) protections in one rule.

- 1 `BlindIds`: List<int>
- 2 `StrongWindActiveAction`, 3 `MildWindActiveAction`: ActionModel (preset: `BlindsLevel` 0 plus a slope)
- 4 `StrongWindSpeedThreshold`: double (default 80.0); 5 `MildWindSpeedThreshold`: double (default 55.0)
- 6 `MildWindSensitivity`: SensitivityKind (default Medium)
- 7 `BackToNormalTime`: TimeSpan (default 15 min)
- 8 `QuietDuringNight`: bool (default true); 9 `NightStart` (22 h), 10 `NightEnd` (7 h)
- 11 `WindSpeedSensorTrigger`: DeviceTrigger
- 12 `ProtectionMode`: StrongWind, MildWind or StrongAndMildWind

#### 48 PushButtonBlindControlSmartRule — „Ovládanie žalúzií tlačidlami“
`PushButtonBlindControlSmartRuleParameters`: the two-button (25) and one-button (20) blind controls in one rule.

- 1 `DownButtonTriggers`, 2 `UpButtonTriggers`, 3 `SingleButtonTriggers`: List<DeviceTrigger>
- 4 `BlindsIds`: List<int>
- 5 `OnlyAngle`: bool (default false)
- 6 `PressType`: PressTypeEnum (default ShortAndLongPress; `SingleShortAndLongPress` for `SingleButtonTriggers`)

Tested on 2026.1 with virtual blinds, the triggers with the value types 52 and 38: the same steps as types 20 and 25. A long press runs the blind fully down with closed slats or fully up, a short press turns the slats by 20 %. With one button each long press reverses the direction, and the slats turn back at the end of the range.

#### 49 LightingControllerSmartRule — „Ovládač svetiel“
`LightingControllerSmartRuleParameters`: buttons and motion or presence sensors for one or more lights. A short press toggles between the last or a fixed brightness, a hold dims up or down, the sensors turn the lights on and off after a time without motion, and a manual press overrides the sensors for a while.

- 1 `MasterLightId`: int?; 2 `LightDeviceIds`: List<int>
- 3 `ToggleButtonTriggers`, 4 `FadeInButtonTriggers`, 5 `FadeOutButtonTriggers`: List<DeviceTrigger>
- 6 `AutoTurnOnSensorTriggers`, 7 `AutoTurnOffSensorTriggers`: List<DeviceTrigger>
- 8 `SwitchIntensities`: Dictionary<int, double>
- 9 `ButtonHoldFadeDuration`: TimeSpan (default 5 s); 10 `ButtonHoldFadeOutStopValue`: double (default 0.1, the lowest level a hold dims to)
- 11 `IsShortPressEnabled`: bool (default true); 12 `ShortPressOnValue`: double (default 1.0); 13 `ShortPressOnValueIsLastValue`: bool (default false); 14 `ShortPressFadeDuration`: TimeSpan (default 250 ms)
- 15 `CustomButtonsActions`: List<ActionModel>; 16 `CustomButtonTriggers`: List<DeviceTrigger>; 17 `CustomButtonsPressActionTypes`: Dictionary<int, {ShortPressAction, LongPressAction, DoubleClickAction, TripleClickAction}> (each None, CustomActions, Off or Toggle)
- 18 `ButtonsOnOverrideSensorsTimeout` (default 5 min) with 19 `ButtonsOnOverrideSensorsHasTimeout` (default false); 20 `ButtonsOffOverrideSensorsTimeout` (default 1 min) with 21 `ButtonsOffOverrideSensorsHasTimeout` (default true): how long a manual on or off overrides the sensors
- 22 `AutoTurnOnSettings`: `LightingControllerAutoTurnOnParameters`:
  - 1 `IsActiveTimeEnabled` (default true); 2–7 `ActiveTimeStartType`/`EndType` (TimeEventType), `ActiveTimeStart` (default 20 h), `ActiveTimeEnd` (default 7 h), start and end offsets
  - 8 `BrightnessSensorTrigger`, 9 `BrightnessThreshold`
  - 10 `ActionType`: Value, LastValue or CustomActions; 11 `CustomActions`; 12 `TurnOnActionTimeout`; 13 `TurnOnValue`; 14 `FadeDuration`
- 23 `AutoTurnOffDelay`: TimeSpan (default 5 min)

#### 50 SchedulerSmartRule — „Plánovač“
`SchedulerSmartRuleParameters`

- 1 `DeviceIds`: List<int>
- 2 `TimeFrame`: TimeFrame (the repeating period: day, week, workdays and weekend, month, year, …)
- 3 `ScheduledActions`: List<SchedulableActionModel> (`{1 SchedulableTime, 2 ActionModel}`: what to do at which point of the period, possibly relative to sunrise or sunset)

Tested on 2026.1: every action is held until the next one. When the rule is stored, the last action before now applies at once. `Day` starts at 1 (Monday in `Week`), `TimeOffset` is in seconds of local time and can be negative with `OffsetFrom` `Sunrise` or `Sunset`. An action has no `OutputDeviceId`; the Core uses `DeviceIds`. If the Core was off at a planned time, it runs the action on its start only when that is less than 5 minutes ago, and holds the value otherwise (from the source).

#### 51 EnergyManagerSmartRule — „Energetický manažér“
`EnergyManagerSmartRuleParameters`: „Zapína alebo vypína zariadenia podľa prebytočného výkonu a priority zariadenia.“

- 1 `MasterMeterDeviceTrigger`: DeviceTrigger (the grid meter)
- 2 `PowerSetPointSource`: PowerSetpointType (only Static); 3 `PowerSetPoint`: int W (default 0)
- 4 `MaxPower`: int W (default 15000)
- 5 `LoadOutputs`: List<EnergyManagerLoad>, at most 15. Each load:
  - 1 `DeviceTrigger` (the switch or analog output)
  - 3 `ActiveTimes`: List<EnergyManagerActiveTime>, at most 10 (`{1 StartType, 2 EndType: TimeEventType, 3 Start, 4 End, 5 StartOffset, 6 EndOffset, 7 MinRuntime}`)
  - 4 `SwitchOnPower`, 5 `SwitchOffPower`, 6 `RatedPower`: int W; 7 `MinAnalogOutputPower`: int?
  - 8 `PreparationTime`, 9 `MinRuntime`, 10 `MinDayRuntime`: TimeSpan
  - 11 `AnalogOutputStrategy`: ConsumeAllAvailable or ReleaseForOtherLoads

#### 52 DelaySmartRule — „Oneskorenie“
`DelaySmartRuleParameters`: „Spúšťa akcie s oneskorením a udržiava ich aktívne po definovaný čas po skončení spúšťača.“

- 1 `Triggers`: List<UniversalTriggerWithDeviceParameters> (`{1 Parameters, 2 DeviceIds}`)
- 2 `StartActions`, 3 `EndActions`: List<ActionModel>
- 4 `StartDelay`: TimeSpan; 5 `EndDelay`: TimeSpan (default 60 s)

#### 53 PIDControllerSmartRule — „PID regulátor“
`PIDSmartRuleParameters`

- 1 `ControllerTrigger`: DeviceTrigger (the thermostat); 2 `HeatingCoolingModeTrigger`: DeviceTrigger; 3 `FixedMode`
- 4 `Kp` (default 10.0), 5 `Ki` (default 0.5), 6 `Kd` (default 0.0)
- 7 `SetPointChangeThreshold`: double (default 2.0); 8 `IntegratorMaximum`: int (default 100)
- 9 `MinUpdateRate` (default 1 min), 10 `MaxUpdateRate` (default 10 min)
- 11 `OutputDevices`: Dictionary<int, PIDOutput>; each `{1 DeviceId, 2 OutputMode: None, Positive, Negative or Both (default Both), 3 MinValue (0.0), 4 MaxValue (1.0), 5 MediumTrigger, 6 FixedMedium: None, Hot or Cold}` (the medium fields need protocol 101)

#### 54 WindowOpenNotifySmartRule — „Upozornenie na otvorené okno“
`WindowOpenNotifySmartRuleParameters`

- 1 `Actions`: List<ActionModel> (one-time only)
- 2 `PresenceTrigger`: DeviceTrigger?; 3 `PresenceValues`: Dictionary<int, bool> (a checkbox per state of the presence multi-value switch: the states in which the rule acts)
- 4 `SensorTriggers`: List<DeviceTrigger> (the window contacts)
- 5 `TimeThreshold`: TimeSpan (default 10 min, how long a window must stay open)

### 10000 ProtectBlindsFromStrongWindSafetyTrigger — „Ochrana žalúzií pred vetrom“
`ProtectBlindsFromStrongWindSafetyTriggerParameters`

- 1 `BlindIds`: List<int>
- 2 `ActiveAction`: ActionModel (hold only, default preset action)
- 3 `WindSpeedThreshold`: double (default 80.0)
- 4 `BackToNormal`: TimeSpan (default 15 min)
- 5 `QuietDuringNight`: bool (default true)
- 6 `NightStart`: TimeSpan (default 22 h)
- 7 `NightEnd`: TimeSpan (default 7 h)
- 8 `WindSpeedSensorId`: int?

Tested live (`ProtectBlindsFromStrongWindSafetySmartRuleParametersV11`, Version 11) with a TEST virtual wind sensor and blind; `WindSpeedThreshold` 50, `BackToNormal` 1 min. Stored with the highest possible priority (2147483647):

- **Strictly above the limit:** 50 did nothing, 60 moved the blind to `ActiveAction` at once (`IsSafetySmartruleActive` 1). The default action moves only the level (0 = up).
- **During the protection** the blind can't be moved from the app (reply without `Handled`).
- **Release:** `BackToNormal` counts from the last evaluation above the limit and is checked once a minute, so 1 min took almost 2. Afterwards **the blind stays up**; the rule doesn't return it.
- **`QuietDuringNight`** (on by default, 22:00–7:00): after a storm at night the blind stays up and locked until `NightEnd`. Checked for 3 min inside the night, the morning release is from the source.
- **A wind sensor without a value gives no protection and no error:** with NaN the blind stayed down, the rule showed nothing. A sensor that failed in the middle of a storm released the blind after `BackToNormal`. This is the opposite of the temperature limiter (10001), which treats a failed sensor as danger. Pair it with a device error notification (type 7) on the wind sensor.

### 10001 LimitTemperatureSafetyTrigger — „Obmedzovač teploty“
`LimitTemperatureSafetyTriggerParameters`

- 1 `TemperatureSensorId`: int?
- 2 `MaxTemperature`: double (default 28.0)
- 3 `DeviceIds`: List<int>

The Core (`LimitTemperatureSafetyTrigger`) holds every device in `DeviceIds` at `AnalogOutputValue` 0 (a dimmer) or `SwitchState` 0 while the sensor's `RealTemperature` is at or above `MaxTemperature`, and also while the sensor is in error or NaN. It stores with priority 130 and sets the device's `IsSafetySmartruleActive` to 1 while it acts. Tested live: see the safety rule entry in `smart-rules.md`.
