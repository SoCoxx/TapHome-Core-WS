# Core 2026.1 (protocol 90 and up): what is different

Core 2026.1 changed the protocol, the rule types and parts of the script engine. The other reference files describe what was tested on Core 2025.2 (protocol 89) unless they say otherwise; this file lists the differences found on a Core 2026.1.42819 (protocol 104) on 2026-12-27. `version.mjs` shows which one you are talking to. The tools handle both.

## Reading the configuration

- **Large messages are compressed.** `MessageCompressed` (tag 99) holds a Brotli stream, in chunks if needed. `session.mjs` unpacks it. A client that claims protocol 89 is refused (`AppTooOld`).
- **The reconnect reply comes in parts** instead of `Devices` and `Ccus`: `SerializedLightDevices` (devices without properties and values), `SerializedDeviceValuesSnapshot` and `…SnapshotDiff` (all values), `SerializedGenericCcuList`, and `SerializedDeviceAffectingObjects` (which rule writes to which device, with its priority). Device properties have to be asked for: `MessageGetDevicePropertiesRequest {DeviceIds}`. `light.mjs` puts them together into the old shape, so `out/reconnect.json` looks the same.
- **Value types are bit fields** (`DeviceValueType`): bits 0–9 the old ValueLogType number, 10 since when it holds, 11 its operation mode, 12–14 derivate (1 value when on, 2 on/off, 3 set point), 15–21 property, 22–24 flavor, 25–31 index.
- **A value has its own on/off part.** A dimmer, light or multi-value switch no longer has a plain `SwitchState`:

  | Up to protocol 89 | Protocol 90 and up |
  |---|---|
  | `SwitchState` (48) of a dimmer / light / multi-value switch | `AnalogOutputValueSwitchState` (8234) / `HueBrightnessSwitchState` (8257) / `MultiValueSwitchStateSwitchState` (8241) |
  | `AnalogOutputDesiredValue`, `HueBrightnessDesiredValue`, `MultiValueSwitchDesiredState` | `AnalogOutputValueWhenOn` (4138), `HueBrightnessWhenOn` (4161), `MultiValueSwitchStateWhenOn` (4145) |
  | `TemperatureSetPoint` (6) of a thermostat | `RealTemperatureSetPoint` (12293) |

- **Values are typed** (`DataType`: a double, int, bool, text, collection…). A value change comes as `MessageDeviceValuesChangedBroadcast` (504) with all values of the device that changed together.
- **Device log.** What caused a change is in `HandlingStatus.AffectingObjectId` `{AffectingObjectId, AffectingObjectType}` (`SmartRule`; a deleted rule is 4294967295 = -1) and `SourceDeviceId` (the button, or the device itself), instead of `LastTriggerId` and `FirstDeviceId`; from outside there is `SourceSlaveInterfaceId`. `why.mjs` and `logLines()` read both.
- **Log entries from before the upgrade keep the old rule numbers**, and a converted rule can have a new one, so an old number can be another rule today (34 of 89 rules in one house). The Core doesn't mark such entries, but their on/off values are numbers, and bool in newer ones. The tools give a name only when the rule writes the device and reads what started the change; otherwise they say that the number is from before the upgrade. Two rules with the same button and output can still be mixed up (4 of about 1000 entries).
- **Running timers** have `TimerParameters` `{Type: Duration | Fade | PWM, Parameters}` instead of `TimingParameters`, and the rule in `AffectingObjectId`.
- **Operation mode is per value.** Manual counts as an override of something automatic only with the flag 64 (a rule holds the value) or 256 (a timer).
- **Renamed device properties:** the states of a multi-value switch are one JSON list, `ValueDescriptionsSerialized` (`[{value, name, icon, enabled}]`), instead of `ValueNName`/`ValueNIndex`; a new virtual one starts with no states. Icons are in `SerializedIcon`, `OnStateSerializedIcon`, `OffStateSerializedIcon`, conversions in `SerializedValueTypeConversions`.

## Smart rules

