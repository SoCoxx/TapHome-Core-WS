// Listen-only session: prints every broadcast except the constant value-change / ping traffic, so a change made from
// another session (the app, or ask.mjs in a second terminal) shows whether the Core notifies other clients about it.
// Usage: node listen.mjs [seconds=120] [--log <device> [<device> …]] [--errors] [--errors-of <device> [<device> …]]
//   --log     subscribe to the device log of these devices (id or name words, one argument each) and print each new
//             entry as it happens, with origin and the rule that caused it; `--log all` takes every switch, variable,
//             multi-value switch, thermostat, blind and contact
//   --errors  subscribe to device errors of every Modbus device and to the errors of every smart rule
//   --errors-of  subscribe to the device errors of these devices (id or name words), any interface
// The subscriptions are what the app sends when a device's log or error page is open (no reply, nothing changes on
// the Core); they end with the session. Without options the session sends nothing after login.
// env ALL=1 also shows value changes and aggregated values.
import * as P from './proto.mjs';
import { openSession } from './session.mjs';
import { expandConf } from './light.mjs';
import { loadConfig } from './config.mjs';
import { schema, dec, enc, J, makeIndex, translator, logEntries, logLine, errorLine } from './lib.mjs';

const cfg = loadConfig();
const args = process.argv.slice(2);
const errors = args.includes('--errors');
// the values after a flag, up to the next flag
const after = (flag) => { const i = args.indexOf(flag); if (i < 0) return []; const rest = args.slice(i + 1); const j = rest.findIndex((a) => a.startsWith('--')); return j < 0 ? rest : rest.slice(0, j); };
const logArgs = after('--log'), errArgs = after('--errors-of');
const first = args.findIndex((a) => a.startsWith('--'));
const seconds = Number(args.slice(0, first >= 0 ? first : undefined).find((a) => /^\d+$/.test(a)) || 120);
const tagMap = schema.tagMap;
const QUIET = /DeviceValues?Changed|NewDeviceValuesSnapshotId|AggregatedValueChanged|Ping|Pong|Acknowledg|ModuleUptime/;

const s = await openSession({ ...cfg.session(), tagMap, log: () => {} });
const conf = expandConf(dec.message(s.reconnectRaw, 'MessageBase'), dec);
const idx = makeIndex(conf, translator(cfg));
const send = (m) => s.conn.sendBinary(enc.message({ ...m, RequestsId: s.newRequestId() }, 'MessageBase'));

let logIds = [];
if (logArgs.includes('all')) {
  logIds = conf.Devices.filter((d) => /Switch|MultiValue|Thermostat|Blind|ReedContact|Variable/.test(d.Model) && !/Module/.test(d.Model)).map((d) => d.ID);
} else {
  try { logIds = logArgs.map((q) => idx.resolveDevice(q).ID); } catch (e) { console.error(e.message); s.close(); setTimeout(() => process.exit(1), 300); await new Promise(() => {}); }
}
let errIds = [];
try { errIds = errArgs.map((q) => idx.resolveDevice(q).ID); } catch (e) { console.error(e.message); s.close(); setTimeout(() => process.exit(1), 300); await new Promise(() => {}); }
for (const id of errIds) send({ $type: 'MessageDeviceErrorsSubscribeBroadcastRequest', DeviceId: id, OriginId: 0 });
for (const id of logIds) send({ $type: 'MessageDeviceLogSubscribeBroadcastRequest', DeviceId: id });
const mb = errors ? conf.Devices.filter((d) => /^Modbus/.test(d.Model)) : [];
for (const d of mb) send({ $type: 'MessageDeviceErrorsSubscribeBroadcastRequest', DeviceId: d.ID, OriginId: 0 });
if (errors) for (const r of idx.rules) send({ $type: 'MessageTriggerErrorsSubscribeBroadcastRequest', TriggerId: r.Id });

const subs = [logIds.length && `log of ${logIds.length <= 3 ? logIds.map((id) => idx.devName(id)).join(', ') : `${logIds.length} devices`}`,
  errors && `errors of ${mb.length} Modbus devices and ${idx.rules.length} rules`,
  errIds.length && `errors of ${errIds.map((id) => idx.devName(id)).join(', ')}`].filter(Boolean);
console.log(`[listen] ${seconds} s, ${new Date().toLocaleTimeString('sv-SE')}${subs.length ? `, subscribed: ${subs.join('; ')}` : ''}`);
const t0 = Date.now();
const show = (raw) => {
  const m = P.unwrap(raw, tagMap);
  if (m.tag === 383) { for (const f of P.all(m.body, 1)) show(f.v); return; }
  if (QUIET.test(m.name) && !process.env.ALL) return;
  const o = dec.message(raw, 'MessageBase');
  const t = `[${new Date().toLocaleTimeString('sv-SE')}]`;
  if (m.name === 'MessageDeviceLogSubscribedBroadcast') { for (const e of logEntries(o)) console.log(`${t} log ${idx.devName(o.DeviceId)}: ${logLine(e, idx, o.DeviceId)}`); return; }
  if (/ErrorsSubscribedBroadcast$/.test(m.name)) { // the full current error list of one device or rule
    const kind = /Trigger/.test(m.name) ? 'Trigger' : 'Device';
    const who = kind === 'Trigger' ? idx.ruleName(o.TriggerId) : idx.devName(o.DeviceId);
    const errs = o.DeviceErrors || o.TriggerErrors || [];
    if (!errs.length) console.log(`${t} ${who}: no errors now`);
    for (const e of errs) console.log(`${t} ${who}: ${errorLine(e, kind, idx)}`);
    return;
  }
  console.log(`${t} ${m.name} ${J(o).slice(0, 400)}`);
};
while (Date.now() - t0 < seconds * 1000) {
  let raw;
  try { raw = await s.next(1000); } catch { continue; }
  if (!raw) { console.log('[closed]'); break; }
  show(raw);
}
s.close();
setTimeout(() => process.exit(0), 300);
