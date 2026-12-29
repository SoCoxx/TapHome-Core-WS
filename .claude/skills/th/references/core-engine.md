# How the Core works inside (from its source)

Read from the decompiled Core 2025.2.32396 (protocol 89): `IftttManager`, `TriggerList2`, `Triggers2/*`, `Actions2/*`, `TriggerChangeState` for rules; `TapHome.Core.Plugin.Modbus*` and `KeenModbus.dll` for Modbus; `TapHome.Core.Plugin.TapHomeBus` and `TapHomeBus.Lib` for the TapHome Bus. These are code facts, not live tests, unless a line says "tested". Use them to explain why a rule did or didn't act and what a Modbus error on a device means. Live behaviour that was verified is in `smart-rules.md` ("How the Core decides an output") and `rule-types.md`.

## Rule engine

### When rules are evaluated

- **A value change wakes a rule only through the rule's inputs** (`TriggerInputs`). The Core fills them in. An Equation rule's inputs are its formula variables plus the clock, so it runs on every variable change and once a minute. **On Core 2026.1 the clock is gone** and an equation with the time in it stands still (`new-core.md`, "Smart rules").
- **Skipped changes:** changes with origin `DontCare` or `FadeTimer`, and changes of ignored devices, wake nothing. Clock ticks always run.
- **Core startup:** every rule runs once with origin `Startup`, except PushButton, PushButtonDimming, MultiValueSwitch light scene sequence and SimpleAlarm, which don't fire on startup.
- **One change, three steps.** Every rule that the change wakes updates its state first. Then its non-device actions (notifications) run. Then the Core decides each output device the rules write, one device at a time.

### Which rule wins an output

- **Order.** For each output the rules are sorted by `Priorities[outputId]`, highest first. Safety rules (type id ≥ 10000: wind protection, temperature limiter) always come first.
- **Disabled and limited rules.** A disabled rule reports `Disabled`. A rule whose limiting condition holds reports `LimitedByCondition` and does nothing. The exception is the one evaluation in which the condition starts to hold: in that one the rule's state is still updated and its outputs are decided again.
- **Origins.** A rule's actions carry origin `SmartRule`, except for rules that pass the waking change's origin through: PushButton, PushButtonDimming, the push-button blind controls, Link, LightingTimer, MultiValueSwitch light scene sequence, Access and DoorBell. A button press keeps its button origin this way, which is why it counts as a manual change on the output (see the manual-override setting in `rule-types.md`).
- **Automatic actions (origin `SmartRule`) fill value types.** The highest rule that asks for a value type gets it. Lower rules can still set the *other* value types of the same device (for example a lower rule sets the brightness while a higher one holds the switch state). An action for all value types (`NAorAll`) is skipped once anything is applied.
- **Passed-through (manual) actions don't stack.** Only the first rule that returns them acts on the output, and rules below it get nothing.
- **A running timer blocks lower rules** for its value types. Examples are a PWM cycle or a delay started by a higher rule.
- **One failing rule can stop the others.** Each change is evaluated in one pass over all rules it wakes, and an exception while one rule updates its state ends the pass for all of them, with only a line in the Core's own log. The minute tick wakes every rule with a clock input, so it is hit hardest; moments a rule schedules for itself (`SmartRuleUpdate`: daily plans, timers, sequences) wake only that rule and still work. If week plans and time conditions stand still at once, look for a rule with the status `NoInfo` that was stored just before (seen live with a sun rule, `device-settings.md`).
- **Cycle guard.** When a rule's action would make the same rule act on the same device again within one chain of changes, the Core refuses it ("not allowing action Invoke to prevent SR cycling"). A rejected automatic action still takes its value type, so lower rules don't get it either.

### Default priorities

A new rule gets a level on each of its outputs from its type's default priority. If a rule with a higher default is already on the output, the new rule is placed just below it. Otherwise it gets the first free level at or above its default. Levels on one output are unique: colliding rules are moved up. `Priorities` keys for devices that the rule no longer writes are removed.

| Default | Rule types |
|---|---|
| top (int.MaxValue) | safety: wind protection |
| 130 | temperature limit (safety) |
| 120 | Alarm |
| 110 | ReduceHeating |
| 100 | PushButton, PushButtonDimming, PushButtonBlindControl, OnePushButtonBlindControl, Link |
| 95 | CountdownTimer, LightingTimer, DelayedAirVent |
| 90 | EmergencyAlarm, SimpleAlarm, OpenBlindsOnSensor |
| 87–88 | presence simulation (V10), mild-wind blind protection |
| 40 | Switch, Equation, MultiValueSwitch, light scene sequence, Sequencer, Access, DoorBell, AlarmState |
| 29–30 | presence simulation, blinds according to the sun |
| 20 | hysteresis control, PID temperature |
| 10 | DailySchedule |
| 9 | Script |
| 8 | Formula, equithermic regulation |
| 7 | WeekSchedule, Watchdog |
| 1 | KeepDefaultValues |
| 0 | DeviceStatusNotification, SensorNotification (no outputs) |

