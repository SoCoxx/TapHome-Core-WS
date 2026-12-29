# MQTT: broker, Packet Parser MQTT modules, listener scripts

Tested live on 2026-12-13 with a Shelly Pro 3EM (Gen2) next to its existing HTTP Packet Parser module: broker add, user/password, delete; module, `RootTopic`, module login; listener scripts and `MQTTPUBLISH`. Every request below was taken from the decompiled app (`AddCcuDialog`, `MqttCcuPage`, `PacketParserCommunicationHelper`, `TemplatesHelper`, `PacketParserModulePage`) and sent exactly as the app sends it.

**Core 2026.1:** repeated on 2026-12-29 on an empty Core. Everything works as described here, apart from the broker's port and the status of a module without a `RootTopic`, noted below.

## How the pieces fit

- **MQTT Broker** is an interface (CCU, model `MqttCCU`, shown as "MQTT Broker"). It runs a broker **on the Core itself**, by default on TCP 1883. Error 1500 `MqttServerStartFailed` belongs to it.
- **Packet Parser MQTT module** (model `PacketParserModuleMqtt`) is a module on the **Packet Parser** interface, not on the MQTT Broker interface. It is an MQTT *client*: `IpAddress`/`Port` point to a broker, which may be the Core's own or an external one.
- **Child devices** of that module (any `PacketParser*` model) each get a **listener script** (`ListenerScriptPacketParser`) that runs for every message the module receives.

## Add the MQTT Broker interface

```json
{"$type":"MessageAddCcuRequest","Model":"MqttCCU","Properties":{"Name":"MQTT Broker","PollInterval":"60"}}
```

That is all the app sends (`AddCcuDialog.GetProperties`). The reply is `MessageAddCcuResponse` with the new CCU. The Core fills `CcuProperties` `{TcpPort: "1883", ClientIdPrefix: null, User: null, Password: null}`, and the other clients get `MessageCcuUpdatedBroadcast`. The port accepts connections at once; a device that was retrying (the Shelly) connected within about 20 s.

- The broker then has **no authentication**: anything on the LAN can publish and subscribe.
- **More than one broker:** on Core 2025.2 `TcpPort` can be given in the add request (`"TcpPort":"1884"`) and the Core uses it. That's how a throwaway second broker was tested without touching the first. **Core 2026.1 ignores it there** and opens 1883, so set the port right after adding with `MessageUpdateCcuPropertiesRequest`. When 1883 is already taken by the first broker, this has not been tried.

### User and password (tested)

The app stores only a hash. `MqttCcuPage.OnPasswordElementPasswordChanged` sends `Password.PasswordHashWithSalt(pwd, 2, "SESVr2e+TSDk")`: SHA-512 applied twice to the UTF-8 bytes of `pwd + "SESVr2e+TSDk"`, as lowercase hex. It sends only the changed keys:

```json
{"$type":"MessageUpdateCcuPropertiesRequest","CcuId":<broker>,"Properties":{"User":"<user>","Password":"<hash>"}}
```

```js
let b = Buffer.from(pwd + 'SESVr2e+TSDk', 'utf8');
for (let i = 0; i < 2; i++) b = crypto.createHash('sha512').update(b).digest();
const hash = b.toString('hex');
```

- **Takes effect at once.** In the test the reply was Ok, and from then on the broker refused anonymous and wrong-password logins with CONNACK rc=4. The right user and plain-text password were accepted.
- **Connected clients are dropped.** They have to be given the credentials (see the next section and the Shelly notes below).
- **Turning it off:** send `{"User":"","Password":""}`. Anonymous logins work again at once, and clients that still send credentials are accepted too. The CCU then holds `""` instead of the original `null`, with the same effect.

### Delete the interface (tested)

```json
{"$type":"MessageDeleteCcuRequest","CcuId":<id>}
```

This is what `CcuCommunicationHelper.DeleteCcu` sends. In the test, deleting a TEST broker on port 1884 answered `MessageGenericResponse` Ok. Its port closed within seconds, the other broker and its clients kept running, and the diff showed no trace of it. Check first that no module points at the broker; the app doesn't link modules to it, since they only know its IP and port.

## Add a Packet Parser MQTT module

The app adds every Packet Parser module and device with `MessageHttpApiConfigRequest` (the same message as the HTTP API interface), not with `MessageAddDeviceRequest`. `ConfigJson` is a `TemplateConfiguration` serialized by System.Text.Json: PascalCase names, null values left out, `ProtocolVersion` 66 (the app checks the Core supports 66; older Cores get an `HttpApiCcuConfig` instead).

