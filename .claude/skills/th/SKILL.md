---
name: th
description: Work with a TapHome smart-home Core directly over its native WebSocket protocol (the one the TapHome apps use), using the Node tools of the TapHome-Core-WS repository. Use this whenever the user asks about the live state or configuration of their TapHome installation, for example a device's current value, value history or log ("who/what switched X"), why a smart rule did or didn't fire, which rules affect a device and whether a limiting condition blocks them, script debugging (last-run variable values), Modbus or TapHome Bus health and module diagnostics, the Core's interfaces (IP cameras and SIP door stations, Modbus RTU/TCP, KNX, Jablotron, LG and Daikin AC, TCP/UDP/serial integration, Packet Parser, ZigBee, MQTT) and how the app configures them, users, exports, media, access control (readers, cards, week plans, the access log), exposed devices and their TapHome API ids, or backing up/exporting the configuration. Also use it when they want to change something on the Core, for example switch a device, edit or create a smart rule (button press/long-press actions, conditions), create a variable or virtual device, set a device's zone, turn on value history, or configure a TapHome Bus module terminal. Not for writing TapHome scripts or designing smart rules in the abstract, and not for the REST TapHomeApi.
---

# TapHome Core over the native WebSocket protocol

The TapHome app talks to the Core over `ws://<core>/Core` with protobuf-net messages. The TapHome-Core-WS tools reproduce that protocol. They can read the full configuration, live values, history and logs, and they can make the same changes the app makes.

Changes made with these tools are as real as changes made in the app, and some requests delete things in bulk. The working agreement is: **writes that have already been tested live go ahead when the user asks for them; anything untested or risky needs a detailed plan the user has approved first.** See "Safety routine" below; it is the most important part of this skill.

## Setup

**Find the clone.** This skill normally lives in `<clone>/.claude/skills/th/`, so the clone is three folders above this file (resolve links with `realpath`). If that folder has no `probe/session.mjs`, use `$TAPHOME_CORE_WS`. If neither works, ask the user where the clone is.

Run the tools from the clone root:

```bash
cd "<clone>"
node probe/<tool>.mjs ...
```

- **`config.json`** holds the Core's IP address and the local admin login. Never print, copy or commit the file, and don't ask for or paste the credentials into the conversation; the user types them into the file. In this repository `.claude/settings.json` blocks the usual ways to read or edit it and `.session.json`; don't look for a way around that.
- Pipe output through `grep -viE "token|password|Parameter1"` so credentials and access tokens never reach the conversation. (`Parameter1` of the exposed-API interface holds the TapHome API token.)
- **Talk to the user with the app's names.** The app shows no device or rule ids. Unnamed rules show translated: `${smartrule_name_…}` keys are listed in `references/smart-rules.md`.
- **`out/`** (gitignored) holds generated data:
  - `out/reconnect.json`: the full configuration
  - `out/config/`: a readable export
  - `out/edit/`: rule edits
  - `out/media/`: downloaded media

  It contains module passwords; never commit or upload it.
- **`out/config/` is a snapshot.** If the question is about the current state, refresh it first: `node probe/dump.mjs && node probe/export.mjs`.
- **`site-notes.md`** in the clone root (gitignored) holds facts about this particular installation. Read it before acting if it exists. Examples: device ids agreed for testing, modules that must not be touched, where the backups are, and the user's preferences. Add new facts there when the user agrees to them (a new test device, a decision about what to leave alone). Don't put installation facts into the README or this skill.
- **Schema.** The protocol schema is committed as `schema/taphome-schema.json`, so no decompiled code is needed to run the tools. If messages decode as `$unknown…` after a TapHome update, the schema is stale: regenerate it with `node probe/build-schema.mjs` from a newly decompiled `TapHome.Core.Lib.Model` (`modelDir` in `config.json`), then run `version.mjs`. Never commit decompiled sources.
- **Tested Core version.** TapHome changes the protocol from time to time. `schema/tested.json` records the Core the tools were tested against, and every session compares the live Core with it. On a different Core, every tool prints `[version] UNTESTED Core: …`, and the write tools refuse to send (exit code 3). When you see that warning:
  - Tell the user: the Core was updated since the last test, and read results may be wrong.
  - Run `node probe/version.mjs` and report what changed and whether the schema fits.
  - Writes stay blocked until the user agrees to `node probe/version.mjs accept`. It records the Core only when the schema fits. Before the first real write, test the write kind on a TEST object.
  - Never set `UNTESTED_OK=1` without the user's explicit yes for that specific write.