This matches what was seen live: a second Switch rule on the same output got 41 next to 40, and PushButton rules got 100 over a LightingTimer with 95.

### One-time actions and the rule's change state

- **What counts as one-time.** These value requests act once rather than hold:
  - any request with `ForceOneTimeOnly`
  - the action types `Toggle`, `NextValue`, `PreviousValue`, `StopTimer`, `Stop`, `ForceUp/DownForTime`, `ForceUp/DownIndefinetelyStart/Stop`, `PerformClick`, `AlarmStop` and the calibration actions
  - a request with `TimingParameters` whose `HoldAtTheEnd` is false
  - setting the operation mode

  Everything else holds: the rule asks for that value again every time it is evaluated.
- **Change state.** Most rule types keep a `TriggerChangeState`: Switch, Equation, DailySchedule, WeekSchedule, KeepDefaultValues, MultiValueSwitch, light scene sequence, Sequencer, LightingTimer, PushButton, Access, DoorBell, alarms, hysteresis, Watchdog and presence simulation V10. It records which one-time actions and notifications the rule has already done in its current state. Each change of the rule's state clears the record, for example an Equation going false → true or true → false.
- **Effect.** A one-time action or a notification runs once per state of the rule, not on every evaluation. For an Equation rule a notification repeats only after the rule was evaluated false and then true again. Two quick value changes do that, because every variable change is evaluated. The record is stored with the rule in the Core's database, so it survives a restart.

### Notifications (`NotifyAction`)

- **Throttle.** At most 10 notifications per rule and action in any sliding hour. Every attempt is counted, including the rejected ones. A rejected one is dropped and the Core logs "Throttler rejected sending". `Silent` notifications are not throttled on 2025.2; on 2026.1 they are, which limits the alarm's own messages (`new-core.md`).
- **Sending.** The Core does two things:
  - It broadcasts `MessagePushNotificationBroadcast` to the receivers' open sessions. For receivers named by `ReceiverDeviceIds` it sends `BroadcastPushNotification` to those client devices instead.
  - It sends the same notification through TapHome's cloud.

  A cloud failure shows only in the Core's own log. The title is `<location name>: <Title>`. With no receivers set, it goes to all non-local users and to every registered client device.
- **Receivers.**
  - `ReceiverUserIds` must be users of this Core.
  - `ReceiverGroupIds` are user groups. -1 means users with the User permission, -2 administrators, -3 service.
  - `ReceiverDeviceIds` are client device ids. These take precedence over users and groups when both are set.
- **Ids.** Each notify action in a rule gets its own `NonDeviceActionId`, numbered by the Core. The throttle and the "already sent" record are both keyed by it.
- **If one doesn't arrive.** First check that the rule really changed state: with the script debugger, a run with `result = true` must follow one whose `result` was false. If it did, the Core has sent the notification, unless more than 10 were attempted in that hour. Look for the problem in delivery: the cloud, the phone or the PC's notification centre.

## Modbus RTU and TCP (`TapHome.Core.Plugin.Modbus`, `KeenModbus`)

### Timing

- **`ReadWriteTimeout`:** default 1000 ms, for each read and write on the port or socket.
- **`DelayBetweenRequests`:** a gap before each request. RTU default `-1` means automatic, `ceil(43200 / baud)` ms: 1 ms at 115200, 5 ms at 9600. TCP default is 0. A slave that needs a longer pause between frames needs an explicit value.
- **Poll interval (`InternalPollInterval`):**
  - 5000 ms base default; 30000 for the module itself.
  - The device templates set their own: 2500 for a switch, 15000 for a variable (`interfaces.md`).
  - A device is read when its interval has passed. All devices of one interface share one line, one request at a time.
- **Prefetch groups.**
  - The Core reads the registers that the scripts use (`MODBUSR`) in blocks of consecutive addresses, at most `MaxPrefetchGroupSize` per block. That is a property of the module, default 100. The upgrade from the older layout copied the interface's `MaximumRegisterGroupSize` into each module.
  - A block never spans a gap in the addresses.
  - A register that no script needs this round joins a block only if it was read successfully before.
  - Registers marked for isolated reads form their own blocks.

### Retries

- **Timeout, transaction-id mismatch, or an invalid-operation error on the port.** The Core reconnects and repeats the request, up to 3 attempts in all.
  - On RTU, reconnecting closes and reopens the serial port.
  - On TCP it opens a new connection after `ReconnectDelay`.