- **Converted rules.** The upgrade turns rules of the old types into the new ones. A converted rule can get a new id, so go by the name.
- **New general type 46** (GenericIfttt) replaces PushButton (27), Switch, MultiValueSwitch and others. An old type that is missing from `TriggerVersions` can't be created.
- **Shapes.** A trigger is `{Parameters: {UniversalTriggerType: "DeviceValue", DeviceTrigger: {ValueType, TriggerType, Parameters}}, Actions}`; the devices are in `DeviceIds`. An action is `{ActionType: "DeviceAction", DeviceActionParameters: {OutputDeviceId, ValueTypeValueRequests: [{ActionType, ValueTypeId, Parameters: {Parameters: {Value: <DataType>}}, ForceOneTimeOnly}], ActionOperationMode}}` (`OriginPassingThrough` for a button, `Automatic` otherwise). Script variables have `ValueTypeId` instead of `ValueLogType`. Copy the shape from an existing rule.
- **A button press** is `{ValueType: 52, TriggerType: "EventValueTypeEvent", Parameters: {ValueCollection: {DataTypeProtobuf: 70, Bytes: …}}}` with the clicks 1 Normal, 2 Long, 3 Double, 4 Triple. Bytes for a normal click: `CgQIgeACEgMKAQE=`; for any click: `CgQIgeACEgYKBAECAwQ=`.
- **Priorities** are no longer in the rule. They are in the devices' affecting objects: `MessageEditDeviceAffectingObjects {EditedBasicAffectingInfos: {<device>: [{AffectingObjectTypeId: 1, AffectingObjectId: <rule>, Priority, DisabledOnDevice}]}}`, with only the changed rules in the list. (Protocol 89: edit `Priorities` in the rules, `rule-types.md`.) The higher number wins, a new rule gets the next one up (40, 41), and a swap acts at once. Always send the current `Priority` along (from `MessageGetAffectingObjectsInfoRequest`).
- **Pausing a rule on one device:** the same request with `DisabledOnDevice: true`. The rule goes on elsewhere, and on that device the next rule takes over; leaving the field out resumes it.
- **A stored rule doesn't always run at once.** A Script rule with `WriteVariableActionIsOneTime` true waits for its next trigger; with false it runs as soon as it is stored. With `EvaluationMode` `OnUniversalTrigger` and no triggers it reports error 4 `MissingTrigger`.
- **Script rule that writes nothing:** with an empty `ReadWriteVariables` it reports error 3 `MissingVariable`, as on protocol 89 (see "Empty variable lists" in smart-rules.md).
- **What starts a Script rule** (tested):
  - `EvaluationMode` `OnAnyInputChanged`: only the variables in `ReadOnlyVariableTriggers`. A variable that is only in `ReadOnlyVariables` can be read but doesn't start the rule, **and there is no error**. With both lists empty the rule reports error 4 `MissingTrigger`. Writing the same value again starts it too.
  - `OnUniversalTrigger`: the triggers in `EvalScriptTriggers` `[{Parameters, DeviceIds}]`, for example a button, and nothing else. A time trigger works as well: `{Parameters: {UniversalTriggerType: "Time", TimeTrigger: {TimeStart: {TimeOffset: 0, OffsetFrom: "TimeFrameStart"}, TimeFrame: "Minute"}}}` runs the script every minute.
- **An Equation rule no longer runs once a minute.** On 2025.2 the clock was one of its inputs. Here it runs only when one of its `Variables` changes (and at the start of the Core). An equation with the time in it (`NOW()`) stays at its last result, with no error. Compared on both Cores: 2025.2 switched exactly at every full minute, 2026.1 only after its variable was written. **The upgrade takes such rules over unchanged**, so look for `NOW()` in Equation rules after an upgrade. Use a time trigger instead: Condition (46), Scheduler (50), or a Script rule as above. An equation without any variable reports `MissingVariable`.
- **So a script that doesn't parse can go unnoticed** until that trigger. Check it before storing (`script-check.mjs`; `change.mjs` does it by itself). An error stays listed after the script was corrected, until the rule runs well again, and its time is that of the first occurrence.

### What the upgrade makes of the old rule types

The old types can't be stored any more (`ErrorCode` 16, tried for each of them). The upgrade converts the rules that exist; the table comes from a 2025.2 database with one rule of each type, opened by a 2026.1 Core. Names and priorities are kept.

