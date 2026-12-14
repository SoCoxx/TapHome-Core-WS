# The Core as a Linux system (from its package)

Read from the `taphomecore` 2025.2.32396 package: its systemd unit, shell scripts, udev rules and watchdog. None of this is reachable over the WebSocket. It explains what the Core does on its own: restarts, reboots, backups, USB stick commands and the clock. Use it to answer "why did the Core restart", "what does a backup contain", "what does a USB stick do". The status page `http://<core>/` (no login, `exposed-devices.md`) shows the uptime, so a reset uptime is the visible sign of a restart.

## Service and watchdog

- The Core is the systemd service `th-core` (`/opt/taphomecore/dotnet/TapHome.Core.Console.dotnet`).
  - Working directory `/var/lib/taphomecore/`: `main.db`, `app.config.xml`, `TapHome.LocationId`, `TapHome.InstallationName`.
  - Media are under `/var/lib/taphomecore-emmc/`.
  - The value-history cache (`HistoryItemsSerialized*`) is in a RAM disk, `/var/lib/taphomecore-tmpfs-sync/`, which is synced to flash. `SIGUSR1` makes the Core flush it.
- `Restart=always`, `RestartSec=30`: after any exit or crash the Core is back about 30 s later.
- **Watchdog:** the Core pings systemd's watchdog (`sd_notify WATCHDOG=1`, at most every 3 s). If it misses its timeout, systemd kills and restarts it.

  | Timeout | When |
  |---|---|
  | 40 s | normal running |
  | 5 min | while starting and migrating the database, while saving a changed configuration, during a device scan, deleting a device or changing a serial number, after an unhandled exception (while the crash dump is written), or on `SIGVTALRM` |
  | 30 min | on `SIGPROF` |

  - `SIGALRM` sets the normal timeout again.
  - The `watchdog` key in `app.config.xml` (default `True`) turns this on.
  - `TapHomeDog` with `libtaphomedog.so` is a small wrapper over `/dev/watchdog`: open, set timeout, ping, status, close. The cleanup script calls it after the service stops.
- **After every stop** (`th-core-cleanup.sh`):
  - copies the Core's log and the last 500 journal lines to the persistent log directory
  - keeps the last 2 core dumps
  - on a non-zero exit, reports `core.service.crash` or `core.service.exit`, with the exit code, to TapHome's cloud log
  - A `crash.log` in the working directory holds the last crash.
- **Signals:** `SIGHUP` rotates the log, `SIGTERM` and `SIGINT` stop the Core.

## Automatic restarts and reboots

| Cause | What happens | Script |
|---|---|---|
| The Core hangs longer than its watchdog timeout | systemd kills and restarts it | unit `WatchdogSec` |
| `MemAvailable` below 150 000 kB | normal reboot of the whole Core; `/proc/meminfo` and `ps aux` go to `taphome.log` first | `th-memcheck.sh` |
| `MemAvailable` below 130 000 kB | hard reboot through sysrq (no clean shutdown) | `th-memcheck.sh` |
| The clock is more than 120 s off NTP | the Core service is stopped, the clock is stepped, the service is started again (`core.service.restart reason:timesync`) | `th-time-sync.sh` |
| More than 110 threads (old Mono runtime only) | thread dump, then `kill -9` and start | `th-mono-threads-inspection.sh` |
| CPU above 90 °C / 95 °C | not a restart: the maximum CPU clock drops from 1008 to 816 / 648 MHz, checked every 10 s | `th-cpu-clock-speed.sh` |

The package ships these scripts. How often memcheck and the time check run is set by the OS image, which isn't in the package.

## Clock

- **Early boot:**
  - The Core reads the hardware clock (RTC).
  - If the RTC time is outside 2019–2038, it falls back to the OS image's build date.
- **Boot:** it steps the clock from `0.pool.ntp.org` … `3.pool.ntp.org` and writes it back to the RTC.
- **Clock source:** one of the files `/run/taphome.timesync_online`, `_hwclock`, `_fallback` or `_undefined` exists.
- **Later checks:**
  - An offset over 120 s restarts the Core (above).
  - A smaller offset is slewed.
  - Without internet the Core runs on the RTC.
