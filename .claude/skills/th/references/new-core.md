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
- **Priorities** are no longer in the rule. They are in the devices' affecting objects, and the app reorders them with `MessageEditDeviceAffectingObjects` (not tested).
- **A stored rule doesn't always run at once.** A Script rule with `WriteVariableActionIsOneTime` true waits for its next trigger; with false it runs as soon as it is stored. With `EvaluationMode` `OnUniversalTrigger` and no triggers it reports error 4 `MissingTrigger`.
- **Script rule that writes nothing:** with an empty `ReadWriteVariables` it reports error 3 `MissingVariable`, as on protocol 89 (see "Empty variable lists" in smart-rules.md). The other lists, and a rule with `EvaluationMode` `OnUniversalTrigger`, were not tested here.
- **So a script that doesn't parse can go unnoticed** until that trigger. Check it before storing (`script-check.mjs`; `change.mjs` does it by itself). An error stays listed after the script was corrected, until the rule runs well again, and its time is that of the first occurrence.

## Scripts

- **`IF` over Null is an error** (`Cannot cast 'Null' to 'Bool'`); 2025.2 took Null as false. It hits read scripts that test whether something was found, for example `IF arr[i]` or a value missing from a JSON. Test with `ISNULL(x)` first. After an upgrade look for devices with this error (`problems.mjs`).
- **A Script rule knows only its own variables.** `TriggerVariable` and `LastState` are "Unknown variable or constant" there. Formula and Equation rules still have `LastState`.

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

A deleted device leaves its two internal entries in the affecting objects. Everything else that the other files call tested was tested on protocol 89 only: on a newer Core try it on TEST objects first.

The new client was also tested against a 2025.2 Core (protocol 89): login, the whole configuration, control of all eight kinds of device, and creating, editing, deleting and restoring a Script rule.
