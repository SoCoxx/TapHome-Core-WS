# Rule types, actions and manual override (from the app's code)

This file was compiled from the decompiled app (`TapHome.Core.Lib.Model`, `TapHome.Client.Desktop.Wpf`, `TapHome.Translations.sk`). It describes what the app writes and how its editors label each field. It does not cover the Core's own engine, which is not in the decompiled code. What has been verified live is in `smart-rules.md`.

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

## Manual override of a device (`ManualChangeTimeout`)

Every device has a manual-override setting: the app's "Ručné ovládanie / Manuálne ovládanie" dialog. It decides what happens when a user (app, wall button via a one-time action, API) changes a device that an automatic smart rule is holding. The setting is stored on the device as `ManualChangeTimeout` (in `MessageReconnectResponse.Devices`).

| Value | App option | Effect |
|---|---|---|
| `0` | "Nedovoliť manuálne zmeny" (manual changes not allowed) | a manual change does not put the device into manual mode, so a holding rule puts its value back at once |
| `-2` | "Udržať manuálnu zmenu po najbližšiu automatickú zmenu" | the device goes to manual mode (`OperationMode` 1) and keeps the manual value until a rule produces a new automatic value. Then it goes back to Automatic (2) |
| `-1` | "Udržať manuálnu zmenu pokiaľ užívateľ neprepne naspäť na automatiku" | manual until switched back to automatic, e.g. by an action with "set operation mode to A" |
| `> 0` | "Udržať manuálnu zmenu po dobu" | manual for that many seconds |

The app writes it with `MessageSetDeviceManualOverrideSettingsRequest {DeviceId, DeviceName, Value, ValueInSeconds: true}`. Tested live 2026-12-13 (see "Manual override" in `writing.md`).

**This is the first thing to check when "a button press does nothing" while a rule holds the output.** If the output has `0`, the press loses against any holding rule, whatever its priority. If it has `-2`, the press wins until the rule's value changes again.

## Priorities as the app manages them

- The rules on one output are listed by `Priorities[outputId]`, highest first. Reordering in the app rewrites the `Priorities` entry of the moved rule, raising the others when the levels collide. It then sends the changed rules with `MessageUpdateTriggerModelsRequest`. So a priority can be changed by editing `Priorities` in the `TriggerModel`. The Core normally fills it in for new outputs: a second rule stored on the same output got the next level up (40, then 41), so the newer rule wins. Tested live 2026-12-13: two Switch rules holding one TEST switch On and Off, both inputs on, the higher level won; sending both rules in one `MessageUpdateTriggerModelsRequest` with the two `Priorities` values swapped (41 ↔ 40) was stored as sent and the other rule took over at once.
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
- **Formula (12).** `EvaluationMode` is `OnAnyInputChanged` or `OnCustomEvent` (`EventDeviceId`).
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
- **Link (18).** `MastersIds` control the `SlavesIds` and each other.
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
| WindSpeedSensor | VirtualWindSpeedSensor | |
| SmokeSensor | VirtualSmokeSensor | |
| FloodSensor | VirtualFloodSensor | |

Tried live: `Switch`/`VirtualSwitch`, `Variable`/`VirtualVariableGeneral`, `PushButton`/`VirtualPushButton`, `Thermostat`/`VirtualThermostatDummy`, `MultiValueSwitch`/`VirtualMultiValueSwitch`, `Dimmer`/`VirtualAnalogOutput`, `TemperatureSensor`/`VirtualTemperatureSensor`, `AdvancedBlinds`/`VirtualBlind`, `TunableWhiteBulb`/`VirtualTunableWhiteLight` and `ElectricityMeter` with `VirtualElectricityMeter`, `VirtualWrappingElectricityMeter` and `VirtualElectricityMeterGroup` (see `writing.md`).

## Rule type catalog

Format: `TriggerTypeId` and enum name, the Slovak name the app shows for an unnamed rule, the parameters class, and its fields (protobuf field number, name, type, action duration, default from `FillDefaultValues`). Defaults are what a new rule starts with in the app. The `TriggerParametersBase` subtype tags (`ProtoInclude` 100 – 142) are in `schema/taphome-schema.json`. Types without an editor page are old or internal; the reconnect's `TriggerVersions` tells which ones the Core still supports.

### 1 AlarmStateTrigger — „Zmena stavu alarmu“
`AlarmStateTriggerParameters`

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

### 21 OpenBlindsOnSensorTrigger — „Umožniť vstup“
`OpenBlindsOnSensorTriggerParameters`

- 1 `BlindsIds`: HashSet<int>
- 2 `SensorIds`: HashSet<int>
- 3 `RolldownDelay`: TimeSpan (default 2 h)
- 4 `HasRolldownDelay`: bool
- 5 `ForceAutomaticMode`: bool (default true)

### 22 PresenceSimulationTrigger — „Simulácia prítomnosti“
`PresenceSimulationTriggerParameters`

- 1 `WakeUpTime`: TimeSpan (default 7 h)
- 2 `SleepTime`: TimeSpan (default 23 h)
- 3 `Intensity`: SimulationIntensity (default Medium)
- 4 `LightIds`: List<int>
- 5 `MinTurnedOnLights`: int (default 1)
- 6 `MaxTurnedOnLights`: int (default 3)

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

### 44 DoorBellTrigger
`DoorBellTriggerParameters`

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

### 10001 LimitTemperatureSafetyTrigger — „Obmedzovač teploty“
`LimitTemperatureSafetyTriggerParameters`

- 1 `TemperatureSensorId`: int?
- 2 `MaxTemperature`: double (default 28.0)
- 3 `DeviceIds`: List<int>