| Old type | Becomes |
|---|---|
| 1 Alarm state, 7 Device status notification, 19 Multi-value switch, 27 Push button, 28 Reduce heating, 29 Notification, 32 Switch, 40 Daily schedule, 44 Doorbell, 10001 Temperature limiter | 46 Condition |
| 5 Countdown timer, 6 Delayed start and end | 52 Delay |
| 20 and 25 push-button blind control | 48 |
| 26 Push-button dimming, 39 Lighting timer | 49 Lighting controller |
| 33 PID | 53 for analog outputs. **Switch outputs go to a new Hysteresis rule (13)** named "Migration from - …" with a 0.2 °C hysteresis: a time-proportional valve or relay is only switched on and off now |
| 36 Watchdog | 41 Sequencer that always runs, with a toggle every 60 s (no longer at the full minute) |
| 37 Week schedule | 50 Scheduler with the time frame `Week` |
| 42 and 10000 wind protection | 47, one rule each |
| 2, 3, 10–14, 18, 21, 22, 30, 38, 41, 43, 45 | the same type with new parameters |

To write such a rule new on 2026.1, use the shapes the upgrade makes:
- **Temperature limiter:** three triggers on the sensor, `RealTemperature` `IsGreaterOrEquals` the limit, `RealTemperature` `HasNoValue`, and `DeviceStatus` (7) `HasError`, each with `Off` and `ActionOperationMode` `Safety`. Tested: at the limit it switched off, a command by hand was refused, and just below the limit it let go but the output stayed off.
- **Reduce heating:** `ReedContact` (44) `ValueEquals` true sets `RealTemperatureSetPoint` (12293). After closing, the lowered set point stays unless a rule with a lower priority holds another one, as on 2025.2.
- **Delayed start and end:** `StartActions` hold, `EndActions` with `ForceOneTimeOnly`. The delays were as set (3 s, 5 s, a countdown of 20 s).

### Rules in the new shape

- **One Condition (46) can replace several daily plans:** one trigger per time interval, and a trigger without actions for each gap. Parameters of a trigger: `Value`, `StartValue`, `EndValue`, `ValueCollection`, `Delay` (ms), `MinDuration`, `MaxDuration`, `MustBeAllDevices` (all input devices instead of any), `HysteresisValue`.
- **`ValueEquals` or `ChangedTo`:** `ValueEquals` is a state and starts again after a gap in the data. `ChangedTo` compares with the last known value, so by the Core source a gap doesn't start it. Use it for messages such as "power is back".
- **`MinDuration`, `MaxDuration`** (state triggers, ms as a number, tested): `MinDuration` keeps the condition true at least that long, also when the value changes back; it doesn't end a longer one. `MaxDuration` ends it after that time, and it can start again only after the value has been false in between. Both together: at least the one, at most the other. With a `Delay` they count from the end of the delay.
- **`HysteresisValue` needs `HysteresisMode`** `{DataTypeProtobuf: 54, SerializerValueBytes: n}`; without the mode it is ignored, with no error. For "greater than 10" with 2 (tested): 0 `Plus` on above 12, off below 10; 1 `Minus` on above 10, off below 8; 2 `Middle` on above 12, off below 8. For "less than" the two limits change places: `Plus` on below 10, off above 12.
- **`HasError`** on value type 7 (device status) with a `Delay` reports a device in error; with several devices any of them starts it, and there is one message per active period.
- **WindowOpenNotify (54)** takes `SensorTriggers`, `PresenceTrigger`, `PresenceValues` (`{"0": false, "1": true}`) and `TimeThreshold` (`"600s"`). When the sensor is already open and the mode changes, the time counts from the mode change.
- **Lighting controller:** a button in `ToggleButtonTriggers` `[{DeviceId, Parameters: [{ValueType: 52}, {ValueType: 38}]}]` switches all lights of the rule together, following the master, with the rule's fade. Holding it also dims.
- **Notification:** `{ActionType: "NotifyAction", NotifyActionParameters: {Type: "notify", Title, Message, ReceiverUserIds}}`. With `ContentGenerator: "Script"` the texts come from `TitleScript` and `MessageScript`. Values of devices need an entry in `ContentScriptDeviceVariables` `[{DeviceId, ValueTypeId, Abbreviation}]`. An unknown name is an error as soon as the rule is stored. Which names there are depends on the rule:

  | Rule | Names besides the variables |
  |---|---|
  | Condition (46) | `SmartRuleName`, `DeviceName` (what started it) |
  | Window open (54) | `SensorNames`, `NumberOfSensors` |
  | Simple alarm (30) | `SmartRuleName`, `SensorNames` |
  | Alarm (2) | `SensorNames`, in the phases also `AlarmPhaseName` |
  | Access (43) | `CardName`, `DeviceName` |
  | Equation (11) | `TriggerName` (the abbreviation of the variable that started it) |

  The names of 46 were tried, the others are from the Core source or were used with that rule.