- **RTC battery:** the login status script warns "Hwclock battery status error".
- A wrong clock shifts schedules and sunrise/sunset rules, and the 120 s rule restarts the Core when NTP comes back.

## Backups, restore, clone and factory reset (`th-backup.sh`)

- **Backup file (`.bkp`):** a `tar.gz` with two parts.
  - `_meta`: version, UTC date, requestor, Core version, installation name.
  - `backup.tar.gpg`: an AES-256 symmetric `gpg` archive of `/var/lib/taphomecore`, the eMMC and media directories, the RAM disk and `app.config.xml`, without `gpio.conf`.
  - The RAM disk is flushed first (`SIGUSR1`).
- **Restore** is refused unless all of these hold, and only while the Core service is stopped:
  - the backup's `TapHome.LocationId` equals this Core's
  - the Core token in `app.config.xml` equals this Core's
  - the backup's database version is not newer than the current one
- **What a restore keeps and drops:**
  - It keeps this Core's `app.config.xml`, `TapHome.InstallationName` and `TapHome.LocationId`.
  - It deletes the session id, the history cache and the database hash, so every app does a full reload.
- **Clone:** the same without the location and token checks. The installation is renamed `<name>_clone`, and every cloud user is flagged for a cloud sync.
- **Factory reset:**
  - deletes every data file except `app.config.xml`, `gpio.conf` and `TapHome.LocationId`
  - restores the default network configuration
- **From the app:** restore, clone and reset run as `restore_from_app`, `clone_from_app` and `reset_from_app`: stop the Core, run the step, start the Core. Each is reported to TapHome's cloud log (`core.system.backup`, `restore`, `clone`, `reset`) with who asked.

All of these are on the never-touch list (`SKILL.md`). This section is for answering questions, not for running anything.

## USB stick commands (`th-usb-command.sh`)

The Core acts on a USB stick that has one of these folders in its root. The first match in this order wins:

| Folder | What the Core does |
|---|---|
| `network-reset` | if the network configuration differs from the default: restores the default, saves logs to the stick, reboots |
| `backup-create` | writes `<token>.bkp` into `backup-create/<time>-<token>/`, then moves it to `Archive/backup-create/` |
| `backup-restore` | stops the Core, restores `backup-restore/<token>.bkp` (same checks as above), starts the Core, renames the folder and moves it to `Archive/` |
| `auto-restore` | the same from `auto-restore/<token>.bkp`, but the folder is **not** archived, so the stick restores again whenever it is processed |
| `save-logs` | journal, `/var/log`, the health check and the status page go to `logs/<token>.<time>.bkp` |
| `reset-factory-defaults` | first a backup (as `backup-create`), then a factory reset |

- `<token>` is the Core's 16-character token from `app.config.xml`, or the `eth0` MAC address without colons.
- What happened is appended to a log file on the stick.

## Serial ports

- **Port names (udev rules):** `ttyBUS0`, `ttyBUS1` and `ttyBUS2` are interfaces 0, 2 and 4 of the internal USB-to-serial chip. `ttyBUS3` is `ttyS1`. The app shows them as BUS1–BUS4.
- **Unplugging (`TapHome.IO.Ports`):** when a port's `/dev` node disappears, the port closes. When the node comes back, the port reopens by itself, so an unplugged and replugged USB dongle recovers without a Core restart.

## Health check thresholds (`th-check`, used by TapHome support)

| Check | Flagged when |
|---|---|
| Core threads | outside 30–80 |
| `PRESS_LONG` lines in the Core log | more than 20 |
| `Could not resolve host` / `Exception` in the log | more than 50 / 200 |
| `main.db` | `pragma integrity_check` fails, the support user exists twice, a device has more than 50 properties, more than one virtual CCU, or duplicate history rows |
| memory | Core RSS above 190 MB |
| cloud | `/run/taphome.connected` is not `1` |
| cloud login | `AccessToken mismatch` in the log (location id and access token don't match) |
| cloud link | `Did not receive valid Pong response to Ping` in the log |
| crashes | `crash.log` exists, or `Unhandled exception` in the journal |
| watchdog | disabled in `app.config.xml` |