```json
{"$type":"MessageHttpApiConfigRequest","CcuId":<Packet Parser CCU>,"ConfigJson":"{\"ProtocolVersion\":66,\"Modules\":[{\"Name\":\"<name>\",\"Id\":0,\"Model\":\"PacketParserModuleMqtt\",\"HardwareParentId\":0,\"CategoryId\":\"00000000-0000-0000-0000-000000000000\",\"ZoneId\":\"00000000-0000-0000-0000-000000000000\",\"DeviceProperties\":{\"IpAddress\":\"<broker ip>\",\"StayConnected\":\"False\",\"Port\":\"1883\"}}],\"Id\":\"00000000-0000-0000-0000-000000000000\"}"}
```

- The app names the module `PacketParserModule-mqtt` (renamed later); passing the real name directly works.
- `StayConnected` is `False` for MQTT (`PacketParserHelper.GetProtocolCanStayConnected` is true only for tcp/udp/ftp); `Port` is the protocol default, 1883 for mqtt.
- The reply is `MessageHttpApiConfigResponse` with `AddedDevices`. The Core fills the rest: `RootTopic: ""`, `ClientId: ""`, `ListenerScriptPacketParser: null`, `ReadScriptPacketParser: null`, `InternalPollInterval: "5000"`, `User`/`Password` null, and `SerialNumber` `PacketParser--<8 hex>`.
- A new module shows `DeviceStatus` 256 (1 error) until `RootTopic` is set, and again whenever it can't connect or log in. Its child devices then go to NaN with `DeviceStatus` 256. On Core 2026.1 a module without a `RootTopic` shows `DeviceStatus` 0 and no error, so check the property itself when nothing arrives.
- **Broker login:** the module's `User`/`Password` properties hold the **plain-text** password the client sends; it is not hashed. The app's module page has no field for them. The Core stores them as given, readable by every app user with config access.
  - In the test, `MessageUpdateDevicePropertiesRequest {"User":"…","Password":"…"}` reconnected the module within about 20 s.
  - `{"User":null,"Password":null}` restores the original state; the encoder sends a key without a value. `MessageGetDeviceErrorsRequest` doesn't help here: the Core answers ErrorCode 6 "Doesn't support new device errors."

### RootTopic is the subscription filter

**`RootTopic` is subscribed literally.** Set it to a filter with a wildcard, e.g. `shellypro3em-<mac>/#`, with the ordinary property request:

```json
{"$type":"MessageUpdateDevicePropertiesRequest","DeviceId":<module>,"DeviceName":"<name>","DeviceProperties":{"RootTopic":"<prefix>/#"}}
```

What happened in the test:

| `RootTopic` | Result |
|-------------|--------|
| empty | Nothing arrives and the module error stays. |
| the bare prefix | The module error clears, but no message arrives: nothing is published on exactly that topic. |
| `prefix/#` | Messages arrive within seconds (after the change about 0.5 s on 2025.2 and 5 s on 2026.1). |

The scripts see the **full** topic (`<prefix>/status/em:0`), not one relative to `RootTopic`. The property `ListenerTopicFiltersSerialized` appears in the app's template export list, but the app has no editor for it and the Core didn't create it; it was not needed.

## Add child devices with listener scripts

Use the same message, with `Devices` instead of `Modules` and `HardwareParentId` set to the module's id. This is what `PacketParserCommunicationHelper.AddDevice` sends. Several devices can go in one request, and the listener script can go straight into `DeviceProperties` (`\r\n` line breaks):

```json
{"ProtocolVersion":66,"Devices":[{"Name":"<name>","Id":0,"Model":"PacketParserElectricityMeter","HardwareParentId":<module>,"CategoryId":"0000…","ZoneId":"0000…","DeviceProperties":{"ListenerScriptPacketParser":"<script>"}}],"Id":"0000…"}
```

Models (`TemplatesHelper.DeviceTypeToModel`):
- `PacketParserSwitch`, `PacketParserDimmer`, `PacketParserThermostat`, `PacketParserMultiValueSwitch`, `PacketParserTemperatureSensor`, `PacketParserElectricityMeter`, `PacketParserReedContact`, `PacketParserVariable`, `PacketParserPushButton`
- `PacketParserSlide`, `PacketParserHSBLight`, `PacketParserWhiteLight`, `PacketParserAnalogInput`, `PacketParserBlind`, `PacketParserMultiStateSensor`, `PacketParserGenericSensor`, `PacketParserUniversalController`

The new devices start with NaN values and `DeviceStatus` 256 until their first message. Changing a listener script later is an ordinary script-property update (writing.md, "Script properties").

## Listener scripts

