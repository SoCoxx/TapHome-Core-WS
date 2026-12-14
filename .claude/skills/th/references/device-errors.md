# Device error codes

A device reports problems as device errors. Each has a code (`DeviceErrorCode`), a severity (`DeviceErrorSeverity`: 1 Info, 2 Warning, 3 Error) and optional specifiers. The device's `DeviceStatus` value counts them (`reading.md`, "Device status"). The table below gives every code from the app 2026.1.42766 model with the text the app shows (`DeviceErrorCodeExtensions` and the app's translations, Slovak and English). Where the text column is empty, the app shows the code's name itself, e.g. `ModbusIllegalDataAddress`.

## Reading them

- **The list.** `MessageGetDeviceErrorsRequest {DeviceId}` returns the device's current errors; `why.mjs` prints them. On a protocol-89 Core a Modbus child device answered with a list (empty when it had none), while a TapHome Bus module and a Modbus or Packet Parser module answered `MessageGenericResponse` ErrorCode 6, "Doesn't support new device errors" (tested 2026-12-14). For those, read the counts in `DeviceStatus` and the module diagnostics in `reading.md`.
- **Specifiers** narrow an error down. The app shows them after the text:
  - `Area`: Initialization, Reading, Writing, ErrorReading. The app shows them as "Inicializácia", "Čítanie", "Zápis" and "Chyba čítania". A Modbus read error carries Reading.
  - `ValueLogType`: which value failed, e.g. the error is only on `RealTemperature`.
  - `UserErrorCode`: the number given to a script's `ADDERROR(code, text)`, shown as "Kód: n".
  - `Terminal`: the module terminal (type in the low 16 bits, number in the high 16 bits; KNX shows "DP n").
  - `ConflictingDevices`: device ids.
- **`Custom` (-1)** carries its own text (`CustomText`). Scripts raise it with `ADDERROR` / `ADDWARNING` / `ADDINFO` (`writing.md`, "Scripts"); `ModuleErrorNotImplemented` (199) also carries a text, e.g. the exception message of a Modbus transport failure.
- **Modbus codes and NaN:** which communication result becomes which code, and when the value turns NaN, is in `core-engine.md`.
- **Notifications on errors:** a DeviceStatusNotification rule (`smart-rules.md`) notifies when a device gets an error and when it clears.

## Codes

