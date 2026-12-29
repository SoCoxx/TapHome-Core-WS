# Reading: history, logs, diagnostics, settings

Everything here is read-only and goes through `ask.mjs`, run from the clone root:

```
node probe/ask.mjs '<request json>' 2>&1 | grep -viE "token|password"
```

`ask.mjs` pretty-prints history points, device logs and script values; add `RAW=1` for the decoded JSON. A shell-safe way to build JSON with dates:

```bash
from=$(node -e 'console.log(new Date(Date.now()-6*3600e3).toISOString())'); now=$(node -e 'console.log(new Date().toISOString())')
node probe/ask.mjs "{\"\$type\":\"MessageDeviceValueHistoryDataRequest\",\"DeviceId\":$ID,\"ValueTypeId\":5,\"ValueAggregation\":{},\"DateTimeFromUtc\":\"$from\",\"DateTimeToUtc\":\"$now\"}"
```

## Value history

The request is `MessageDeviceValueHistoryDataRequest {DeviceId, ValueTypeId, ValueAggregation, DateTimeFromUtc, DateTimeToUtc}`. `ValueTypeId` is the ValueLogType as a number (`schema.enums.ValueLogType`: 3 Humidity, 5 RealTemperature, 48 SwitchState, 49 MultiValueSwitchState); before the 2026.1 schema the field was the enum `ValueLogType`. `history.mjs` does the mapping.

- **Only values with recording on have history.** Check `Devices[].EnabledValueAggregations` in `out/reconnect.json`. Without it the reply has no `Container`, and the last cloud flush shows `MinValue`.
- **`ValueAggregation`:**
  - `{}` means raw values.
  - Hourly averages are `{"StatisticsFunction":"Avg","PeriodType":"CurrentPeriod","Period":"Period1H"}`; use `Period1D` or `Period1M` for daily and monthly ones.
  - The functions are CurrentValue, Min, Max, Avg, Count, SumOrIntegral and Derivate.
- **Retention on the Core:** raw about 5 h, hourly about 8 days, daily and monthly 1 year. Daily buckets start at local midnight.
- **Older data is in the TapHome cloud.** `history.mjs --cloud` reads it the way the app does (cloud up to `LastHistoryCloudFlushOnTUtc`, the Core after it), with the TapHome account from `config.json`; the code is `probe/cloud-history.mjs` and the protocol is in the README. Raw values there reach back to when recording was turned on, so `--cloud --days 30 --csv` gives every state change of a month.
- **Values:** on/off values (SwitchState) come back as bits and temperatures as scaled ints; `ask.mjs` expands them all into `[utc, value]`. An int below -8000000 means NaN. The Core stores NaN as `int.MinValue`, and the differences (`RelativeInt…Values`) wrap around in 32 bits, so add them up in 32 bits too; otherwise every point after the first NaN of a session is lost.
- **Recording:** a new point is stored when the value changes. `LastHistoryCloudFlushOnTUtc` in the reply shows when the Core last pushed data to the cloud.

## Meters (the app's energy page)

Consumption per day, week, month or year is not computed from the meter reading. It comes from **`SumOrIntegral` statistics** of the meter's consumption value, the same ones the app's meter page uses (`CommonHelpers.Meter`, `MeterSectionViewModel`).

**Meter kinds** (`MeterKind`): the consumption and demand value of each.

| Kind | Device interfaces | Consumption | Demand |
|---|---|---|---|
| Electricity | `ElectricityMeter`, group `ElectricityMeterGroup` | `ElectricityConsumption` (kWh) | `ElectricityPower` |
| Water | `WaterMeter`, `WaterMeterGroup` | `WaterConsumption` | `WaterDemand` |
| Gas, energy | `GasMeter` | `GasConsumptionW` (kWh) | `GasDemandW` |
| Gas, volume | `GasMeter` | `GasConsumption` (m³) | `GasDemand` |

Only electricity has export: a negative value counts as export, not consumption.

**Which tabs the app shows.** Each tab needs `SumOrIntegral` / `CurrentPeriod` statistics in the device's `EnabledValueAggregations`: a total for the tab's period, and bars with history recording on.

| Tab | Total | Bars | Comparison with the same moment of the previous period |
|---|---|---|---|
| Day | `Period1D` | `Period1H` | `Period15Min`, else `Period1H` |
| Week | `Period1W` | `Period1D` | `Period1H`, else `Period1D` |
| Month | `Period1M` | `Period1D` | `Period1H`, else `Period1D` |
| Year | `Period1Y` | `Period1M` | `Period1D`, else `Period1M` |