- **Decompiled client.** If the user decompiled it (`TapHome.Client.Desktop.Wpf`), it is the reference for how the app builds a request. Ask where it is, or check `site-notes.md`.

## Auth (`/th auth`, first-time setup)

Run this when the skill is invoked with `auth`, or when the user asks to set up or connect to their Core:

1. **Config.** If `config.json` doesn't exist, ask the user to copy `config.example.json` to `config.json` themselves; don't create or open the file. Ask them to fill in `host` (the Core's IP), `username` and `password` (a local Core user with admin rights, not a TapHome cloud account) and to tell you when it's saved. Don't read the values back to them.
2. **Run** `node probe/auth.mjs 2>&1 | grep -viE "token"`. It logs in once to check the settings and stores the session in `.session.json` (gitignored), which every tool reuses, so later runs don't log in again. The TapHome app isn't needed.
3. **Read the outcome:**
   - **"login failed":** the username or password is wrong, or the user is a cloud account. Ask the user to fix `config.json`. Don't retry in a loop, because repeated failed logins may lock the user. If the password is certainly right, TapHome may have changed the password salt: `node probe/auth.mjs <dll>` takes it from the app's `TapHome.Core.Lib.Common.dll`.
   - **"could not reach the Core":** check `host` and that this machine is on the Core's LAN.
4. **Confirm** with a read-only `node probe/dump.mjs`, and tell the user how many devices and rules the Core has.

Other auth commands:
- `node probe/auth.mjs status`: which config values are set, and whether the stored session still works. It checks without the password.
- `node probe/auth.mjs logout`: forget the stored session.

The tools log in again by themselves when the Core rejects the stored session. `NO_SESSION=1` forces a fresh login. Several tools can share the stored session at the same time; for example, `listen.mjs` keeps running while `ask.mjs` is used.

## Which tool for what

**Start with the composite tools.** They are read-only, take a device or rule **id or name words** (any case, diacritics optional, Slovak inflections match: `teplota garaz`), and read the live configuration from their own session, so they need no `dump.mjs` first. One run (about 1 s) replaces several `ask.mjs` calls plus grepping `out/config/`. A name that matches several objects prints the candidates with their ids; rerun with the id.

| Need | Tool |
|---|---|
| Find a device, rule, zone or category by name; a device's live values (manual override and non-OK status included) | `find.mjs <query> [<query> …] [--rules] [--json]`. `--rules` adds each device's rules with their role (input / condition / variable / output) |
| "Why did / didn't X happen?" for a device | `why.mjs <device> [--log N] [--brief]`: live values and device errors, the log with rule and device names, every rule writing it with live status, priority, summary and the current value of each variable its condition/formula reads, a script rule's last run, and the rules that only read it |
| Everything about one smart rule | `rule.mjs <rule>`: summary and full script/formula, live status on each output (and the other rules competing there), current variable and input values, errors, a script rule's last run |
| How a device or module is set up, and why its script gives a wrong value | `device.mjs <device> [--no-runs]`: interface and module, settings (logins hidden), every script with its last run, service attributes with live values, errors, a module's devices and Modbus registers |
| "Is anything broken?" | `problems.mjs [hours]`: devices with errors or without a value, rules with errors, failed Packet Parser and Modbus communication, and devices switched by hand |
| Value history | `history.mjs <device> [ValueLogType] [--hours N \| --days N] [--agg raw\|1h\|1d\|1m] [--fn Avg] [--cloud] [--all] [--csv]`: builds the request (dates, aggregation chosen by range), warns when the value or aggregation isn't recorded, prints min/max/avg (for switches and multi-value switches: per state how often, how long, gaps between starts) and the points. `--cloud` adds what the Core no longer keeps from the TapHome cloud, as the app does |

The tools below are the building blocks; use them for what the composite tools don't cover.

| Need | Tool |
|---|---|
| First-time setup: checks the login in `config.json`, stores the session | `auth.mjs [dll]`, `auth.mjs status`, `auth.mjs logout` |
| Full configuration (devices, rules, zones, dashboards) | `dump.mjs` → `out/reconnect.json`; `export.mjs` → `out/config/` (`devices.json`, `smartrules.txt`, `smartrules-by-device.json`, per-device JSON, scripts as `.txt`) |
| Any single request, read-only by default | `ask.mjs '<json>'` (or `@file.json`). It refuses non-read requests unless `--write`, and a message newer than the Core's protocol (exit 4, see `references/reading.md`). `DRY=1` encodes only; `WATCH=<s>` keeps listening; `RAW=1` prints raw JSON. It pretty-prints history points, device logs and script values |
| Switch or set a device | `control.mjs <deviceId> set <ValueLogType>=<value>`, or a raw action key (`switch true`, `push-button long`, `module-led-start`) |
| Edit a smart rule | `rule-edit.mjs pull\|push\|restore <ruleId> [--send]` |
| Prepare a change (devices, or create/edit/delete/undo any rule) as a checked plan, then carry it out | `change.mjs plan <request.json>`, and after the user approved the plan `change.mjs apply <plan.json>`. Puts the previous version back when the Core can't parse the script |
| Create, rename or delete a rule (TEST names only) | `rules-write.mjs` |
| Create or update complete rules of any type, several at once, e.g. to swap priorities (TEST names only) | `rules-full.mjs <file.json> [--send]` (without `--send` it only checks the encoding) |
| Create, rename or delete a virtual device or variable (TEST names only) | `devices-write.mjs` |
| Media library | `media.mjs list\|get\|put\|delete` (put and delete: TEST names only) |
| Check a script before sending it (offline, needs only Node) | `script-check.mjs <file\|folder> [--vars a,b] [--rule]`; `out/config` checks every exported script, service attributes and actions included; `--eval` also runs it (needs the TapHome Windows app and the .NET SDK); `--rule` for rule scripts and formulas, where `SLEEP` and `ADDERROR` are not allowed |
| What an MQTT device really publishes (read-only subscriber on the Core's MQTT Broker) | `mqtt-sub.mjs [topicFilter] [seconds] [--host ip] [--full]` (see `references/mqtt.md`) |
| Exposed devices: which device is API id N (the REST TapHomeApi, its clients and the webhook use API ids, not Core ids) | `exposed.mjs [query]` (read-only; never prints the token or the webhook URL; see `references/exposed-devices.md`) |
| Access control: readers, cards, week plans, who came in | `access.mjs [days] [--log]` (read-only; see `references/access-control.md`) |
| Modbus health | `modbus-health.mjs [hours]` (last failure per register) |
| Module firmware versions and available updates, as on the app's "Aktualizácie softvéru" page | `firmware.mjs [module] [--json]` (read-only; never installs anything; see `references/bus-modules.md`) |
| Modbus failure rate over time | `modbus-watch.mjs [csv]`: long-running logger → `out/modbus-watch.csv` (see `references/reading.md`) |
| What changed since a snapshot (after a write) | `diff.mjs <snapshot.json> [current]`: offline, by object id with names; run `dump.mjs` first |
| Watch what the Core broadcasts to other clients | `listen.mjs [seconds]` (run it in the background during a write) |
| Watch a device's log live, or new device/rule errors | `listen.mjs [seconds] --log <device> …` (`--log all`), `--errors`, `--errors-of <device> …` (device errors: only clearing is broadcast) |
| Is the Core the tested version, does the schema fit it | `version.mjs` (exit 0 tested, 1 untested, 2 schema doesn't fit); `version.mjs accept` records it, only with the user's agreement |
| Check the encoder offline | `roundtrip.mjs rules\|reconnect` (must print `same`) |
| Regenerate the schema after a TapHome update | `build-schema.mjs [modelDir]` |

The request formats for `ask.mjs` are in the reference files. Copy them instead of guessing field names. The encoder is strict and rejects unknown keys, which catches typos.

## Safety routine (for anything that changes the Core)

Writes have kept every test reversible when done this way. There are two tiers.

### Tested writes: just do them

When the user asks for a change that uses a write already tested live, carry it out without presenting a plan or waiting for approval. The user's request is the approval. **On a Core with protocol 90 and up (2026.1)** only what `references/new-core.md` lists under "What was tested" counts as tested; try anything else below on TEST objects first. Tested writes are:
- device control with `control.mjs` (switch, set a value, push-button actions, module LED; the blind stop, forced-move and declare-position keys only on a TEST virtual blind)
- creating a rule (PushButton, Switch, DailySchedule, CountdownTimer, Equation, WeekSchedule, MultiValueSwitch, LightingTimer, Script, KeepDefaultValues, PushButtonDimming, PushButtonBlindControl, light scenes, DeviceStatusNotification, the Alarm and BlindsAccordingToSun rules on TEST virtual devices only (read the two traps in `references/rule-types.md` first: a wrong sun rule stops the minute tick for other rules), and the LimitTemperature safety rule on TEST devices only, since on a real device it forces it off; `references/smart-rules.md`), push-notification actions (`NotifyAction`) addressed to the receivers the user named, timed actions (a single PWM pulse, a hold), editing a rule with `rule-edit.mjs` (actions, name, `IsEnabled`, `Priorities`, an action's "set operation mode to A"), and renaming/deleting TEST rules with `rules-write.mjs`
- every section of `references/writing.md` that isn't marked as untested (virtual devices and variables and each virtual type's own settings (state names, multi-value indexes, read-only, value conversions, tunable white outputs, meters and meter groups), device properties such as zone/category/name and a thermostat's sensor, value history, single statistics and deleting history, manual override and its setting, zones and section dashboards (new content built from scratch), the shared favourites order (everybody sees it, so only what the user named, and keep the old list), date periods and their intervals, exports, media, week plans)
- the TapHome Bus sequence tested in `references/bus-modules.md`, only on a module with no terminal devices in use
- MQTT as tested in `references/mqtt.md`: adding or deleting an MQTT Broker interface and setting its user/password, a Packet Parser MQTT module with its `RootTopic` and login, and child devices with listener or `MQTTPUBLISH` write scripts. Each new script still passes `script-check.mjs` first. Deleting a broker that clients use, or adding a password, cuts them off, so say so before doing it
- interfaces as tested in `references/interfaces.md`: adding and deleting an interface with nothing on it (TCP integration), a device scan of a TCP or UDP integration that points at the slave emulator `probe/integration-emu.mjs` (delete the interface afterwards, which deletes what it found), a TEST Modbus TCP interface with a module, devices, manual reads and writes, the bus scanner and a library template imported with `probe/template.mjs`, all against `probe/modbus-emu.mjs`, a TEST Packet Parser interface with TCP and UDP modules, listener and write scripts, message framing and TLS (`UseSSL`) against `probe/packet-emu.mjs`, a TEST Packet Parser FTP module against `probe/ftp-emu.mjs`, service actions (`MessageDeviceExecuteServiceActionRequest`, `references/writing.md`) on such a TEST module (a real module's service action acts on hardware: each one needs the user's yes, and firmware-update actions never), a TEST Daikin interface with a unit, its control and the unit scan against `probe/daikin-emu.mjs` (delete it right after a scan: the scan rewrites the unit's `IpAddress`), adding a TEST IP camera or SIP door station to the existing SIP interface and deleting it, and adding a camera's HTTP or ONVIF child switches and deleting them. An ONVIF add creates one switch per relay of the camera; never switch them as a test
- a TEST TapHome Protocol UDP (or TCP) or Modbus TCP slave interface on a free port with TEST devices, as tested in `references/exposed-devices.md`, deleted afterwards. On the TapHome API interface only TEST devices, exposed with an explicit API id that nothing reading the API or its webhook on this installation acts on (the safe range is in `site-notes.md`; ask if it isn't there), unexposed and deleted afterwards; never the interface itself

Still run the mechanical safety steps: dry-run the encoding, snapshot `out/reconnect.json`, check each reply, verify with a diff afterwards, and report what changed. Stop and ask before going on if:
- the dry run, a reply or the diff shows anything you didn't intend (another rule or device changed, a removed list that isn't empty)
- the change reaches beyond what the user named (bulk edits, several objects at once, overwriting a rule the user didn't mention)
- it deletes something that wasn't created in this session
- the request is ambiguous: which device or rule is meant, or what the action should do

If the change needs a physical check (pressing a button, looking at a light), tell the user what to check once it's done.

### Everything else: plan first

Writes that have not been tested live, and anything a reference file says needs its own plan (script properties, terminal configuration of a module with devices in use), go through the full routine. A vague "continue" is not approval for such a write; ask for an explicit yes to the specific plan.

1. **Research read-only first.** Find how the app does it in the decompiled client (e.g. `ClientCommunicationManager.cs`, `*CommunicationHelper.cs`) and send exactly what the app sends. Several requests fail without an app-side detail. For example, an export profile needs a client-generated `Id`, and a new zone needs `DashboardTypeId` 3 and empty content.
2. **Dry-run the encoding** (`DRY=1`, or `push` without `--send`) and check that it decodes back to what you intended. For a script, also run `script-check.mjs` on it: the Core accepts a script that doesn't parse, and a module script that doesn't parse stops the whole module.
3. **Present a plan as a table** and wait for approval. Give each step, the change on the Core, the expected result, and what the user can check in the app, plus the risks. Prefer throwaway objects named `TEST … (delete me)`, with a final step that deletes them.
4. **Snapshot** `out/reconnect.json` to a scratch folder before the first write.
5. **Execute step by step**, checking each reply (`ErrorCode` 1 = Ok; `flags=1` = Handled). Stop at a checkpoint where the user looks at the app. If anything unexpected shows up, stop and investigate before the next write. That includes a screenshot showing something you didn't account for, or an extra device in a removed list.
6. **Verify.** Dump again and diff against the snapshot: `node probe/dump.mjs && node probe/diff.mjs <snapshot>`. It compares devices (ignoring `CurrentValues`/`AggregatedValues`), rules, dashboards, dashboard sets and CCUs; check interfaces separately if the write touched them. Report what changed and what did not.
7. **Record** what you learned: protocol facts go in the repo README if the user maintains it, and installation facts go in `site-notes.md`. Once a new write has worked live, add it to the reference files so it counts as tested next time.

Never touch these, even when asked casually without a specific plan (the tested tier never covers them):
- firmware updates
- Core restart, reset, restore, clone or update
- network settings
- users and passwords
- the exposed TapHome API interface and its devices ("expose devices"), which other systems may depend on (which ones: `site-notes.md`): its settings, token and the real devices on it (a separate TEST TapHome Protocol interface and TEST devices on the API interface are tested writes, above). Never send `MessageRefreshTapHomeApiTokenRequest`, not even for a new API interface: Core 2025.2 replaced the token of the existing API interface with it (`references/exposed-devices.md`)
- access cards and PIN codes, their flags (`AccessEverywhere`, `Disabled`), validity and links to readers and plans: each can open a door (a TEST card only as `references/access-control.md` allows, with a yes)
- raw Modbus/HTTP transactions
- blind calibration (it moves blinds)
- permissions of users and groups (reading them is fine: `references/reading.md`)
- replacing a TapHome Bus module (`references/bus-modules.md`: a wrong order deletes the real devices)
- an interface's line settings or `Port` while devices run on it (Modbus RTU baud rate, a serial port another interface holds), a ZigBee new or reinitialized network, deleting the TapHome Bus or a virtual interface (the app never offers it), device scans of real interfaces and the Modbus bus scanner on a real bus (a scan adds what it finds; the scanner floods the line), the SIP interface's `SipUserMappings` (who gets the doorbell calls), doorbell calls (`MessageDoorbellStateRequest` Answer/Call opens the door station's audio; a SIP INVITE to the Core rings the users' phones), and camera PTZ moves (`references/interfaces.md`)
- the terminal configuration of TapHome Bus modules that have devices in use (see `references/bus-modules.md`)

## Before saying that something is broken or missing

These tools decode a protocol that nobody documented, so an odd result can be a fault of the tool. Before telling the user that something stopped, is missing or doesn't work, confirm it from a second source that doesn't use the same code: the raw reply (`RAW=1 ask.mjs`), the device log, the live value, or a neighbouring device. If the sources disagree, look for the fault in the tool first. What isn't confirmed yet is a guess; say so.

- `history.mjs` reports points without a value, and a last recorded value that differs from the live one. Don't ignore these lines.
- A fault found in a decoder gets a test in `test/` with an example worked out by hand, before the fix is committed. Run the tests with `node --test` in the clone root; they need no Core.

## Common workflows

**"Why did / didn't X happen?"** Run `why.mjs <device>` first; it combines everything below. Then read the answer off it: the log line names the rule and device that caused a change, and for each rule the status plus the variable values let you evaluate its condition formula by hand (e.g. `Te + 2 < Se` with `Te=48`, `Se=51`). Follow up with `rule.mjs <id>` for a rule, or `why.mjs` on the device that started the chain (`from device …`). The pieces, for when you need them separately:
- **the device log:** each change with its origin (Manual / App / SmartRule), the rule id and the triggering device. `{"$type":"MessageGetDeviceLogRequest","DeviceId":N}`
- **the rules affecting the device** and their live status (`LimitedByCondition` = blocked by its limiting condition right now). `{"$type":"MessageGetAffectingObjectsInfoRequest","DeviceId":N}`
- **the rule text and condition formula,** from `out/config/smartrules.txt` and `smartrules/<id>-*.json`
- **the current values** of the condition's input devices
- **the last-run variable values** for script or formula rules: `MessageGetScriptLastRunValuesRequest`

**History.** Use `history.mjs`. History exists only for values with recording on (`EnabledValueAggregations` on the device). The Core keeps raw values for about 5 h, hourly averages for about 8 days, and daily and monthly averages for 1 year. Older data is in the TapHome cloud: add `--cloud` (raw values then reach back to when recording was turned on). So "recording is on" plus only 5 h of points from the Core is normal; don't conclude there is no older history. See `references/reading.md`.

**Shared code.** `probe/lib.mjs` holds what the tools share: `connect()` (one session with the live configuration and an `ask(req)` that returns the decoded reply), the name index (`resolveDevice`, `resolveRule`, `valueText`, `describeRule`, rules by device), and the decoders for history, logs, script values and errors. A new read-only tool is a few lines on top of it; see `why.mjs`.

**Editing a rule.**
1. Run `pull <id>`. Edit `out/edit/<id>.json`, copying action shapes from existing rules in `out/config/smartrules/`.
2. Run `push <id>` (a dry run). It shows a field diff, and it refuses if there are typos, if the `Id` changed, or if the live rule changed since the pull.
3. If the diff shows only what you intended, run `push <id> --send` (a tested write; see "Safety routine").
4. The Core fills in `TriggerInputs` and the priorities itself. `restore <id> --send` undoes the change.

## Reference files

Read only the one you need:
- `references/new-core.md`: **read it first when the Core has protocol 90 or newer** (Core 2026.1; `version.mjs` shows it): new value types, rule types and shapes, `MessageExecuteActions`, changes in scripts, what was tested there. The other files describe protocol 89 unless they say otherwise.
- `references/protocol.md`: connection, framing, auth, encoder rules and gotchas (Node's built-in WebSocket fails; use `rawws.mjs`).
- `references/smart-rules.md`: `TriggerModel` fields, limiting conditions, action shapes, rule types, and details of writing and editing rules.
- `references/rule-types.md`, compiled from the decompiled app:
  - every rule type with its id, the Slovak name the app shows, and its fields and defaults, including types 46–54 of Core 2026.1 (Podmienka, Plánovač, Energetický manažér, Ovládač svetiel, Oneskorenie, PID regulátor, …) and the parameter versions a protocol-89 Core refuses
  - hold vs one-time actions, action and timing types
  - the device's manual-override setting (`ManualChangeTimeout`, on Core 2026.1 one of seven modes)
  - how the app orders priorities
  - the virtual device Interface/Model list
  - per-type notes from the editors, and how the Alarm rule arms and disarms

  Read it before designing or editing a rule of a type you haven't written before, and when a press or app command "does nothing".
- `references/core-engine.md`, read from the Core's own source:
  - how rules are evaluated, which rule wins an output, the default priority of each type
  - one-time actions, and why a notification is sent once per rule state (plus the 10-per-hour throttle)
  - Modbus timeouts, retries, register blocks, and when a value turns NaN

  Read it when a rule acts unexpectedly, a notification doesn't come, or a Modbus value shows NaN or errors spread across one slave's devices.
- `references/device-settings.md`, from the source; the sun rule, small changes, periodic write, thresholds and negation are tested on TEST objects, the rest isn't:
  - blinds: travel and tilt times, calibration, why a small change is ignored, the window and sun settings and how the sun rule computes level and slope
  - safe values (what a bus module does without the Core), dimmer linearization and output types
  - negated inputs, sensor calibration, minimum time between updates, periodic write, change thresholds, the Wiegand reader's PIN settings

  Read it before changing a service setting, and when blinds stop at the wrong place or the sun rule closes them at the wrong time.
- `references/device-errors.md`: every device error code with the text the app shows (Slovak and English), severities and specifiers, and which devices answer the error list request.
- `references/reading.md`:
  - history, device logs and script values
  - affecting rules and service attributes
  - Modbus and bus health
  - meters: consumption per hour, day, month or year from the `SumOrIntegral` statistics, the app's tabs, groups and the rest
  - the Core's IP scanner (which devices are on its LAN; not tried live)
  - permissions: what the numbers mean and why somebody doesn't see a device
  - the script abbreviations of all value types (`Te`, `St`, …)
  - the settings pages: users, location, network, exports, access
  - other read-only requests
- `references/writing.md`:
  - service actions of modules (list and run; the Core doesn't check parameter ranges)
  - device control action keys, the blind ones included (tested on a virtual blind only)
  - virtual devices and device properties, each virtual type's own settings, groups (universal groups need protocol 90)
  - the history toggle and manual override
  - zones, favourites and their order, date periods and exports
  - media and week plans
  - which changes the Core broadcasts
- `references/mqtt.md`: the Core's MQTT Broker interface, Packet Parser MQTT modules (`RootTopic` is the literal subscription filter, so use `prefix/#`), child devices with listener scripts (`RECEIVEDMSG`), debugging with `mqtt-sub.mjs`, and Shelly Gen2 as a publisher.
- `references/interfaces.md`: every interface of the app's "Add new interface" dialog: model name, what the add request sends, its settings, how devices get onto it (`Message<Interface>ConfigRequest` with the config JSON), free serial ports, the long-running device scan (it adds what it finds at once), what the Core sends as a TapHome Protocol client (scan, poll, SET; tested with an emulator), Modbus TCP, Packet Parser TCP/UDP/FTP and Daikin behaviour on the wire (tested with emulators), Modbus manual transactions, a register that is a command on write and a state on read (the value flips back after a change in the app), the bus scanner, the template library and how to import a template without the app (`probe/template.mjs`; tested), why RTU over TCP isn't available on protocol 89, the Jablotron full-slot list, ZigBee clusters, and what is tested. IP camera / SIP door station reads (ONVIF device info, streams, scan) are tested live; camera properties include `ControlButtonIdsString` (the buttons under the doorbell video). The Core's built-in SIP server (REGISTER without auth, INVITE from door stations only, ringing via push, audio over the WebSocket or P2P; it doesn't forward to SIP phones) is described from the source.
- `references/exposed-devices.md`: slave interface types and what `Parameter1`–`6` mean for each, the TapHome API config and device ids (API id ≠ Core id), the Modbus slave register map, and every request. A TEST TapHome Protocol UDP interface and a TEST Modbus TCP slave are tested end to end (add, settings, devices, reads and writes from the LAN, delete; the Modbus register scaling is there); the API interface stays never-touch. TEST devices on the API interface are tested too (explicit API ids, REST reads and writes with range checks, webhook format). The Core accepted a second API interface, which the app forbids, and refreshing its token replaced the existing API token (restored through `Parameter1`): never add one on Core 2025.2. For Core 2026.1 it has the REST API V2 paths and the new register mapping of the Modbus slave.
- `references/access-control.md`: readers, cards (flags, `AccessEverywhere`), PIN and card hashes, week plans, links and date ranges, the access log codes, every request, and the safety rules for a TEST card. A TEST card was added, changed, linked and deleted: a new card gets `AccessEverywhere` at once, and -1 (not 0) is the wildcard when reading links. Also how a reader decides (tested): a change without `PinCodeHash` erases the PIN, the validity counts in whole days, and only the plans with the highest priority count.
- `references/bus-modules.md`: TapHome Bus terminal configuration (the full-list diff that can delete devices), the serial-number scheme, EXT/INT port sensors, the module LED, health, replacing a module (not tested), and the live diagnostic data of presence, push-button, Dim4 and KNX modules (reading drains the module's buffer).