### Parameters of the other rule types

Tested on 2026.1 with TEST devices (2026-12-28). `T(id, v…)` is a device trigger `{DeviceId, Parameters: [{ValueType: v}, …]}`; `Version` comes from the Core's `TriggerVersions`. On protocol 89 use the `…V<n>` classes in `rule-types.md` instead, with plain device ids.

| Type | `$type` | Parameters that differ from `rule-types.md` |
|---|---|---|
| 13 Hysteresis | `HysteresisControlSmartRuleParameters` | `ThermostatTrigger` T(id, 5, 12293); each entry of `OutputDevices` also has `OutputType` (`DigitalOutput`) and still needs all four actions |
| 10 Equithermic | `EquithermicRegulationSmartRuleParameters` | `ControllerThermostatId`, `TemperatureSensorTriggers` [T(id, 5)], `Mode`, `Slope`, `Shift`, `TemperatureLimitMin`/`Max`, `Ratio` |
| 53 PID (instead of 33) | `PIDSmartRuleParameters` | `ControllerTrigger` T(id, 5, 12293), `Kp`, `Ki`, `MinUpdateRate`, `MaxUpdateRate`, `OutputDevices` `{<id>: {DeviceId, OutputMode: "Positive", MinValue, MaxValue, FixedMedium: "Hot"}}` |
| 12 Formula | `FormulaSmartRuleParameters` | variables with `ValueTypeId` |
| 18 Link | `LinkSmartRuleParameters` | `MasterTriggers` [T(id, 48)], `SlavesIds` |
| 21 Allow entry | `OpenBlindsOnSensorSmartRuleParameters` | `SensorTriggers` [T(id, 44)] instead of `SensorIds` |
| 22 Presence simulation | `PresenceSimulationSmartRuleParameters` | as before |
| 41 Sequencer | `SequencerSmartRuleParameters` | `Steps` [{Name, Actions, Duration}] as a list, `FinishActions`, `SequencerMode`, `StartTriggers`/`StopTriggers` in the trigger shape above |
| 47 Wind protection (instead of 42 and 10000) | `ProtectBlindsFromWindSmartRuleParameters` | `WindSpeedSensorTrigger` T(id, 14), `StrongWindActiveAction`/`MildWindActiveAction` with `ActionOperationMode` `Safety`, `BackToNormalTime`, `ProtectionMode` |
| 2 Alarm | `AlarmSmartRuleParameters` | `AlarmTrigger` T(id, 19), `SensorTriggers` [T(id, 51), T(id, 44)], `ExitDelay`, `ExitDelayBeeps`, `ExitDelayActions`, `ReactivationDelay`, `BeepClientDeviceIds` (a list), `Password`; `AlarmPhases` [{Name, InfoText, Duration, Beeps, Actions}] with switching and notifications together in `Actions` |
| 30 Simple alarm | `SimpleAlarmSmartRuleParameters` | `AlarmSwitchTrigger` T(id, 48), `SensorTriggers`, `Actions` (new), `StartDelay`, `IgnoreInitialDevices` |
| 43 Access | `AccessSmartRuleParameters` | `AccessDeviceTriggers` [T(id, 70)] instead of `AccessDeviceIds`; the action lists as before |
| 51 Energy manager (new) | `EnergyManagerSmartRuleParameters` | `MasterMeterDeviceTrigger` T(id, 60), `PowerSetPoint` (W), `LoadOutputs` [{DeviceTrigger, ActiveTimes, SwitchOnPower, SwitchOffPower, RatedPower, PreparationTime, MinRuntime}] |