A tab whose total is missing is left out. The Day tab is the exception: it is shown with bars only. A statistic below the value's `MinSupportedPeriod` doesn't count.

**Reading it:**
- **This period so far:** the reconnect's `AggregatedValues[<value>]` under the key `(5 << 16) | (2 << 8) | period` (SumOrIntegral, CurrentPeriod). So 328222 is the current hour, 328237 today, 328252 this week, 328257 this month, 328267 this year and 328447 all time (`PeriodAllTime` 255, since recording began; it differs from the meter's own reading).
- **Earlier periods:** `history.mjs <meter> ElectricityConsumption --days 7 --agg 1d --fn SumOrIntegral` gives one sum per day; `--agg 1h` per hour, `--agg 1m` per month. The Core keeps hours for about 8 days, days and months for a year; `--cloud` adds older ones.
- Tested live on 2026-12-15 on a Packet Parser electricity meter with 1-hour and 1-day sums recorded: three daily sums came back, and `AggregatedValues` held today's, this year's and the all-time sum.

**Groups and the rest.** A meter with child meters (`ChildDeviceIds`) shows each child's share. If the parent measures itself (any meter that is not a group), the app adds a rest: the parent's value minus the sum of the children (`MeterLevel.GetRest`), rounded to the precision of the inputs. It shows the rest only above 3 % of the absolute total, and hides it again below 2 %. A group (`…MeterGroup`) has no rest; its total is the sum of its children.

## Device log (the app's "show all logs")

The request is `{"$type":"MessageGetDeviceLogRequest","DeviceId":N}` and returns the device's recent changes. The log is a **ring buffer of 40 entries** per device (fixed in the Core), so only the last 40 changes exist — older ones are gone (history, not the log, is the long record). It is kept **only for devices with an actor value type** (`SwitchState`, `MultiValueSwitchState`, blinds, analog/dimmer output, Hue/colour, `TemperatureSetPoint`, `OperationMode`, `AlarmMode`, `VariableState`, `ButtonPressed`, `ManualTimeout`, …); a pure sensor (temperature, humidity) has **no device log**, only history. The buffer is written to the database every 30 minutes and on a clean Core shutdown, so it **survives a restart** (it is not RAM-only). Each line shows:
- the local time
- the values (`SwitchState=1`)
- the origin `[Manual|App|SmartRule|Startup|Time|…]`
- `rule <id>`: the last rule that handled the change (`-1` = the rule no longer exists)
- `from device <id>`: the device that started the chain
- `interface <id>`: the interface it came through, for changes from outside (protocol 90 and up)
- `user <id>`, for app commands

Examples:
- A button press: `[Manual] rule <r>, from device <button>`; on Core 2026.1 a light switched by a button shows `[ByDeviceOrDirectLink]` instead.
- A schedule: `[SmartRule] rule <r>, from device 1` (device 1 = the clock).
- A device set from outside through the exposed TapHome API (presence detection, other integrations): `[SlaveInterface] from device 1`. Repeated flapping there often explains rules switching back and forth. A device with no rules but such log lines is in use, so never treat it as unused.
- An app press of a physical button: `[App] rule <r>, from device <button>, user <id>`.
- A press that changed nothing leaves no line on the output. Compare the button's own log (`ButtonPressed=1` short, `2` long) with the output's log to spot presses that lost against a holding rule (see smart-rules.md).

**Two reply formats.** A protocol-89 Core (2025.2) fills `ValueChangedLogEntriesV1` (values as doubles); newer Cores add `ValueChangedLogEntries` (values as `DataType`). Read both with `logEntries()` from `lib.mjs`. Until 2026-12-13, `why.mjs`, `ask.mjs` and `modbus-watch.mjs` read only the second list, so they showed every log as empty, and modbus-watch missed failures that show up in the log.

