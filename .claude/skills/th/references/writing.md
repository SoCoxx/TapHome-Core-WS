# Writing: requests that change the Core

Each section below was tested live on throwaway `TEST …` objects and reverted afterwards, unless noted otherwise. Tested sections count as tested writes under the safety routine in SKILL.md (dry run, execute, verify, with no plan needed); anything marked untested needs a plan and the user's approval. Writes go through `node probe/ask.mjs '<json>' --write` unless a dedicated tool exists. A reply `ErrorCode` of 1 means ok.

## Device control (`control.mjs`)

From protocol 90 the request is `MessageExecuteActions`, see `new-core.md`; `control.mjs` takes the same arguments. The rest of this section describes protocol 89, where the request is `MessageDeviceAction` (101) `{DeviceId, DeviceName, Action, ProtoParameters}`. The reply is `MessageGenericResponse` with `flags=1` (Handled), followed by value broadcasts. A failure is flags 0 with `ErrorCode` 3 and an `ErrorMessage`.

| ValueLogType | Action key | Parameter |
|---|---|---|
| SwitchState (48) | `switch` | Bool |
| MultiValueSwitchState (49) | `multi-value-switch` | Double (state index) |
| TemperatureSetPoint (6) | `temperature` | Double °C |
| VariableState (62) | `variable-set-value` | Double |
| AnalogOutputValue (42) | `dim-level` | Double 0..1 |
| BlindsLevel (46) / slide | `blind-level` / `slide-level` | Double 0..1 |
| BlindsSlope (10) | `blind-slope` | Double 0..1 |
| ButtonPressed (52) | `push-button` | ClickKind: Normal, Long, Double, Tripple |
| ButtonHeldState | `push-button-held` | Bool |
| CCT / HueBrightness | `cct` / `hue-brightness` | Double |
| AlarmMode | `alarm` | AlarmMode: 0 Home, 1 Away (arms or disarms; needs the user's explicit yes) |

```
node probe/control.mjs <id> set SwitchState=0     # maps ValueLogType -> action key, like the app
node probe/control.mjs <button> push-button long
node probe/control.mjs <module> module-led-start  # bus module identification (LED blinks); module-led-stop
DRY=1 node probe/control.mjs <id> set 48=1        # print the request, send nothing
```

`MessageTapHomeApiSetDeviceValueRequest` is rejected from an app session ("Unknown device action"); don't use it.

### All action keys

The other keys the Core accepts (from its source, `HandleMessageDeviceAction`). The blind keys were **tested on a virtual blind only** (below); on a real blind, and for every other key, each needs a plan:

| Group | Keys | Notes |
|---|---|---|
| Blind stop | `blind-stop`, `blind-alarm-stop` | the alarm stop also stops a calibration |
| Blind forced move | `blind-force-up-for-time`, `blind-force-down-for-time` | UInt16 ms, Bool "ignore borders" |
| | `blind-force-up-indefinetely-start` / `-stop`, `blind-force-down-indefinetely-start` / `-stop` (spelled so) | moves until the stop arrives. If the connection drops in between, nothing sends the stop |
| Blind position | `blind-declare-current-position-as` | tells the Core where the blind is, without moving it; a wrong value shifts every later move |
| Blind calibration | `blind-start-calibration-up`, `blind-start-calibration-down`, `blind-start-hardware-calibration` | **never** (SKILL.md); the hardware one puts a Somfy WT motor into its service mode |
| Fan and light | `fan-level`, `hue-value`, `hue-value-and-state`, `cct-and-brightness` | |
| Module | `module-identification-start` / `-stop`, `set-module-config` | |
| Sensor | `calibrate-co2-sensor` | only in a well-aired room, otherwise the sensor reads wrong from then on |

**Tested on a `VirtualBlind`:**
- `blind-force-down-for-time uint16:1000 false` and `…-up-…` set level 1 and 0 at once. The time must be a UInt16: a plain number goes out as a Double and fails with an `InvalidCastException`, so write it as `uint16:<ms>`.
- `blind-force-{down,up}-indefinetely-start` set level 1 and 0. The `-stop` keys, `blind-stop` and `blind-alarm-stop` are refused (`Command … not supported by device`), because a virtual blind has nothing to stop. The refusal comes as a reply with the flag Failed, not as an error code.
- `blind-declare-current-position-as 0.3 0.4` (level, slope) set both values.
- `blind-level` alone also turns the slats: slope 1 when the level goes up (blind down), 0 when it goes down. Send level first and slope after it to end at a chosen slope.

Forced moves with "ignore borders" run the motor past the stored end positions. They exist for the app's calibration page, not for normal control.

## Virtual devices and variables (`devices-write.mjs`)

```
node probe/devices-write.mjs add Variable VirtualVariableGeneral "TEST …"
node probe/devices-write.mjs add PushButton VirtualPushButton "TEST …"
node probe/devices-write.mjs rename <id> "TEST …"
node probe/devices-write.mjs delete <id>          # ForceDelete true, as the app
```

- **Requests:**
  - `MessageAddDeviceRequest {DeviceName, Interface, Model, DeviceTypeId}`; the reply holds `AddedDevice` (2026.1: `AddedDeviceId`)
  - `MessageUpdateDeviceNameRequest`
  - `MessageDeleteDeviceRequest`
- **Interface/model pairs** come from the app's `AddVirtualVariableDialog` and `AddVirtualDeviceDialog`. Examples: `Switch`/`VirtualSwitch`, `MultiValueSwitch`/`VirtualMultiValueSwitch`, `Thermostat`/`VirtualThermostatDummy`, `TemperatureSensor`/`VirtualTemperatureSensor`, plus the time and sun variables. The full list is in `rule-types.md`.
- **Tested types (2026-12-13):** besides `Switch`, `Variable` and `PushButton`, also `Thermostat`/`VirtualThermostatDummy`, `MultiValueSwitch`/`VirtualMultiValueSwitch`, `Dimmer`/`VirtualAnalogOutput`, `TemperatureSensor`/`VirtualTemperatureSensor` and `AdvancedBlinds`/`VirtualBlind`, and later `TunableWhiteBulb`/`VirtualTunableWhiteLight` and `ElectricityMeter` with `VirtualElectricityMeter`, `VirtualWrappingElectricityMeter` and `VirtualElectricityMeterGroup` (see the settings below): each was created on CCU 1 and took a `control.mjs set` (set point 21, state 1, level 0.5, blind level 0.5), except the temperature sensor. The app has no action that sets a sensor value (`control.mjs` refuses `RealTemperature`); rules and scripts fill it. A new thermostat starts at set point 22 and shows `MissingTemperatureSensor` (status 256) until a sensor is linked; a new temperature sensor starts at 25 °C, 40 %.
- **A new device has no zone or category.** Set them with device properties (below).
- **Thermostat sensor:** a `VirtualThermostatDummy` takes its temperature from the device property `TemperatureSensor`. On a protocol 89 Core (app 2025.2) the value is the sensor's `SerialNumber` (`VIRT-<guid>` for a virtual sensor), because the thermostat model is not in the app's `DeviceModelsUsingDeviceId`; app 2026.1 sends the `DeviceId` instead. `{"$type":"MessageUpdateDevicePropertiesRequest","DeviceId":<thermostat>,"DeviceName":"<name>","DeviceProperties":{"TemperatureSensor":"<sensor serial>"}}`: tested live 2026-12-13 on TEST devices, Ok, the `MissingTemperatureSensor` error cleared and the thermostat showed the sensor's temperature and humidity at once; `""` unlinks it and the error comes back (`"0"` works on 2025.2 and 2026.1, `""` only on 2025.2). On 2026.1 virtual sensors take their values from `ConfiguredDeviceValuesSerialized` (`new-core.md`); on 2025.2 a `VirtualTemperatureSensor` keeps its value in its own properties `Temperature` (°C) and `Humidity` (in %, shown as a fraction: "55" → 0.55), defaults 25 and 40, plus `TemperatureVariable` / `HumidityVariable` (a variable's device id, -1 = none). Tested live 2026-12-13 on TEST devices: setting `Temperature`/`Humidity` changed the values at once; with `TemperatureVariable` set, the sensor followed every change of the variable (23.4, -3.2) and ignored a new `Temperature`, which took over again after `TemperatureVariable` "-1". `HumidityVariable` takes the variable in % too (62 → 0.62).
- **Deleting a real device** (any interface, e.g. a Packet Parser child): `ask.mjs '{"$type":"MessageDeleteDeviceRequest","DeviceId":N,"ForceDelete":true}' --write`. Tested live 2026-12-13 on a Packet Parser temperature sensor: the Core answered Ok, the diff showed the device removed and its id dropped from the content of its static zone and its category, nothing else. Its history goes with it, and it can't be undone; keep its `out/config/interfaces/…/<id>-*` files and check rules (`find.mjs <id> --rules`), dashboards and other scripts for references first. Needs the user's explicit yes.
- **Several devices at once:** `MessageDeleteDevicesRequest {DeviceIds:[…], ForceDelete:true}`, as the app's multi-select delete. Tested live 2026-12-13 on two TEST variables (one with history): one Ok reply, and the diff against the snapshot showed nothing left. It deletes every id in the list without asking, so check each id's name right before sending.
- **Non-TEST names.** `devices-write.mjs` refuses anything not named `TEST …`. For a real device the user asked for, send the same request directly: `ask.mjs '{"$type":"MessageAddDeviceRequest","DeviceName":"…","Interface":"Switch","Model":"VirtualSwitch","DeviceTypeId":0}' --write`. The reply is `MessageAddDeviceResponse`; find the new id with `find.mjs <name>`. Tested live. Renaming a real device works the same way: `ask.mjs '{"$type":"MessageUpdateDeviceNameRequest","DeviceId":N,"Name":"…"}' --write` (tested 2026-12-13 on a Packet Parser variable; the diff showed only the name).