Thresholds, curves and results were the same as on 2025.2, except for these differences. Tell the user about them when such a rule is written or came over with an upgrade:

- **A thermostat without a temperature leaves the heating as it is.** Hysteresis and PID do nothing (`ReturnedNoAction`) and the output keeps its last state, also after a new set point: heating that was on stays on. The hysteresis rule only shows the info `thermostatNoReading`, PID shows nothing. On 2025.2 the hysteresis rule switched the output off at once (compared on both Cores; PID was compared only on 2026.1). As a safeguard use `HasError` on the thermostat's device status (type 46) with a notification, and with an action that switches the output off if the user wants that.
- **Allow entry doesn't hold the blind.** It moves the blind up once, when the contact opens (status `AppliedOnce`). While the door is still open, a rule with a **lower** priority that asks for a new position moves the blind down; on 2025.2 it stayed up. A person can be locked out: limit the other rules of that blind with a condition on the same contact.
- **After closing, the blind goes back only if another rule holds a position for it.** A position set by hand isn't restored, with or without `RolldownDelay`; 2025.2 put it back.
- **Wind protection acts from the threshold itself** (50 at a threshold of 50; 2025.2 only above it) and refuses manual moves while the wind is strong (`flags=0`). After the wind drops the position is held for `BackToNormalTime`, but moving by hand is allowed.
- **Alarm (2):** the names of the sensors are put in place of `SensorNames` in `InfoText` (2025.2: `$SENSORS$`); the notifications of a phase know `SensorNames` and `AlarmPhaseName` in their scripts. `Beeps`, `PasswordOnArm` and `PasswordOnDisarm` are true when they are left out.
- **The alarm's own messages to the app are limited** to 10 per rule and hour (arming, each phase and each end count; 2025.2 doesn't limit them). After about two alarms in an hour the app no longer gets the countdown and the phases. Switching goes on, and each notification in a phase's `Actions` has a limit of its own.
- **Simple alarm (30)** has its own actions and doesn't take them back when it is disarmed (`rule-types.md`).
- **Alarm state (1), Emergency alarm (9) and Doorbell (44) can't be stored** (`ErrorCode` 16), nor can the old parameter classes of types 2 and 30.
- **Energy manager:** loads went on one after another in the order of the list (6 s after storing, then 10 s), and off in the opposite order when the surplus was gone. `MessageGetSmartRuleLogRequest` shows why.

## Virtual devices

- **Values of virtual sensors:** property `ConfiguredDeviceValuesSerialized`, a JSON of value types: `{"5": 21.5, "3": 0.4}` (temperature, humidity as a fraction), `{"14": 60}` wind, `{"44": true}` contact. The properties of 2025.2 (`Temperature`, `Humidity`, `WindSpeed`, `State`) answer Ok here and change nothing; the new one does the same on 2025.2. So read the value back after setting it.
- **Thermostat's sensor:** `TemperatureSensor` is the sensor's device id (2025.2: its `SerialNumber`). `"0"` unlinks it on both. `""` unlinks only on 2025.2; here the thermostat keeps its last temperature.
- **Adding a device:** the reply has `AddedDeviceId` (2025.2: the whole `AddedDevice`).

## Times of whole days

The Core reads a duration or date without a unit as ticks, 2025.2 as days. A value of exactly whole days (`"86400s"`, a date at midnight UTC) needs the unit written on 2026.1. `openSession()` sets this by the Core's protocol (`writeDayUnit` in `schema.mjs`). Versions of this repository before 2026-12-28 stored one day as 0.0000001 s here: check rules written with them that have a 24 h value (an Energy manager's active time until midnight, a delay of a day).

## Default values, groups, quick actions