**Live log:** `listen.mjs <s> --log <device> …` (or `--log all`) sends `MessageDeviceLogSubscribeBroadcastRequest {DeviceId}` per device, as the app does when a log page is open. That request gets no reply; each new entry then arrives as `MessageDeviceLogSubscribedBroadcast`, typically within a second. Variables computed from scripts log every change, so a power or voltage variable can log every few seconds. `--errors` subscribes the same way to device errors (`MessageDeviceErrorsSubscribeBroadcastRequest {DeviceId, OriginId: 0}`) of every Modbus device, and to the errors of every rule (`MessageTriggerErrorsSubscribeBroadcastRequest {TriggerId}`). Confirmed 2026-12-13 with a TEST equation rule whose formula fails: when the rule's error list changed, the subscription delivered the whole current list (`MessageTriggerErrorsSubscribedBroadcast`, printed as one line per error), and every client also got `MessageTriggerErrorStatusUpdatedBroadcast {TriggerId, TriggerErrorStatus}` (512 = 2 errors; same coding as `DeviceStatus`: errors in bits 8–15, warnings 16–23). The same error again sends nothing new. Device error subscriptions fire when a device's errors clear, not when they come back: on a TEST thermostat (2026-12-13, two runs) linking a temperature sensor cleared its `MissingTemperatureSensor` error and the subscription delivered the empty list at once ("no errors now"); unlinking it brought the error back (`DeviceStatus` 256) but no error broadcast came, only `MessageDeviceUpdatedBroadcast`. So watch `DeviceStatus` (or poll `MessageGetDeviceErrorsRequest`) to catch a new device error. `listen.mjs <s> --errors-of <device> …` subscribes to chosen devices (any interface). Subscriptions end with the session.

## Not available on protocol 89 (Core 2025.2)

The schema comes from a newer app, so it lists requests that a 2025.2 Core doesn't know. The Core doesn't answer them at all. Each message class declares the oldest protocol that knows it (`MinProtocolVersion`); `build-schema.mjs` keeps it as `minProtocol` in the schema's `tagMap`, and `ask.mjs` refuses such a request at once (`[unsupported] … needs Core protocol N`, exit code 4) instead of waiting 20 s. Newer than 89 in the 2026.1 model:
- **90:** the rule log (`MessageGetSmartRuleLogRequest`, live `MessageSmartRuleLogSubscribeBroadcastRequest {SmartRuleId, LogLevel}`), `MessageGetDevicePropertiesRequest` (use the reconnect's `DeviceProperties`), `MessageIsOperationBusyRequest`, `MessageGetClientDevicesRequest` (the registered phones and PCs with `ServerClientDeviceId`, platform and last access), `MessageExecuteActions {Actions: [ActionModel]}` (runs action models directly, as the app's notification buttons do), and the per-device rule list (`MessageGetAffectingObjectsInfoResponse`, `MessageEditDeviceAffectingObjects`; see "Rules affecting a device")
- **92:** the system log (`MessageGetSystemLogRequest`, `MessageGetSystemLogFilesRequest`, `MessageDownloadSystemLogFilesRequest` + chunks)
- **96:** firmware/update status (`MessageGetModulesFirmwareRequest`: ask each module with `MessageGetModuleInfoRequest` instead, as the app does on protocol 89; `MessageGetUpdateStatusRequest`, the push-update requests)
- **97:** `MessageStartMeterFromZeroRequest` (the service settings' "Zmazať históriu a reštartovať od nuly"; the app offers it only on meters with a `Calibration` property)
- **99–104** (added in app 2026.1.42766):
  - 99: the quick action model; there are no handlers yet
  - 100: KNX RGBW light (`KNXCcuConfig` device type `RgbwLight`)
  - 101: `PIDOutput.MediumTrigger` / `FixedMedium`, the hot or cold medium of a PID output
  - 102: one action for a blind, a slide and a slat together
  - 103: **quick actions**: `MessageCreateUpdateQuickActionRequest`, `…Delete…`, `…Run…`, `…Execute…`, `…GetQuickActionLog…`, `…SetQuickActionPinGrant…` and `…GetQuickActionClientKey…`, the `QuickActionsUpdated` and `QuickActionLogAdded` broadcasts, and `QuickActionsVersion` in the reconnect
  - 104: **cleaning mode** (`MessageSet/GetCleaningModeRequest`): the touches of bus panels are ignored for 1–30 min (default 5) so the panels can be wiped; it raises device error 382 `CleaningModeActive`

  A quick action is a named list of actions that the Core stores and runs as one manual control, from the app, a widget, a shortcut or the cloud. It can ask for a PIN, which the Core checks. A 2025.2 Core has none of this.

Requests that a protocol-89 Core knows but answers with nothing useful: the permission reads (`MessageGetUserPermissionsForDevicesRequest {DeviceIds}`, `…ForTriggersRequest {TriggerIds}`, `MessageGetGroupPermissionsForDeviceRequest {DeviceId}`, `MessageGetDefaultGroupPermissionsForDevicesRequest`, `MessageGetGroupPermissionsGeneralRequest`) all answered with empty lists on 2026-12-14 on a Core where nobody had per-user or per-group permissions set; they return only overrides, so empty means "defaults apply". What the numbers mean: "Permissions" below.

A request that is missing from a 2025.2 decompile (where it is: `site-notes.md`) won't work; check there first. `MessageGetUsedUdpPortsRequest` works (it lists e.g. a SIP door station's ports). `MessageGetUserPermissionsGeneralRequest` answers too, with an empty list.