| Code | Name | App text (sk) | App text (en) |
|---|---|---|---|
| -1 | `Custom` |  |  |
| 1 | `MissingTemperatureSensor` | Chýba teplotný senzor. | Missing temperature sensor. |
| 2 | `TemperatureSensorInError` | Teplotný senzor v chybe. | Temperature sensor in error. |
| 3 | `TemperatureSensorInWarning` | Meranie teploty môže byť ovplyvnené problémom s modulom | Temperature measurement can be affected by module problem |
| 4 | `TemperatureSensorInInfo` | Meranie teploty môže byť ovplyvnené problémom s modulom | Temperature measurement can be affected by module problem |
| 5 | `CommunicationTimeout` |  |  |
| 6 | `CommunicationWithErrors` | Komunikácia s chybami | Communication with errors |
| 7 | `CouldNotEstablishConnection` | Nepodarilo sa nadviazať spojenie | Could not establish connection |
| 10 | `ModuleCommunicationError` | Chyba komunikácie | Communication error |
| 11 | `DeviceNotConfigured` | Zariadenie nie je nakonfigurované | Device is not configured |
| 12 | `DeviceDamaged` |  |  |
| 13 | `PushButtonWasPressedForMoreThan1Minute` | Tlačidlo bolo stlačené dlhšie ako 1 minútu | Push button was pressed for more than 1 minute |
| 14 | `BlindSlideIsStuck` | Žalúzia / roleta je zaseknutá | Blind / slide is stuck |
| 15 | `DeviceStopCommunicating` | Komunikácia s modulom zlyhala. | Communication with module failed. |
| 16 | `GatewayCommunicationError` |  |  |
| 17 | `DatabaseError` | Chyba databázy – konfiguračné zmeny sa nedajú uložiť. Kontaktujte podporu a nevypínajte ani nereštartujte riadiacu jednotku. | Database error - Unable to save configuration changes. Please contact support and do not turn off or restart the control unit. |
| 18 | `ChildDimmerFailed` |  |  |
| 19 | `UnableToSetHwValue` |  |  |
| 20 | `DeviceStartFailed` | Zariadenie zlyhalo pri spustení | Device failed to start |
| 21 | `DeviceRequiredDevicesNotConfigured` | Požadované zariadenia nie sú nakonfigurované | Required devices not configured |
| 22 | `DeviceRequiredDevicesNotStarted` | Požadované zariadenia sa nespustili | Required devices did not start |
| 23 | `DeviceRequiredDeviceConfigNotOk` | Skontrolujte konfiguráciu prepojených zariadení | Check configuration of linked devices |
| 100 | `ModuleErrorCpuOverHeated` | CPU je prehriaty | CPU overheated |
| 101 | `ModuleErrorVccOutOfRange` | VCC mimo rozsahu | VCC out of range |
| 102 | `ModuleErrorVcc24OutOfRange` | VCC 24VDC mimo rozsahu | VCC 24VDC out of range |
| 103 | `ModuleErrorAmbientTemperatureTooHigh` | Teplota okolia je príliš vysoká | Ambient temperature too high |
| 104 | `ModuleErrorMainSupply` | Hlavné napájanie odpojené | Main power supply disconnected |
| 105 | `ModuleWasRestarted` | Modul bol reštartovaný | Module was restarted |
| 106 | `ModuleCPUTemperature50Dg` | Teplota procesora je vyššia ako 50 ℃ | CPU temperature is over 50℃ |
| 107 | `ModuleCPUTemperature60Dg` | Teplota procesora je vyššia ako 60 ℃ | CPU temperature is over 60℃ |
| 108 | `ModuleErrorMainSupplyFrequency` | Nepripojené AC napájanie alebo frekvencia napájania je mimo rozsahu 50 / 60Hz | AC power not connected or power frequency out of range 50 / 60Hz |
| 109 | `ModuleErrorArefOutOfRange` | NTC AREF je mimo rozsahu | NTC AREF out of range |
| 199 | `ModuleErrorNotImplemented` |  |  |
| 200 | `DigitalOutputOverHeated` | Digitálny výstup je prehriaty. | Digital output overheated. |
| 201 | `DigitalOutputOverCurrent` | Digitálny výstup prekročil prúdový limit. | Digital output current limit exceeded. |
| 202 | `DigitalOutputNoOutputVoltage` | Digitálny výstup bez výstupného napätia. Skontrolujte istič. | Digital output without output voltage. Check the breaker. |
| 203 | `DigitalOutputNoCurrentDriven` | Digitálny výstup bez prúdu. | Digital output without current. |
| 204 | `DigitalOutputUnableToSwitchOff` |  |  |
| 205 | `DigitalOutputTooManyCycles` | Bolo zistené nadmerné cyklovanie digitálneho výstupu (viac ako 288 cyklov za deň, alebo v priemere 2 cykly za 10 minút), čo môže viesť k skráteniu životnosti relé. | Excessive cycling of the digital output (more than 288 cycles per day, or on average 2 cycles per 10 minutes) has been detected, which can lead to a shortened relay lifespan. |
| 206 | `DigitalOutputTooManyCyclesInfo` | Bolo zistené nadmerné cyklovanie digitálneho výstupu (viac ako 144 cyklov za deň alebo v priemere 1 cyklus za 10 minút), čo môže viesť k skráteniu životnosti relé. | Excessive cycling of the digital output (more than 144 cycles per day, or on average 1 cycle per 10 minutes) has been detected, which can lead to a shortened relay lifespan. |
| 207 | `DigitalOutputFwConfigMismatch` | Zistil sa nesúlad konfigurácie zariadenia. Prekonfigurujte zariadenie na konfiguračnej stránke modulu a reštartujte riadiacu jednotku.\nAk problém pretrváva, požiadajte o pomoc podporu. | Device configuration mismatch detected. Please reconfigure the device in module configuration page and restart the core unit.\nIf the problem persist, contact support for assistance. |
| 300 | `UniversalOutputOverHeated` | Univerzálny výstup je prehriaty. | Universal output overheated. |
| 301 | `UniversalOutputOverCurrent` | Univerzálny výstup prekročil prúdový limit. | Universal output current limit exceeded. |
| 302 | `UniversalOutputNoCurrentDriven` | Univerzálny výstup bez prúdu. | Universal output without current. |
| 303 | `UniversalOutputFwConfigMismatch` | Zistil sa nesúlad konfigurácie zariadenia. Prekonfigurujte zariadenie na konfiguračnej stránke modulu a reštartujte riadiacu jednotku.\nAk problém pretrváva, požiadajte o pomoc podporu. | Device configuration mismatch detected. Please reconfigure the device in module configuration page and restart the core unit.\nIf the problem persist, contact support for assistance. |
| 340 | `UniversalInputDisconected` | Univerzálny vstup odpojený. | Universal input disconnected. |
| 341 | `UniversalInputShortcuted` | Skrat na univerzálnom vstupe | Short circuit on universal input |
| 342 | `UniversalInputOutOfRange` | Univerzálny vstup je mimo rozsahu. | Universal input out of range. |
| 343 | `UniversalInputChangesTooOften` | Univerzálny vstup sa mení príliš často. | Universal input changes too often. |
| 344 | `UniversalInputNotConnectedToRef` | Skontrolujte, či je senzor pripojený ku svorke AREF | Check that the sensor is connected to the AREF terminal |
| 380 | `WiegandCommunicationError` | Chyba komunikácie Wiegand | Wiegand communication error |
| 381 | `ZC3ConfigurationUpdateRequired` | Vyžaduje sa synchronizácia modulu | Module synchronization is required |
| 382 | `CleaningModeActive` | Režim čistenia je aktívny | Cleaning mode is active |
| 400 | `ZigBeeCommunicationError` | ZigBee komunikačná chyba. | ZigBee communication error. |
| 401 | `ZigBeeBatteryRemainingCapacityLow` | Zostávajúca kapacita batérie zariadenia ZigBee je nízka. | The remaining battery capacity of the ZigBee device is low. |
| 402 | `ZigBeeBatteryRemainingCapacityCrytical` | Zvyšná kapacita batérie zariadenia ZigBee je kritická. Vymeňte batériu. | The remaining battery capacity of the ZigBee device is critical. Replace the battery. |
| 403 | `ZigBeeNotInitilized` | ZigBee nebol inicializovaný. Počkajte najmenej 15 sekúnd. Ak táto chyba pretrváva, skontrolujte nastavenia. | ZigBee not initialized. Wait at least 15 seconds. If this error persists, check the settings. |
| 404 | `ZigBeeDeviceNotSupportCCT` | Zariadenie ZigBee nepodporuje teplotu farieb | The ZigBee device does not support color temperature |
| 500 | `LGACUndefinedPort` | Nedefinovaný port | Undefined port |
| 501 | `LGACUnableToOpenPort` | Port sa nepodarilo otvoriť | Unable to open port |
| 502 | `LGACUnableToStartApi` | Nedá sa spustiť | Unable to start |
| 503 | `LGACNoMesssageReceived` | Žiadna správa nebola prijatá | No message received |
| 504 | `LGACSplitUnitCheckSumError` | Chyba kontrolného súčtu split jednotky | Split unit check sum error |
| 505 | `LGACSplitUnitAddressMismatch` | Chyba adresy split jednotky | Split unit address error |
| 506 | `LGACSplitUnitNoResponse` | Split jednotka nereaguje | Split unit unresponsive |
| 507 | `LGACUnknownMode` | Neznámy režim split jednotky. Nastavuje sa predvolená hodnota. | Unknown split unit mode. Setting default value. |
| 508 | `LGACUnknownFanLevel` | Neznáma úroveň ventilátora. Nastavuje sa predvolená hodnota. | Unknown fan level. Setting default value. |
| 509 | `LGACDeviceCommunicationError` | Chyba komunikácie | Communication Error |
| 600 | `FormulaParseError` | Chyba syntaxe skriptu | Script syntax error |
| 601 | `FormulaLiteralWrongArgument` | Funkcia skriptu: nesprávny argument | Script function: wrong argument |
| 602 | `FormulaRuntimeException` | Chyba skriptu | Script error |
| 680 | `MeterTotalConsuptionDecreased` | Hodnota klesá | Value decreases |
| 681 | `MeterChildDeviceMissingObsolete` |  |  |
| 682 | `MeterChildDeviceFailed` |  |  |
| 700 | `ModbusGenericException` |  |  |
| 701 | `ModbusIllegalFunction` |  |  |
| 702 | `ModbusIllegalDataAddress` |  |  |
| 703 | `ModbusIllegalDataValue` |  |  |
| 704 | `ModbusSlaveDeviceFailure` |  |  |
| 705 | `ModbusIAcknowledge` |  |  |
| 706 | `ModbusSlaveDeviceBusy` |  |  |
| 707 | `ModbusNegativeAcknowledge` |  |  |
| 708 | `ModbusMemoryParityError` |  |  |
| 710 | `ModbusGatewayPathUnavailable` |  |  |
| 711 | `ModbusGatewayTargetDeviceFailedToRespond` |  |  |
| 750 | `ModbusTransportError` | Chyba prenosu Modbus | Modbus transport error |
| 800 | `PacketParserGenericException` |  |  |
| 801 | `PacketParserResponseTooLong` |  |  |
| 900 | `KnxDataPointNotValid` | Údaje KNX momentálne nie sú k dispozícii | KNX data are currently not available |
| 901 | `KnxDataPointWrongLength` | Definícia KNX údajov nezodpovedá získaným údajom | The definition of KNX data does not correspond to the obtained data |
| 902 | `KnxModuleNotInitialized` | Interná komunikácia modulu KNX je prerušená. Skontrolujte napájanie zbernice KNX. | The internal communication of the KNX module is interrupted. Check the KNX bus power supply. |
| 903 | `KnxModuleCommunicationError` | Komunikácia s bránou KNX je momentálne nedostupná | Communication with KNX gateway is currently unavailable |
| 904 | `KnxCCUStartFailed` | Chyba CCU | CCU error |
| 1000 | `PresenceCalibrationRequired` | Vyžaduje sa kalibrácia modulu | Module calibration is required |
| 1100 | `TPLinkCCUStartFailed` | Chyba CCU | CCU error |
| 1200 | `DaikinACCCUCommunicationError` | Chyba komunikácie | Communication Error |
| 1201 | `DaikinACDeviceCommunicationError` | Chyba komunikácie | Communication Error |
| 1300 | `SIPDoorbellApiError` | Chyba CCU | CCU error |
| 1400 | `TapHomeProtocolCCUFailed` | Chyba CCU | CCU error |
| 1401 | `TapHomeProtocolDeviceTimeout` |  |  |
| 1402 | `TapHomeProtocolDeviceBadResponse` |  |  |
| 1500 | `MqttServerStartFailed` | Chyba CCU | CCU error |
| 1600 | `VirtualGroupChildDeviceMissingObsolete` |  |  |
| 1601 | `VirtualGroupChildDeviceError` | Chyba podradeného zariadenia skupiny | Group child device error |
| 1602 | `VirtualGroupCircularReferencesError` | Chyba cyklických odkazov skupiny | Group circular references error |