- **`RECEIVEDMSG`** holds the message.
  - Fields: `TOPIC` (full topic), `PAYLOAD` (a blob), `LENGTH`, `PROTOCOL` (`"mqtt"`), `CLIENTID`, and `CONTENTTYPE`, `PAYLOADFORMAT`, `EXPIRY`, `DUP` (always empty according to the app's own comment).
  - `PARSEJSON(RECEIVEDMSG.PAYLOAD, "key", true)` reads the blob directly. `TOSTRING(RECEIVEDMSG.PAYLOAD)` gives the text.
  - The legacy `RECEIVEDBYTES` (JSON string with Topic and Payload) still works. The app's comments advise against it (garbage collection) and it is `null` in the debugger when unused.
- **Every device's listener runs for every message under `RootTopic`.** Check the topic first and do nothing otherwise.
- **The value variables** are the usual abbreviations (`ValueLogTypeAbbreviations`): `Ed` power (kW) and `To` energy (kWh) on an electricity meter, `Va` variable, `St` switch, `Te` temperature, `Hu` humidity, `Le` dimmer level, `Mu` multi-value state, `Rc` reed contact, `Se` set point.
- **Check the script first** with `script-check.mjs <file> --vars Ed,To`: it accepts `RECEIVEDMSG.*`.
- **The debugger** works with `ScriptKey: "ListenerScriptPacketParser"`. It shows each run's steps: `RECEIVEDMSG` with the payload as a byte array, plus every variable. "no last run recorded" means no message has reached the device yet, so check `RootTopic` first.
- **Sending** is `MQTTPUBLISH(topic, data)` (`MqttPublishFunction`), in a write script of a device under a Packet Parser MQTT module.
  - `data` must be a string (sent as ISO-8859-1 bytes) or a `uint8` collection; a number fails. Convert with `TOSTRING` first.
  - The topic is used as given: it is **not** prefixed with `RootTopic` and doesn't need to match it.
  - The function needs Core protocol 66.
  - Tested: a `PacketParserSwitch` with this `WriteSwitchStateScriptPacketParser`. `control.mjs <id> switch true|false` published `on`/`off` on `taphome-test/switch` within a second, as `mqtt-sub.mjs 'taphome-test/#'` showed. The script can go into `DeviceProperties` when the device is created, like a listener script.

```
IF St
    MQTTPUBLISH("taphome-test/switch", "on");
ELSE
    MQTTPUBLISH("taphome-test/switch", "off");
END
```

Tested example: electricity meter plus voltage variable, values identical to the HTTP module's:

```
VAR topic := RECEIVEDMSG.TOPIC;
IF topic = "shellypro3em-<mac>/status/em:0"
    Ed := TODOUBLE(PARSEJSON(RECEIVEDMSG.PAYLOAD, "total_act_power", true)) / 1000;
ELSEIF topic = "shellypro3em-<mac>/status/emdata:0"
    To := TODOUBLE(PARSEJSON(RECEIVEDMSG.PAYLOAD, "total_act", true)) / 1000;
END
```

## Debugging

- `node probe/mqtt-sub.mjs '<prefix>/#' 30 [--user u --pass p]` subscribes to the Core's broker and prints what really arrives (read-only).
  - If the device publishes there but the TapHome device stays NaN, the problem is the module: `RootTopic`, or the module is not connected (`DeviceStatus` 256).
  - If nothing arrives, the problem is the publisher: its MQTT settings, or the broker.
- `find.mjs <module> <devices>` shows the values; the listener debugger shows which topics ran.

## Shelly Gen2/Gen3 as a publisher

- **Configuration:** `POST http://<shelly>/rpc` `{"id":1,"method":"MQTT.SetConfig","params":{"config":{"enable":true,"server":"<core>:1883","status_ntf":true}}}`. The reply is `restart_required: true`, so follow with `/rpc/Shelly.Reboot` (about 10 s offline; its HTTP polling misses a few cycles). `MQTT.GetStatus` then shows `connected`.
- **Broker login:** `MQTT.SetConfig {"user":"…","pass":"…"}`. It also replies `restart_required`, but the Shelly reconnected with the new credentials within about 20 s without a reboot. `{"user":null,"pass":null}` clears them.
- **Topic prefix** defaults to the device id (`shellypro3em-<mac>`). A Shelly has a single MQTT connection.
- **Topics** (Pro 3EM):
  - `<prefix>/status/em:0`: the `EM.GetStatus` JSON, on change, a few times a minute.
  - `<prefix>/status/emdata:0`: the `EMData.GetStatus` JSON, about once a minute.
  - `<prefix>/events/rpc`: `NotifyStatus` deltas.
  - `<prefix>/online`: `true`, retained.
- `status_ntf` ("Generic status update over MQTT") is what publishes the `status/*` topics. Without it there are only `events/rpc` deltas.