## Permissions (who can see or change what)

Rights are bit masks, one number per user or group and object. From the source; the reads are tested, the numbers were not checked against a user with limited rights.

**Groups:** -1 users, -2 administrators, -3 service. A right set for the user decides alone. Without one, the rights of all groups the user belongs to are added together; for each group its own right on the object counts, or else that group's default (`DevicePermissionResolver`).

| | See / use | Edit | Other bits |
|---|---|---|---|
| **Device** | 0x2 value | 0x4 value (control it) | 0x8 / 0x10 rule priorities, 0x20 / 0x40 service settings, 0x80 / 0x100 manual override, 0x200 / 0x400 manual-override settings, 0x800 / 0x1000 name and look, 0x2000 / 0x4000 statistics, 0x8000 / 0x10000 charts, 0x20000 / 0x40000 permissions (each see / edit) |
| **Smart rule** | 0x2 user settings, 0x8 service settings | 0x4, 0x10 | 0x20 enable and disable, 0x40 delete, 0x80 create, 0x100 / 0x200 permissions |
| **Dashboard, zone** | 0x2 | 0x4 | 0x8 / 0x10 permissions |
| **General** | | 0x2 virtual devices | 0x4 / 0x8 interfaces, 0x10 / 0x20 Core settings, 0x40 / 0x80 permissions, 0x100 own dashboard set, 0x200 everybody's dashboard sets |

Bit 0x1 means "this is set"; the value 1 alone is **no access**. The app's levels as numbers:

| Level | Device | Smart rule | Dashboard | General |
|---|---|---|---|---|
| No access | 1 | 1 | 1 | 1 |
| View only | 0xA08B | – | – | – |
| View (devices: also control) | 0xA10D | 0x3 | 0x3 | 0x41 |
| Edit | 0x2D535 | 0x1ED | 0xD | 0x367 |
| Service | 0x4D555 | 0x2F5 | 0x15 | 0x3AB |

- **Device defaults:** users 0xA10D, administrators 0x2D535, service 0x4D555. System devices (modules, valves, pumps, heating and cooling demand) are hidden from users (1). A stored default per device type (`MessageGetDefaultGroupPermissionsForDevicesRequest`) goes before these.
- **"Somebody doesn't see a device in the app":** read the device's overrides (`MessageGetUserPermissionsForDevicesRequest {DeviceIds}` and `MessageGetGroupPermissionsForDeviceRequest {DeviceId}`), then the user's group in `MessageGetUsersListRequest`, then the default for its type.
- **Dashboards:** `MessageGetUserPermissionsForDashboardsRequest {DashboardIds}`, `MessageGetGroupPermissionsForDashboardRequest {DashboardId}`. **Rules:** `MessageGetUserPermissionsForTriggersRequest {TriggerIds}`, `MessageGetGroupPermissionsForTriggerRequest {TriggerId}`.
- **Changing permissions** (`MessageUpdatePermissions…`, `MessageDeletePermissions…`) is on the never-touch list in SKILL.md: one wrong number hides a device from everybody, or lets a guest control it. Tell the user where it is in the app instead.

## Rules affecting a device