- **CRC error, slave-id or function mismatch, and Modbus exception replies** are not repeated.
- **Exception code 05 (Acknowledge)** is waited out: the Core reads again after 250 ms, with no limit.
- **Exception code 06 (Slave Device Busy)** is resent up to 3 times, 250 ms apart.
- **Before each request** the RTU transport discards whatever is in the receive buffer. It then reads exactly the length that the reply should have, by the function code. There is no silence detection.

### What a failure does to the device

- **Error codes.** Each failed transaction becomes a device error:
  - CRC error, slave-id mismatch, function mismatch and transaction-id mismatch become `CommunicationWithErrors`.
  - Timeout becomes `CommunicationTimeout`.
  - A Modbus exception reply becomes the matching code: `ModbusIllegalFunction`, `ModbusIllegalDataAddress`, `ModbusIllegalDataValue`, `ModbusSlaveDeviceFailure`, `ModbusSlaveDeviceBusy`, `ModbusGatewayPathUnavailable`, `ModbusGatewayTargetDeviceFailedToRespond`, and so on.
- **The value becomes NaN on the first error.** This applies to a read error with severity Error: the value type that the failing script reads gets NaN at once, origin `ByDeviceOrDirectLink`. So one CRC error or one exception reply puts NaN into the history and the log. Rules that compare the value see NaN for that poll.
- **Timeouts are tolerated briefly.**
  - After a successful read, the first 3 consecutive timeouts of a value type are only Warnings, and the value is kept. The 4th turns into an Error and NaN.
  - Right after a configuration change or a Core restart there is no tolerance: the first timeout is an Error.
  - A successful read clears the errors and resets the counter.
- **A failed block fails all of its registers.**
  - Every register in the block gets the same unsuccessful transaction. Every device that reads any of them gets the same error on that poll.
  - One unimplemented register inside a block gives `IllegalDataAddress` to all the devices whose registers share that block. Check the module's `MaxPrefetchGroupSize` and the gaps when one slave reports `IllegalDataAddress` across several devices.
- **An exception reply is not checked against the slave id.**
  - `KeenModbus` checks the slave id and the function code only for normal replies.
  - Suppose a slave answers after the timeout, and its late reply is still on the line when the next request goes out. If that reply is an exception frame with a valid CRC, it is counted as the answer of the device that was polled next.
  - Errors can then show on a slave that never sent them. This matters on a bus with intermittent timeouts.
- **What `modbus-health.mjs` shows.** It shows each register's last successful and last failed transaction (`reading.md`). Those are the per-register records described above.

## TapHome Bus (`TapHome.Core.Plugin.TapHomeBus`, `TapHomeBus.Lib`)

The Core's own RS-485 bus, separate from Modbus. One job thread per serial port polls its modules round-robin at 115200 baud. Read it to explain a bus module that drops out and comes back.

### Timing and retries

- **Read timeout and retries per request kind:** `GetStatus` (the round-robin poll) 35 ms, up to 3 tries; a normal command 400 ms, up to 5 tries; `ResetModule` 400 ms, 1 try; a ZC3 file operation 4000 ms, 3 tries.
- **A CRC error or address mismatch is repeated** within those tries; a `RequestCRCErrorRepeat` from the slave triggers a resend. Only a confirmed valid reply ends the loop.
- **One response per request**: the transport reads exactly the expected frame, checks source address and CRC, and counts a late/foreign reply as a mismatch.

### When a module is "not responding"

- A module is treated as **not responding after 10 timeouts since its last response** (`TimeoutsSinceLastResponse >= 10`). In the round-robin it is then skipped and only retried once its back-off has elapsed.
- **Two back-offs, both double on failure and reset to the start on the first success:**
  - timeout back-off **500 ms → 60 s** (how long to wait before polling a timing-out module again),
  - re-init back-off **3 s → 180 s** (+ a small random jitter; how long before trying to re-add a module that fell off the bus).
- This is why a module that recovers can take minutes to reappear, not seconds: the Core is waiting out a grown back-off, not failing. A module stuck at the max back-off is reported as unreachable and its out-of-order packets are dropped with a log line.
- The device carries `ModuleCommunicationError` (severity Error) the whole time it is in `CommunicationDataLostOccur`; the error clears when a valid reply arrives.

### What happens on recovery

- When a module's status goes back to Ok after a data-lost, the bus raises `ModuleNeedCurrentValues`, and the Core **re-sends that module's current output values** (`SendCurrentValuesToModule` for each of its output devices). So outputs are re-applied to the module after it restarts, without any rule having to fire. A module restart also surfaces as the `ModuleWasRestarted` warning (bus error code 254).
- A serial port that disappears and comes back (USB dongle) reopens by itself; the modules behind it re-init through the back-off above.
