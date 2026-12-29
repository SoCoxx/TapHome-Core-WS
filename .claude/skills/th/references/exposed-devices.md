# Exposed devices (Settings → Expose devices)

The Core can expose its devices to other systems through "slave interfaces". An existing TapHome API interface usually has other systems depending on it (`site-notes.md` says which). **Changing or deleting it or its real devices is on the never-touch list** (`SKILL.md`). Separate TEST interfaces of other types, and TEST devices on the API interface, were added, used and deleted without touching it (below). Reading is safe: `node probe/exposed.mjs [query]` lists every interface and its devices and never prints the token or the webhook URL. Sources: the app's `SlaveInterfaceCommunicationHelper`, `ExposeDevicesPage2` and its subclasses, and `TapHome.Core.Lib.Model.SlaveInterface*`.

**Core version:** the tests with a date of 2026-12-13 were on Core 2025.2. On Core 2026.1 the TapHome API has a V2, the Modbus slave has a new register mapping, and refreshing a token works; see "Core 2026.1" at the end.

## Model

`SlaveInterface {SlaveInterfaceId, SlaveInterfaceTypeId, Parameter1 … Parameter6}`. `SlaveInterfaceDevice {DeviceId, SlaveInterfaceId, Parameter1, Parameter2, SerializedParameters}`, where `DeviceId` is the device on the Core.

| `SlaveInterfaceTypeId` | Type | Interface parameters (`ExposeDevicesPage2` subclasses) | Per device |
|---|---|---|---|
| 1, 2 | `ModbusRS485RTU`, `ModbusRS485ASCII` | 1 port, 2 baud rate, 3 data bits, 4 parity (`None`/`Odd`/`Even`/`Mark`/`Space`), 5 stop bits, 6 slave id (default 1) | `Parameter2` start address (0–65514) |
| 3 | `ModbusTCP` | 1 TCP port, 6 slave id | `Parameter2` start address; on 2026.1 `SerializedParameters` instead (below) |
| 4 | `KNX` | 1 the KNX gateway device | KNX parameters with datapoint types (`KNXExposeDeviceSettingsPage`) |
| 5 | `TapHomeProtocolRS485` | 1 port, 2–5 line settings as Modbus, 6 interface id | |
| 6, 7 | `TapHomeProtocolTCP`, `TapHomeProtocolUDP` | 1 port, 2 auto send (push, `"true"`/`"false"`), 3 header, 6 interface id | |
| 8, 9 | `Alexa`, `Integromat` | old cloud integrations | |
| 10, 11 | `TapHomeApiV1`, `TapHomeApiV2` | **1 the API token in plain text**, 2 a JSON config (below) | `SerializedParameters` (below) |

TapHome Protocol interfaces speak the Integration protocol described in `interfaces.md` (TCP and UDP integration): the interface id is the `!<address>:` there, auto send is `PUSHALL ON`, and header is the header-on format.

### TapHome API

- **`Parameter2`** is JSON (`TapHomeApiSlaveConfigBase`): `Name`, `IsReadOnly`, `CloudAccessEnabled`, `LocalAccessEnabled`, `WebHookEnabled`, `WebHookUrl` and `WebHookHeaders` (a list of strings, which can hold credentials). V1 and V2 use the same fields.
- **`SerializedParameters`** of a device is protobuf `TapHomeApiSlaveDeviceParameters`: field 1 `ExternalId`, field 2 `Description` (the app fills it with "name (zone)").
- **`ExternalId` is the device's id in the REST TapHomeApi**: `getDevicesValues`, `setDeviceValue/<id>` and the webhook push all use it. It is **not** the Core's `DeviceId`. On the tested Core no API id was equal to its device's Core id. An API client's or webhook receiver's `deviceId` is an API id, so map it with `exposed.mjs` before looking the device up with `find.mjs`.

### The REST API as the Core serves it (from the Core's source)

