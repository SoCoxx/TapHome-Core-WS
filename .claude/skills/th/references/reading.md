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
- **Values:** on/off values (SwitchState) come back as bits and temperatures as scaled ints; `ask.mjs` expands them all into `[utc, value]`. An int below -8000000 means NaN.
- **Recording:** a new point is stored when the value changes. `LastHistoryCloudFlushOnTUtc` in the reply shows when the Core last pushed data to the cloud.

## Device log (the app's "show all logs")

The request is `{"$type":"MessageGetDeviceLogRequest","DeviceId":N}` and returns the device's recent changes. The log is a **ring buffer of 40 entries** per device (fixed in the Core), so only the last 40 changes exist — older ones are gone (history, not the log, is the long record). It is kept **only for devices with an actor value type** (`SwitchState`, `MultiValueSwitchState`, blinds, analog/dimmer output, Hue/colour, `TemperatureSetPoint`, `OperationMode`, `AlarmMode`, `VariableState`, `ButtonPressed`, `ManualTimeout`, …); a pure sensor (temperature, humidity) has **no device log**, only history. The buffer is written to the database every 30 minutes and on a clean Core shutdown, so it **survives a restart** (it is not RAM-only). Each line shows:
- the local time
- the values (`SwitchState=1`)
- the origin `[Manual|App|SmartRule|Startup|Time|…]`
- `rule <id>`: the last rule that handled the change (`-1` = the rule no longer exists)
- `from device <id>`: the device that started the chain
- `user <id>`, for app commands

Examples:
- A button press: `[Manual] rule <r>, from device <button>`.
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

Requests that a protocol-89 Core knows but answers with nothing useful: the permission reads (`MessageGetUserPermissionsForDevicesRequest {DeviceIds}`, `…ForTriggersRequest {TriggerIds}`, `MessageGetGroupPermissionsForDeviceRequest {DeviceId}`, `MessageGetDefaultGroupPermissionsForDevicesRequest`, `MessageGetGroupPermissionsGeneralRequest`) all answered with empty lists on 2026-12-14 on a Core where nobody had per-user or per-group permissions set; they return only overrides, so empty means "defaults apply".

A request that is missing from a 2025.2 decompile (where it is: `site-notes.md`) won't work; check there first. `MessageGetUsedUdpPortsRequest` works (it lists e.g. a SIP door station's ports). `MessageGetUserPermissionsGeneralRequest` answers too, with an empty list.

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
node probe/script-check.mjs out/config/interfaces                               # every exported script
```

- **How:** `tools/script-check` is a small .NET program that hands the script to `Script` in `TapHome.Core.Lib.Common.dll` of the installed TapHome app, the same formula engine the Core runs, with stand-ins for the Core's services. It needs the .NET SDK 10+; the wrapper builds it once per app version into `out/script-check/`.
- **Variables:** a file inside an exported module folder gets the module's variables from `_module.json`. Other unknown names (device values like `Mu`, `Le`, `St`, module variables of a file outside the export) are assumed and listed after `assumed:`, so a typo in a variable name shows up there, not as a failure. List module variables with `--vars` when the script is not in the export: a module variable named like a function (`Power`) otherwise fails with "Expected '(' after function name".
- **Output:** `OK` or `FAIL <file>: line N: <message>`, exit code 1 on a failure. `--eval` also runs the script, without I/O (registers read 0, HTTP requests fail), which is enough to check date and string logic.
- **Checked:** on 2026-12-13 all exported scripts of a live Core (several hundred) parsed, and the one that had broken a module failed with the Core's message. Service attribute and service action scripts are checked too: each entry of an exported `*.ServiceAttributes…json` / `*.ServiceActions…json` list is one check, reported as `<file>#<name>`, with the action's parameter abbreviations (`off`) as variables. Such a property is a JSON list (`{AttributeDefinition: {Name}, ReadFormula}` or `{ActionDefinition: {Name, NumericParameters, BoolParameters, EnumParameters}, Script}`), and **when it isn't valid JSON the Core ignores the whole list**: checked live 2026-12-13, a device whose list had unescaped `"` inside a script showed only its built-in `d_ScriptStats` in `MessageGetServiceAttributeValuesRequest`, while a device with a valid list showed its four attributes. `script-check` reports such a file as `not valid JSON`.
- **Syntax pitfalls found with it:**
  - No member access on a function result: `NOW().SECOND` fails with "Unexpected character '.'". Assign first: `VAR t := NOW();` then `t.SECOND`. DateTime members: `TICKS` (ms), `YEAR`, `MONTH`, `DAY`, `DAYOFWEEK`, `DAYOFYEAR`, `HOUR`, `MINUTE`, `SECOND`, `MILLISECOND`.
  - `#` starts a comment, also after code on a line.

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

  The Core keeps only the **last** failure per register, so the report shows recency, not frequency. The raw request is `MessageModbusRegistersInfoRequest {DeviceId: <ModbusModule id>}`. A Systemair SAVE VTC 700 module makes the Core throw a NullReferenceException there (a Core bug).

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