### Settings of virtual devices (tested)

Every type has `CategoryId`, `ZoneId`, `DeviceType`, `HardwareParentId`, `IsIgnored` and `LogValues`. On top of that, these are the type-specific `DeviceProperties` read from a protocol 89 Core's virtual devices on 2026-12-13. They are edited with `MessageUpdateDevicePropertiesRequest`, like any property, sending only the changed keys; every change below answered Ok and read back as sent:

| Model | Own properties |
|---|---|
| `VirtualSwitch` | `OnStateName`, `OffStateName`, `OnStateIconId`, `OffStateIconId` |
| `VirtualMultiValueSwitch` | `Value0Index` … `Value9Index`, `Value0Name` …, `Value0IconId` …, `OffStateValue`. The state is the `ValueNIndex` value, not the position (as tested on Modbus, `interfaces.md`) |
| `VirtualVariableGeneral` | `IsReadOnly`, `IconId`, `SerializedValueLogTypeConversions` |
| `VirtualPushButton` | `IconId` |
| `VirtualTunableWhiteLight` | `Output1Id`, `Output2Id` (the two dimmers it drives), `Output1Cct`, `Output2Cct`, `Output1Intensity`, `Output2Intensity`, `MixingTypeId` (0 `Balanced`: the outputs always add up to 100 %; 1 `Max`: at least one output is at 100 %) |
| `VirtualAnalogOutput` (dimmer) | `MinPercent` 0, `MaxPercent` 100, `IconId` |
| `VirtualElectricityMeter` (impulse) | `ImpulseCounter` (the counter device, -1 none), `ImpulsesPerKwh` 1000, `Calibration` |
| `VirtualWrappingElectricityMeter` (linked to a switch) | `Switch` (device id, -1 none), `Power` (W, default 100), `Calibration` |
| `VirtualElectricityMeterGroup` | `WrappedElectricityMeterIdsString` (comma-separated ids) |
| `VirtualClock` | none |