The request is `{"$type":"MessageGetAffectingObjectsInfoRequest","DeviceId":N}`. A protocol-89 Core answers with `MessageGetAffectingTriggersInfoResponse`: `Actions {ruleId: {TriggerId, Status, ActionParameters, ChangeOrigin}}`, the same list as on the app's device page. `ActionParameters` is the request the rule makes on this device right now (e.g. `Toggle SwitchState`, `ForceOneTimeOnly`) and `ChangeOrigin` what caused it (`Manual` for a button press); rules that requested nothing carry only the status. From protocol 90 the reply becomes `MessageGetAffectingObjectsInfoResponse` with per device `Priority`, `DisabledOnThisDevice` and `IsLimited`, and the app can then pause one rule on one output only ("Zakázať na tomto zariadení") and reorder priorities on the device page with `MessageEditDeviceAffectingObjects {EditedBasicAffectingInfos: {deviceId: [{AffectingObjectTypeId: 1 (SmartRule), AffectingObjectId, Priority, DisabledOnDevice}]}}`; neither exists on protocol 89. Possible statuses:
- `NoInfo`
- `Disabled`
- `ShouldNotEvaluate`
- `LimitedByCondition`: its limiting condition blocks it right now (the app marks it as limited)
- `ReturnedNoAction`
- `ReturnedAction`
- `ReturnedActionAndActionAplied`

Rule errors: `MessageGetTriggerErrorsRequest {TriggerId}`. In the reconnect, `SmartRuleErrorStatuses {ruleId: status}` is 0 for every rule when they are healthy.

## Script debugger (last-run values)

The request is `{"$type":"MessageGetScriptLastRunValuesRequest","LastRunId":{"ObjectIdType":"Device","ObjectId":<deviceId>,"ScriptKey":"ReadTemperatureScriptPacketParser"}}`.

- **Keys:** `ScriptKey` is the device property that holds the script; see the device's `DeviceProperties` or `out/config/interfaces/…/*.txt`. For a smart rule use `{"ObjectIdType":"SmartRule","ObjectId":<ruleId>}` with no key (the enum is `ObjectIdType`: `Device`, `Ccu`, `SmartRule`, …; `Smartrule` is rejected by the encoder). The result shows each run, including the minute ticks of a rule with the clock as input, and `LastState` (the previous result) at step 0.
- **Output:** the run time, the duration, the result, and each variable at each capture step. Step 0 holds the values before the run (left over from the previous one); the last step holds the values after it.

- **Modbus module scripts** work the same (`"ScriptKey":"ReadScript"`). When a run throws, the last step holds `Exception` with `Line in script: N` and the exception type (e.g. `ModbusException` for a register the slave refuses).

## Checking a script offline (`script-check.mjs`)

The Core accepts any script and only finds out when it parses it, so check a script before sending it:

```
node probe/script-check.mjs new-script.txt --vars Sys.GetStatus,EM.GetStatus   # module variables it reads
node probe/script-check.mjs out/config                                          # every exported script, those of smart rules included
```