`LocalTapHomeApiHttpController` in Core 2025.2.32396. The tested calls are below ("Tested: TEST devices on the TapHome API interface"). Not tested:
- **Paths.** Both `/api/TapHomeApi/v1/` and `/api/cloudapi/v1/` reach the same handlers locally. Routes are case-insensitive.
- **Token.** `?token=<guid>` or a header `Authorization: TapHome <guid>`. The header keeps the token out of URLs and logs.
- **Endpoints, GET and POST:**
  - `location`: shows whether the Core answers.
  - `discovery`
  - `getDeviceValue/<id>[?valueTypeId=]`; as POST `getDeviceValue` with `{deviceId, valueTypeId?}`
  - `getOneDeviceValue/<id>?valueTypeId=`: **plain text**, one value, for simple integrations
  - `getMultipleDevicesValues`: POST only, `{devices: [{deviceId, valueTypeId?}]}`
  - `getAllDevicesValues`
  - `setDeviceValue/<id>?valueTypeId=&value=`: up to four values in one call (`valueTypeId2`/`value2` … `valueTypeId4`/`value4`); as POST `setDeviceValue` with `{deviceId, values: [{valueTypeId, value}]}`

  JSON property names are case-insensitive.
- **Errors (HTTP):**
  - 403: the device is not exposed (`DeviceNotExposed`), or the interface's local or cloud access is off (`InterfaceForbidden`, "Interface disabled"; `LocalAccessEnabled` / `CloudAccessEnabled` in `Parameter2`)
  - 404: there is no API interface
  - 400: no known value type was given ("No values specified to set!"), or a processing error
  - 500: anything else
- **Writes.** A set arrives at the device with origin `SlaveInterface`, which the device log shows. It goes through the same range and read-only checks as `discovery` lists (`ExposedDeviceChecker`; a variable's own read-only flag counts).
- **Webhook timing.**
  - Changes are collected per API id. Only the newest value of each value type is kept, and value types hidden from the API are left out.
  - The batch is posted about 350 ms after the first change, then at most every 3 s while changes keep coming.
  - One POST times out after 10 s. **A failed POST is not retried**: those changes are lost for the receiver. Only the Core log records them ("TapHome API send webhook", "webhook data stuck" when data waits over 5 s).
- **Status pages.** `http://<core>/` (also `/index.html`) answers without a token with the location name, uptime and local time; tested 2026-12-14. The source also has `/localapilog`, a table of the last 30 API requests and webhook posts with their full URLs, but the tested Core answered 404 there.
- **`/debug/*` is loopback-only.** The Core registers a `DebugHttpController` with routes such as `device/{id}/command/{cmd}`, `ccu/{id}/command/{cmd}`, `dvh/*` (history save/replace/time-delete), `dvm/save`, `gc/*`, `threadpool/status` and `user/addsupport`. Every one of them calls `IsLocalRequest(uri)` = `uri.IsLoopback` first and returns **403 to anything not from the Core itself**. So none of it is reachable from the LAN or usable through these WS tools — don't try. (`user/addsupport` adds TapHome's support account with Admin+Service; it too is loopback-only.)

### Modbus slave register map (Core 2025.2)

Per device the app shows this map from the device's start address `n` (`ModbusExposeDeviceSettingsPage`). Every device has its status in input register `n`:

| Device | Registers |
|---|---|
| Switch, reed contact | coil / discrete input `n` |
| Push button | holding `n` (button pressed) |
| Thermostat | holding `n` set point, input `n+1` temperature, input `n+2` humidity |
| Dimmer, dimmer group | holding `n` level |
| Blinds | holding `n` level, `n+1` slope, `n+2` other, `n+3` adjust level, `n+4` adjust slope (a group skips `n+2`) |
| Slide, slat | holding `n` level or slope, `n+1` other, `n+2` adjust |
| Variable | holding `n` |
| Multi-value switch, multi-state sensor | holding / discrete `n` |

The page also shows the Core's IP address for the TCP variant.

## Requests

