# TapHome Bus modules

The TapHome Bus is one of the Core's interfaces (`Ccus[]`; often CCU 2). Its modules (CORE21, DO12, UI32, UI2, UI4DO2, W2DI2DO2, LEDOC12, …) are devices whose `Model` is `TapHomeBus…Module`.

## Which device sits on which terminal

The **serial number** encodes it: `<module serial>:<Type>-<terminal type>-<index>`. For example:
- `DO12-…:Switch-DO-3` is a switch on DO output 3 of a DO12.
- `UI2-…:Reed-UI-1` is a reed contact on UI1.

Port sensors end in `-EXT` (external connector) or `-INT` (built-in), e.g. `…:THSensor-EXT` or `…:Co2-EXT`.

`HardwareParentId` is **not** reliable (a port sensor may have 0), so group a module's devices by the serial prefix before the `:`.

External sensor connectors (TWI bus, `TapHomeBusTHTwiSensor` / `TapHomeBusCo2Sensor`):

| Module | EXT connectors |
|---|---|
| [2 UI](https://hardware.taphome.com/2-ui/) (UI2) | 2 |
| [6 UI](https://hardware.taphome.com/6-ui/), [6 UI / 6 UO](https://hardware.taphome.com/6-ui-6-uo/) | 2 |
| [4 UI / 2 DO](https://hardware.taphome.com/4ui-2do/) (UI4DO2) | 1 |
| [Wiegand Gateway](https://hardware.taphome.com/wiegand-gateway/) (W2DI2DO2) | 0 |

Module models, serial prefixes and product pages: README, "TapHome Bus modules: types".

A UI2 has these terminals: +24V/GND, bus A/B, UI1/GND and UI2/GND, plus the two EXT connectors.

## Terminal configuration: the dangerous part

The app configures a module with one request:

```json
{"$type":"MessageTapHomeBusConfigRequest","DeviceId":<module id>,"ConfigJson":"<TapHomeBusModuleConfig as a JSON string>"}
```

The `ConfigJson` lists the module's **complete** desired terminal configuration:

```json
{"Devices":[{"Index":1,"Type":"Reed","ExtraAttributes":{"DeviceName":"…","DeviceZoneId":"<guid>","DeviceCategoryId":"<guid>","TerminalType":"UI"}}]}
```

- **Types:** `Switch`, `SwitchOnUO`, `Blind`, `BlindOnUO`, `EncoderBlind`, `CurrentLimitedBlind`, `PushButton`, `Reed`, `ImpulseCounter`, `Thermometer`, `AnalogInput`, `AnalogOutput`, `AnalogOutputOnDO`, `AnalogOutputOnUO`, `Dimmer`, `LedDimmer`, `RGB`, `TunableWhite`, `Slide`, `WG`, ….
- **Terminal types:** `DO`, `DI`, `UI`, `UO`, `AO`, `NTC`.
- **Extra attributes:** blind terminals (`TerminalUp`/`TerminalDown`), RGB outputs, PWM groups, state names and icons, and `DeviceTypeProperties`. They are defined by the class `TapHomeBusModuleConfig` in `TapHome.Core.Lib.Common` and built by `TapHomeBusModuleConfigurationPage.ExportConfig` in the client.
- **Reply:** `MessageTapHomeBusConfigResponse {AddedDevices, RemovedDevices}` after about 1 s. The Core then writes the configuration to the module.

**The Core diffs the list against the module's terminal devices.** New entries become devices, and **terminal devices missing from the list are removed**, together with their history and their place in rules. A partial list therefore deletes real lights, buttons and blinds. EXT/INT port sensors are not part of the list and are never removed by it.

### How to change a terminal safely

1. **Rebuild the module's current list exactly.** Take every device whose serial starts with the module serial and doesn't end in `-EXT`/`-INT`. Turn each `…:<Type>-<terminal>-<index>` into `{Index, Type, ExtraAttributes: {DeviceName, DeviceZoneId, DeviceCategoryId, TerminalType}}`. Types with extra attributes (blinds, RGB, PWM) need them copied from the client's export logic, so study `ExportConfig` first.
2. **Change only the one entry you mean to.**
3. **Compute which existing devices would be removed** before sending. That list must be empty, or contain only `TEST…` devices. Show it in the plan.
4. **After sending, check** the reply's `AddedDevices` and `RemovedDevices` against the expectation. If anything unexpected was removed, stop and tell the user immediately.

**The safest first target** is a module with no terminal devices at all (only port sensors, or nothing). Check `site-notes.md` for a module the user has agreed to. The sequence tested on such a UI2:
1. `module-led-start`/`-stop`, so the user can identify the module.
2. `{"Devices":[{"Index":1,"Type":"Reed",…"TerminalType":"UI"}]}`: one `…:Reed-UI-1` device added, nothing removed.
3. `{"Devices":[]}`: only that reed contact removed.

The configuration was identical afterwards. Any module with devices in use needs a specific plan and the user's explicit approval for that module.

## Other module functions

| Function | How | Status |
|---|---|---|
| Identify (LED blinks) | `node probe/control.mjs <module> module-led-start` / `module-led-stop` | tested, harmless |
| Uptime, board revision, Vcc/temperature/24 V | see reading.md | read-only |
| Add a new module | `MessageTapHomeBusConfigRequest {CcuId: <bus CCU>, ConfigJson: {"AddModules":["<serial>"]}}` | not tried (needs new hardware) |
| Bus scan | `MessageScanForNewDevicesRequest {CcuId, Duration}` | not tried |
| Reset statistics | `MessageAllModulesResetStatisticsRequest {CcuId}` | not tried |
| Blind / presence calibration | `MessageTapHomeBusBlindStartSoftwareCalibrationRequest`; presence calibration runs as a long-running task | **don't**: physically moves blinds |
| Firmware version and available update | `node probe/firmware.mjs [module]` (below) | read-only, tested |
| Live measured data (presence, push-button, Dim4 and KNX modules) | `MessageGetModuleDiagnosticsDataRequest` (below) | read-only, not tried (from the sources) |
| Firmware update | `MessageUpdateModuleFirmwareRequest` (chunked) | **never** |
| Replace a module | serial numbers of its devices are rewritten to the new module (below) | not tried |

## Replacing a module (from the app's source, not tested)

A broken module is replaced by moving its devices to the new module's serial number. **The devices keep their ids**, so their rules, zones and history should stay with them (inferred, since all of these refer to the id). What the app does (`TapHomeBusModuleReplacePage`):

1. **Conditions.** The new module is already added, has no terminal devices of its own, and is the same type or one the app lists as compatible (`TapHomeBusModuleReplaceHelper`, e.g. DIM4 ↔ DIM8, UI2 → UI6; not every pair goes both ways). If it has devices, the app asks and deletes them.
2. **New serials.** In every device whose serial starts with `<old module serial>:`, the part before the `:` becomes the new module's serial. Port sensors (`-EXT`, `-INT`) move too.
3. **Losses, to show the user before sending:**
   - a terminal device whose index the new module doesn't have is **deleted**, with its history
   - when the new module already has a sensor on the same port, the **old** sensor is deleted
4. **Send** `MessageUpdateDeviceSerialNumbersRequest {SerialNumbers: {"<deviceId>": "<new serial>", …}, HardwareParentId: <new module id>}` (protocol 46; the single form is `MessageUpdateDeviceSerialNumberRequest {DeviceId, SerialNumber}`).
5. **Copy the old module's service settings** that both modules have, with `MessageUpdateDevicePropertiesRequest`.
6. **Delete the old module last,** then the devices from step 3.

On the Core, each moved device is stopped and started with the new serial, its errors are cleared, and properties of other devices that refer to the old serial (a thermostat's `TemperatureSensor`) are updated too.

**The order matters:** deleting a module deletes every device whose serial or `HardwareParentId` still points to it. If step 4 failed or was partial, step 6 destroys the real devices. Check with a fresh dump that nothing is left on the old module before deleting it. The physical swap, the wiring and the first start of each output are the user's; blinds may calibrate and lights may switch when the new module takes over. Never do it without a plan for that module; the app's own page is the safer way.

## Firmware versions and updates (`firmware.mjs`, read-only)

The app's "Aktualizácie softvéru" page lists every module that can be updated: `DeviceType` Module, not the clock, and not `HttpApiModule`, `ZigBeeModule`, `ModbusModule` or `PacketParserModule…` (`SoftwareUpdatesHelper.GetModuleCanBeUpdated`). In practice these are the TapHome Bus modules, the Core's own CORE21 module included. Each row first shows "Kontrolujú sa aktualizácie…", because the app asks every module separately:

1. `MessageGetModuleInfoRequest {ModuleId}` → `MessageGetModuleInfoResponse {BoardSwVersion, BoardHwRevision, ArchitectureTypeId, CommunicationPort, CommunicationStatistics}`. `BoardSwVersion` is the "Verzia" on the page. Architecture 0 counts as 1 (Xmega); 2 is STM, 3 is GD. Newer Cores (protocol 96) answer `MessageGetModulesFirmwareRequest` for all modules at once; protocol 89 doesn't.
2. The module type is the serial-number prefix (`DO12-…` → `DO12`). The app looks up type + architecture in the TapHome upgrade rules and picks a version with `UpgradeRuleEvaluation.GetFirmwareUpgradeRules`:
   - only the stable branch and public rules (or rules for a group the location's hashed id is in);
   - no rule newer than its release date, no file, a pre-commit, or a version on the module's toxic list;
   - the rule's min/max firmware, hardware and Core versions must fit;
   - only versions above the installed one. If one of them is marked `safeversion`, the oldest such one comes first (an upgrade in steps).

   No result means "Najnovšia verzia"; otherwise the button offers that version.

The rules come from the TapHome cloud; the installed app has none built in any more (older builds had a `rules.json` resource in `TapHome.Client.EmbededResources.dll`). The app caches the download as `sw-updates/rules.bin` in its data folder (`%LOCALAPPDATA%\TapHome`, and for the Store app also `%LOCALAPPDATA%\Packages\TapHome.TapHome_…\LocalCache\Local\TapHome`). The file is AES-128-ECB with PKCS7 padding. Its key is the bytes (`Guid.ToByteArray`) of the app's own `VirtualDeviceID` from `client.db` (SQLite, table `GenericKeyValueStorage`). The JSON uses short names (`firmware.modules[].module/arch/versions/toxic`; each version: `version`, `branch`, `hidden`, `safeversion`, `files`, `minversion`, `maxversion`, `minhwversion`, `mincoreversion`, …).

`node probe/firmware.mjs [module name words] [--rules <folder>] [--json]` reads that cache, never the cloud. It prints the Core version, the date of the rules, and per module: serial number, firmware version, board revision, architecture, and either "latest version" or "update to N". It flags a current version that the rules mark faulty (toxic). The rules are only as fresh as the app's last visit to its software updates page. The tool never prints the `VirtualDeviceID`.

Tested on 2026-12-13 against the app's page: the same 21 modules, versions and answer ("Najnovšia verzia" for all). An offline check with lower versions gave the step-by-step path the rules define: LEDOC12 GD 62 → 66 first, since 67 and later need at least 65, and version 64 is on the toxic list.

Installing firmware (`MessageUpdateModuleFirmwareRequest`, chunked, with `MessageUpdateProgressBroadcast`) stays **never**.

## Diagnostic data of a module (the app's "Spustiť diagnostiku")

Some modules record their raw measurements in a buffer: the radar and PIR channels of a presence module, the raw touch values of a push-button module, the mains measurements of a Dim4. The app's service page of such a module has a diagnostics button that shows them live in a chart window and saves them to a CSV file. Compiled from the app (`TapHomeBusModuleConfigurationPage`) and the Core's source; **not tried live**, because a DO12 answers only "Module does not support diagnostics data".

**Request:** `{"$type":"MessageGetModuleDiagnosticsDataRequest","ModuleId":<module>,"IncludeMetaData":true}` → `MessageGetModuleDiagnosticsDataResponse {MetaData: string, Data: {rowIndex: [int, …]}}`. Protocol 84 or newer.

**Which modules answer.** The Core answers only when the module reports the `ModuleDiagnostics` feature; otherwise the reply is `MessageGenericResponse` with "Module does not support diagnostics data" ("Module not found" for a non-bus device). The app offers the button only to a service user, and only for:
- the presence module (any firmware)
- touch push-button modules with firmware above 20, other push-button modules above 36
- `TapHomeBusDim4Module…` above 74
- the KNX module above 76. On a 2025.2 Core the KNX module has no data of its own (the reply is empty); its report needs a newer Core.

**Reading drains the buffer.** Each request reads the module over the bus and returns what has collected since the previous request, then clears it. A tool that polls a module while the app shows its diagnostics takes data away from the app, and the other way round. The app polls every 1.5 s, asks for `IncludeMetaData` only in the first request, and stops by itself after 5 minutes without data. Stopping sends nothing to the Core.

**`MetaData`** is a JSON header (`Version` 1, `Time`, plus module settings) and, after `\r\n`, the CSV column names. `Data` holds one row per sample; the first column is the module's time in ms (its tick × 5):

| Module | Header | Columns |
|---|---|---|
| Presence | `AlarmSettings`, `PresenceSettings`, `MotionSettings`, `MaxRadarChannel`, `RadarNoiseLevels` | `timestamp;r0…r15` (radar channels), `pir`, radar and PIR final state, `alarm;motion;presence` (0/1), the radar channel that triggered each of them, PIR triggered states, the triggering radar channel |
| Push-button (5 or 6 buttons, touch or not) | `ButtonTslDescription` per button: `DetectInTh`, `DetectOutTh`, `CalibTh` and the button's `SensitivityModification` | `timestamp;raw0…rawN;state0…stateN` (signed raw touch value, 4-bit state) |
| Dim4 | none besides `Version`, `Time` | `timestamp;length;period`, one row per 10 ms sample |

The app writes the rows `;`-separated under the header to `%LOCALAPPDATA%\TapHome\Diag\diag_<serial>_<time>`. For a KNX module it reads that file back as a report (`KnxDiagReport`): gaps longer than 2 s, restarts (at least 3 counters dropping at once), state changes and counter increments.