- **Default value of a device:** property `SerializedDefaultValuesSettings` = `{"Settings": {"48": {"DefaultValueType": 1, "ConcreteValue": false}}}` (the key is the value type). It applies when no rule holds the value, and replaces a KeepDefaultValues rule. It stops an endless pulse whose rule got limited, and doesn't end manual mode.
- **Group:** `MessageAddDeviceRequest` with `Interface: ""`, `Model: "VirtualUniversalGroup"`, `DeviceTypeId: 0` and the property `GroupSettings` = `{"values": [{"calcvt": 46, "calcfn": 2}, …], "inputs": [{"id": <member>, "calcinfos": [{"req": false, "srcvt": 46, "calcvt": 46}, …]}], "type": 2}` (this one is for blinds: position 46, slope 10, 66). Creating it moves nothing; a command to the group goes to all members, and their own buttons and other groups keep working. Its value is an object with `CalculatedValue`, which the tools print as it is.
- **Quick action:** `MessageCreateUpdateQuickActionRequest {QuickAction: {Id, Name, Icon, Version: 1, SerializedParameters}}` (an encoded `QuickActionParameters {Actions}`, action mode `Manual`), `MessageRunQuickActionRequest {QuickActionId, InvocationId, SourceId}` (`ResultId` 1 = done), `MessageDeleteQuickActionsRequest {QuickActionIds}`. It can also click a virtual button.
- **PIN of a quick action:** `ActionConfirmation {Type: "Confirm" | "PinCode", PinHash, UnlockDurationInSeconds}`. The Core checks it. Without a PIN `ResultId` is 9 (ConfirmationRequired), with a wrong one 10, and after 5 wrong ones 11 (PinBlocked) for 5 minutes, also for the right PIN. For `UnlockDurationInSeconds` after a right PIN none is needed. A quick action that controls a device with a PIN takes that PIN over.
- **PIN of a device** (property `SerializedActionConfirmationSettings`, new on 2026.1): **only the app asks for it.** A control request over the protocol went through without it. So treat such a device as one the user wants to confirm: ask before switching it. `PinHash` is a plain SHA-256 of the PIN, which anyone can turn back into a short PIN in moments, and it is in the device's properties. Never print it. `device.mjs` shows ••• instead; `ask.mjs` and the exported files hold it as it is.
- **Deleting a device changes the pages it is on:** its section can disappear while the id stays in the content. Look at the dashboards first.

## Manual mode setting

`MessageSetDeviceManualOverrideSettingsRequest` takes `{DeviceIds, ModeId, MinimumMTimeInSeconds}` now. The old fields (`DeviceId`, `Value`, `ValueInSeconds`) get error 3 "No devices" and change nothing. On protocol 89 it is the other way round: use the old fields there (`writing.md`), never these. What a manual change does while a rule holds the device:

| `ModeId` | Effect |
|---|---|
| 1 UntilNextAChange | holds until the rules ask for another value (the default) |
| 2 OverridingAutomaticIsDisabled | refused (`flags=0`) while a rule holds the device, allowed otherwise |
| 3 UntilEndedByUser | holds, also over changes of the rules |
| 4 EnabledForTime | holds for the time, then goes back by itself |
| 5 EnabledForTimeThenUntilNextAChange | holds for the time, and after it until the next change of the rules |
| 6 ManualActionIsDisabled | always refused |
| 7 UntilSwitchedToAutomatic | holds over changes of the rules, until an action sets Automatic (below) |

**Ending manual mode with an action** (tested on mode 7, a button in a Condition rule): `DeviceActionParameters` `{OutputDeviceId, ValueTypeValueRequests: [], SetOperationMode: "Automatic", ActionOperationMode: "OriginPassingThrough"}`. The device goes to Automatic at once and takes the value the rules hold. To set a value along with it, use `ActionOperationMode` `Automatic`: the value stays until the rules change theirs. A value together with `OriginPassingThrough` or `Manual` is one more manual change, and the device stays in manual mode, with no error.

`MessageSetDeviceManualOverrideStateRequest` (manual mode on and off) is unchanged. `device.mjs` shows the mode of a device; one that was never set has none stored and follows the default.

## Blinds according to the sun (type 3)

