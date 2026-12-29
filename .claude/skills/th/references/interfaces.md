# Interfaces (CCUs): what each one is and how the app configures it

The app's "Add new interface" dialog (`AddCcuDialog`) offers the interfaces below. Each one is a CCU (`Ccus[]` in the reconnect, `out/config/interfaces.json`); its modules and devices are devices with that `CcuId`. This file lists, for each interface, the model name, what the add dialog sends, where its own settings live, how devices get onto it, and what has been tested live.

MQTT Broker and Packet Parser MQTT modules have their own file (`mqtt.md`), and so does the TapHome Bus (`bus-modules.md`). Modbus reading and health are in `reading.md`.

## Common to every interface

### Add, change, delete

| Step | Request | Status |
|---|---|---|
| Add | `MessageAddCcuRequest {Model, Properties}` | tested for `MqttCCU` and `TapHomeProtocolTcpCCU` |
| Change a setting | `MessageUpdateCcuPropertiesRequest {CcuId, Properties:{<only the changed keys>}}` | tested for `MqttCCU` only |
| Delete | `MessageDeleteCcuRequest {CcuId}` | tested for `MqttCCU` and `TapHomeProtocolTcpCCU` |

- **What `Properties` the add sends.** `AddCcuDialog.GetProperties` sends a fixed dictionary per model, plus `Name` (the translated interface name, renamed later). For most models the dictionary is empty, so only `Name` goes; the Core fills in its defaults. The per-model lists are in the sections below.
- **Minimum Core protocol** (`AddCcuDialog.MinProtocolVersions`): KNX 12, SIP 24, ZigBee 31, Packet Parser 66, MQTT 69. `HttpApiCCU` exists only up to protocol 66 (it was replaced by the Packet Parser), and `OwfsCCU`/`TPLinkCCU` show only in the app's debug mode.
- **The app's page per interface** is `TapHome.Commons.CommonPages.CcuPages/<Model without CCU>CcuPage.cs`. Its `CreatePropertiesSection` lists the editable settings with their exact keys, and `OnAddDevice`/`OnScan` show how devices are added. Read it before changing a setting the tables below don't list.
- **Devices on an interface.** Most interfaces add devices with their own `Message<Interface>ConfigRequest {CcuId, ConfigJson}`, where `ConfigJson` is a `<Interface>CcuConfig` class from `TapHome.Core.Lib.Common`, serialized with PascalCase names. The reply is `Message<Interface>ConfigResponse {CcuId, AddedDevices, RemovedDevices, AddedDeviceIds, RemovedDeviceIds}`; on a Core with protocol below the device-value-type version only `AddedDevices` is filled.
- **Deleting a device** on any interface is the ordinary `MessageDeleteDeviceRequest` (`writing.md`). Exception: a ZigBee node is removed with `MessageZigBeeLeaveDeviceRequest` (see ZigBee).
- **Interfaces the app never deletes** (`CanDeleteCcu => false`): Virtual devices, virtual groups and variables, the TapHome Bus, and the old Generic, Homegear and NetAtmo CCUs. Don't send `MessageDeleteCcuRequest` for them either.
- **Deleting an interface deletes its devices.** `BaseCcuPage.OnDeleteClicked` deletes an empty interface at once, but when it has devices it asks for a captcha ("Naozaj chcete zmazať …?"): `MessageDeleteCcuRequest` takes every module and device of that interface with it, with their history and their places in rules. Only ever delete an interface after checking it has no devices, or with the user's explicit yes for exactly that.
- **Rename** an interface: `MessageUpdateCcuPropertiesRequest {CcuId, Properties:{"Name":"…"}}` (`CcuCommunicationHelper.UpdateCcuName`).
- **What every interface page shows** (`BaseCcuPage`): the interface's device errors and an error overview; while it has errors, the add, scan and bus-analyzer buttons are disabled. Some interfaces add service runtime attributes (Jablotron on protocol 76+, ZigBee) and service actions; read them with the service-attribute requests in `reading.md`. The bus analyzer exists only for the TapHome Bus (`DeviceScannerPage`). The sheet menu adds the device monitor, rename and delete.

### Modules (`BaseModulePage`)

- **Rename:** `MessageUpdateDeviceNameRequest` on the module. **Delete:** `MessageDeleteDeviceRequest` on the module (ZigBee: leave instead).
- **Module variables** (Modbus and Packet Parser): a device property holding a JSON list of `FormulaVariable` `{Name, ValueTypeId, NumericValue, StringValue}`. The property is `ModuleVariables` on Modbus modules and `CustomVariables` on Packet Parser modules. Collection variables need Core protocol 93 (Modbus). A module script may assign them; child scripts read them, and may assign them too.
- **Device variables** (`CustomDeviceVariables`, Modbus devices): the same JSON list on a single device, `null` when unused. The device's read and write scripts share them, so a write script can leave a value for the next reads without any change to the module. Tested 2026-12-26 on a Modbus switch: added in one `MessageUpdateDevicePropertiesRequest` together with both scripts, the write script assigned them and the next read used the values. They start again from `NumericValue`/`StringValue` when the device restarts, which includes saving its scripts. `NOW()` `TICKS` (ms) fits into a numeric one. `script-check.mjs` needs their names in `--vars`.
- **"Save as template"** (Modbus and Packet Parser modules) builds an XML file in the app from the module and its devices; nothing is sent to the Core.

### A register that is a command on write and a state on read

On some devices (heat pumps, for example) a write to a register only starts something, and for the next 10-30 s a read still returns the old state. In the app the switch goes on, off and on again by itself.

- **How to recognise it:** in the device log (`why.mjs <device> --log 40`) every change from the app is followed within a few seconds by the opposite change from the device (`ByDeviceOrDirectLink`), and later by the requested value again.
- **The cure** is to ignore what the device reports for a while after a write. Choose a time longer than the longest delay in the log (60000 ms below). If the device refuses the command, the app shows the real state only after that time.
- **Core 2026.1 (protocol 90+), a switch:** one line at the end of the write script; the read script stays as it is.

  ```
  MODBUSW(H, 37, Bool, St);
  DEBOUNCE(St, 60000);
  ```

- **Core 2025.2, and thermostats on any version:** `DEBOUNCE` doesn't exist before protocol 90, and on a Modbus thermostat (`Se`) it ran without an error but held nothing. Use two numeric device variables instead (`CustomDeviceVariables`, above), here `requested` and `holdUntil`, both starting at 0.

  Write script:

  ```
  VAR now := NOW();
  MODBUSW(H, 37, Bool, St);
  requested := St;
  holdUntil := now.TICKS + 60000;
  ```

  Read script:

  ```
  VAR state := MODBUSR(H, 37, Bool);
  VAR now := NOW();
  IF now.TICKS < holdUntil
     RETURN(requested);
  ELSE
     RETURN(state);
  END
  ```

- **Set `StartupValueSource` to `ReadFromDevice`** on such a device. Otherwise saving the scripts can send the command again (see "Saving a script can write to the hardware" in `writing.md`).
- **Tested** on a Modbus switch by real use from the app: both forms removed the flicker, the variables on 2025.2 and `DEBOUNCE` on 2026.1. The variables on a thermostat were stored and read correctly, but the hold itself hasn't been seen there yet.

### Scanning for new devices (long-running task)

The TCP/UDP/serial integration, Daikin, ZigBee and OneWire pages find devices with the app's `FindNewDevicesPage`:

```json
{"$type":"MessageLongRunningTaskRequest","TaskId":"<new guid>","Parameters":{"$type":"ScanForNewDevicesTaskRequestParameters","CcuId":<ccu>,"ScanDuration":"30s"}}
```