Defaults of a new device: a switch's state names `${general_on}`/`${general_off}` with icons 60/61; a multi-value switch's `ValueNIndex` = N, names "0" … "9", icons 5 … 14, `OffStateValue` 0; a tunable white light's `Output1Cct` 2000, `Output2Cct` 7000, `Output1Intensity` 400, `Output2Intensity` 480, `MixingTypeId` 0, no outputs.

**Tested live 2026-12-13** on TEST devices, all deleted afterwards (the diff was empty):
- **Switch:** `OnStateName`, `OffStateName`, `OnStateIconId` changed.
- **Multi-value switch:** with indexes 10/20/30 and `OffStateValue` "10": set 20 → state 20 and `SwitchState` 1; set 10 → `SwitchState` 0. Set 5, which is no index, was still accepted and stored. Switching it on (`SwitchState` true) restored the last state that wasn't the off value.
- **Variable `IsReadOnly` "True":** a set from the app side answered `flags=0 (None)` and the value stayed; with "False" again it was set (`flags=1`).
- **`StartupValueSource`:** changed by sending it as a property, `{"StartupValueSource":"ReadFromDevice"}`; the device field showed the new value.
- **`SerializedValueLogTypeConversions`:** a JSON map from the target ValueLogType id to a JSON string `{ValueLogTypeConversionTypeId: 3 (LinearInterpolationFunction), SerializedValueLogTypeConversion: "<JSON of {SourceValueLogTypes:[62], TargetValueLogType:5, Value1OnInput, Value1OnOutput, Value2OnInput, Value2OnOutput}>"}`. With 0→0 and 1→10, the variable at 2 got a second value, `RealTemperature` 20, which followed every later set.
- **Tunable white light** with `Output1Id`/`Output2Id` two TEST dimmers: switching the light and changing its CCT and brightness drove the dimmers at once:

  | CCT (brightness 1) | 2000 | 3000 | 4500 | 6000 | 7000 |
  |---|---|---|---|---|---|
  | Balanced (0): output 1 / 2 | 1 / 0 | 0.62 / 0.38 | 0.32 / 0.68 | 0.11 / 0.89 | 0 / 1 |
  | Max (1): output 1 / 2 | 1 / 0 | 1 / 0.61 | 0.47 / 1 | 0.12 / 1 | 0 / 1 |

  The ratio is the same in both modes. Balanced makes the two add up to the brightness, Max puts the larger one at the brightness (at 0.5 and 4500 K: 0.16/0.34 and 0.235/0.5). The split isn't linear in kelvin; the two `Intensity` values weigh in.