- **How:** `probe/script-parser.mjs` is this repository's own parser of the script language, so nothing but Node is needed. The functions, data types and enums come from `schema/script-language.json`, each with the protocol version that brought it: a function that the Core doesn't have yet is an error, for example `CRC16` (protocol 95) on a 2025.2 Core (protocol 89). It checks for the Core of the last configuration dump (`out/reconnect.json`), and without a dump for the newest tested one; `--protocol N` checks for another (89 for 2025.2, 104 for 2026.1).
- **How far to trust it:** compared on 2026-12-27 with the engine of a 2025.2 Core and with that of app 2026.1, on several hundred real scripts and 120 000 generated ones, most of them broken on purpose. It gave the same verdict everywhere except for some misspelled function names, which the engine lets through as a variable and only this parser reports. The line number can differ from the Core's by a few lines.
- **`--app`** also parses with `TapHome.Core.Lib.Common.dll` of the installed TapHome Windows app and prints `DIFF` where it disagrees; **`--eval`** runs the script there, without I/O (registers read 0, HTTP requests fail), which is enough to check date and string logic. Only these two need the app and the .NET SDK 10+; the program in `tools/script-check` is built once per app version into `out/script-check/`.
- **Variables:** a file inside an exported module folder gets the module's variables from `_module.json`. Other unknown names (device values like `Mu`, `Le`, `St`, module variables of a file outside the export) are assumed and listed after `assumed:`, so a typo in a variable name shows up there, not as a failure. List module variables with `--vars` when the script is not in the export: a module variable named like a function (`Power`) otherwise fails with "Expected '(' after the function name". A script exported next to its smart rule gets exactly that rule's variables, so there an unknown name is an error.
- **Output:** `OK` or `FAIL <file>: line N: <message>`, exit code 1 on a failure.
- **Checked:** on 2026-12-13 all exported scripts of a live Core (several hundred) parsed, and the one that had broken a module failed with the Core's message. Service attribute and service action scripts are checked too: each entry of an exported `*.ServiceAttributes…json` / `*.ServiceActions…json` list is one check, reported as `<file>#<name>`, with the action's parameter abbreviations (`off`) as variables. Such a property is a JSON list (`{AttributeDefinition: {Name}, ReadFormula}` or `{ActionDefinition: {Name, NumericParameters, BoolParameters, EnumParameters}, Script}`), and **when it isn't valid JSON the Core ignores the whole list**: checked live 2026-12-13, a device whose list had unescaped `"` inside a script showed only its built-in `d_ScriptStats` in `MessageGetServiceAttributeValuesRequest`, while a device with a valid list showed its four attributes. `script-check` reports such a file as `not valid JSON`.
- **Syntax pitfalls found with it:**
  - No `;` after `END` or `LOOP` inside another block, and no empty statement (`;;`) there. Inside `IF` it is a parse error; **inside `WHILE` or `DO` the engine of a 2025.2 Core never finishes reading the script** (proven on a separate empty 2025.2 Core: at the rule's first run all smart rules stop, the rule can't be edited or deleted, and after about 4 minutes the Core asks for a restart; **never try it on a real Core**), while a 2026.1 Core and app report an error (tested on an empty 2026.1 Core: rule error 201 "Unexpected character ';' in WHILE statement", the other rules go on, and the corrected rule runs again). After the outermost `END` or `LOOP` a `;` is fine.
  - No member access on a function result: `NOW().SECOND` fails with "Unexpected character '.'". Assign first: `VAR t := NOW();` then `t.SECOND`. DateTime members: `TICKS` (ms), `YEAR`, `MONTH`, `DAY`, `DAYOFWEEK`, `DAYOFYEAR`, `HOUR`, `MINUTE`, `SECOND`, `MILLISECOND`.
  - `#` starts a comment, also after code on a line.

## Script abbreviations of the value types

When a device value is added to a script or formula, the app names the variable by the abbreviation of its value type (`Te`; a second one gets a number, `Te1`). The name is only a default that the user can change, so which device a variable reads is in the script's device variables, not in the name. The abbreviations come from `ValueLogTypeAbbreviations`; the value types with their numbers are in `schema.enums.ValueLogType`:

| Group | Abbreviations |
|---|---|
| Switches, buttons | `St` switch, `Mu` multi-value state, `Md` its state when on, `Bp` button pressed, `Bh` button held, `Va` variable, `Rc` reed contact, `Iw` window open |
| Climate | `Te` temperature, `Se` set point, `Hu` humidity, `Ps` pressure, `Tm` thermostat control mode, `Cf` fan level, `Vs` valve |
| Light | `Le` dimmer level, `Ld` its level when on, `Hd` hue, `Hb` colour brightness, `Hv` its brightness when on, `Ct` colour temperature, `Sb` brightness sensor, `Li` light intensity |
| Blinds | `Bl` level, `Bs` slope, `Bm` moving, `Bc` command state |
| Electricity | `To` energy, `Ed` power, `Vv` voltage, `Am` current, `Sc` state of charge, `Sh` state of health, `Tc` impulses |
| Gas, water | `Gc` / `Gd` gas m³ and flow, `Gw` / `Gv` gas in kWh and kW, `Wc` / `Wd` water and flow, `Wp` water pressure, `Wl` water level |
| Weather | `Ri` rain, `Rr` rain rate, `Ws` wind, `Wg` gust, `Wi` direction, `Wr` direction range |
| Alarm, access | `As` alarm state, `Aa` active sensors, `Ar` access result, `Au` card authorised, `Ai` card identified, `Ae` card added |
| Other | `Ds` device status, `Ia` safety rule active, `Sr` rule update, `Pe` percent, `Af` air flow, `Re` revolutions, `Ph` pH, `Cx` CO, `Nx` NOx, `Ag` angle, `Mh` motor hours, `Sd` session duration, `Mv` money, `Ep` / `Gp` / `Wa` electricity, gas and water price |

Any other type uses the first two letters of its name (`Motion` → `Mo`, `Co2` → `Co`).

## Running timers (`Timers`)

A device that a timed action is driving right now (a PWM pulse, a hold with `DurationTimingParameters`, a fade) carries it in the reconnect's `Devices[].Timers`: `{DeviceTimerInformation: {<ValueTypeId>: {TimingParameters, Origin, SmartRuleId, UserId, ValueTypeId}}}`, and the Core broadcasts every start and end as `MessageDeviceTimersUpdatedBroadcast {DeviceId, DeviceTimerInformation}` (an empty list when it ends; `listen.mjs` prints both). Seen live 2026-12-14: a rule's "On, 60 s" showed `DurationMs` 60000, `Origin` App (pressed from the app), `SmartRuleId` of the rule; the end broadcast came 60 s after the start. The timer has no start time; the value's `ChangedOnTHUtc` is when it began. `find.mjs` and `why.mjs` print each timer as `timer SwitchState: PWM 20 s on / 1 s off ×1, rule …, started …, ends ~… (in N s)`, as of the tool's session start.

## Device status (`DeviceStatus`)

A device's `DeviceStatus` value packs counts, as the app's `DeviceExtensions.GetErrorCount` reads them: bits 8–15 errors, 16–23 warnings, 24–31 infos, and the low byte a status code (0 = OK). So 256 = one error and 512 = two. `find.mjs` and `why.mjs` print it decoded, e.g. `DeviceStatus=256 (1 error)`. Packet Parser modules answer `MessageGetDeviceErrorsRequest` with ErrorCode 6, like Modbus modules; their children's status then usually comes from the module.

## Module diagnostics

- **Service attributes** (the app's service settings): `{"$type":"MessageGetServiceAttributeValuesRequest","ObjectIdTypeId":0,"ObjectId":<module>}`. They include built-in counters (`d_ScriptStats`, `d_AdapterTaskSuccess`, received data) plus the results of the module's `ServiceAttributesScripts…`. `MessageGetAvailableServiceAttributesAndActionsRequest` lists the names.
- **Modbus:** `node probe/modbus-health.mjs [hours]` reports, for each module:
  - the register count and the last good read
  - the response times
  - registers overdue: no good read for 3× the `InternalPollInterval` of their devices
  - the last failure per register, with its cause: a communication error (`CRCError`, `ModbusTransportException`), the slave's exception answer (`IllegalDataAddress`), or no response

  The Core keeps only the **last** failure per register, so the report shows recency, not frequency. The raw request is `MessageModbusRegistersInfoRequest {DeviceId: <ModbusModule id>}`. With some modules (seen with a Systemair SAVE VTC 700) the Core now and then throws a NullReferenceException there (a Core bug); the tool asks up to three times.

  **Frequency over time:** `node probe/modbus-watch.mjs [csv]` (read-only, runs until stopped; start it with `run_in_background`). Every 30 s it reads the register record above, and every 5 min the NaN entries in the logs of all Modbus child devices (which also covers modules whose register record fails). It appends each new failure to `out/modbus-watch.csv`: `time,slave,module,source,what,error,devices`, where `source` is `reg-read` or `log-NaN`. After a restart it skips events already in the CSV. To count failures per hour, group the `reg-read` rows by hour and slave, and count one event per (minute, slave, error), because one failed transaction marks every register it covers. Leave out slaves that are known to be unplugged.
- **No device error log on Modbus:** `MessageGetDeviceErrorsRequest` on a Modbus module answers `ErrorCode 6` "Doesn't support new device errors". A Modbus child device answers the request with its list (tested 2026-12-14). The failure sources are the register record and the device logs above.
- **TapHome Bus:**
  - All module uptimes: `MessageGetAllModulesInfoRequest {CcuId: <bus CCU>}`. The answer arrives as `MessageGetAllModulesUptimeBroadcast`, in ms.
  - Board revisions: `MessageGetModulesBoardHwRevisionRequest {ModuleIds}`.
  - Firmware version, board revision and architecture: the reply to `MessageGetModuleInfoRequest {ModuleId}` itself (`BoardSwVersion`, `BoardHwRevision`, `ArchitectureTypeId`, plus `CommunicationPort` and the bus statistics as JSON). `firmware.mjs` uses it (see bus-modules.md).
  - Voltages and temperature: `MessageGetModuleInfoRequest {ModuleId}` (one per module) also makes the module report `MessageGetModuleVccAndTemperatureBroadcast {DeviceId, Vcc mV, Temperature °C×100, Vcc24 mV}`. Modules don't reliably send these by themselves, so request them, and catch the broadcasts with `WATCH=<s>` or `listen.mjs`.
  - The module's service attributes also show reset flags and communication counters (CRC errors, timeouts).
- **Device errors:** `MessageGetDeviceErrorsRequest {DeviceId}`. Codes, the app's texts and specifiers are in `device-errors.md`.
- **Other:** current connections (`MessageGetCurrentConnectionsRequest`) and ports (`MessageGetUsedTcpPortsRequest`, `MessageGetAvailableCcuPortsRequest`).

## IP scanner (the app's „IP skener“)

The Core can list the devices on its own LAN: IP address, DNS names and MAC address. It helps to find what IP a camera, a Modbus TCP slave or an HTTP device has. The app offers it in the settings and in its IP address picker, to a service user, on protocol 67 or newer. Compiled from the app and the Core's source (`IpScanner`); **not tried live**. It changes no configuration, but it sends a ping to every address of the subnet and mDNS queries, and `ask.mjs` treats the long-running task request as a write: agree on it with the user first.

**Request:** a long-running task, like the device scan in `interfaces.md`:

```
{"$type":"MessageLongRunningTaskRequest","TaskId":"<new guid>","Parameters":{"$type":"IpScanTaskRequestParameters"}}
```

**What the Core does:**
- It takes its own IP address and subnet mask and pings every host of that range, 2 at a time with a 500 ms timeout. A /24 network takes about a minute.
- In parallel it browses mDNS (all services, then their SRV and A/AAAA records). Each host that answers a ping gets a reverse DNS lookup (up to 10 s).
- At the end it takes the MAC addresses from its ARP table. The scan lasts at least 60 s. A second scan while one is running is refused with `ErrorCode` 14 ("Scan is already in progress").
- `MessageLongRunningTaskCancelRequest {TaskId}` stops it; the Core then still sends what it found.

**Replies:**
- Every second a `MessageLongRunningTaskProgress` arrives with `IpScanTaskResponseParameters {Results: [{IpAddress, DnsNames, MacAddress, Vendor, ClientName}]}`.
- **Each progress message carries only the hosts that are new or changed since the last one**, not the full list. The final `MessageLongRunningTaskResponse` holds only the last batch. Merge all of them by `IpAddress`: a host can come again later with a DNS name added.
- `MacAddress` is empty for hosts missing from the Core's ARP table (the Core's own address, for example). `Vendor` and `ClientName` stay empty from a 2025.2 Core. The app fills `Vendor` itself from the MAC address prefix, with a vendor table built into the app.

## Settings pages

| App page | Request (all read-only) |
|---|---|
| My profile | the reconnect's `UserInfo` |
| All users | `MessageGetUsersListRequest`; history: `MessageGetUserManagementLogRequest`. The list contains e-mail addresses: summarise it, don't dump it |
| My location (info, attributes, network, uptime, MAC, time) | `MessageGetBasicCorePropertiesRequest` (a name/value list) |
| Date periods | `MessageGetDateRangesRequest` |
| Media library | `media.mjs list` / `get <id>` (the Core sends ≤ 4096 B per chunk and no MD5) |
| Exposed devices (TapHome API) | `MessageGetSlaveInterfacesRequest`, `MessageGetSlaveInterfaceDevicesRequest` (read only; never change it). **The interface's `Parameter1` holds the API token in plain text**: filter it (`grep -viE "token\|password\|Parameter1"`). In `MessageGetSlaveInterfaceDevicesRequest {SlaveInterfaceId}`, field 1 of each device's base64 `SerializedParameters` is its API id, which differs from the Core id; `exposed.mjs` maps them (`exposed-devices.md`) |
| Access control | `MessageGetAccessCardsRequest`, `MessageGetAccessLogsRequest {FromUtc, ToUtc}`, `MessageGetWeekPlansRequest`, `MessageGetWeekPlanProperties {WeekPlanId:[ids]}` (no `Request` suffix), `MessageGetWeekPlanDateRangeRequest {WeekPlanIds}`; all of it at once: `access.mjs` (`access-control.md`) |
| Exports | `MessageGetDataExportProfilesRequest` (the `SerializedConfig` decodes as `DeviceValueExportProfileConfig`); `MessageGetStoredDataExportProfileResultRequest {Id, BufferSize}` returns the last automatic result, as JSON |

`ask.mjs` treats these as read-only:
- `…Get…Request`
- `…History…`
- `…Info…`
- `…Diagnostics…`
- `…Discovery`
- `…Download`
- `MessageGetWeekPlanProperties`

Anything else needs `--write`, which is a deliberate speed bump.