| Action | Request | Reply |
|---|---|---|
| List interfaces | `MessageGetSlaveInterfacesRequest` | `SlaveInterfaces[]` (filter `Parameter1`!) |
| One interface | `MessageGetSlaveInterfaceRequest {SlaveInterfaceId}` | `SlaveInterface` |
| Devices of one | `MessageGetSlaveInterfaceDevicesRequest {SlaveInterfaceId}` | `SlaveInterfaceDevices[]` |
| Add an interface | `MessageUpdateSlaveInterfaceRequest {SlaveInterface:{SlaveInterfaceId:0, SlaveInterfaceTypeId}}` | `MessageGenericResponse`, the new id in `ErrorMessage` (`AddSlaveInterface`) |
| Change its settings | `MessageUpdateSlaveInterfaceRequest {SlaveInterface:{…all six parameters…}}` | Ok, or the reason in `ErrorMessage` |
| Delete it | `MessageDeleteSlaveInterfaceRequest {SlaveInterfaceId}` | |
| Expose a device / change its parameters | `MessageUpdateSlaveInterfaceDeviceRequest {SlaveInterfaceDevice:{DeviceId, SlaveInterfaceId, Parameter1, Parameter2, SerializedParameters}}` | for the TapHome API, the assigned `ExternalId` as a `ProtoParameterInt` in `ProtoParameters`; ErrorCode 3 = the device type can't be exposed there |
| Stop exposing a device | `MessageDeleteSlaveInterfaceDeviceRequest {DeviceId, SlaveInterfaceId}` | |
| New API token | `MessageRefreshTapHomeApiTokenRequest {SlaveInterfaceId}` | `Token` (a GUID). **Never send it for an interface in use.** On Core 2025.2 never send it at all: it replaced the token of the existing API interface 1 even when sent for a new interface 2 (below). The old token stops working, and with it everything that uses it |

Changing an API interface's `Parameter2` (read-only mode, local access, webhook) was tested on Core 2026.1 only. Not tried: Modbus RTU/ASCII and KNX slaves.

## Tested: a TEST TapHome Protocol UDP interface (2026-12-13)

With the user's yes, on a new interface next to the API one; every request answered `ErrorCode` 1.