- **Brightness of a light: `Hb` vs `Hv`** (tested 2026-12-21 on a TEST tunable white light, a Script rule `Hv := Ja / 100; Ct := Tk;` triggered by two TEST variables). A light has `HueBrightness` (`Hb`, the real brightness, 0 while off) and `HueBrightnessDesiredValue` (`Hv`, the app's "Jas keď je svetlo zapnuté"); dimmers have the same pair as `AnalogOutputValue`/`AnalogOutputDesiredValue` (`Ld`, "Hodnota, keď je zapnutá"). The Core links them with `ValueLogTypeAnalogAndSwitchConversion`:
  - Writing `Hv` (or `Ct`) while the light is off leaves it off (`SwitchState` 0, `Hb` 0); switching it on then goes straight to `Hv`. While on, a new `Hv` changes `Hb` at once.
  - Writing `Hb` > 0 sets `Hv` and `SwitchState` 1, so it switches the light on; `Hb` 0 switches it off and keeps `Hv`. Switching on with `Hv` 0 sets `Hv` to 1.
  - A Script rule can have `Hv` as a read-write variable. Storing the rule ran it once at once.
  - The app's switch on/off and `Hb` put the light in Manual (`OperationMode` 1). With the default manual override (-2), the rule's next write put it back to Automatic and was applied.
  - **Multi-value switches have the same pair** (tested on a TEST virtual multi-value switch: set to 2, off, on → 2 again; set to 3, then to 0, on → 3): `MultiValueSwitchState` (`Mu`) and `MultiValueSwitchDesiredState` (`Md`, the state to use when on), linked with `SwitchState` by `ValueLogTypeMultiValueSwitchAndSwitchConversion` and its `OffStateValue`. That conversion is on the virtual, Modbus, Packet Parser, TapHome Protocol and KNX multi-value switches, on a Jablotron section, and on the Daikin and LG AC fan-level and operation-mode switches. Setting `Mu` to a state other than the off value sets `Md` and `SwitchState` 1; setting it to the off value sets only `SwitchState` 0 (compare the virtual multi-value switch test above).
  - Abbreviations of the desired values (`ValueLogTypeAbbreviations`): `Hv` light brightness, `Ld` dimmer level, `Md` multi-value state.
- **Manual mode is per device, automatic values are kept per value** (tested 2026-12-21, the same TEST light and Script rule, the light's manual override set to -1 "until switched back to automatic"):
  - With -1, storing the rule did not take over the light: the rule returned its action (`ReturnedAction`), but the Core put the light in Manual (`OperationMode=1`, no origin) and applied nothing. A device on -1 that no rule drove yet ignores a new rule until someone switches it to Automatic.
  - Switching it to Automatic (`MessageSetDeviceManualOverrideStateRequest` `false`) applied the rule's values at once.
  - The app's switch-on (a manual `SwitchState`) put the whole light in Manual: the rule's later writes of `Hv` and `Ct`, which are other values, were not applied while it stayed Manual.
  - Switching to Automatic again applied the last values the rule had written meanwhile (`Hv` 0.6, `Ct` 4500), and kept the manual `SwitchState` 1, which no rule writes. The Core keeps the automatic and the manual value of each value type (`ValuesForOperationModes`). When a safety rule lets go, a device in Manual gets its last manual values back (tested, `smart-rules.md`).
- **Switch-linked meter and group:** `Switch` = a virtual switch, `Power` "2000": switched on, the meter showed `ElectricityDemand` 2 (kW), and after about 21 s off `ElectricityConsumption` 0.012 kWh. A group of it and an impulse meter without input showed the summed demand (the NaN member counted as 0) but consumption NaN. With only the linked meter, the group's consumption followed it, but only from the member's next change on.
- An impulse meter has no action to set its values (`control.mjs` refuses).

- **`SerializedValueLogTypeConversions`** is JSON `{"<ValueLogType id>":"<serialized conversion>"}`: the variable's value is shown or computed as another value type, for example with a linear interpolation or a demand calculation (`ValueLogTypeConversionHelperV1`). The app edits it on its own page and hides the raw key.
- **Device fields outside the properties:** `StartupValueSource` (1 `ReadFromDb`: after a restart the device starts with its last stored value; `ReadFromDevice`), `ManualChangeTimeout` (above) and `Timers`.
- **Model availability by Core protocol** (`AddVirtualDeviceDialog.MinProtocolVersions`): `VirtualTunableWhiteLight` 74; `UntrackedRemainderMeter`, `VirtualUniversalController` and `VirtualMultiStateSensor` 90, so not on a protocol 89 Core. `VirtualElectricityMeterGroup` and `VirtualWaterMeterGroup` are offered only below 90.

### Groups

- **On protocol 89:** the only groups are `VirtualElectricityMeterGroup` and `VirtualWaterMeterGroup`, added like any virtual device. There is no "Virtual groups" interface; it doesn't appear among the interfaces.
- **From protocol 90:** the app adds groups on that interface (`VirtualGroupsCcuPage`, `AddVirtualGroupDialog`) as one model `VirtualUniversalGroup` with `MessageAddDeviceRequest`. The group type (`AnalogOutput`, `Blinds`, `ElectricityMeter`, `WaterMeter`) and the members live in the property `GroupSettings`, a JSON `GroupDeviceSetting {GroupType, ChildDevices[], GroupValues[]}`. Each group value has its value type, a calculation function and per-child calculation info. Not available on protocol 89, so not tried.

## Device properties (zone, category, name, …)

`{"$type":"MessageUpdateDevicePropertiesRequest","DeviceId":N,"DeviceName":"<current name>","DeviceProperties":{"ZoneId":"<guid>"}}`. Send **only the changed keys**, as the app's `GetChangedDeviceProperties()` does. Zone and category can go in one request (`{"ZoneId":…,"CategoryId":…}`; tested). The reply can be slow or missing although the change was applied, so verify with `find.mjs <id>`.

- Moving a device into a static zone (type 1, e.g. the whole-house zone) also changes that zone's stored content; moving it out restores it.
- **Poll interval** (module or child device, Modbus and Packet Parser): `"DeviceProperties":{"InternalPollInterval":"3000"}` (milliseconds, as a string). The Core answers Ok and broadcasts the device with all its other properties unchanged. Tested live on a Modbus module and nine of its devices, and on 2026-12-13 on 101 devices at once (Packet Parser modules and children, Modbus children), each answered Ok and the diff showed only the intervals. The app itself sends `MessageUpdateMultipleDevicesPropertiesRequest` for the same change. The single-device request above has the same effect.
- **Script properties** (read/write scripts of Modbus and Packet Parser modules and devices, e.g. `"ReadSwitchState"`, `"ReadState"`, `"ReadScript"`, `"ReadScriptPacketParser"`, `"ReadSwitchStateScriptPacketParser"`; for MQTT devices `"ListenerScriptPacketParser"`, see mqtt.md): same request, the key is the property name and the value the whole script (`\r\n` line breaks, as the app stores them). Tested live 2026-12-12 on four SAVE VTC 700 devices and 2026-12-13 on 16 more (Modbus and Packet Parser devices and module ReadScripts; an empty string clears a module script): the Core answered Ok, broadcast the device, and the next poll used the new script. The Core does not reject a script that is wrong, so a bad one simply makes the device read NaN or fail.
  - **Check every new script with `node probe/script-check.mjs <file>` before sending it.** It needs no Core and no app; see reading.md. A **module** ReadScript that doesn't parse stops the whole module: it no longer runs (its last run stays at the old script's), and every child device shows NaN with `DeviceStatus` 256/512 (one or two errors). That happened on 2026-12-13 with `NOW().SECOND`, which the parser rejects.
  - A script that parses can still fail at run time, e.g. `MODBUSR(A, …)` on a register the slave only answers as holding (`H`): the Modbus module's last run then shows `Exception … Line in script: N`, and the module status turns to 1 error. Watch the device or module for a few poll cycles after the change, with `find.mjs` and the script debugger, and send the old script back at once if it fails. A bad script breaks a real device, so it still needs its own plan with the old script kept for undo, and a check with `find.mjs` right after. A read script may assign a module variable (`ModuleVariables` on the module); `MessageGetScriptLastRunValuesRequest` has shown such scripts' variables as `null`; then judge by the device value. It isn't always so: on a Modbus switch (2026-12-26) it listed the module's and the device's variables with their right values, before and after the run.
  - **Saving a script can write to the hardware.** Saving the scripts and variables of a Modbus switch restarted the device (tested 2026-12-26): the log showed its last value again with origin `Startup`, and the write script ran once with it. That is what `StartupValueSource` `ReadFromDb`, the default, does: the device starts with its stored value and the Core sends it out. For an ordinary register this changes nothing. For a register where a write starts an action (a command, a one-off run, a reset), check `StartupValueSource` before saving, tell the user that the last value will be written again, and pick a moment when that does no harm. `ReadFromDevice` avoids it: on the same Modbus switch the restart caused by setting it sent nothing. The write script had no run at all afterwards, while the log still showed the stored value with origin `Startup` until the first poll brought the real one. From the Core's source, the same choice is made at every device start, so a Core restart should behave the same (not tested).

## Value history on or off

`{"$type":"MessageToggleHistoryForDeviceValueTypeRequest","DeviceId":N,"ValueTypeId":5,"ValueAggregation":{},"HistoryShouldBeOn":true}` (`ValueTypeId` = the ValueLogType number, 5 = RealTemperature; the field was `ValueLogType` before the 2026.1 schema, tested with that)

This is the same switch as on the device's statistics page. For a temperature, the Core adds the hourly, daily and monthly averages by itself. `MessageToggleAggregationForDeviceValueTypeRequest` switches a single aggregation (see "One statistic on or off" below). Tested again 2026-12-13 with `ValueTypeId` 62 (VariableState) on a TEST variable: recording started at once, and each `control.mjs set` added a raw point.

**One statistic on or off:** `{"$type":"MessageToggleAggregationForDeviceValueTypeRequest","DeviceId":N,"ValueTypeId":62,"ValueAggregation":{"StatisticsFunction":"Avg","PeriodType":"CurrentPeriod","Period":"Period1H"},"AggregationShouldBeOn":true}`, the app's "add statistic" on the statistics page (`StatisticsDialog`; its default is Avg over the current hour). Functions: Min, Max, Avg, Count, SumOrIntegral, Derivate; `PeriodType` CurrentPeriod or PeriodToNow; `Period` Period5Min … Period1Y. Tested live 2026-12-13 on a TEST variable: Ok; `EnabledValueAggregations` got the statistic (`AggregationUsage` IsEnabledByUser) plus an instant aggregation the Core added for it (usage 10 = IsEnabledByUser + IsSubAggregation). The value appears in `AggregatedValues` under the key `(function << 16) | (periodType << 8) | period` (Avg/CurrentPeriod/1 h = 197150), time-weighted. `AggregationShouldBeOn: false` removed the statistic; the instant aggregation stayed, as plain IsEnabledByUser. History recording was not switched on by it.

**Deleting a device's history:** `MessageDeleteAllValuesForDeviceRequest {DeviceId}`, the app's "delete all values". Tested live 2026-12-13 on a TEST variable with 4 raw points: Ok, `history.mjs` then found no points, and recording stayed on. **It also reset the current value** (33 → 0), and the Core broadcast the device as updated. It can't be undone and the cloud copy is not covered by this test, so on a real device it needs the user's explicit yes.

## Manual override

`{"$type":"MessageSetDeviceManualOverrideStateRequest","DeviceId":N,"DeviceName":"…","ActivateManualOverride":true|false}`

**Manual-override setting.** The request has the same name on both Cores but other fields, so check `version.mjs` first. **Core 2026.1 (protocol 90 and up):** `{DeviceIds, ModeId, MinimumMTimeInSeconds}`, seven modes, see "Manual mode setting" in `new-core.md`. **Core 2025.2 (protocol 89):** `MessageSetDeviceManualOverrideSettingsRequest {DeviceId, DeviceName, Value, ValueInSeconds: true}` (exactly what the app sends) sets the device's `ManualChangeTimeout`. The values are 0 (not allowed), -2 (until the next automatic change), -1 (until switched back to automatic) and >0 seconds; see `rule-types.md`. Tested live 2026-12-13 on a TEST virtual switch: a new virtual switch starts at -2; -1, 300 and 0 each got Ok, a `MessageDeviceUpdatedBroadcast`, and showed up in the next reconnect. On a real device it changes how every rule on that output interacts with buttons and the app, so say which rules are affected before changing it.
## Zones

- **Add:** `{"$type":"MessageAddDashboardRequest","DashboardId":"<new guid>","Name":"…","AccentColorId":1,"Version":1,"DashboardTypeId":3,"Content":"","IconId":0}`. This is the app's "add zone" (type 3 = dynamic zone, empty content). Sent this way (the app's "save only" mode), the zone lands under "other" and the favourites order is untouched. The app's favourites variants also send `UpdateDashboardSet`.
- **Rename:** `MessageUpdateDashboardPropertiesRequest {DashboardId, Properties: {"Name": "…"}}`.
- **Delete:** `MessageDeleteDashboardRequest {DashboardId}`. The zone remains as a tombstone (`DeletedOnTUtc`), which is normal.
- **Section dashboard** (the app's "new dashboard", `DashboardHelper.CreateDashboard`): the same add request with `"DashboardTypeId":0`. Its content is a `DashboardModel {SectionModels:[DeviceSectionModel {Id (guid), Name, SectionTypeId: 2, DeviceIds}, …]}` (other section types: `DashboardSectionModel {DashboardIds}`, `ChartsSectionModel`, `SchemeSectionModel`). Tested live 2026-12-13 on a TEST dashboard: add, two content updates (one section; two sections, reordered), delete; each Ok, the stored bytes equal the sent ones, and other clients got `MessageDashboardContentUpdatedBroadcast`. Omit zero/false fields as protobuf-net does. Build the content from scratch; never decode and re-encode a real dashboard's content (one real dashboard in the test didn't round-trip). Without `UpdateDashboardSet` the dashboard is in no dashboard set (see "Favourites and their order" below).
- **Dashboard content editing:** `MessageUpdateDashboardContentRequest {DashboardId, Content}` replaces the whole content, as the app's scheme editor does when it saves. `Content` is the protobuf `DashboardModel`, base64 in the request. Tested live twice: removing one object from a scheme, and moving all objects of a scheme (see rescaling below). The Core answered Ok, stored the bytes as sent and raised the dashboard's `ChangesetId` by 1.
  - **Splice the bytes; don't decode and re-encode.** Scheme objects keep their properties in a dictionary whose key is a message (`SchemeObjectPropertyKey`). The decoder keeps such a key as JSON text, so reading a scheme is complete, but not every dashboard re-encodes to the same bytes. For a write, cut or replace the object's bytes, fix the length prefixes of the fields that enclose it, and check that every other object is byte-identical before sending.
  - **Scheme object layout:**
    - `BaseSchemeObjectModel` holds `PropertyDefinitions`. The include fields 101 Text, 102 Device and 103 DeviceValue carry `DeviceId`.
    - The property key types are 1 X, 2 Y, 3 Width, 4 Height, 5 TextValue, 6 ThemeLight, 7 BackgroundOpacity, 8 BackgroundRoundCorners, 9 Scale, 10 BoldText, 11 HorizontalAlign and 12 VerticalAlign.
    - Float values are stored as int32 bits in `SerializerValueBytes`.
  - **Device references after a delete:** deleting a device leaves its scheme objects with `DeviceId` 4294967295 (−1).
  - **Unselectable objects:** an object with width and height 0 can't be selected in the app's editor. Selection is by a click inside the object's bounds, and the editor has no select-all and no area selection.
  - **Undo:** send the saved original `Content` back.
  - **Rescaling a scheme to a larger background** (tested live: 1016×601 → 2032×1202, 197 objects). `X`/`Y` are in background pixels, and an object is drawn `Width × Scale × GlobalObjectsScale` wide (`SBaseSchemeObject.GetFinalScale`). So the user uploads the new background in the app and saves (that sets the scheme's `Width`/`Height` and `BackgroundMediaId` and leaves the objects where they were). Then multiply every object's `X` and `Y` by the factor and multiply `GlobalObjectsScale` (`SchemeModel` field 9, a fixed32 float) by it too, leaving `Width`/`Height`/`Scale` alone. Doubling a float changes only its exponent, so the `SerializerValueBytes` varints keep their length and the content stays the same size. The app's global-scale slider allows 10–500 %.

## Favourites and their order (dashboard sets)

Tested live on the default zone set with a TEST zone: added at the end, moved up by one, removed by sending the original list. Every change raised the set's `ChangesetId` by 1 and left the other entries alone. Changing a user's own set and `MessageUpdateDashboardContentsRequest` are from the source only.

Which zones, categories and dashboards are favourites, and in what order, is stored in **dashboard sets**, one per user and type. In the configuration they are `DashboardSets[] {UserId, DashboardIdsString (comma-separated guids), ChangesetId, TypeId}`.

- **Request:** `{"$type":"MessageUpdateDashboardSetRequest","UserId":"00000000-0000-0000-0000-000000000000","DashboardSet":["<guid>",…],"DashboardSetTypeId":1}`. Types: 0 dashboards, 1 zones, 2 categories.
- **The empty guid is the default set, which everybody shares.** The app's "add to favorites" and "remove from favorites" change that one. A real user's guid changes only that user's own set; an unknown one is refused (`ErrorCode` 6, tested). **Don't send a real user's guid:** if that user has no own set, this creates one, and it can't be removed again (see `MessageDeleteDashboardSetRequest` below).
- **The list replaces the whole set.** Read the current one first, change only the entry you mean to, and keep the old list for undo. A zone left out is not deleted, it only moves under "other". Deleting a zone takes it out of the default set by itself (tested).
- The Core broadcasts the new set, so open apps show it at once. Everybody sees a change of the default set, so ask first.
- `MessageDeleteDashboardSetRequest {UserId}` does nothing on a 2025.2 Core, although it answers Ok.
- **Several dashboard contents at once:** `MessageUpdateDashboardContentsRequest {DashboardContents: {"<guid>": <bytes>}}` (protocol 41). The rules for editing content (above) apply to each. An unknown guid is skipped without an error.

**Types in the content.** `DashboardTypeId`: 0 dashboard, 1 zone and 2 category with a stored device list, 3 and 4 their dynamic versions, 5 migrated from an old app. `SectionTypeId`: 2 large widgets, 3 small widgets, 4 medium chart, 5 list, 8 dashboard list, 9 dashboard widgets, 13 widgets, 16 smart rules, 17 small chart, 18 large chart, 19 scheme, 22 quick actions; the rest (`schema.enums.SectionType`) are the app's own pages.

## Date periods

- **Add:** `MessageAddDateRangeRequest {DateRange: {Name}}`; the reply holds the new `Id`.
- **Remove:** `MessageRemoveDateRangeRequest {DateRangeIds}`.
- **Rename:** `MessageUpdateDateRangeRequest {DateRange: {Id, Name}}`. Sent without `Intervals`, it keeps the intervals.
- **Add an interval:** `MessageAddDateRangeIntervalRequest {Intervals: [{DateRangeId, Name, FromTUtc, ToTUtc, Properties}]}`; the reply returns them with their `Id`. The times are .NET ticks of a date at 00:00 (the app sends `new DateTime(y, m, d)`, shows it with `ToDateString()`, and From = To means one day), so `BigInt(Date.parse('2026-12-24T00:00:00Z')) * 10000n + 621355968000000000n`. `Properties` bit 1 = repeat every year.
- **Change an interval:** `MessageUpdateDateRangeIntervalRequest {Interval: {Id, DateRangeId, Name, FromTUtc, ToTUtc, Properties}}` (send the whole interval).
- **Remove intervals:** `MessageRemoveDateRangeIntervalRequest {IntervalIds}`.
- All four tested live 2026-12-13 on a TEST period, checked with `MessageGetDateRangesRequest` after each step; the period was deleted at the end.

## Data exports

1. **Create:** `MessageCreateUpdateDataExportProfileRequest {DataExportProfile: {Id: <new guid, required>, Name, Version: 1, ProfileTypeId: 0, SerializedConfig: <base64>}, CreateMissingDeviceValueAggregations: false}`.
   - Without an `Id` the Core answers "Invalid id." (6).
   - Creating a profile registers a TapHome cloud download URL (`UrlChange`); it disappears with the delete.
2. **`SerializedConfig`:** encode `{"$type":"DeviceValueExportProfileConfig","PeriodId":30,"Columns":[{"ValueLogTypeId":5,"StatisticsFunctionId":3,"DeviceId":<sensor>}],"FileTypeId":2,"QueryPeriodSelectionId":1,"QueryPeriodId":45,"QueryTimeUnits":1,"AutoExecDay":1,"AutoExecMonth":1}` as `DataExportProfileConfigBase`. This one gives hourly temperature averages over the last day, as JSON. Without `AutoExecPeriodId` it never runs automatically.
3. **Run:** `MessageExecuteNowDataExportProfileRequest {Id}` → `{SessionId, FinalSize, Buffer}`. Larger results continue with `MessageGetDataExportProfileResultDataChunkRequest`. The result matched the app's download exactly.
4. **Delete:** `MessageDeleteDataExportProfileRequest {ProfileIds}`.

## Media library (`media.mjs`)

`put <file.png|webp> "TEST …" [purpose=2]` sends a metadata message (`Position` 0, no `Buffer`, MD5 of the whole file), then 80 000-byte chunks. `delete <id>` only deletes `TEST…` items. Purposes: 1 = dashboard background, 2 = scheme background. ErrorCode 27 means not enough space.

## Access-control week plans

Cards, readers, links and the rest of access control: `access-control.md`.

1. **Add:** `{"$type":"MessageAddWeekPlanRequest","WeekPlan":{"Name":"TEST …","ValidToTUtc":"3155378975999999999"}}` → the new `Id`.
2. **Add a slot:** `MessageUpdateWeekPlanRequest {WeekPlan:{…}, AddProperties:[{PlanId, WeekDay, StartTime, EndTime}]}`, with the times in seconds of the day. A slot has no id, so **`UpdateProperties` with other times adds a second slot** and the old one stays: change a slot with `RemoveProperties` (the slot as it was read) and `AddProperties`. The same request with a new `Name` renames the plan. Tested on 2025.2 and 2026.1.
3. **Delete:** `MessageDeleteWeekPlanRequest {WeekPlan:{…}}`.
4. **Date periods in a plan** (include or exclude a date period, `access-control.md`): `MessageUpdateWeekPlanDateRangeRequest {AddWeekPlanDateRanges: [{WeekPlanId, DateRangeId, Properties: 1 include | 2 exclude}]}`, `RemoveWeekPlanDateRanges` the same, read with `MessageGetWeekPlanDateRangeRequest {WeekPlanIds}`. Tested live 2026-12-13 on a TEST plan and TEST periods:
   - Add and remove each answered Ok and read back as sent.
   - **Change include ↔ exclude in two requests**, remove first, then add. In one request the Core inserts the additions before removing, fails with `UNIQUE constraint failed: WeekPlanDateRange.WeekPlanId, WeekPlanDateRange.DateRangeId` (`ErrorCode` 3) and changes nothing. Adding a pair that exists fails the same way.
   - Deleting the period removed its link to the plan; deleting the plan removed its links too, and the period stayed.

`WeekDay` bits follow .NET `DayOfWeek`: bit 0 = Sunday … bit 6 = Saturday (62 = Mon–Fri, 65 = weekend, 127 = all). **Never link plans to cards or readers** (`…WeekPlanAndCard…`); that changes who gets in.

## Scripts: what the Core's engine allows

The Core and the app use the same engine (`TapHome.Core.Lib.Formulas` in `TapHome.Core.Lib.Common`), each in its own version: the engine of a newer app also accepts what an older Core can't read. `script-check.mjs` follows the Core's protocol version. From the Core's source:
- **`SLEEP(ms)`** is allowed only in interface scripts: Modbus and Packet Parser read, write, listener, initialize and service scripts. In smart rule scripts and in Equation and Formula rules it is a parse error ("SLEEP function not allowed in this context"). A formula limiting condition doesn't refuse it, but a wait has no place there. Check rule scripts with `script-check.mjs --rule`. The wait must be 0–10000 ms, otherwise it is a runtime error.
- **A `WHILE` loop stops with an error after 1 000 000 iterations.** Reading a script has no such limit: `END;` inside a loop keeps the 2025.2 engine busy forever (2026.1 reports an error), see the pitfalls in reading.md.
- **Names in rule scripts:** a Script rule knows `TriggerVariable` (not on Core 2026.1) and the abbreviations in `ReadOnlyVariables` and `ReadWriteVariables`; Equation and Formula rules know their input variables and `LastState`; a condition's formula knows only its `InputVariables`. Any other name is a parse error.
- **The Core accepts a script it can't parse.** The error shows up only when the Core builds the script, as a device error: 600 `FormulaParseError`, 601 `FormulaLiteralWrongArgument` or 602 `FormulaRuntimeException` (see `device-errors.md`). A rule script's error is listed with `MessageGetTriggerErrorsRequest` instead.
- **`ADDERROR`, `ADDWARNING` and `ADDINFO`** (`ADDERROR(text)` or `ADDERROR(code, text)`) work only in interface scripts. A read script returns its value (`RETURN(25);` or the last expression); assigning the device's own variable (`Te := 25;`) is the runtime error 602 "Can not directly set value to device variable". `ADDERROR("…"); RETURN(25);` gave a value of 25 with a `Custom` (-1) error (tested 2026-12-21 on a TEST Packet Parser temperature sensor). They raise `Custom` (-1) device errors with the script's text, and the app shows `code` as the error's user error code. In rule scripts they are a parse error ("ADDERROR function not supported here"), which `--rule` catches too.

## Service actions of modules and devices

Modules and devices can carry service actions: the buttons in the app's service settings ("Clear all alarms", "Reboot", "Set Date", …). Packet Parser devices define them in `ServiceActionsScriptsPacketParser`, Modbus devices in `ServiceActionsScripts`: a JSON list `[{ActionDefinition: {Name, NumericParameters: [{FriendlyName, Abbreviation, IsFloat, MinValue, MaxValue}], BoolParameters, EnumParameters}, Script}]`, where each parameter's `Abbreviation` is a variable in the script and `RETURN(…)` is the result the app shows. Check the list with `script-check.mjs` before setting it.

1. **List:** `{"$type":"MessageGetAvailableServiceAttributesAndActionsRequest","ObjectIdTypeId":0,"ObjectId":<device>}` → `Actions [{Name, NumericParameters…}]` (read-only).
2. **Run:** `{"$type":"MessageDeviceExecuteServiceActionRequest","ObjectIdTypeId":0,"ObjectId":<device>,"ActionRequest":{"Action":{"Name":"<name>"},"Parameters":[{"Abbreviation":"n","Value":1}]}}` (`--write`). The app sends the whole definition it listed; the name alone is enough. The reply `MessageDeviceExecuteServiceActionResponse {ObjectId, ActionResult: {Action, Result}}` carries the script's return value.

Tested live 2026-12-14 on a TEST Packet Parser TCP module against `probe/packet-emu.mjs` (interface deleted afterwards): an action `SENDDATA("SW=" + n + "\n"); RETURN("n=" + n);` sent `SW=1\n` to the emulator at once and answered `Result "n=1"`. **The Core doesn't check the parameter range:** `n=5` with `MaxValue` 1 ran and sent `SW=5`; only the app's slider enforces it, so check `MinValue`/`MaxValue` yourself. An unknown action name answered without a `Result` and sent nothing. A real module's action acts on hardware (writes registers, reboots a device, updates its firmware), so each needs the user's explicit yes for that action; firmware-update actions fall under "never touch".

## Which changes the Core broadcasts to other clients

Checked with `listen.mjs` in a second session. Clients stay in sync only for the broadcast changes; tell the user when the open app needs a reload.

| Broadcast | Silent |
|---|---|
| device create/delete (`DeviceListUpdated`) | export profiles |
| device rename, manual override, zone change (`DeviceUpdated`, plus `DashboardContentUpdated` for a static zone) | week plans (delete included) |
| zone create (`DashboardUpdated`) and delete (`DashboardDeleted`) | media upload |
| media delete (`MediaDeleted`) | zone rename, and a move into a dynamic zone: nothing reached the writing session within 2 s |
| rule changes (300/302) | date periods and their intervals (add, rename, interval add/change/remove, delete: nothing within 15 s) |
| bus terminal config (`DeviceListUpdated`) | |


The app also doesn't redraw some lists by itself (the zone list, access control), so leaving and reopening the page is the reliable check.
