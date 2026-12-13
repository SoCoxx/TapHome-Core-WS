// Read-only Modbus failure logger for long runs. Appends every new failure to a CSV, one line per event:
//   - every POLL s: the per-register record of the last failed read/write of every Modbus module
//     (MessageModbusRegistersInfoRequest; the Core keeps only the LAST failure per register, so polling often
//     is what turns it into a history)
//   - every LOGS s: the log of every Modbus child device, new NaN entries = a value dropped by a failed read.
//     This also covers modules whose register record the Core can't return (SAVE VTC 700 throws on it).
// On start it records whatever both sources still hold (backfill), then only new events.
// The session is reopened when the Core stops answering.
//
// Usage: node modbus-watch.mjs [csv=out/modbus-watch.csv]   env: POLL=30 LOGS=300 (seconds)
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as P from './proto.mjs';
import { loadSchema, makeDecoder, makeEncoder } from './schema.mjs';
import { openSession } from './session.mjs';
import { loadConfig } from './config.mjs';
import { logEntries } from './lib.mjs';

const REPO = join(import.meta.dirname, '..');
const csv = process.argv[2] || join(REPO, 'out', 'modbus-watch.csv');
const POLL = Number(process.env.POLL || 30) * 1000, LOGS = Number(process.env.LOGS || 300) * 1000;
const cfg = loadConfig();
const schema = loadSchema();
const dec = makeDecoder(schema), enc = makeEncoder(schema, { strict: true });
const tagMap = schema.tagMap;
const TH_EPOCH = Date.UTC(2016, 0, 1);
const local = (ms) => new Date(ms).toLocaleString('sv-SE');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const q = (s) => `"${String(s ?? '').replace(/"/g, '""')}"`;

if (!existsSync(csv)) appendFileSync(csv, 'time,slave,module,source,what,error,devices\n');
// on a restart, skip what an earlier run already wrote: events older than the newest line in the CSV
const after = readFileSync(csv, 'utf8').trim().split('\n').slice(1).map((l) => Date.parse(l.slice(0, 19).replace(' ', 'T')))
  .filter(Number.isFinite).reduce((a, b) => Math.max(a, b), 0);
const write = (ms, slave, mod, source, what, error, devices) => {
  if (ms < after) return;
  appendFileSync(csv, [local(ms), slave, q(mod), source, q(what), q(error), q(devices)].join(',') + '\n');
};

let s = null, conf, byId, modules, kids;
async function open() {
  try { s?.close(); } catch {}
  s = await openSession({ ...cfg.session(), tagMap, log: () => {}, warn: false });
  conf = dec.message(s.reconnectRaw, 'MessageBase');
  byId = new Map((conf.Devices || []).map((d) => [d.ID, d]));
  const ccus = new Set((conf.Ccus || []).filter((c) => /Modbus/i.test(c.Model)).map((c) => c.CcuId));
  modules = (conf.Devices || []).filter((d) => ccus.has(d.CcuId) && d.Model === 'ModbusModule');
  const modIds = new Set(modules.map((m) => m.ID));
  kids = (conf.Devices || []).filter((d) => modIds.has(Number(d.DeviceProperties?.HardwareParentId)));
}
async function ask(req) {
  const rid = s.newRequestId();
  s.conn.sendBinary(enc.message({ ...req, RequestsId: rid }, 'MessageBase'));
  const t0 = Date.now();
  while (Date.now() - t0 < 15000) {
    let raw;
    try { raw = await s.next(500); } catch { continue; }
    if (!raw) throw new Error('session closed');
    const m = P.unwrap(raw, tagMap);
    for (const r of m.tag === 383 ? P.all(m.body, 1).map((f) => f.v) : [raw]) {
      const u = P.unwrap(r, tagMap);
      if (u.requestsId === rid && u.type === P.TYPE.Response) return dec.message(r, 'MessageBase');
    }
  }
  throw new Error('no reply');
}

const seen = new Set();
const name = (id) => byId.get(id)?.Name ?? `#${id}`;
const slaveOf = (modId) => byId.get(modId)?.DeviceProperties?.SlaveId ?? '?';

async function pollRegisters() {
  let n = 0;
  for (const mod of modules) {
    const r = await ask({ $type: 'MessageModbusRegistersInfoRequest', DeviceId: mod.ID });
    if (r.ErrorMessage) continue; // SAVE: Core-side NullReferenceException, covered by the device logs
    for (const [type, list] of Object.entries(r.Registers || {})) for (const x of list || []) {
      for (const [op, t] of [['read', x.LastUnsuccessfulReadTransaction], ['write', x.LastUnsuccessfulWriteTransaction]]) {
        if (!t?.UtcTime) continue;
        const key = `R${mod.ID}/${type}${x.Index ?? 0}/${op}/${t.UtcTime}`;
        if (seen.has(key)) continue;
        seen.add(key); n++;
        write(Date.parse(t.UtcTime), slaveOf(mod.ID), mod.Name, `reg-${op}`, `${type}${x.Index ?? 0}`,
          t.CommunicationErrorMessage ?? t.Response?.ExceptionMessage ?? 'no response', (x.Devices || []).map(name).join(' | '));
      }
    }
  }
  return n;
}

async function pollLogs() {
  let n = 0;
  for (const d of kids) {
    const log = logEntries(await ask({ $type: 'MessageGetDeviceLogRequest', DeviceId: d.ID }));
    for (const e of log) {
      if (!(e.Values || []).some((v) => Number.isNaN(v.Value))) continue;
      const key = `L${d.ID}/${e.TapHomeTime}`;
      if (seen.has(key)) continue;
      seen.add(key); n++;
      const mod = Number(d.DeviceProperties.HardwareParentId);
      write(TH_EPOCH + e.TapHomeTime * 1000, slaveOf(mod), name(mod), 'log-NaN', d.Name, '', `${d.ID}`);
    }
  }
  return n;
}

console.log(`[watch] ${local(Date.now())} writing ${csv}, registers every ${POLL / 1000} s, device logs every ${LOGS / 1000} s`);
let lastLogs = 0, fails = 0;
for (;;) {
  try {
    if (!s) await open();
    const nr = await pollRegisters();
    let nl = 0;
    if (Date.now() - lastLogs >= LOGS) { nl = await pollLogs(); lastLogs = Date.now(); }
    if (nr || nl) console.log(`[watch] ${local(Date.now())} +${nr} register, +${nl} log`);
    fails = 0;
  } catch (e) {
    fails++;
    console.log(`[watch] ${local(Date.now())} ${e.message}, reopening the session`);
    try { s?.close(); } catch {}
    s = null;
    await sleep(Math.min(300e3, 10e3 * fails));
    continue;
  }
  // wait by reading: the session acks what it reads, and the Core drops a client that leaves broadcasts unread
  const until = Date.now() + POLL;
  while (s && Date.now() < until) {
    let raw;
    try { raw = await s.next(Math.min(1000, until - Date.now())); } catch { continue; }
    if (raw === null) { console.log(`[watch] ${local(Date.now())} session closed while waiting, reopening`); s = null; }
  }
}
