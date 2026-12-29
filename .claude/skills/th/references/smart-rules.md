# Smart rules

The shapes here are those of a Core up to protocol 89. For Core 2026.1 see `new-core.md` first.

## Where they are

`MessageReconnectResponse.SmartRules` is a list of serialized `TriggerModel` blobs (base64 in `out/reconnect.json`). Decode each one with `dec.message(buf, 'TriggerModel')`. Some are `IsDeleted` tombstones: the app hides them, and the Core reuses their ids for new rules.

`export.mjs` writes:
- `smartrules.txt`: one readable block per rule, e.g. `LongPushActions -> <id> "<device>": Off SwitchState`, plus the condition with its variables and full formula
- `smartrules.json`: an index of the rules
- `smartrules-by-device.json`: for each device, the rules where it is an input, a condition or an output
- `smartrules/<id>-<name>.json`: the full decoded rule; scripts and formulas are also saved as `.txt`

## `TriggerModel` fields

| Field | Content |
|---|---|
| 1 `Id`, 2 `TriggerTypeId`, 3 `Name`, 4 `Version`, 5 `IsEnabled`, 6 `IsDeleted`, 7 `ChangesetId` | `Version` comes from the reconnect's `TriggerVersions[typeId]` |
| 8–11 limiting condition | `LimitingConditionTypeId`, version, `IsLimitingConditionEnabled` (the condition's "active" toggle), `LimitingConditionParameters` |
| 12 `TriggerParameters` | type-specific, e.g. `PushButtonTriggerParameters {PushButtonIds, PushActions, LongPushActions, DoubleClickActions, TrippleClickActions}` |
| 13 `TriggerInputs` | devices whose change wakes the rule. **Filled in by the Core** |
| 14 `LimitingConditionInputs` | devices the condition reads. **Filled in by the Core** |
| 15 `Priorities` | `{outputDeviceId: priority}`. **Filled in by the Core** for new outputs, e.g. 102 when another rule already has 101 for the same output |

## Limiting conditions

A rule acts only while its condition holds.

| `LimitingConditionTypeId` | Parameters | Meaning |
|---|---|---|
| 1 Formula | `InputVariables[] {DeviceId, ValueLogType, Abbreviation}`, `EvaluationFormula` | the rule acts while the formula returns TRUE |
| 2 Time | `NonLimitingTimeStart`, `NonLimitingTimeEnd` (TimeSpan; may pass midnight) | the rule acts inside the window |
| 3 Multi-value switch | `MultiValueSwitchId`, `IsValue0Limiting`, … | the rule acts **only** at the marked values |
| 4 Switch | `SwitchId`, `IsOffValueLimiting`, `IsOnValueLimiting` | the rule acts **only** in the marked state |

**The `Is…Limiting` names mean the opposite of what they say.** `true` marks a state in which the rule is allowed to act; every unmarked state blocks it, and nothing marked blocks it always. Seen live with a Switch condition: with `IsOffValueLimiting` the rule ran while the switch was off and let go when it was switched on. The Core's multi-value condition is written the same way (from its source).

A typical pattern: several rules drive the same output, each gated by a formula on a mode or presence device, so that exactly one of them is unblocked at a time. The live status (`LimitedByCondition`) comes from `MessageGetAffectingObjectsInfoRequest` (see reading.md). Read each formula in `smartrules.txt` and compare it with the input devices' current values.

## Actions

`ActionModel {ActionType: DeviceAction | NotifyAction, Parameters}`. A device action, written the way the app writes it (copy this shape):

```json
{ "ActionType": "DeviceAction", "Parameters": { "$type": "DeviceActionParametersV1",
  "ValueLogTypeValueRequests": [ { "ActionType": "Off", "ValueLogType": "SwitchState", "Parameters": {}, "ForceOneTimeOnly": true } ],
  "OutputDeviceId": 123 } }
```

- **Request `ActionType` values:** `On`, `Off`, `Toggle`, `SetValue` (with `Parameters.DoubleParameters.Value`), `PerformClick`, `NextValue`, ….
- **`TimingParameters`** hold the PWM pulse, fade and delay. Tested live 2026-12-14 on a TEST push button and switch:
  - **"On for N seconds, then off"** is a single PWM cycle, as the app's own rules do it: `ActionType` `SetValue`, `TimingParameters {"$type":"PWMTimingParameters", PulseWidthMs: <on + off ms>, PWMValue: <on ms / PulseWidthMs>, NumberOfCycles: 1, OnParameters: {DoubleParameters: {Value: 1}}, OffParameters: {DoubleParameters: {Value: 0}}, DelayMs: 0}`, `ForceOneTimeOnly: true`. With 21000 ms and 20000/21000 the switch went on at the press and off exactly 20 s later (log: `[App] rule …`).
  - **`DurationTimingParameters` does not switch back.** An `On` with `DurationMs` 60000 holds the request for 60 s and then releases it; the switch stayed on afterwards. Use it to hold a value against other rules for a while, not as a pulse.
  - While a timed action runs, the device carries it in `Timers` (see reading.md, "Running timers").
- **Push notification** (`ActionType` `NotifyAction`, from protocol 30 in most action lists, see below).

### Push notifications (`NotifyAction`)

On a protocol 89 Core the app writes `NotifyActionParametersV1` into an action list (`NotificationActionPageV1`); from protocol 90 it uses `NotifyActionParameters` (field `NotifyActionParameters`), which adds `ContentGenerator` Script with `TitleScript`/`MessageScript`. The V1 shape, tested live 2026-12-14:

```json
{ "ActionType": "NotifyAction", "Parameters": { "$type": "NotifyActionParametersV1", "Type": "notify",
  "Title": "…", "Message": "…", "ReceiverUserIds": ["<user guid>"] } }
```

- **Receivers:** `ReceiverUserIds` (user ids from `MessageGetUsersListRequest`), `ReceiverGroupIds` (-1 users, -2 administrators, -3 service) and `ReceiverDeviceIds` (client devices). Leave empty lists out; protobuf-net doesn't send them, and the encoder's decode-back check fails otherwise. Address a test notification to the user's own account only.
- **Delivery:** the notification reached the receiver's TapHome app (a Windows toast of the desktop app) within seconds, shown as `<location name>: <Title>` with `Message` below. The sending session (local admin, not a receiver) got no `MessagePushNotificationBroadcast`; that broadcast goes only to the receivers' sessions.
- **Script variables (protocol 90, from the app's source, not tested).** `TitleScript` and `MessageScript` are scripts that return a text, e.g. `"Open: " + SensorNames`. Besides devices they can use:
  - `SmartRuleName`, `LocationName`: everywhere
  - `TriggerName`: Equation true/false (the device that woke the rule)
  - `CardName`, `DeviceName`: Access lists
  - `DeviceName`: DeviceStatusNotification-like lists with a trigger device
  - `SensorNames`: alarm rules; `NumberOfSensors` too in the open-window notification
  - `AlarmPhaseName`, `SensorNames`: a phase of the Alarm rule

  On protocol 89 there are no scripts; only the Alarm rule replaces `$SENSORS$` in the plain texts (`rule-types.md`, type 2).
- **Where the app offers it** (`AllowAddingNotifications`): Equation true/false, Switch, DailySchedule, MultiValueSwitch values, Access, DoorBell, AlarmState and DeviceStatusNotification lists, most from protocol 30.
- **Tested:** an Equation rule (`Va > 5;`, TrueActions = one NotifyAction) sent it when the variable went 0 → 6; a DeviceStatusNotification rule (type 7, `DeviceStatusNotificationSmartRuleParametersV12` Version 12, `TriggerDeviceIds`, `ErrorActions`/`OkActions` each one NotifyAction) sent "error" when a TEST thermostat lost its sensor (`DeviceStatus` 256) and "ok" when the sensor was linked again. The app's V12 editor sets only the device list and the two action lists. This is how to get "tell me when module X fails": a DeviceStatusNotification rule on the module.
- **Repeats:** an Equation rule notifies on every false → true transition. Three re-fires within 1.5 min (same text twice, then a changed `Message`) all arrived; there is no de-duplication by text. The Core sends it once per state of the rule and throttles it to 10 per rule and action per hour (`core-engine.md`). Check the transition with the script debugger (`MessageGetScriptLastRunValuesRequest` with `ObjectIdType` `SmartRule`): each run shows `result` and the previous `LastState`. Two earlier re-fires of the same test did not show as a toast although the variable changed; whether they were evaluated or lost in Windows' notification center is unknown, so verify with the debugger rather than only by the toast.
- **Muted in the app:** from app 2026.1.42766 a user can mute a location's notifications in the app (`PushNotificationMuteHelper`). That hides the types `notify` (a rule's notification) and `simpleAlarm` on that device only; the Core still sends them. Check this first when one person gets nothing.
- **When unsure,** copy from an existing rule in `out/config/smartrules/` that does something similar.

Rule types seen so far:
- PushButton
- PushButtonBlindControl
- DailySchedule (the start can be Sunset)
- Switch (`OnActions`/`OffActions`)
- CountdownTimer, Access, KeepDefaultValues, WeekSchedule
- Evaluation (a formula with true/false actions)
- Script, Link, LightingTimer, MultiValueSwitch, MultiValueSwitchLightSceneSequence, PushButtonDimming

Behaviour verified live:
- A long press does **not** fire the short-press `PushActions`.
- `TriggerInputs` stays `ButtonPressed: [button]` for long presses too.

## How the Core decides an output (verified live)

**First check the output's manual-override setting.** `ManualChangeTimeout` on the device (Core 2026.1: one of seven modes; see `rule-types.md`, `device.mjs` shows either) decides whether a one-time action (a button press, the app, the API) can win against a rule that holds the output:
- **`0`, "manual changes not allowed".** The holder puts its value back at once, whatever the priorities. Nothing appears in the device log, so the press looks as if it did nothing. Verified on a light held by a LightingTimer and by a KeepDefaultValues rule: a PushButton rule with priority 100 lost against a holder with 95.
  - The press is also lost when the same press flips the input of the holder's limiting condition. The holder lets go only after the action has already lost, and the order of actions doesn't help.
- **`-2`, the Core's default for every device** (set in the `Device` constructor, not only for virtual devices; on a live Core most real devices had -2 and the rest 0). The one-time action puts the device into manual mode: the log shows `OperationMode=1 [DontCare]` by the pressing rule. The manual value stays until a rule produces a new automatic value, and then the log shows `OperationMode=2`. Verified on virtual switches and variables.
- **Holders.** Every rule whose action list is hold-only, plus "hold or one-time" actions without `ForceOneTimeOnly`, keeps requesting its value while in that state. LightingTimer, KeepDefaultValues and Switch `OnActions`/`OffActions` all hold.
- **Letting go.** A holder that becomes limited lets go at once, and the next holder in priority order takes over. A KeepDefaultValues rule switches the output to its default immediately.

**Ways to let a button win against automation:**
- **Simplest.** Set the output's manual override to `-2` ("until the next automatic change") or to a time. The app's device page has it under "Manuálne ovládanie". Writing it is a tested write (`writing.md`, "Manual override").
- **Without touching the device setting (verified).** Don't let the button act on the output directly.
  - The button sets virtual switches, which accept manual changes.
  - Holding rules drive the output. For example, a Switch rule "virtual switch On → output On" outranks a KeepDefaultValues rule. A "manual off" virtual switch in the automation rule's limiting condition makes that rule let go.
  - For a toggle, use two PushButton rules on the same buttons with opposite conditions on the output's own state (`St = 0` / `St = 1`). The condition is evaluated at press time, so exactly one of them fires.
  - Reset the virtual switches from the event that should give control back to the automation.

**Switch rules.**
- **Storing a Switch rule (create or edit) makes the Core evaluate it once at once.** The actions for the input's current state run immediately. Check what they do before you push.
- A later one-time action from a higher-priority rule overrides a Switch rule's hold on an output that accepts manual changes.

**Operation mode.**
- Devices have an `OperationMode`: 1 Manual, 2 Automatic.
- A one-time action can also request Automatic explicitly: the app's "Nastaviť operačný mód na A", stored as `DeviceActionParameters.OperationMode: Automatic`. Tested live (see `rule-types.md`).

**LightingTimer (`TriggerTypeId` 39).**
- `ActiveActions` are hold-only. `MotionSensorIds` can be any binary input, e.g. a reed contact.
- Its buttons are `PushButtonIds` plus per-press dictionaries `ShortPressActions` / `LongPressActions` / `DoubleClickActions` / `TrippleClickActions`, each mapping `{buttonId: None|On|Off|Toggle}`.
- `ControlButtonActiveTimeout` defaults to MaxValue (the app's "Až kým nebude vypnuté tlačidlom"). A light switched on by a button then stays on indefinitely and **ignores the motion sensor**, until a button switches it off (verified). `ControlButtonInactiveTimeout` is how long the sensor is ignored after a button switched the light off.
- Live states: Default, ActivatedByMotionSensor, ActivatedByControlButton, LimitingCondition.
- When its limiting condition becomes true again while the sensor is inactive, it does **not** start the motion timeout. It just doesn't hold the light.
- TimeSpans decode as strings such as `"180s"` and `"MaxValue"`.

## Generic rule names

A rule created without a name is stored as a translation key in the form `${smartrule_name_<type>}` with an optional ` (2)` suffix. The tools print the key, but the app shows the translation.

**Talk to the user with the app's names, not with rule or device ids.** The app shows no ids. Add the rule's input or output when several rules share a name.

The Slovak translations are in the app's `TapHome.Translations.i18n.sk.resx` (a decompiled `TapHome.Translations.sk`). Examples:

| Key | sk | en (app) |
|---|---|---|
| `smartrule_name_lightingtimertrigger`, `…trigger2` | Časovač osvetlenia | Lighting timer |
| `smartrule_name_keepdefaultvaluestrigger` | Nastaviť predvolenú hodnotu | Keep default values |
| `smartrule_name_switchtrigger` | Vykonaj akcie pri zapnutí / vypnutí | Switch |

## Editing an existing rule (`rule-edit.mjs`)

```
node probe/rule-edit.mjs pull <id>            # -> out/edit/<id>.json (edit this) + out/edit/<id>.orig.bin (undo copy)
node probe/rule-edit.mjs push <id>            # dry: field diff live -> edited, sends nothing
node probe/rule-edit.mjs push <id> --send     # store it (only after the user approved the plan)
node probe/rule-edit.mjs restore <id> --send  # put the pulled version back
```

`push` refuses to send when:
- the live rule changed since the pull (pull again)
- the JSON has an unknown key
- `Id` or `TriggerTypeId` changed
- the bytes don't decode back to exactly the edited JSON

It copies the live map order, so unchanged parts stay byte-identical. After sending, it checks the stored copy in the 300 broadcast and reports what the Core derived (Priorities, TriggerInputs) and the ChangesetId.

Edits tested live:
- actions added, removed and reordered
- `IsEnabled` changed
- a Formula limiting condition added, changed and removed

Gotchas:
- **Key order of an added top-level key.** The decode-back check compares JSON text, so a key added at the end of the file (e.g. `IsEnabled` on a disabled rule, where it is absent) aborts the push. Insert it where the decoder puts it: `IsEnabled` goes right after `Version`. Limiting-condition keys go after `ChangesetId`, in the order `LimitingConditionTypeId`, `IsLimitingConditionEnabled`, `LimitingConditionParameters`.
- **Disabling.** After `IsEnabled: false` the Core stores the field as absent (default). `push` then reports "stored differs" with no field diff, which is harmless.
- **Adding a condition.** Set `LimitingConditionTypeId: 1`, `IsLimitingConditionEnabled: true` and `LimitingConditionParameters` as a `FormulaLimitingConditionParameters`. The Core derives `LimitingConditionInputs`.
- **Removing a condition.** Delete all four keys (including `LimitingConditionInputs`).
- **Removing all actions of a list.** Delete the key; an empty list does not encode.
- **Formula syntax** seen in working rules: `Va = 0`, `RETURN (Va = 1 & Rc = 1)`, `IF (St=0) RETURN (TRUE); END`, and `#` comments with `\r\n` line ends.

## Creating, renaming and deleting rules

- **Create/update** is `MessageUpdateTriggerModelsRequest` (299) `{1: [TriggerModel bytes]}`; `Id` 0 creates. The reply's `ErrorCode` is 1 for ok and 16 for an incompatible smart-rule version. The broadcast is 300 (blobs + changeset).
- **Delete** is `MessageDeleteTriggerModelsRequest` (301) `{TriggerIds}`; the broadcast is 302.
- **`rules-write.mjs create <buttonId> "TEST …"`** creates a **disabled** PushButton rule with no actions. `rename` and `delete` only touch rules named `TEST …`.
- **Simple top-level changes** such as `IsEnabled` or `Name` can be byte-patched into the Core's own blob.
- **A complete new rule** (any type, enabled, with actions and a condition) is the same 299 request with a full `TriggerModel` and no `Id`. It needs `TriggerTypeId`, `Name`, `Version` (from `TriggerVersions`), `IsEnabled`, the limiting-condition keys and `TriggerParameters`. Leave `TriggerInputs`, `LimitingConditionInputs` and `Priorities` to the Core.
  - Tested live for Switch rules, PushButton rules with a Formula condition, and on 2026-12-13 for DailySchedule (40, `DailyScheduleSmartRuleParametersV12`, Version 11), CountdownTimer (5, `CountdownTimerSmartRuleParametersV10`) and Equation (11, `EquationSmartRuleParametersV11`, formula like `Va > 5;`) on TEST devices. Copy the shape from an existing rule of the type. What they did: the daily plan switched its output at the exact minutes (`StartTime`/`EndTime` in seconds of the day, input "TapHome Clock"); the countdown timer switched its target on at a press and off 30 s later; the equation ran its TrueActions/FalseActions as the variable crossed the limit, and was evaluated once right when it was stored.
  - Also tested live on 2026-12-13 (TEST devices, all four in one request), with their stored `Priorities` and what they did:
    - **WeekSchedule (37, `WeekScheduleSmartRuleParametersV11`, Version 11):** `Actions` list plus `Minutes {minuteOfWeek: actionIndex}`; with `InputMode` WorkdaysWeekends the workday minutes are 0–1439 and the weekend 1440–2879. Switched its output at the exact minutes (input "TapHome Clock"), and right when stored it applied the action of the current slot.
    - **MultiValueSwitch (19, `MultiValueSwitchSmartRuleParametersV11`):** `InputDeviceId`, `Value0Actions`, `Value1Actions`, …; the output followed the input in both directions.
    - **LightingTimer (39, `LightingTimerSmartRuleParametersV11`):** a short press with `ShortPressActions {button: Toggle}` toggled the light on and off, also outside `ActiveTimeStart`/`ActiveTimeEnd`. A plain virtual switch given as `MotionSensorIds` was stored, but the Core did not add it to `TriggerInputs`, so it is never watched: use a real motion or reed sensor.
    - **Script (45, `ScriptSmartRuleParametersV11`):** `ReadOnlyVariables`/`ReadWriteVariables` (`{DeviceId, ValueLogType, Abbreviation}`), `Script` (e.g. `Sw := IF(Va > 5, 1, 0);`), `Triggers`. Ran on every change of the trigger variable; `rule.mjs` shows the last run with each variable before and after.
    - **Empty variable lists:** the Core reports error 3 `MissingVariable` and names the list (`TriggerVariableType`). On Core 2026.1 the lists of a Script rule are different (`new-core.md`). Tested on protocol 89: a Script rule needs something in `ReadWriteVariables`, and in `ReadOnlyVariables` or `Triggers`, unless it has a `PushButtonId`; a Formula rule needs `InputVariables` and `OutputVariables`; an Equation rule needs `Variables` (and an action, otherwise error 2 `MissingAction`). A condition with a formula and no variables gave no error. The Script rule runs all the same, only the error stays on it. `change.mjs` warns about it in the plan (`nothing_read`, `nothing_written`).
  - Also tested live on 2026-12-13 (TEST virtual devices, four in one request, copied from the shapes of real rules):
    - **KeepDefaultValues (14, `KeepDefaultValuesSmartRuleParameters`, Version 11):** `Actions` (hold only), e.g. `Off` on a switch. Stored with priority 1 (the lowest) and no `TriggerInputs`. A manual switch-on put the switch in Manual mode and it stayed on (a new virtual switch's manual override is -2, and the rule produces no new automatic value); `MessageSetDeviceManualOverrideStateRequest {ActivateManualOverride: false}` put it back to Automatic and the rule switched it off at once.
    - **PushButtonDimming (26, `PushButtonDimmingSmartRuleParametersV10`, Version 10):** `DimmerIds`, `PushUpButtonIds`, `PushDownButtonIds`, `ShortPressValue`, `ShortPressTimingParameters` (`FadeTimingParameters`), `CycleDuration`, `MinFadeOutValue`. A short press on the up button faded the dimmer to `ShortPressValue` (1), a short press on the down button switched it off. The log names the rule and the button.
    - **PushButtonBlindControl (25, `PushButtonBlindControlSmartRuleParametersV10`, Version 10):** `UpButtonIds`, `DownButtonIds`, `BlindsIds`, `PressType` `ShortAndLongPress`. A short press on the down button tilted the slats one step (slope 0 → 0.2), a long press moved the blind all the way (level 1, slope 1).
    - **Light scenes (38, `LightSceneSmartRuleParametersV12`, Version 12; the app's „Prepínač pre svetelné scény“):** `MultiValueSwitchId`, `PushButtonDeviceIds`, `Value<N>Actions` (what to do while the multi-value switch has value N) and per-button `ShortPressActions`/`LongPressActions`/`DoubleClickActions`/`TrippleClickActions {buttonId: action on the multi-value switch}`. **The buttons do nothing without those per-button actions**: a press changed nothing until `ShortPressActions {button: NextValue on the multi-value switch, BoolParameters {RotationEnabled, OnlyOnValues}}` was added (as the real rules have, with `PreviousValue` on a second button). Then a press moved the switch 1 → 2. Setting the switch to 1 switched the output on, setting it to 0 switched it off. The Core gave both the switch and the output priority 40.
    - **LimitTemperature safety rule (10001, `LimitTemperatureSafetySmartRuleParametersV10`, Version 10; the app's „Obmedzovač teploty“), tested 2026-12-21** with a TEST virtual temperature sensor and a TEST virtual switch: `TemperatureSensorId`, `MaxTemperature` 28, `DeviceIds`. It was stored with priority 130. At 30 °C it switched the switch off (`IsSafetySmartruleActive` 1); back at 25 °C it let go (`IsSafetySmartruleActive` 0).
      - **What happens when it lets go depends on the device's operation mode.** With no other rule on the switch, the app's switch-on didn't put it in Manual, and after cooling the switch stayed off. With a KeepDefaultValues Off rule on it too, the app's switch-on put it in Manual, and after cooling the Core switched it back on (log `SwitchState=1 [Manual]`): it restores the last manual values of a device in Manual (`RestoreLastManualValues`). A device in Automatic is re-evaluated instead.
      - **A sensor without a usable value counts as too hot** (tested 2026-12-21, each with its own TEST limiter and switch): a virtual temperature sensor with `Temperature` "NaN" (`RealTemperature` NaN, no error), a virtual thermostat with its sensor unlinked (NaN and `MissingTemperatureSensor`), and a Packet Parser temperature sensor at 25 °C with a device error (read script `ADDERROR("…"); RETURN(25);`) each switched their switch off at once. So a sensor in error forces the devices off even with a valid temperature below the limit. **When the sensor recovers, the limiter lets go at once** (tested with NaN → 21 °C and with the thermostat's sensor linked again): a switch that another rule holds on went back on, a switch without another rule stayed off. While the limiter acts, a switch-on from the app is refused (reply without `Handled`). The limit is inclusive: 28 trips a `MaxTemperature` of 28, 27.9 releases it, there is no hysteresis.
  - Several rules can go in one 299 request (repeated field 1); the reply is one Ok and the 300 broadcast carries each stored rule.
  - An equation rule without actions is stored but gets a `MissingAction` error.
  - Tool: `node probe/rules-full.mjs <file.json> [--send]`, with one `TriggerModel` or an array in the file. It encodes strictly, checks decode-back, refuses names not starting with `TEST ` (and an `Id` that is not a live TEST rule), sends one 299 request and prints each stored rule from the 300 broadcast. For a real rule the user asked for, use `change.mjs` (plan, the user's approval, apply).
  - A free id of a deleted rule may be reused. The reconnect keeps deleted rules as `IsDeleted` entries, and a new rule takes over such an id, so after create and delete `diff.mjs` shows the old deleted entry renamed (for example "Akcia: Stlačenie …" → "TEST …"), with `IsDeleted` true before and after. That is not a change to a live rule.

**Tested sequence (all reverted):**
1. Create a disabled TEST rule on a push button.
2. `pull`, add a `LongPushActions` Off on a light, `push --send`.
3. Set `IsEnabled: true`, `push --send`. A long press on the physical button switched the light off.
4. Delete the rule. The other rule blobs were byte-identical before and after.