1. **Add:** `MessageUpdateSlaveInterfaceRequest {SlaveInterface: {SlaveInterfaceId: 0, SlaveInterfaceTypeId: 7}}` → `ErrorMessage` "2", the new id. The Core filled `Parameter1` "11100" (the default port) and `Parameter6` "1".
2. **Settings:** the same request with id 2 and `Parameter1` "47199", `Parameter2` "false", `Parameter3` "false", `Parameter6` "1" → read back exactly so. `MessageGetUsedUdpPortsRequest` then listed 47199 with `UsedBy` 2 (a slave interface) and `Id` 2. Pick a port the used-ports lists don't have, as the app does.
3. **Devices:** `MessageUpdateSlaveInterfaceDeviceRequest {SlaveInterfaceDevice: {DeviceId, SlaveInterfaceId: 2, Parameter1: "<id on the protocol>"}}` for a virtual switch (1), a variable (2) and a tunable white light (3). The app numbers them from 1 (`GetFreeSlaveId`).
4. **On the wire**, from a PC on the LAN to the Core's UDP port, one command per datagram; the answers go back to the sender:
   - `HELP` lists `HEADER`, `LIST`, `GET`, `SET`, `ACTION`, `PUSHALL`, each in its own datagram.
   - `LIST` → `1,Switch,TEST prepínač,OK`, `2,Variable,TEST premenná,OK`, `3,UnkownType,TEST CCT svetlo,OK` (the Core's spelling): a tunable white light isn't supported, and `GET 3` returns only `3,0`.
   - `GET 2` → `2,0,2.0000` (header off, as `Parameter3` "false"); after `HEADER ON` → `ID:2,DeviceStatus:0,VariableState:2.0000`. `HEADER ON|OFF` is echoed and holds for the whole interface.
   - `!1:GET 1` → `!1:1,0,0`: with the interface id prefix the answer carries it too. `!2:GET 1` (another id) got no answer.
   - `SET 1 0 1` switched the switch on and answered `1,0,1`; `SET 2 0 7.5` set the variable (`2,0,7.5`).
   - After `PUSHALL ON`, changes made from the app side arrived unasked: `2,0,3.0000` (twice: the variable had a value conversion, so two of its values changed) and `1,0,0`. `PUSHALL OFF` is echoed.
5. **Delete:** `MessageDeleteSlaveInterfaceDeviceRequest {DeviceId, SlaveInterfaceId: 2}` removed one device. `MessageDeleteSlaveInterfaceRequest {SlaveInterfaceId: 2}` then removed the interface **with its remaining devices**; the port was free again and `LIST` got no answer.

Interface 1 (the API) read byte for byte the same before and after (`exposed.mjs --json`), and the configuration diff was empty.

## Tested: a second TapHome API interface (2026-12-13) - the token is shared

With the user's yes. It went wrong and was put back:

1. **Add:** `MessageUpdateSlaveInterfaceRequest {SlaveInterface: {SlaveInterfaceId: 0, SlaveInterfaceTypeId: 10}}` -> `ErrorMessage` "2". The Core doesn't check it, but **the app allows only one TapHome API interface on protocol 89**. There the app uses `SlaveInterfacesPageV1`, whose `CanAddSlaveInterface` refuses a second `TapHomeApiV1` with the toast "Toto rozhranie je možné pridať iba raz" (`slaveInterface_canAddOnlyOnce`). The newer `SlaveInterfacesPage`, used from the device-value-type protocol on, limits only Alexa and Integromat, and API V2 needs protocol 90. The new one had no `Parameter1` (`exposed.mjs`: token "not set") and no `Parameter2`; the app flags such an interface with "no token" (`FindTapHomeApiInterfacesWithoutToken`).
2. **Token:** `MessageRefreshTapHomeApiTokenRequest {SlaveInterfaceId: 2}` answered `MessageRefreshTapHomeApiTokenResponse` with a new `Token`, but the Core **wrote it to interface 1**: interface 1's `Parameter1` became the new GUID, interface 2 stayed without a token, and the REST TapHomeApi answered the old token with HTTP 401 (local and cloud). The new token returned interface 1's 56 devices. Every API client that used the old token broke. The webhook kept working, as it carries no token.
3. **Restore:** `MessageUpdateSlaveInterfaceRequest` for interface 1 with all its fields as read live and `Parameter1` set back to the old token -> `ErrorMessage` "1", ErrorCode 1. The old token answered HTTP 200 again locally and in the cloud, the new one 401. So a token can be set through `Parameter1`; keep the old token's value before anything that could change it.
4. **Delete:** `MessageDeleteSlaveInterfaceRequest {SlaveInterfaceId: 2}` -> "Ok". The old token still answered 200, `exposed.mjs --json` read byte for byte as before the test, and the configuration diff was empty.

So Core 2025.2 keeps one API token and works on the first API interface, whatever id the request names. Rules from this, for 2025.2: never send `MessageRefreshTapHomeApiTokenRequest`, for any interface id, and never add a second API interface; the app doesn't allow it either.

## Tested: TEST devices on the TapHome API interface (2026-12-13)

With the user's yes, on the existing interface 1, touching only new TEST devices; nothing of the interface itself was changed. Eight TEST virtual devices (switch, variable, multi-value switch, dimmer, push button, thermostat, temperature sensor, tunable white light) were exposed and removed again.

1. **Expose:** `MessageUpdateSlaveInterfaceDeviceRequest {SlaveInterfaceDevice: {DeviceId, SlaveInterfaceId: 1, SerializedParameters}}` with `SerializedParameters` = protobuf `{1: ExternalId, 2: Description}` (base64 in `ask.mjs` JSON) -> "Ok". Every type could be exposed, the sensor and the tunable white light too.
   - **An explicit `ExternalId` is kept** (901-908 in the test), and the reply has no `ProtoParameters`.
   - **`ExternalId` 0 (what the app sends) or one already in use** -> the Core assigns the highest id in use + 1 (912 when 911 was the highest) and returns it as `ProtoParameterInt` in `ProtoParameters`. A free gap in the ids is not reused. So give a TEST device an explicit id that the installation's API clients and webhook receiver ignore (`site-notes.md`), rather than 0.
   - The same request on an exposed device changes its `ExternalId` or `Description`; the old API id then answers 403.
2. **REST API, local `http://<core>/api/TapHomeApi/v1/…?token=` and cloud `https://api.taphome.com/api/TapHomeApi/v1/…`** (both served the TEST devices):
   - `discovery` lists each device with `type` (the Core model), `name` (the device name, follows a rename), `description` (from the exposure) and `supportedValues` (`readOnly`, `minValue`/`maxValue`, `enumeratedValues`, `onValue`/`offValue`). `getAllDevicesValues` and `getDeviceValue/<id>` return `values` (NaN as the string "NaN"). The local `timestamp` is a tick count, the cloud one epoch ms.
   - `setDeviceValue/<id>?valueTypeId=&value=` answers 200 with `valuesChanged: [{typeId, result}]`. `result` was `changed`, `failed-outofrange` (multi-value 12, dimmer 1.5, set point 35 with range 10-30, button 7, CCT 9000), `failed-readonly` (`RealTemperature` of a thermostat or sensor) or `failed-invalid` (a value type the device doesn't have). **Unlike the Modbus slave, the API checks ranges**, and the value stays unchanged.
   - Push button: `ButtonPressed` (52) 1 = normal, 2 = long, 3 = double, 4 = triple press.
   - An id that isn't exposed (also a Core `DeviceId` used as API id) -> HTTP 403 `Core error: DeviceNotExposed`. A value that isn't a number -> HTTP 500 `Unable to parse parameter`.
3. **Webhook:** `POST /` to `WebHookUrl` with `Content-Type: application/json` and no other headers; the body is `{"devices": [{"deviceId": <API id>, "values": [{value, valueTypeId, valueTypeName}]}], "timestamp": 0}`, pretty-printed, only the changed values, several devices batched in one push. Changes made through the REST API and from the app both pushed. A rename pushed nothing.
4. **Remove:** `MessageDeleteSlaveInterfaceDeviceRequest {DeviceId, SlaveInterfaceId: 1}` -> "Ok", the API id answers 403. Deleting a device that is still exposed removes its exposure too.

Afterwards `exposed.mjs --json` read byte for byte as before, the configuration diff was empty, `getAllDevicesValues` returned the same devices as before, and the token still worked.

## Tested: a TEST Modbus TCP slave (2026-12-13)

1. **Add:** type 3 with id 0 → new id 2; the Core filled `Parameter1` "502". Set to `Parameter1` "5502" (a free TCP port), `Parameter6` "1".
2. **Devices:** on protocol 89 the app uses `ModbusExposeDevicesPageV1`: `Parameter1` = the slave id, `Parameter2` = the start address. Exposed a virtual switch at 0, a variable at 20, a dimmer at 40, a thermostat at 60 and a multi-value switch at 80.
3. **Read from a PC** (Modbus TCP, function codes 1–6):

   | Device | Register | Read |
   |---|---|---|
   | every device | input `n` | `DeviceStatus` (0; the thermostat without a sensor 256 = `MissingTemperatureSensor`) |
   | switch | coil `n` | the state (discrete input `n` read 0) |
   | variable | holding `n` | value × 100 as **signed** 16 bit: 12.34 → 1234, -5.5 → 0xFDDA (-550); 1000 overflowed to 34464; 0.005 → 0 |
   | dimmer | holding `n` | level in %: 0.5 → 50, 0.333 → 33 |
   | thermostat | holding `n` | set point × 10: 21.5 → 215; input `n+1` / `n+2` temperature and humidity (0 without a sensor) |
   | multi-value switch | holding `n` | the state value |

4. **Write:** `WC 0=0/1` switched the switch, `WH 40=25` set the dimmer to 0.25, `WH 60=230` the set point to 23, `WH 80=7` the multi-value switch to 7. **Writes are taken as unsigned and not range-checked:** `WH 20=-550` (0xFDDA) set the variable to 649.86, and `WH 40=150` set the dimmer to 1.5.
5. **Errors:** an address no device has (holding 0, holding 1, holding 61, coil 1, a read of two coils across 0–1) → exception 2 (illegal data address), after which the Core **closes the connection**: open a new one. The unit id is not checked: 0, 7 and 255 all got answers.
6. **Delete:** `MessageDeleteSlaveInterfaceRequest` removed the interface and its devices; the port refused connections afterwards. Interface 1 and the configuration diff were unchanged.

A real Modbus master pointed at this slave can therefore write any value into the exposed devices, unchecked; expose only what it should control.

## Core 2026.1

Tested on 2026-12-29 on an empty Core 2026.1.42819 on a PC, with TEST interfaces and virtual devices.

### TapHome API V1 and V2

- V1 (type 10) and V2 (type 11) can run side by side, and each has its own token. `MessageRefreshTapHomeApiTokenRequest {SlaveInterfaceId}` writes the token to the interface it names, and the reply carries the id. The old token of that interface still stops working.
- A new interface gets `Parameter2` with `CloudAccessEnabled` true, `LocalAccessEnabled` true, `WebHookEnabled` false, `IsReadOnly` false.
- **V2 paths**, under `http://<core>/api/TapHomeApi/v2/`:

  | V1 | V2 |
  |---|---|
  | `location` | `location` |
  | `discovery` | `devices/discovery` |
  | `getDeviceValue/<id>` | `devices/getValue/<id>` |
  | `getOneDeviceValue/<id>` | `devices/getOneValue/<id>` |
  | `getAllDevicesValues` | `devices/getAllValues` |
  | `getMultipleDevicesValues` | `devices/getMultipleValues` |
  | `setDeviceValue/<id>` | `devices/setValue/<id>` |

- `activityLog`, new in both versions, lists the last requests without the token.
- **Value types:** V1 keeps the old numbers, so an existing client goes on working. V2 uses the new ones, for example 12293 for a temperature set point and 8234 for a dimmer's on/off (`new-core.md`), and names such as `AnalogOutputValue|Derivate=SwitchState`. It has no `OperationMode`. Setting an old type (6) through V2 returns `failed-invalid`.
- **Token:** `?token=` or the header `Authorization: TapHome <token>`. A wrong token gets 401, the token of the other version 500 `ApiVersionMismatch`.
- **`Parameter2`:** with `IsReadOnly` a set gets 403 `ReadOnlyToken`; with `LocalAccessEnabled` false every local request gets 403 `InterfaceForbidden`. The webhook works in both versions and sends the headers from `WebHookHeaders`.

### Modbus TCP slave

The start address of a device is gone: `Parameter1` and `Parameter2` of a device are ignored, and its registers answer exception 2. Each device lists its registers itself in `SerializedParameters`, the protobuf message `ModbusSlaveDeviceParameters` (`enc.message(x, 'ModbusSlaveDeviceParameters')` in `probe/lib.mjs`, then base64):

```js
{Values: [{ValueTypeId: 62, DataType: 'BigEndianInt16', RegisterType: 'H', RegisterStart: 20, Factor: 100, HasValidityRegister: true, FallbackInt: -1}],
 Actions: [{ActionType: 'Toggle', TargetValueTypeId: 8234, FireBank: 'C', FireRegisterStart: 45, FireDataType: 'Bool'}]}
```

- **Values:** `RegisterType` is `C`, `D`, `H` or `A`, and `DataType` a `ModbusDataType` (`Bool`, `BigEndianUint16`, `BigEndianInt32`, `LittleEndianFloat`, …). 32 bits take two registers. `Factor` multiplies on reading and divides on writing: 12.34 with 100 reads 1234. `ByteSwap` swaps the bytes. Signed values are written correctly, unlike on 2025.2.
- **Status:** the device status has a register only when you map the value type 7, for example `{ValueTypeId: 7, DataType: 'BigEndianInt16', RegisterType: 'A', RegisterStart: 0, Factor: 1}`.
- **Validity register** (`HasValidityRegister`): the register right after the value. 0 Ok, 1 the value doesn't fit the data type, 2 the device is not available, 3 wrong configuration, 4 internal error, 5 no value yet. When it isn't 0, the value reads as `FallbackInt`, `FallbackFloat` or `FallbackBool`.
- **A device in an error reads the fallback (0 by default) in all its values.** A thermostat without a temperature reads its set point as 0 too. Without the validity register a master can't tell that from a real 0, so map it.
- **Actions:** writing 1 to the coil runs the action (`Toggle` switched the dimmer). It can't be read (exception 2).
- **Errors:** an unmapped register or a read across a gap gives exception 2, half of a 32-bit value exception 4, a write to a status or validity register is refused. The slave id (`Parameter6`) is checked now: another unit id gets exception 10.
- **Ranges are checked only in part:** 150 % on a dimmer was stored as 100 %, but the state 77 of a multi-value switch and a set point of 90 °C were accepted.
- **Upgrade:** the Core has a converter from the old start addresses to the new mapping (`ModbusV1Migrator`, from the source, not tested). After an upgrade compare what the master reads.

### TapHome Protocol UDP

The same as on 2025.2, except in `LIST`: the last field is the device status as a number (`1,Switch,TEST siren,0`) where 2025.2 says `OK`, and an unsupported device (a tunable white light) is left out. `GET` for such a device answers `E3`.