The parameters are `BlindsAdjustmentAccordingToSunSmartRuleParameters`, `Version` 12: `BlindsIds`, `LevelMode` (`HeatingCooling` = the fixed `HeatingLevel` / `CoolingLevel`, `SunRayDepth` = computed), `SlopeMode`, times as `"18000s"`, `BrightnessThreshold` as a fraction. The formulas in `device-settings.md` ("Window and sun") still hold: cooling and heating tables, the ray depth, a window facing away and `OffsetBottom`.

- **Blinds with different windows can share a rule.** Each got its own slope when the rule was stored and at the planned times; on 2025.2 they took each other's values.
- **`Sensitivity` Immediate without a brightness sensor is harmless here.** The rule worked and the other minute-driven rules went on, for 6 minutes. On 2025.2 keep avoiding it (`device-settings.md`).
- **Brightness sensor:** `BrightnessSensorTrigger` T(id, 2), threshold as a fraction. Immediate acted at once when the light rose above it, High after about 2 minutes. With `AllowInterruption` true the rule let go 1 to 2 minutes after the light dropped (`BackToNormalTime` 60 s); the blind stays where it is. With false it goes on until the end of the day.
- **Thermostat:** `ThermostatTrigger` T(id, 5, 12293), `FixedMode` `HeatingCooling`. Above the set point plus `Hysteresis` it used the cooling values, below the set point minus it the heating values, at once, and in between the last ones. With a thermostat that has no temperature the blind stays where it is, and the rule shows no error.

## Logs

Core 2025.2 has neither of these logs; `ask.mjs` refuses the requests there.

- **System log:** `MessageGetSystemLogRequest {MaxEntries}` returns the latest lines. `MessageGetSystemLogFilesRequest` lists the files (26 of them, one per 15 minutes, so about 6 hours back). `MessageDownloadSystemLogFilesRequest {Files, BufferSize, AllowRecompressLogs}` starts a download and `MessageGetSystemLogFilesChunkRequest {SessionId, Position, BufferSize}` gets the rest: a zip with the chosen logs, checked by `Md5Hash`. It holds names and values of the house: don't publish it.
- **Rule log:** only the Lighting controller and the Energy manager write to it (every `LogSubject` is one of theirs). Other rules answer with an empty list, also at the level `Verbose`; use the device log and `why.mjs` for them.
- **A client must keep reading.** The Core closes a connection that doesn't answer its ping within a few seconds, for example while a script waits in `spawnSync`.

## Scripts

- **`IF` over Null is an error** (`Cannot cast 'Null' to 'Bool'`); 2025.2 took Null as false. It hits read scripts that test whether something was found, for example `IF arr[i]` or a value missing from a JSON. Test with `ISNULL(x)` first. After an upgrade look for devices with this error (`problems.mjs`).
- **`DEBOUNCE(variable, ms)`** is new (protocol 90). In the write script of a switch it makes the Core ignore what the device reports for that time. On a Modbus thermostat (`Se`) it had no effect. When to use it, and what to do on 2025.2: "A register that is a command on write and a state on read" in `interfaces.md`.
- **`TriggerName` replaces `TriggerVariable`** in Script, Formula and Equation rules: the abbreviation of the variable that started the rule. `TriggerVariable` and, in a Script rule, `LastState` are "Unknown variable or constant" now. The upgrade puts `VAR TriggerVariable := TriggerName;` in front of a script that used the old name. Formula and Equation rules still have `LastState`.
- **`St` of a switch is a bool.** As text it is `True` or `False` (`"SW=" + St`, `TOSTRING(St)`), on 2025.2 `1` or `0`, and `TODOUBLE(St)` is NaN. Look for it in write scripts that build a URL, a message or JSON for a device. `St + 0` gives 1 or 0 on both, `IF St` works on both.

## Control

`MessageDeviceAction` is refused (`InvalidOperationException: obsolete`). The request is now `MessageExecuteActions {Actions: [ActionModel]}` with `ActionOperationMode` `Manual`, built by `action.mjs`:

| To do | Request |
|---|---|
| set a number | `ActionType` `SetValue`, `Parameters` `{Value: double}` |
| on, off, toggle | `On`, `Off`, `Toggle` on the on/off value type of the device, no parameters |
| press a button | `PerformClick` on 52, `{Value: int}` 1–4 |
| next state of a multi-value switch | `NextValue` / `PreviousValue` on 49, `{RotationEnabled, OnlyOnValues}` (hidden states are skipped) |
| relative change | `AddValue` / `SubtractValue`, `{Value: double}` |
| blind stop, forced move | `Stop`, `AlarmStop`, `ForceUpForTime` `{TimeMs: UInt16, IgnoreBorders}`…, with `ValueTypes` as listed in the device's `SupportedCommandTypes` |

The reply is `MessageGenericResponse`: flags 1 = handled, 0 = refused, often with no message (a read-only variable, `NextValue` on a switch with no states).

`control.mjs` takes the old action keys and the new names, for both kinds of Core. A multi-value switch accepts a value that is none of its states; `change.mjs` refuses it.

## What was tested

On a 2026.1.42819 Core, with TEST objects that were deleted afterwards:
- **Devices:** adding, renaming and deleting a virtual switch, variable, push button, multi-value switch, thermostat, dimmer, tunable white light and blind; changing their properties; every kind of control in the table above.
- **Rules:** GenericIfttt with a button, Script, and Delay with a formula condition: creating, editing, disabling, deleting, undo of each, an outdated plan, a broken script. The rules acted as expected.
- **Later (2026-12-28):** priorities and the pause on one device, the manual mode with all seven settings, the sun rule on three virtual blinds, zones (add, rename, assign a device, delete), value history and a statistic (on, off, delete the values), the system log and the rule log.
- **Rule types (2026-12-28):** the ten in "Parameters of the other rule types", each created and watched doing its work, and the values of virtual temperature, wind and contact sensors.
- **Access week plans** (`writing.md`): add, slots, rename, delete.
- **Alarms and access (2026-12-28, on an empty 2026.1 Core on a PC, without the real modules):** the rules Alarm, Simple alarm and Access with their actions; cards, PIN codes, learning, identifying, copying, links, plan priorities and all results of a reader but 2 (`access-control.md`); the PIN of a device and of a quick action. Notifications were not delivered there, only seen in the Core's log.
- **Also:** everything in "Rules in the new shape" and in "Default values, groups, quick actions", except that a virtual device couldn't imitate the gap in data for `ChangedTo`.
- **2026-12-29, on an empty 2026.1 Core on a PC, next to a 2025.2 one:**
  - **Interfaces against emulators:** Modbus TCP, also as RTU over TCP; Packet Parser over TCP, UDP, HTTP and FTP; the MQTT broker with a client module; the TapHome Protocol client over TCP. Adding, changing, devices, control, outages, deleting (`interfaces.md`, `mqtt.md`).
  - **Exposing devices:** TapHome Protocol UDP, Modbus TCP slave, REST API V1 and V2 with webhook (`exposed-devices.md`).
  - **Rules:** the sun rule with a brightness sensor and a thermostat, push-button blinds (48), Scheduler (50) with the time frames `Minute`, `Day` and `Week` and with sunrise and sunset, default values (14), the triggers of a Script rule, and the upgrade of a 2025.2 database with one rule of each old type.

A deleted device leaves its two internal entries in the affecting objects. Everything else that the other files call tested was tested on protocol 89 only: on a newer Core try it on TEST objects first.

The new client was also tested against a 2025.2 Core (protocol 89): login, the whole configuration, control of all eight kinds of device, and creating, editing, deleting and restoring a Script rule. On 2026-12-28 again, on an empty 2025.2 Core on a PC: all reading tools, adding virtual devices and setting their values, creating Hysteresis, Allow entry and Formula rules (a delay of one day included) and watching them work, and access week plans. On 2026-12-29 the message schema and the script language were compared with the source of 2025.2 class by class and function by function; the tools choose the right ones for each Core.

**Not tried on 2026.1:** interfaces that need their hardware (Modbus RTU on a serial line, KNX, ZigBee, Jablotron, TapHome Bus modules), the Modbus RTU and KNX slaves, TLS modules, importing a template, and a real card reader with a keypad (how the module itself reads a card or a PIN).