- `ScanDuration` is a TimeSpan, written `"30s"` for the repo's encoder. The app uses 30 s, and 60 s for ZigBee pairing.
- While it runs, the Core sends `MessageLongRunningTaskProgress` messages whose `Parameters` is a `ScanForNewDevicesTaskResponseParameters {CcuId, NewDevices, NewDeviceIds}`: the devices found so far. **Devices the scan finds are added to the Core at once**; the page only lists them.
- It ends with `MessageLongRunningTaskResponse`, or `MessageGenericResponse` with an error. `ErrorCode` 25 is accepted as normal by the app; any other code is shown as an error, and "scan already in progress" has its own message.
- `MessageLongRunningTaskCancelRequest {TaskId}` stops it (the app's Cancel button; no reply).
- The request encodes correctly (checked with `DRY=1`). `ask.mjs` with `WATCH=<seconds>` prints the progress messages and the final reply. Tested on a TCP/UDP integration against `probe/integration-emu.mjs`, on a TEST Daikin interface and, as the Modbus bus scanner, on a TEST Modbus TCP interface (below); never on a real interface.

### Serial ports and TCP ports

Interfaces on a serial line (Modbus RTU, Jablotron, LGAC, serial integration, a ZigBee dongle) take a `Port` from the Core's terminals:

```json
{"$type":"MessageGetAvailableCcuPortsRequest"}
```

The reply lists each port with `SystemName` (`/dev/ttyBUS0`), `DisplayName` (`BUS1`) and the `CcuId` that holds it. A port held by another CCU is taken. **Never move a port away from a running interface**: the TapHome Bus or Modbus RTU on it goes silent at once. Check `site-notes.md` for which ports the installation has free.

`MessageGetUsedTcpPortsRequest` lists the TCP ports already in use (the app greys them out when you pick a `TcpPort` for MQTT, Modbus TCP slave, and so on).

## Interface list

| App name (sk) | Model | Needs | Adds devices with |
|---|---|---|---|
| Jablotron | `JablotronCCU` | Jablotron alarm on a serial terminal | `MessageJablotronConfigRequest` (from the configuration page) |
| Modbus RTU | `ModbusRtuCCU` | RS-485 line on a serial terminal | `MessageModbusConfigRequest` (templates) |
| Modbus TCP | `ModbusTcpCCU` | Modbus TCP devices on the LAN | `MessageModbusConfigRequest` (templates) |
| KNX | `KNXCCU` | a TapHome Bus KNX module (`TapHomeBusKnxModule`) | `MessageKNXConfigRequest` |
| LGAC | `LGACCCU` | LG air conditioners on a serial terminal | `MessageLGACConfigRequest` |
| Daikin AC | `DaikinACCCU` | Daikin units with Wi-Fi/LAN adapter | `MessageDaikinACConfigRequest` |
| Sériová integrácia | `TapHomeProtocolSerialCCU` | a device speaking the TapHome Protocol on RS-485 | scan (`FindNewDevicesPage`) |
| TCP integrácia | `TapHomeProtocolTcpCCU` | the same over TCP | scan |
| UDP integrácia | `TapHomeProtocolUdpCCU` | the same over UDP | scan |
| IP kamera a domový zvonček (SIP) | `SIPDoorbellUdpCCU` | IP camera or SIP door station | `MessageSIPDoorbellConfigRequest` |
| Packet parser | `PacketParserCCU` | nothing (modules are HTTP/TCP/UDP/FTP/MQTT clients) | `MessageHttpApiConfigRequest` (templates) |
| ZigBee | `ZigBeeCCU` | a TapHome ZigBee gateway module or a dongle | scan (pairing) |
| MQTT Broker | `MqttCCU` | nothing | see `mqtt.md` |

## IP camera and SIP door station (`SIPDoorbellUdpCCU`)

**Add properties:** `{Model, SerialNumber:"", PollInterval:"60", IP:"invalid", LogValues:"false", IsIgnored:"false", Port:"", UdpPort:"", SIPUsers:""}` plus `Name`.

**Add a door station:** the app first asks for the make (`AddSIPDoorbellDeviceDialog`): Akuvox (7), Grandstream (3), 2N (2), DoorBird (1), "custom…" (255 `Unknown`, a generic SIP door station), or in its own section "ONVIF IP camera" (4). Then it runs the ONVIF scan for that model and offers what it found, or an IP address entered by hand.

**Interface settings** (`SIPDoorbellCcuPage`):
- `UdpPort`: the Core's SIP server port, normally `5060`.
- `SipUserMappings`: a JSON string, `{"Mappings":{"<SIP user>":{"TapHomeUserIds":[<user guid>…],"TapHomeUserGroupIds":[<group id>…]}}}`. It says which TapHome users' apps ring when that SIP user calls. `"<All>"` (serialized as `\u003CAll\u003E`, i.e. the escaped `<` and `>`) catches every caller; the app creates it with groups `[-1,-2]`. Group ids: `-1` users, `-2` administrators, `-3` service (`Storage.GetDefaultGroupPermissionsGeneral`). The app edits it in `AllSIPDoorbellUsersPage` / `SIPDoorbellUserProfilePage` (per SIP user: TapHome users and groups) and saves the whole JSON at once. Changing it changes who gets the doorbell calls, so it needs the user's explicit yes.

There are no modules: each camera is a device directly on the interface, and its child switches point to it with `HardwareParentId`.

### Device models (`SIPDoorbellCcuConfig.DeviceModel`)

| Value | Name | What it adds |
|---|---|---|
| 1 | DoorBird | door station (camera device, Interface `IPCamera`) |
| 2 | `_2N` | door station |
| 3 | GrandStream | door station |
| 4 | IPCamera | plain IP camera, no SIP |
| 5 | HttpSwitch | child switch that calls an HTTP URL on the camera (e.g. door opener relay) |
| 6 | OnvifSwitch | child switch on an ONVIF relay output |
| 7 | Akuvox | door station |

A door station is a device of model `SIPDoorbellIPCamera`, `DeviceType` `SIPDoorbell`, with the values `DoorbellState` and `DeviceStatus`.

### Read-only requests (tested live)

All three are what the app's camera service settings send. They touch nothing.

```json
{"$type":"MessageSIPDoorbellDeviceInfoRequest","CcuId":<ccu>,"DeviceId":<camera>}
```

The app's "Check connection". The Core asks the camera over ONVIF; `ConfigJson` holds `{Manufacturer, Model, FirmwareVersion, SerialNumber, HardwareId}`. An empty `Model` means the ONVIF connection failed (wrong IP, port or login). About 130 ms.

```json
{"$type":"MessageSIPDoorbellStreamsRequest","CcuId":<ccu>,"DeviceId":<camera>,"Protocol":"rtsp"}
```

The stream list the app offers when you edit a stream path. `Protocol` is the camera's `VideoStreamType` property (`rtsp` or `http`). `ConfigJson` holds `{Streams:[{StreamPath, StreamPort, Width, Height, Fps, Encoder, SnapShotPath, SnapShotPort}]}`. An empty list is possible even when the camera works: the Akuvox E12W returned `[]`, and its paths are entered by hand (`VideoStreamLowResPath`, `VideoStreamHighResPath`, `SnapShotHttpPath`).

```json
{"$type":"MessageSIPDoorbellScanRequest","CcuId":<ccu>,"Model":<DeviceModel number>}
```

ONVIF discovery, the first step of "add door station". It takes about 6.5 s. `ConfigJson` holds `{Devices:[{IpAddress, OnvifPort, Description}]}`. It finds only cameras that answer WS-Discovery multicast and aren't added yet, so an empty list is normal; the app then offers "enter IP address".

`ask.mjs` accepts all three as read-only.

`MessageGetImageDataRequest` (a snapshot through the Core) answered "No image data available" for a door station (`reading.md`).

### Camera device properties

Edited with the ordinary `MessageUpdateDevicePropertiesRequest` (`writing.md`). The keys, grouped as the app's service settings show them (`ServiceSettingsHelper`):

| Group | Keys |
|---|---|
| Authentication | `User`, `Password`, `AuthentificationId`, `HttpAuthentification` (`None`, `Basic`, `Digest`) |
| Local | `IpAddress`, `LocalHTTPPort`, `LocalRTSPPort`, `LocalONVIFPort` |
| Remote (outside the LAN) | `GlobalIpAddress`, `GlobalHTTPPort`, `GlobalRTSPPort` |
| Video | `VideoStreamType` (`http`/`rtsp`), `VideoStreamLowResPath`, `VideoStreamHighResPath` |
| Snapshot | `SnapShotHttpPath`, `LocalSnapshotHTTPPort` |
| Other | `EnableSIP`, `PTZEnabled`, `ControlButtonIdsString` (comma-separated device ids shown as buttons under the video, e.g. the gate lock) |

`ControlButtonIdsString` is what puts "open the gate" under the doorbell video in the app. The password is readable by everyone with configuration access, so never print it.

### Adding a door station or camera (tested)

```json
{"$type":"MessageSIPDoorbellConfigRequest","CcuId":<ccu>,"ConfigJson":"{\"Devices\":[{\"DeviceModel\":7,\"IpAddress\":\"<ip>\",\"ExtraAttributes\":{\"DeviceName\":\"<name>\"}}]}"}
```

`SIPDoorbellCommunicationHelper.AddDevice`. The app then opens the new camera's service settings, where the login and paths are filled in.

Tested live 2026-12-13 on the existing SIP interface (a second `SIPDoorbellUdpCCU` would want the same SIP `UdpPort`, so the test didn't add one), with an address no device has (`192.0.2.x`):
- `DeviceModel` 4 (ONVIF IP camera) and 255 (custom SIP door station) each answered `MessageSIPDoorbellConfigResponse` after about 2 s with one new device: model `SIPDoorbellIPCamera`, `DeviceType` `SIPDoorbell`, Interface `IPCamera`, serial `DoorBell-<guid part>`, values `DoorbellState` (NaN) and `DeviceStatus`. The two differ only in `EnableSIP`: `False` for the camera, `True` for the door station.
- Defaults: `User` `admin`, a default password (never print it), `AuthentificationId` 2, ports 80/554 local and global, `VideoStreamType` `rtsp`, paths `/videostream_lowres`, `/videostream_highres`, `/snapshotpath`, `PTZEnabled` False, `ControlButtonIdsString` null.
- The interface's `UdpPort` and `SipUserMappings` stayed byte for byte the same, and so did the existing door station. "Check connection" (`MessageSIPDoorbellDeviceInfoRequest`) on the unreachable address answered `ConfigJson` `{}` after about 12 s.
- `MessageDeleteDevicesRequest {DeviceIds, ForceDelete: true}` removed both; the diff against the snapshot was empty.

### Adding a child switch to a camera (tested)

```json
{"$type":"MessageSIPDoorbellConfigRequest","CcuId":<ccu>,"ConfigJson":"{\"Devices\":[{\"DeviceModel\":5,\"ExtraAttributes\":{\"HardwareParentId\":\"<camera id>\"}}]}"}
```

`DeviceModel` 5 adds an HTTP switch, 6 ONVIF switches. The request has no `IpAddress`; the switches belong to their camera. This is what the app's "add HTTP switch" / "add ONVIF switch" buttons in the camera's service settings send (`ServiceSettingsManager.AddDoorbellHttpSwitch`/`…OnvifSwitch`).

What the test on an Akuvox E12W showed (reply after about 2 s, Ok):
- **HTTP switch:** one device, model `SIPDoorbellHttpSwitch`, named `<camera> Door Switch`, serial `<camera serial>:SIPHttpSwitch:<4 hex>`, Interface `Switch`. Properties `OnHttpPath` and `OffHttpPath` are empty (the request paths on the camera, filled in afterwards), `SwitchOffTime` `5000` (ms, it switches itself off), state names `Unlock`/`Lock`. With empty paths, switching it sends nothing.
- **ONVIF switch: one device per relay output the camera reports.** The Core asks the camera over ONVIF and adds them all at once: the E12W got three, `<camera>RelayA`, `RelayB`, `RelayC` (model `SIPDoorbellONVIFSwitch`, property `OnvifToken` `RelayA`/…, `SwitchOffTime` `0`). The reply lists them all; don't cut the output, and expect more than one device. Each is a real relay on the door station, which may drive a lock, so never switch one as a test.
- Deleting them (`MessageDeleteDevicesRequest`) left the camera and the rest of the configuration unchanged; the diff against the snapshot was empty.

Rename a new switch with `MessageUpdateDeviceNameRequest` (`writing.md`).

### PTZ (not tested; only cameras with `PTZEnabled`)

`MessageSIPDoorbellPTZStartRequest`, `…PTZRelativeMoveRequest {CcuId, DeviceId, ProfileToken, X, Y, Zoom}`, `…PTZPresetsRequest` and `…PTZGotoPresetRequest`. They move the camera.

### Calls: the Core's built-in SIP server (from the Core source, not tested live)

The SIP interface makes the Core a small SIP endpoint, a gateway between SIP door stations and the TapHome apps (`SIPDoorbellApi`, `SIPDoorbellUdpApi`). It works over UDP only and listens on `UdpPort` (default 5060) on all addresses. It carries only audio. The video goes from the camera to the app directly (RTSP/HTTP, the paths above).

**It is not a general SIP gateway.** It doesn't pass calls on to SIP phones, a PBX or a trunk, and it doesn't register with any other SIP server. A call ends in the TapHome apps, and the only device it calls out to is a door station.

**What it answers:**

| SIP request | Answer |
|---|---|
| `REGISTER` | always `200 OK`, without any authentication. It only logs the user and the address and stores nothing (it isn't a registrar). |
| `INVITE` | `200 OK` with its own SDP: audio `RTP/AVP`, PCMU/8000 (payload 0) and telephone-event 101, ptime 20. With 4 calls already running it answers `486 Busy Here`. A second INVITE from an address that already has a call gets no answer. |
| `BYE`, `CANCEL` | `200 OK`, or `481 Transaction Does Not Exist` when there is no call from that address. |

It answers no other method (`OPTIONS`, for example). Its RTP ports start at 16384 and go up in steps of 2. `ReservedUdpPorts` reserves 16384–16389, so the used-ports lists show them.

**Setting up the door station:** its SIP server or proxy is the Core's address and `UdpPort`, with any account and password, because the Core accepts any REGISTER. The number it dials is the SIP user that `SipUserMappings` looks up (below).

**A call from the door station:**
1. The Core takes the door station from the caller's source IP address: the door station device whose `IpAddress` matches. A call from an address that no door station device has rings nobody.
2. It finds the users to ring by the name in the INVITE's `To` header (the dialled SIP user) in `SipUserMappings`. With no mapping for that name it uses `<All>`. The groups -1, -2 and -3 add every user who has that permission.
3. To each of those users it sends `MessagePushNotificationBroadcast` over the WebSocket, and a push through the cloud. Its `SendPushNotificationModel` is JSON with `Type` `doorbellStatus`, `Silent` true and `JsonData` `{DeviceId, DeviceName, Status, MaximumRingingTime, ClientDeviceId, UserId, SessionId}`. `Status` is a `DoorbellStatus`: 0 None, 1 Ringing (with `MaximumRingingTime` 25 s), 2 InCall. Each change of the call (answered, ended) sends the same push again. The door station's `DoorbellState` value follows the same numbers.
4. While it rings, the Core plays its own tone back to the door station: 400 Hz, 2 s on and 2 s off.

**The app's side:** `MessageDoorbellStateRequest {DeviceId, RequestedState}` (protocol 6). `RequestedState` is a `DoorbellRequest`: 1 Answer, 2 Ignore, 3 Call, 4 HangUp.
- Answer and Call: if a call is already in progress (`DoorbellState` 2), the Core answers ErrorCode 14. If the door station is calling, the user who answers takes the call, and the push goes out again with status InCall and that user's id. Otherwise the app is calling the door station: the Core sends its own INVITE to the door station's IP on port 5060 (always 5060, whatever the camera's ports are) and waits 2 s for the answer. In both cases it also starts downloading a snapshot.
- HangUp ends the call, and the Core sends `BYE`.
- Ignore isn't handled by the Core (ErrorCode 6). An app stops ringing on its own.

**Audio:**
- It goes in both directions as `MessageSendAudioData {DeviceId, AudioDataOut, SequenceNumber}` (PCMU bytes, message type Stream) over the WebSocket of the user who took the call. A different connection gets nothing.
- When the app asks for it with `MessageDoorbellP2PConnectionRequest {DeviceId, Endpoint}` (protocol 45, only during a call), the audio goes peer to peer over UDP hole punching instead.

**When a call ends:** after about 4 s without RTP, or after 10 minutes at the latest, the Core sends `BYE` and the push with status None.

**Never test it.** Each of these causes something real:
- Answer or Call in `MessageDoorbellStateRequest` opens the door station's speaker and microphone.
- An `INVITE` sent to the Core's port rings the phones of every mapped user.
- Changing `SipUserMappings` changes who the doorbell rings.

Read the state from the door station's `DoorbellState` value instead.

## Modbus RTU and Modbus TCP (`ModbusRtuCCU`, `ModbusTcpCCU`)

**Add properties:** only `Name`; the Core fills the defaults.

**Interface settings:**
- RTU (`ModbusRtuCcuPage`): `Port`, `StopBits` (`None`/`One`/`Two`/`OnePointFive`), `Parity` (`None`/`Odd`/`Even`/`Mark`/`Space`), `DataBits`, `Baudrate`, `MaximumRegisterGroupSize`, `ReadWriteTimeout` (ms), `UseAsciiCommunication`, `DelayBetweenRequests`.
- TCP (`ModbusTcpCcuPage`): `TcpPort`, `RtuOverTcp`, `TcpNoDelay`, `MaximumRegisterGroupSize`, `ReadWriteTimeout`, `ReconnectDelay` (ms), `AfterConnectDelay` (0, 2, 10, 20, 50, 250, 500 or 1000 ms), `DelayBetweenRequests`. Each module then has its own `IpAddress`.
  The page shows a setting only when the Core lists it among the interface's properties (`BasePropertiesPage` skips keys that are missing). Core 2025.2 (protocol 89) lists only `ReconnectDelay`, `AfterConnectDelay`, `TcpNoDelay`, `TcpPort`, `DelayBetweenRequests` and `ReadWriteTimeout`, so the app offers neither RTU over TCP nor the register group size there. Tested against the emulator in RTU mode: `RtuOverTcp:"True"` sent at add time was dropped. Sent with `MessageUpdateCcuPropertiesRequest`, it was answered `Ok` but not stored. The Core kept sending Modbus TCP frames with the MBAP header (`0001 0000 0006 09 03 …`), so a serial-to-Ethernet converter in transparent mode can't be used with a protocol 89 Core. **On Core 2026.1 it works:** `RtuOverTcp` is among the properties, `"True"` is stored, and the Core then sends RTU frames with a CRC over TCP (tested against the emulator).
- `DelayBetweenRequests` offers `-1` (auto), 0, 5, 10, 20, 50, 250, 500, 1000, 2500 and 5000 ms.

**Modules** (`ModbusModulePage`): settings `SlaveId` and `IpAddress` (DNS allowed), module variables (`ModuleVariables`, collections allowed), a "register info" button (`MessageModbusRegistersInfoRequest`), and "save as template".

**Device types the add dialog offers** (`AddModbusDeviceDialog`, only with a module selected on protocol 56+): Switch, Dimmer, Thermostat, MultiValueSwitch, TemperatureSensor, ElectricityMeter, MultiStateSensor, ReedContact, Variable, PushButton, AnalogInput; `WrapperDevice` only below protocol 56. Minimum Core protocol: Variable and ReedContact 8, PushButton 56, AnalogInput 78, and **MultiStateSensor, GenericSensor and the humidity/CO2/water-level controllers 90**, so a Core on protocol 89 doesn't get them (the app hides them). The dialog sends the translated type name as the device name.

Changing the RTU line settings changes them for every slave on the bus; a wrong baud rate takes the whole bus down. Needs a plan.

**Modules and devices** go through `MessageModbusConfigRequest {CcuId, ConfigJson}`. On protocol 56 and later `ConfigJson` is a `TemplateConfiguration` (the same format as the Packet Parser's, with `ProtocolVersion` 56):

```json
{"ProtocolVersion":56,"Modules":[{"Name":"ModbusModule","Id":0,"Model":"ModbusModule","HardwareParentId":0,"CategoryId":"00000000-0000-0000-0000-000000000000","ZoneId":"00000000-0000-0000-0000-000000000000","DeviceProperties":{"SlaveId":"<n>","IpAddress":"<ip, TCP only>"}}],"Id":"00000000-0000-0000-0000-000000000000"}
```

A device goes in `Devices` with `HardwareParentId` = its module. Models (`TemplatesHelper`): `ModbusSwitch`, `ModbusDimmer`, `ModbusThermostat`, `ModbusMultiValueSwitch`, `ModbusTemperatureSensor`, `ModbusElectricityMeter`, `ModbusReedContact`, `ModbusVariable`, `ModbusPushButton`, `ModbusAnalogInput`, `ModbusMultiStateSensor`, `ModbusGenericSensor`, `ModbusUniversalController` (humidity, CO2, water level). Their scripts are device properties (`ReadScript`, `WriteScript`, …); check them with `script-check.mjs` before sending, because a module script that doesn't parse stops the whole module. Tested on a TEST Modbus TCP interface against an emulator (below). On a live RTU bus a new module adds polling, and a wrong slave id produces timeouts on the shared line, so there it needs a plan.

Without a module (`moduleId` null) the app's `AddDevice` puts a device straight on the interface; with protocol below 56 it sends the obsolete `ModbusCcuConfig` (`{Devices:[{DeviceType, ExtraAttributes}], TemplateDevices:[]}`) instead. The app names a new module `ModbusModule` (`ModbusModule-2`, … when taken).

**Types new on 2026.1 (tested against the emulator).** Scripts and values:
- `ModbusMultiStateSensor`: `ReadState`.
- `ModbusGenericSensor`: `ReadGenericSensor`, and the value type as a number in `GenericSensorValueTypeString` (`"3"` is humidity).
- `ModbusUniversalController`: `ReadControllerCurrentValueScript`, `ReadControllerSetPointScript`, `WriteControllerSetPointScript` (the new set point is `Se`), `UniversalControllerValueTypeString`, `MinValue`, `MaxValue`. For humidity the set point is the value type 12291.
- Without a value type the last two stay in Status 256 with `DeviceNotConfigured`.

On both Cores a property key the model doesn't have is dropped without an error (a dimmer has `ReadLevel` and `WriteLevel`). A script you leave out keeps its default, for example `MODBUSR(H, -1, Int16)`, which asks the slave for H65535 at every poll and fails. So give every script of the model, and read the properties back.

**Register health:** `MessageModbusRegistersInfoRequest {DeviceId}`, `modbus-health.mjs`. Tested, read-only (`reading.md`).

### Manual transaction (the app's "Modbus manual request", `ModbusManualRequestPage`)

One raw read or write on the bus, outside any device:

```json
{"$type":"MessageModbusManualTransactionRequest","Transaction":{"$type":"ModbusManualTransaction","TransactionId":"<new guid>","CcuId":<ccu>,"SlaveId":<n>,"IpAddress":"<TCP only>","Request":{"Function":"Read","Register":"H","RegisterIndex":<n>,"RegistersCount":<n>}}}
```

- `Transaction` is declared as the base class `ModbusTransaction`, so it needs `"$type":"ModbusManualTransaction"`; without it the encoder rejects `TransactionId`, `CcuId` and `SlaveId`. Checked with `DRY=1`, as was the scanner request below.
- `Function`: `Read` or `Write` (`ModbusOperation.FunctionType`). `Register` (`ModbusRegisterType`): `C` coil, `D` discrete input, `H` holding, `A` input register (`SC`/`SH` are the strict single-write variants, unused). A write carries `Values` (`ushort[]`).
- The reply `MessageModbusManualTransactionResponse` holds the same transaction with `Response` (`Values` or `ExceptionMessage`), `CommunicationErrorMessage` and `ResponseTime` (ms).
- A **read** is one extra request on the line, the same as a device poll, and is the quickest way to check what a slave answers on a register (e.g. whether it answers H or A). It is still a raw transaction, so it needs the user's yes for the specific slave and register.
- **Tested live (read):** H105 on a heat-pump gateway (a register the Core already polls for a temperature device) answered after 62 ms with `Values: [5150]`, `ResponseTime` 4 ms; the device showed 51.5 °C, so the raw value is the register as is (scaling is the device's job). `modbus-health.mjs` showed no new failure afterwards. Pick a register a device already reads, so the slave is known to answer it; the register map comes from `MessageModbusRegistersInfoRequest {DeviceId: <module>}`. Use a new GUID for `TransactionId` (`crypto.randomUUID()`).
- A **write** changes a register on a real device (a heat pump setpoint, a mode). **Never** without a plan. Against the emulator: `Register` `H` writes with function 16 (write multiple, count 1), `SH` with function 6, `SC` with function 5 (`0xFF00` for 1); `Values` are the raw `ushort`s.
- **Errors** (emulator): an address the slave refuses gives `Response.ExceptionMessage` `"IllegalDataAddress"`; a slave that doesn't answer gives an empty `Response`, `CommunicationErrorMessage` `"Timeout"` and `ResponseTime` ≈ the interface's `ReadWriteTimeout`.

### Bus scanner (`ModbusScannerPage`)

A long-running task that asks every slave id in a range for one register:

```json
{"$type":"MessageLongRunningTaskRequest","TaskId":"<new guid>","Parameters":{"$type":"ModbusScanTaskRequestParameters","CcuId":<ccu>,"IpAddress":"<TCP only>","Register":"H","RegisterIndex":<n>,"FromSlaveId":1,"ToSlaveId":247}}
```

The result (`ModbusScanTaskResponseParameters`) is `SlaveIds`: a map from slave id to the transaction that answered (with the register's `Values`). Like the device scan, it comes in a `MessageLongRunningTaskProgress`, not in the final response, whose `Result` is empty. Each id that doesn't answer costs a full `ReadWriteTimeout` (1 s each in the test, so ids 1–10 took 10 s), and the other slaves' polling waits meanwhile, so a wide scan on a busy RTU bus produces timeouts for minutes. Tested only on a TEST Modbus TCP interface against the emulator; on a real bus it needs a plan with a narrow range.

### Tested against an emulator (Modbus TCP)

`probe/modbus-emu.mjs` is a Modbus TCP slave (one unit id, function codes 1–6, 15, 16) that logs every request. The test ran it on a Linux machine on the Core's LAN, with a TEST interface:

1. `MessageAddCcuRequest {Model:"ModbusTcpCCU", Properties:{Name, TcpPort}}`: the Core keeps `TcpPort` and fills `ReconnectDelay` 0, `AfterConnectDelay` 0, `TcpNoDelay` False, `DelayBetweenRequests` -1, `ReadWriteTimeout` 1000.
2. A module through `MessageModbusConfigRequest` as above (`SlaveId`, `IpAddress`): serial number `MBTCP-Module-<8 hex>`, `InternalPollInterval` 30000, `MaxPrefetchGroupSize` 100.
3. Devices in the same request type, `Devices` with `HardwareParentId` = module, scripts straight in `DeviceProperties`:
   - `ModbusSwitch`: `ReadSwitchState` `MODBUSR(C, 0, Bool)`, `WriteSwitchState` `MODBUSW(C, 0, Bool, St)`; `InternalPollInterval` 2500.
   - `ModbusVariable`: `ReadState`, `WriteState`, `IsReadOnly` (`"False"` to allow writes); `InternalPollInterval` 15000. `MODBUSR(H, 20, Int16) / 10` read 215 as 21.5; `MODBUSR(A, 100, Float)` read two input registers, high word first.

What the Core did on the line:
- Registers of one type that sit next to each other and share a poll interval are read with one request. In the template test, five devices on H0–H5 (2500 ms) were one `H0 x6`, and the variable on H11 (15000 ms) was read on its own. Registers far apart (C0, H20, A30, A100 in the first test) are each read with their own request at their own `InternalPollInterval`.
- `MODBUSW` writes with function 15 (coil) or 16 (holding register), count 1, never 5 or 6. A variable set from the app wrote 23.4 as 234 right away; the next read came at the normal interval.
- The TCP connection stays open. When a request times out, the Core retries it 3 times and **closes and reopens the TCP connection after every timeout** (about 50 ms later). That matters for TCP gateways that allow few connections.
- After a module property change (here `SlaveId`), the Core reconnects and also writes each device's last value again (functions 15 and 16) besides reading. Adding a device to the module (another config request) also reconnects it, but writes nothing.
- The Core runs a device's write script even when the value doesn't change: switching on a `MODBUSW` switch that was already on wrote the coil again. `MODBUSWNE` (used by most library templates) writes only when the value differs from the register's last known value (`onlyIfDifferent`). Switching a `MODBUSWNE` switch off twice wrote H0 once.
- With the slave gone, every device went to Status 256 within a poll interval and kept its last value; when the slave answered again, all returned to Status 0 by themselves. **Exception, on both Cores:** a device that was just being read when the connection broke loses its value (Null, Status 512, a thermostat 768), so a rule or a script can see Null after an outage.
- The pauses between the attempts to connect grow, up to about 20 s. After a longer outage it can take up to a minute until the values are back, and a manual transaction answers "No connection" until then.
- Deleting the interface deleted the module and its devices.

The same test on Core 2026.1 on 2026-12-29 behaved the same. The only difference in the requests is that the reply holds just the ids of the new devices (`AddedDeviceIds`).

### Templates

The app's template library is the public GitHub repositories `taphome-official/modbus_templates` and `taphome-official/packetparser_templates`, downloaded as a zip of XML files (`TemplatesDownloader`). `XmlTemplateImport` (in `TapHome.Core.Lib.Common`) turns a template into the same `TemplateConfiguration` that the config request sends:

- `Name`, `Producer`, `Model`, `Description`, `Revision`, `CcuModel`, `SuggestedCcuProperties` (e.g. the baud rate the device expects)
- `Modules[]`, each with its own `Devices[]`, plus top-level `Devices[]`; every entry has `Model` and `DeviceProperties` (scripts included)
- `ImportParameters[]` (`{Id, Name, Value}`): placeholders written as `$[Id]` in names and properties, filled in by the user (slave id, IP address) before sending

The app also adds a `DeviceNamePrefix` parameter, placed in front of every module and device name. It lets the user untick devices of the first module, then sends the whole configuration as one `MessageModbusConfigRequest` (`ModbusCommunicationHelper.AddTemplateDevices`) or `MessageHttpApiConfigRequest`. `ProtocolVersion` is the template's own (54 for many Modbus templates). The template's `Id` (a GUID) and `Revision` go along, and module and device `Id`s are the template's negative numbers. If the template has `SuggestedCcuProperties` that differ from the interface, the app then offers to apply them with `MessageUpdateCcuPropertiesRequest`.

`probe/template.mjs` builds this JSON from a template file the same way and sends nothing; all 133 files of the Modbus library parse. Then send the JSON as `ConfigJson`:

```
node probe/template.mjs "Intesis/IntesisBOX DK-AC-MBS-1.xml" SlaveId=7 IpAddress=<ip> --prefix "TEST " > tpl.json
```

Tested with that template (6 devices on H0–H11, written with `MODBUSWNE`) on a TEST Modbus TCP interface against `modbus-emu.mjs` (`EMU_SET` gave the registers start values):
- One request created the module and all six devices; the Core gave them `MBTCP-…` serial numbers and kept the template's poll intervals.
- Every value came out right. Setting a `ModbusMultiValueSwitch` state to 4 wrote H2 = 4: the state goes to the script as it is.
- **A multi-value switch state N is slot N** (`ValueNName`). `ValueNIndex` is only the slot's place in the app's list, and 64 or more hides the slot (`MultiValueSwitchValue`, `DeviceActionHelperV1.GetMultiValueSwitchToBeState`). This test once read the other way round ("H2 = 4 showed as `Mid-3`, whose `Value5Index` is 4"), but that label came from `lib.mjs`, which then named states by index. A live Packet Parser switch with indexes 16/18/20/28 in slots 0–3 confirmed it: its read script returned 20, and the app showed `--`, listing the states as 0–3. A state with no visible slot shows as `--`.
- `ModbusThermostat` with `ReadCurrentTemperature`, `ReadDesiredTemperature` and `WriteDesiredTemperature`: setting 23.5 wrote H4 = 2350.
- Check the scripts with `script-check.mjs` before sending, like any other script.

A Packet Parser template goes in the same way: `template.mjs` builds the JSON, and it is sent as `ConfigJson` of `MessageHttpApiConfigRequest` with the Packet Parser `CcuId`. Tested live on a real Packet Parser interface with an HTTP module and three children (temperature sensor, multi-value switch, switch):
- One request created the module and all its devices. `AddedDevices` came back in the reply, and the children read their first values within seconds.
- The new devices had no zone or category. Set them afterwards with device properties (`writing.md`).
- The Core ran each actuator's write script with its current value right after the import, and again after each property change of a device (a zone move, for example). A write script that controls something real should do nothing when the value doesn't change, or call an endpoint that ignores repeated values.

## KNX (`KNXCCU`)

**Add properties:** only `Name`. **Setting:** `KNXGatewayId`, the id of a TapHome Bus KNX module (`TapHomeBusKnxModule`); without one the interface does nothing.

**Devices** (`KNXCommunicationHelper.AddDevice`):

```json
{"$type":"MessageKNXConfigRequest","CcuId":<ccu>,"ConfigJson":"{\"Devices\":[{\"DeviceType\":6}]}"}
```

`DeviceType` (`KNXCcuConfig.DeviceType`): 1 AnalogInput, 2 Blind, 3 Dimmer, 4 MultiValueSwitch, 5 ReedContact, 6 Switch, 7 Thermostat, 8 Variable, 9 PushButton, 10 TemperatureSensor (Variable and ReedContact need Core protocol 8, TemperatureSensor 22). The app sends only the type; the name is the translated type name.

**Group addresses.** The app has no KNX-specific editor for these devices. Their KNX settings are device properties that come from the Core and are shown by the generic service settings, so their names are known only once a KNX device exists; read them with `find.mjs`/`out/config` before changing one. Not tested (no KNX module was available).

**Not the same thing:** the KNX parameters with datapoint types (`KNXParameter {DTPIndex, DTPType, CommandTypeId}`, DPT1–DPT14, `KNXExposeDevice…Page`) belong to the KNX **slave** interface, which exposes TapHome devices to a KNX installation. That is part of "expose devices" and is not touched (`SKILL.md`).

## Jablotron (`JablotronCCU`)

**Add properties:** `{Model:"JablotronCCU", SerialNumber:"", PollInterval:"5", IP:"invalid", LogValues:"false", IsIgnored:"false", Port:"", Password:""}` plus `Name`. On a Core below protocol 76 the app sends `PollInterval` `"60"`.

**Settings:** `Port` (serial terminal) and `Password` in the form `UserID*Password`, e.g. `1*1234`. The password is the alarm's user code; never print it.

**Devices** come from the configuration page (`JablotronConfigurationPage`), which sends the whole list:

```json
{"$type":"MessageJablotronConfigRequest","CcuId":<ccu>,"ConfigJson":"{\"Devices\":[{\"Position\":1,\"Type\":\"Section\",\"ExtraAttributes\":{\"DeviceName\":\"…\",\"ZoneId\":\"…\",\"CategoryId\":\"…\"}}]}"}
```

- **The app always sends every slot**, configured or not (`JablotronConfigurationPage.SerializeConfiguration`): 128 PG outputs (positions 1–128), and on Core protocol 76 and later also 15 sections (1–15), 128 peripherals (**0**–127) and 3 "all sections" entries (1–3). That is 274 entries in that order.
- **`Type`:** `PgSwitch` or `PgReed` for a PG output, `Section`, `Peripheral`, `AllSections`, and `""` (empty) for a slot with no device. The three "all sections" entries are disarm, arm partially and arm.
- **`ExtraAttributes`:** `DeviceName` only when the user gave a name; `ZoneId` and `CategoryId` on protocol 16 and later (`00000000-…` when none).
- **It is the full desired state, like the TapHome Bus terminal list.** The page rebuilds it from the existing devices first, so an empty slot in the request means "no device here". Build the list from all existing devices, change one slot, and compute which devices would disappear before sending.
- **Which device is which slot:** the page reads the serial number split at `-`: part 2 is the type, part 4 the number (PG and sections 1-based, peripherals 0-based).
- The app names devices `<name> PG-<n>`, `<name> <n>`, and the three arm/disarm entries with their own translated names (`JablotronConfigurationHelper`).

Not tested (no Jablotron).

## LG air conditioners (`LGACCCU`)

**Add properties:** only `Name`. **Settings:** `Port`, `ReadWriteTimeout`, `InternalPollInterval`.

**Split units** (`LGACCommunicationHelper.AddSplitUnit`), one per bus address; the app refuses an address already used:

```json
{"$type":"MessageLGACConfigRequest","CcuId":<ccu>,"ConfigJson":"{\"Devices\":[{\"Address\":<n>,\"ExtraAttributes\":{\"DeviceName\":\"SplitUnit\"}}]}"}
```

Each split unit is a module. The app has no "add device" on it (`LGACModulePage.CanAddDevice` is false): the Core creates the unit's devices itself, of the types in `LGACCcuConfig`: `OnOffSwitch`, `SwingSwitch`, `OperationMode`, `FanLevel`, `Thermostat`. The module's only setting is its bus `Address` (the app refuses one already used by another unit). Not tested.

## Daikin air conditioners (`DaikinACCCU`)

**Add properties:** only `Name`. No settings to save; units are found by IP.

- **Find units:** the interface page's scan (`DaikinACCcuPage.OnScan`) is the long-running device scan above. Alternatively the user enters an IP (`DaikinACAddModulePage`), and "get Daikin ID" sends `MessageGetDaikinACSplitUnitIdRequest {CcuId, IpAddress}`, which returns the unit's `DaikinId` (read-only; an empty answer means no unit at that address).
- **Add it:**

```json
{"$type":"MessageDaikinACConfigRequest","CcuId":<ccu>,"ConfigJson":"{\"Devices\":[{\"IpAddress\":\"<ip>\",\"ExtraAttributes\":{\"DeviceName\":\"SplitUnit\",\"DaikinId\":\"<id>\"}}]}"}
```

Each unit is a module whose devices the Core creates itself (`DaikinACModulePage.CanAddDevice` is false), of the types in `DaikinACCcuConfig`: `OnOffSwitch`, `VerticalSwingSwitch`, `HorizontalSwingSwitch`, `OperationMode`, `FanLevel`, `Thermostat`, `OutdoorTemperatureSensor`. The module shows `DaikinId` and lets the user change `IpAddress`.

### Tested against an emulator

`probe/daikin-emu.mjs` emulates a unit with the classic local HTTP API of Daikin WiFi adapters, which is what the Core speaks (its error message names `TapHome.Core.Plugin.DaikinAC.DaikinACApi`, `GET http://<ip>/common/basic_info`). The test ran it on a Linux machine on the Core's LAN, with a TEST Daikin interface:

- **Address:** `IpAddress` may carry a port (`<ip>:47105`); the Core puts it straight into the URL, so an emulator doesn't need port 80.
- **`DaikinId`** is the `id` field of `/common/basic_info`; `MessageGetDaikinACSplitUnitIdRequest` returns it (empty `id` → empty `DaikinId`; nothing listening → `ErrorCode` 3 with the HTTP exception).
- **Adding the unit** (`MessageDaikinACConfigRequest` as above) created module `DaikinACSplitUnitModule` (serial `DaikinAC-<guid part>`) and seven devices: `DaikinACOnOffSwitch`, `DaikinACSwingSwitch` (vertical), `DaikinACHorizontalSwingSwitch`, `DaikinACOperationModeMVS`, `DaikinACFanLevelMVS`, `DaikinACThermostat`, `DaikinACOutdoorTemperatureSensor`, named `DaikinAC-<type>`.
- **Polling:** `GET /aircon/get_sensor_info` and `/aircon/get_control_info` every 2.5 s. `htemp` → thermostat `RealTemperature`, `stemp` → `TemperatureSetPoint`, `otemp` → outdoor sensor.
- **Control:** every change sends the whole state, `GET /aircon/set_control_info?pow=…&mode=…&stemp=…&f_rate=…&f_dir=…&shum=` (setpoint as `24.5`, `22` without decimals).
- **Mappings the Core uses** (watch these on a real unit; they differ from the values commonly documented for this API, where `mode` is 0/1/7 auto, 2 dry, 3 cool, 4 heat, 6 fan and `f_dir` is 0 off, 1 vertical, 2 horizontal, 3 both):
  - Operation mode: the multi-value state is sent as `mode` unchanged. The states are 0 Auto, 1 Dehumidification, 2 Cooling, 3 Heating, 4 FanOnly, so "Cooling" sends `mode=2`, and a unit reporting `mode=3` shows "Heating".
  - Fan: state 0 Auto → `f_rate=A`, 1 Silent → `B`, 2–6 (levels 1–5) → `3`–`7`. Reading `f_rate=A` back left the state null.
  - Swing: `f_dir` 1 none, 2 vertical, 3 horizontal, 4 both (0 is read as none).
- **Scan** (the long-running device scan on the Daikin interface): the Core broadcasts `DAIKIN_UDP/common/basic_info` from UDP port 30000 to port 30050 about every 5 s and reads the `basic_info` answer. A unit already added is matched by `DaikinId` and **its `IpAddress` is overwritten** with the address the answer came from (without a port), so a scan follows a unit whose DHCP address changed.

## TCP, UDP and serial integration (`TapHomeProtocolTcpCCU`, `…UdpCCU`, `…SerialCCU`)

These are clients of the **TapHome Protocol**, the counterpart of the exposed-device slave interfaces (`slaveInterface_TapHomeProtocolTCP`, `…UDP`, `…RS485`). A device or another Core that exposes its values over the TapHome Protocol is imported here.

**Add properties:**
- TCP: `{Model, SerialNumber:"", PollInterval:"60", IP:"invalid", LogValues:"false", IsIgnored:"false", Port:"", IpAddress:"", TcpPort:""}` plus `Name`.
- UDP: the same with `UdpAddress` and `UdpPort` instead of `IpAddress`/`TcpPort`.
- Serial: only `Name`.

**Settings:**
- TCP: `IpAddress` (DNS names allowed), `TcpPort`, `InternalPollInterval`.
- UDP: `UdpAddress`, `UdpPort`, `InternalPollInterval`.
- Serial: `Port`, `Baudrate`, `DataBits`, `Parity` (`None`/`Odd`/`Even`/`Mark`/`Space`), `StopBits` (`None`/`One`/`Two`/`OnePointFive`), `InternalPollInterval`.

**Tested:** adding a `TapHomeProtocolTcpCCU` with the properties above (empty address) answered `MessageAddCcuResponse` after about 1 s; the Core filled `TcpPort` `10000` and `InternalPollInterval` `1600`. Deleting it left no trace in the diff.

**The protocol on the wire** is TapHome's public "Integration protocol" ([docs](https://taphome.com/en/docs/expose-devices/integration-protocol/)), the one a Core's exposed slave interface speaks to Crestron, AMX or Control4. It is ASCII, one command per line, every line ending in CRLF:

| Command | Answer (header on) |
|---|---|
| `LIST` | one line per device: `ID:137,Type:Blind,Name:Virtual blind,Status:OK` |
| `GET <id>` | `ID:137,DeviceStatus:0,BlindsLevel:41,BlindsSlope:41` |
| `SET <id> <status> <v1> … <vN>` | the new state, like GET |
| `ACTION <id> <n> <±value>` | blinds only: 0 stop, 1 level, 2 slat angle; `ID:137,AdjustBlindsLevel:-20` |
| `HEADER ON\|OFF` | with header off, values only: `137,0,41,41` |
| `PUSHALL ON\|OFF` | then every change is sent unasked, in the GET format |
| `HELP` | the command list |

`Type` values: `Thermostat`, `Switch`, `MultiValueSwitch`, `PushButton`, `ReedContact`, `Dimmer`, `Variable`, `Blind`, RGB light. Status/error codes: 0 OK, 1 battery low, 2 battery critical, 3 damaged, 4 communication error, 5 unknown error, 6 authorization error, 7 configuration error. A prefix `!<interface id>:` addresses one interface on a shared RS-485 line. The docs describe only the slave side; the client side below was observed against an emulator.

**Devices** can't be added by hand; the app only scans (`BaseTapHomeProtocolCcuPage.OnScan`), with the long-running device scan described above. Device errors: `TapHomeProtocolDeviceTimeout`, `TapHomeProtocolDeviceBadResponse`, `TapHomeProtocolCCUFailed`.

**What the Core sends as client** (tested over TCP and UDP against an emulator of the slave, with a Switch; the same on both transports):
- **Idle:** `PUSHALL` with no argument every 20 s, as a keep-alive. The TCP connection stays open. Over UDP the first datagram is an empty `\r\n`.
- **Scan:** `PUSHALL OFF`, then `!0:LIST ALL` to `!31:LIST ALL`, one address about every 0.5 s. `LIST ALL` is not in the docs. The Core accepts only the **header-off** answer, `!<address>:<id>,<Type>,<Name>,<Status>`, for example `!3:103,Switch,Kitchen light,OK`; extra trailing fields are ignored. The header-on line of the docs (`ID:103,Type:Switch,…`) is silently ignored, so a slave must run with header off, which is the expose default. A line without the `!<address>:` prefix was still accepted, but filed under address 1. Over UDP the Core reads **only the first line of a datagram**, so a slave must send each device line in its own datagram (with two lines in one datagram only the first device was found).
- **Scan result:** each device found is added at once and reported in a `MessageLongRunningTaskProgress` (`Parameters.NewDevices`); the final `MessageLongRunningTaskResponse` has an empty `Result`, so watch the progress messages or diff afterwards.
- **The devices:** model `TapHomeProtocol<Type>` (`TapHomeProtocolSwitch`), serial number `THPTCP-<Type>-<4 hex>:<address>-<id>` (`THPUDP-…` over UDP), `DeviceProperties` `SlaveCCU` = address and `SlaveId` = remote id, `InternalPollInterval` 2500, `PollInterval` 6000.
- **Polling:** `!<address>:GET <id>`, several in one TCP write or datagram. The answer must be header-off too, `!3:103,0,1` (id, status, values). A header-on answer leaves the device in Status 4 (communication error) with no value. The poll interval backs off (3 s up to about 20 s) while answers fail.
- **Control:** switching the device from the app sends `!3:SET 103 0 1` (`SET <id> <status> <value>`); the Core takes the echoed state `!3:103,0,1` as confirmation.
- **Push:** on every new connection the Core first reads each device with GET, then sends `!<address>:PUSHALL ON`, and repeats it about every 13 s. Values the slave then sends unasked, in the GET answer format (`!1:2,0,14.5`, one line per datagram over UDP), are taken at once: each push gave exactly one value change on the Core (tested with a Switch and a Variable, over TCP and UDP, pushed every 15 s). A push line without the `!<address>:` prefix was accepted too. While `PUSHALL` is on the Core hardly polls: the Variable was never read with GET again, and the Switch only every 13 to 36 s.

On Core 2026.1 adding, scanning, control and push were the same over TCP; the UDP client was not tried again there.

`probe/integration-emu.mjs` is the emulator used: a slave on TCP and UDP that logs every byte the Core sends; with `EMU_PUSH=<seconds>` it changes its values and pushes them. It runs on any machine the Core can reach. Testing a scan this way is safe: add an empty TCP or UDP integration pointing at it, scan, check, then delete the interface, which also deletes the devices it found.

## Packet Parser (`PacketParserCCU`)

**Add properties:** `{Model, SerialNumber:"", PollInterval:"60", IP:"invalid", LogValues:"false", IsIgnored:"false", Port:"", Password:""}` plus `Name`.

The interface itself has no settings (`PacketParserCcuPage.CanSave` is false). "Add module" asks for the protocol, then the IP address (DNS names allowed), and sends `MessageHttpApiConfigRequest` with a `TemplateConfiguration` (`ProtocolVersion` 66), exactly as in `mqtt.md` (`PacketParserCommunicationHelper.AddPreconfiguredModule`). The module is named `PacketParserModule-<protocol>`, and its `DeviceProperties` are `IpAddress`, `StayConnected` and the default `Port`:

| Protocol | Module model | Default `Port` | `StayConnected` possible | Login, TLS |
|---|---|---|---|---|
| HTTP | `PacketParserModuleHttp` | 80 | no | `User`/`Password`, `UseHttps`, `IgnoreSSLErrors` |
| TCP | `PacketParserModuleTcp` | 1024 | yes | `UseSSL`, `IgnoreSSLErrors` |
| UDP | `PacketParserModuleUdp` | 4096 | yes | none |
| FTP | `PacketParserModuleFtp` | 21 | yes | `User`/`Password`, no TLS |
| MQTT | `PacketParserModuleMqtt` | 1883 | no | see `mqtt.md` |

The module's other settings (`PacketParserModulePage`): `IpAddress` (DNS allowed), `Port`, `RootTopic` (MQTT), `StayConnected`, `CustomVariables` (module variables), the poll interval and the module's `ReadScriptPacketParser`. Switching `UseHttps` on also sets `Port` to `443`, and off to `80`, in the same update. A module can be exported as a template (`CanExportTemplate`).

**Message framing** (shown only when the module has the property `MessageFramingDefinition`): a JSON string `{"Framing":<type>,"Configuration":"<string>"}` with `Framing` 0 None, 1 Delimiter, 2 Satel, 3 KLF200. For `Delimiter`, `Configuration` is itself JSON: `{"ReceiveMessageBeginDelimiter":…,"ReceiveMessageEndDelimiter":…,"SendMessageBeginDelimiter":…,"SendMessageEndDelimiter":…}`, each a byte array serialized as base64 (System.Text.Json). The receive delimiters cut the TCP stream into messages for the listener scripts; the send delimiters wrap every `SENDDATA`. Satel and KLF200 are built-in framings for those alarm/window-motor gateways.

What the scripts use per protocol:
- **HTTP:** `SENDHTTPREQUEST` / `HTTPREQUEST` in read and write scripts (e.g. Shelly or weather station modules). Tested against an emulator on both Cores:
  - **Login:** the module's `User` and `Password` are sent only when its property `HttpAuthentification` (spelled so) is `Basic` or `Digest`; the default is `None`. With `Basic` the Core sends each request without the login first and repeats it with `Authorization: Basic …` after the 401.
  - **The answer needs a variable:** `VAR r := SENDHTTPREQUEST("/t");` and then `r.CONTENT`. `SENDHTTPREQUEST("/t").CONTENT` doesn't work.
  - A switch with only a write script stays Null after switching; it needs a read script or a listener that sets `St`.
- **TCP/UDP:** `SENDDATA(data)` sends on the module's socket; what comes back runs the listener scripts with `RECEIVEDMSG` (`PROTOCOL` `"tcp"`/`"udp"`, `PAYLOAD` the bytes). With `StayConnected` the socket stays open. Message framing (`PacketParserMessageFramingType`: `None`, `Delimiter`, `Satel`, `KLF200`) splits a TCP stream into messages.
- **FTP:** `FTPDOWNLOAD` / `FTPUPLOAD`.

`MessageHttpApiSendHttpRequest {CcuId, SendHttpRequestParameters}` (JSON of `HttpApiSendHttpRequestParameters`: `IpAddress`, `Port`, `RootPath`, `RelativePath`, `HttpMethod`, `HttpAddHeaders`, `HttpBody`, login, `Script`) is the "test request" button of the **old** HTTP API modules only (`ServiceSettingsManager.CheckHttpRequest`, marked obsolete). Packet Parser modules are tested with the script debugger instead (`ListenerScriptPacketParser`/read script last run, `reading.md`). It sends a real request to a real device. Not tested.

Child devices and listener scripts: `mqtt.md` ("Add child devices with listener scripts"), which applies to every protocol.

### TCP and UDP modules (tested against an emulator)

`probe/packet-emu.mjs` is a line-protocol device on TCP and UDP (`GET` → `TEMP=<t>;SW=<sw>`, `SW=<0|1>` → echo) that logs every byte and can send three messages in one write. The test ran it on a Linux machine on the Core's LAN, with a TEST Packet Parser interface (a second `PacketParserCCU` can be added and deleted like any interface; its `CcuProperties` are just `{" ":" "}`):

- **Modules:** `PacketParserModuleTcp` / `PacketParserModuleUdp` with `{IpAddress, Port, StayConnected:"True", ReadScriptPacketParser}` in one `MessageHttpApiConfigRequest`. The Core adds `InternalPollInterval` 5000, `MessageFramingDefinition` null and, for TCP, `UseSSL` False. The read script runs every 5 s.
- **`SENDDATA("GET\n")`:** `\n` in a script string is sent as the byte 0x0A. Over UDP the Core sends from the same local port number as the module's `Port`, and the answer goes back to it.
- **Devices:** `PacketParserVariable` with a listener `VAR t := PARSETEXT(RECEIVEDMSG.PAYLOAD, "TEMP="); IF(ISNULL(t) = false, Va := t);` and `PacketParserSwitch` with a listener on `SW=` plus `WriteSwitchStateScriptPacketParser` `SENDDATA("SW=" + St + "\n");`. `PARSETEXT(source, left[, right])` returns the number after `left` (up to the first character that isn't a letter, digit or `.`) or null; `"SW=" + St` gives `SW=1` (on Core 2026.1 `St` is a bool there, see `new-core.md`). Switching from the app sent `SW=1\n` at once on TCP; on UDP it went out with the next poll, about 4 s later.
- **Every listener of every device under the module runs for every message**, so check what the message is before assigning.
- **Without framing** a TCP read or a UDP datagram is one message: three lines in one write ran each listener once, with all three lines in `PAYLOAD`.
- **Delimiter framing** `{"Framing":1,"Configuration":"{\"ReceiveMessageEndDelimiter\":\"Cg==\"}"}` (end delimiter `\n`, base64; the other delimiters can be left out) set with `MessageUpdateDevicePropertiesRequest` splits both the TCP stream and a UDP datagram: the same write then ran each listener three times. The delimiter is cut off: the debugger showed `PAYLOAD` `TEMP=28.5;SW=0` without the `\n`.
- **Reconnect:** when the device side restarts, the Core reconnects a `StayConnected` TCP module after about 10 s; UDP polling goes on meanwhile.

The TCP, UDP, HTTP and FTP tests were repeated on Core 2026.1 on 2026-12-29 with the same results, except for `St`. TLS was not repeated.

### TLS on TCP modules (tested against an emulator)

`packet-emu.mjs` with `EMU_TLS_CERT`/`EMU_TLS_KEY` speaks TLS on its TCP port; the test used a self-signed certificate for `CN=emu`. Module `PacketParserModuleTcp` with `UseSSL:"True"`; the Core keeps `IgnoreSSLErrors` when it is sent:
- **`IgnoreSSLErrors` False:** the Core completes the TLS 1.3 handshake, closes the connection without sending anything and tries again about every 9 s. The module and its devices go to Status 256. `MessageGetDeviceErrorsRequest` on the module answers ErrorCode 6, but on its device it gives the reason: `CustomText` "One or more errors occurred. (The remote certificate is invalid according to the validation procedure: RemoteCertificateNameMismatch, RemoteCertificateChainErrors)". So the Core checks both the chain and the name against `IpAddress`.
- **`IgnoreSSLErrors` True** (changed with `MessageUpdateDevicePropertiesRequest`): the next attempt connected (TLS 1.3, `TLS_AES_256_GCM_SHA384`), the read script's `GET\n` went over the encrypted connection, and the listener got the answer. The error cleared by itself.
- With an IP address in `IpAddress`, the Core sends no SNI.

### FTP modules (tested against an emulator)

`probe/ftp-emu.mjs` is an in-memory FTP server that logs every command. The test used a TEST Packet Parser interface with a `PacketParserModuleFtp` (`IpAddress`, `Port`, `StayConnected:"False"`, `User`, `Password`):

- `FTPDOWNLOAD(path)` returns the file's bytes; `PARSETEXT(FTPDOWNLOAD("/data.txt"), "TEMP=")` as a `PacketParserVariable`'s `ReadStateScriptPacketParser` read 19.5 (device `InternalPollInterval` 15000). On the wire: `SIZE`, `TYPE I`, `PASV`, `RETR`.
- `FTPUPLOAD(path, data)` (mode `"write"`, the default) sends `SIZE`, then `DELE` when the file exists, then `STOR`. `FTPUPLOAD(path, data, "append")` sends `SIZE` and `APPE` (or `STOR` when the file doesn't exist yet). A variable's `WriteStateScriptPacketParser` `FTPUPLOAD("/out.txt", "VA=" + Va + "\n", "append")` appended `VA=7` and `VA=8.5` as set from the app.
- Login: the Core first tries `AUTH TLS`; when the server refuses, it closes, connects again and logs in in plain text (`USER`, `PASS`, `FEAT`, `OPTS UTF8 ON`, `SYST`, `PWD`). Passive mode only (`PASV`).
- Even with `StayConnected` False the Core kept one control connection open for all transfers of the module; it reconnected only after a configuration change.

### Dual White light (`PacketParserWhiteLight`, from the Core source, not tested)

- **Scripts (device properties):** `ReadBrightnessScriptPacketParser`, `ReadCCTScriptPacketParser`, `WriteBrightnessScriptPacketParser`, `WriteCCTScriptPacketParser`, plus the `ListenerScriptPacketParser` common to Packet Parser devices. A new device gets commented-out example scripts for the CCT read/write and the listener, but none for brightness. Other properties: `IconId`, `MinColorTemperature` 1700, `MaxColorTemperature` 6500 (K). The default poll interval is 2500 ms.
- **Values:** `SwitchState` (`St`), `HueBrightness` (`Hb`), `HueBrightnessDesiredValue` (`Hv`), `CorrelatedColorTemperature` (`Ct`). Read, write and listener scripts get `St`, `Hb` and `Ct`; there is no `Hv` among the script variables.
- **The brightness scripts work on `Hb`, the real brightness:** the read script returns it, and the write script runs on a change of `Hb`. The light links `Hb`, `Hv` and `St` the same way as the virtual tunable white light (`writing.md`, "Brightness of a light"). So a switch-off reaches the write script as `Hb` 0, and a new `Hv` while off doesn't call it at all.
- The serial number type is `HSBLight`, the same as the Packet Parser RGB light (`PacketParserHSBLight`).

## ZigBee (`ZigBeeCCU`)

**Add properties:** only `Name`. **Settings:** `ZigBeeGatewayId` (a TapHome Bus ZigBee module, `TapHomeBusZigBeeGModule`) or, for a dongle, `Port`/`Baudrate`/`DataBits`/`Parity`/`StopBits`; `ZigBeeTxPower` (−22 to 19 dB). Read-only info: `ZigBeePanId`, `ZigBeeExtendedPanId`, `ZigBeeIEEEAddress`, `ZigbeeChannel`, and the service attribute `ZigBeeDongleDescription`.

| Function | Request | Status |
|---|---|---|
| Pair new devices | scan for 60 s (`FindNewDevicesPage`, same task as above) | not tried |
| Add a device type to a paired node | `MessageZigBeeConfigRequest` with `{"Devices":[{"DeviceType":<n>,"ExtraAttributes":{"HardwareParentId":"<node>","Name":"…"}}]}` | not tried |
| Remove a node from the network | `MessageZigBeeLeaveDeviceRequest {CcuId, DeviceId}` with the node (module) id: what the app's "delete" on a ZigBee module sends, instead of `MessageDeleteDeviceRequest` | not tried |
| New network | `MessageZigBeeNewNetworkRequest {CcuId, Channel}`; `Channel` is a bit mask, `1 << channel` (the app suggests channel 16, so `65536`) | **never** without a plan: every paired device has to be paired again |
| Reinitialize network | `MessageZigBeeReinitializeNetworkRequest {CcuId}` | **never** without a plan |

`DeviceType` (`ZigBeeCcuConfig.DeviceType`): 1 Blind, 2 Slide, 3 Dimmer, 4 RGBWLight, 5 Switch, 6 Thermostat, 7 ReedContact, 8 DoorLock, 9–13 push buttons (on level, off level, on/off level, color, color temperature), 14 TemperatureSensor, 15 BrightnessSensor, 16 AtmospericPressureSensor, 17 MultiStatePushButton.

**Paired nodes** are modules. Their properties: `ManufacturerName`, `ModelIdentifier`, and in debug mode `IeeeAddress`, `NetworkAddress` and `NodeDescriptor` (JSON: logical type, manufacturer code, MAC capabilities, …). The app offers only the device types whose ZCL clusters the node's endpoints have (`AddZigBeeDeviceDialog`):

| Device type | Input clusters | Output clusters |
|---|---|---|
| Blind, Slide | 258 window covering | |
| Dimmer | 8 level control | |
| RGBWLight | 768 color control | |
| Switch | 6 on/off | |
| Thermostat | 513 thermostat | |
| ReedContact | 6 or 1030 occupancy | 6, 1280 IAS zone or 1030 |
| DoorLock | 257 door lock | |
| on / off / on-off level push buttons | | 6 and 8 (on-off level: 8) |
| temperature, brightness, pressure sensors | 1026, 1024, 1027 | |
| MultiStatePushButton | 18 multistate input | |

The interface page refuses a new scan when the dongle's module limit is reached (service attribute `ZigBeeDongleDescription`).

From the Core's source (`TapHome.Core.Plugin.ZigBee` on the ZigBeeNet stack in `TapHome.ZigBee.dll`):
- **Hardware:** both the dongle and the TapHome Bus ZigBee module speak TI Z-Stack (the CC2531 ZNP protocol, the only driver in the stack). If `ZigBeeGatewayId` names a bus module, the Core uses it and ignores `Port`. A gateway module therefore needs no free serial port, only a place on the TapHome Bus.
- **Pairing:** the network is open for joining for 60 s.
- **Binding:** only for nodes whose manufacturer is eWeLink, Viessmann, XIAOMI or Computime, the Core binds whichever of the clusters 6, 257, 513, 1024, 1026, 1027, 1029, 1030 and 1280 they have, one after another, so the node reports on its own. The Core does not bind clusters for nodes from other manufacturers.
- **Errors:**
  - A failed command sets error 400 (`ZigBeeCommunicationError`) on the device, and the next successful one clears it.
  - Battery below 20 % gives 401 (low), below 11 % gives 402 (critical).
  - 403 (`ZigBeeNotInitilized`) is set on the interface and all its devices while the network isn't running, for example with neither a port nor a gateway set. When the stack itself fails, the error is 400 on every device instead.
- **Thermostat:** the setpoint is written to attribute 18 (occupied heating setpoint) in hundredths of a degree.
- **Unplugged dongle:** an unplugged USB dongle reopens by itself when it comes back, without a Core restart (`TapHome.IO.Ports`).

## Hidden or legacy interfaces

- `HttpApiCCU`: the HTTP API interface before the Packet Parser; offered only on Cores below protocol 66. `MessageHttpApiConfigRequest` is still the Packet Parser's config message.
- `TPLinkCCU` (debug mode only): TP-Link Kasa plugs on port 9999. `MessageTPLinkScanRequest {CcuId, Model}` finds them, and `MessageTPLinkConfigRequest` with `{"Devices":[{"IpAddress":"…","Type":"TPLinkSwitch","ExtraAttributes":{"DeviceName":"TPLink"}}]}` adds one (`AddTPLinkDevicePage`).
- `OwfsCCU` (1-Wire through OWFS, debug mode only, protocol 75): no settings; devices come from the long-running device scan.
- `NetAtmoCcuPage`, `HomegearCcuPage`: pages exist, but the add dialog no longer offers them.
