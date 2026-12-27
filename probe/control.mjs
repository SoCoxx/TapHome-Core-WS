// Sends one device command the way the TapHome app does (MessageDeviceAction up to protocol 89, MessageExecuteActions
// since then, see action.mjs) and reports the Core's reply plus the value broadcasts that follow for that device.
//
// Usage: node control.mjs <deviceId> <action> [param ...]
//   action  set  -> see below (values by ValueLogType, like the REST API)
//   action  switch | dim-level | slide-level | blind-level | blind-slope | temperature | multi-value-switch |
//           variable-set-value | push-button | push-button-held | cct | hue-brightness | alarm | ...
//           With protocol 90 and up these keys are translated, and its own commands work too: Toggle, On, Off, NextValue,
//           PreviousValue, AddValue 0.1, SubtractValue 0.1, Stop, ForceUpForTime 1000 false, …
//   param   typed like ProtoParameterBase: true/false -> Bool, a number -> Double (what the app sends for
//           levels, set points, multi-value states and variables), normal|long|double|tripple -> ClickKind.
//           Force a type with a prefix: int:3  long:3  uint16:1000  float:1.5  double:1.5  str:abc  bool:true  click:long
// env: MODE=cloud (TapHome account from config.json), CORE_IP (overrides config.json host), DRY=1 (print the request, do not send it), WATCH=<seconds after reply, default 4>
import { join } from 'node:path';
import * as P from './proto.mjs';
import { loadSchema, makeDecoder, makeEncoder } from './schema.mjs';
import { openSession } from './session.mjs';
import { changedValues, expandConf } from './light.mjs';
import { loadConfig } from './config.mjs';
import { COMMAND_OF, TYPE_OF, commandRequest, isNewCore, valueRequest } from './action.mjs';

const cfg = loadConfig();
const [, , devArg, action, ...rawParams] = process.argv;
if (!action) { console.error('usage: node control.mjs <deviceId> <action> [param ...]'); process.exit(2); }
const deviceId = Number(devArg);
const CLICK = { normal: 1, long: 2, double: 3, tripple: 4, triple: 4 };

// ProtoParameterBase include tags (ProtoParameterBase.cs); each subtype has its value in field 1
function param(s) {
  const m = /^(\w+):(.*)$/.exec(s);
  const [t, v] = m ? [m[1].toLowerCase(), m[2]] : [null, s];
  const inner = (tag, field) => P.fBytes(tag, field);
  if (t === 'str') return inner(100, P.fString(1, v));
  if (t === 'int') return inner(101, P.fVarint(1, Number(v)));
  if (t === 'long') return inner(102, P.fVarint(1, BigInt(v)));
  if (t === 'uint16') return inner(108, P.fVarint(1, Number(v))); // blind-force-*-for-time casts to UInt16
  if (t === 'float') { const b = Buffer.alloc(4); b.writeFloatLE(Number(v)); return inner(111, Number(v) ? Buffer.concat([P.key(1, 5), b]) : Buffer.alloc(0)); }
  if (t === 'bool' || (!t && /^(true|false)$/i.test(v))) return inner(104, P.fBool(1, /^true$/i.test(v)));
  if (t === 'alarm') return inner(105, P.fVarint(1, Number(v))); // AlarmMode enum
  if (t === 'click' || (!t && CLICK[v.toLowerCase()])) return inner(106, P.fVarint(1, CLICK[v.toLowerCase()] ?? Number(v)));
  if (t === 'double' || (!t && v !== '' && !isNaN(Number(v)))) return inner(103, P.fDouble(1, Number(v)));
  throw new Error(`cannot type parameter "${s}"`);
}
// action "set": value by ValueLogType, like the REST setDeviceValue?valueTypeId=..&value=..
// params: <ValueLogType name or id>=<number>, e.g. VariableState=1  48=1  TemperatureSetPoint=21.5
// Resolved to the action key + parameter type the app itself sends (DeviceActionsHelper.GetDeviceKeyAction /
// GetValueToBe). The protocol also has MessageTapHomeApiSetDeviceValueRequest (a Values map), but a user
// session's handler rejects it with "Unknown device action received from App".
const schemaForEnums = loadSchema();
const VLT_NAME = schemaForEnums.enums.ValueLogType || {};
const VLT = Object.fromEntries(Object.entries(VLT_NAME).map(([id, n]) => [n.toLowerCase(), Number(id)]));
const BY_TYPE = {
  SwitchState: ['switch', (v) => `bool:${v > 0}`],
  AnalogOutputValue: ['dim-level', (v) => `double:${v}`], AnalogOutputDesiredValue: ['dim-level', (v) => `double:${v}`],
  TemperatureSetPoint: ['temperature', (v) => `double:${v}`],
  MultiValueSwitchState: ['multi-value-switch', (v) => `double:${v}`], MultiValueSwitchDesiredState: ['multi-value-switch', (v) => `double:${v}`],
  VariableState: ['variable-set-value', (v) => `double:${v}`],
  BlindsSlope: ['blind-slope', (v) => `double:${v}`],
  BlindsLevel: ['blind-level', (v) => `double:${v}`], SlideLevel: ['slide-level', (v) => `double:${v}`], // blind-level needs a slope-capable device
  ButtonPressed: ['push-button', (v) => `click:${v}`], ButtonHeldState: ['push-button-held', (v) => `bool:${v > 0}`],
  CorrelatedColorTemperature: ['cct', (v) => `double:${v}`], HueBrightness: ['hue-brightness', (v) => `double:${v}`],
  AlarmMode: ['alarm', (v) => `alarm:${v}`],
};
let sendAction = action, sendParams = rawParams, setType;
if (action === 'set') {
  if (rawParams.length !== 1) throw new Error('set takes exactly one ValueLogType=value');
  const [k, v] = rawParams[0].split('=');
  const name = /^\d+$/.test(k) ? VLT_NAME[k] ?? schemaForEnums.enums.PrimaryValueType?.[k] : VLT_NAME[VLT[k.toLowerCase()]] ?? Object.values(schemaForEnums.enums.PrimaryValueType || {}).find((n) => n.toLowerCase() === k.toLowerCase());
  if (!name || v == null || v === '' || isNaN(Number(v))) throw new Error(`cannot set "${rawParams[0]}"`);
  setType = [name, Number(v)];
  const map = BY_TYPE[name] ?? (/SwitchState$|WhenOn$|SetPoint$/.test(name) ? [name, () => v] : null); // the names of a newer Core
  if (!map) throw new Error(`cannot set "${rawParams[0]}" (supported: ${Object.keys(BY_TYPE).join(', ')})`);
  sendAction = map[0]; sendParams = [map[1](Number(v))];
}
// the app sends ClickKind for push-button even when given a number
const oldBody = (name) => Buffer.concat([
  P.fVarint(1, deviceId), P.fString(2, name), P.fString(3, sendAction),
  ...sendParams.map((s) => (sendAction === 'push-button' && /^\d$/.test(s) ? `click:${s}` : s)).map(param).map((p) => P.fBytes(4, p)),
]);
// the same for protocol 90 and up
function newRequest(conf, d) {
  if (setType) return valueRequest(conf, d, ...setType);
  const plain = sendParams.map((s) => s.replace(/^\w+:/, ''));
  if (TYPE_OF[sendAction]) {
    const v = plain[0] ?? '', n = CLICK[v.toLowerCase()] ?? (/^(true|false)$/i.test(v) ? Number(/^true$/i.test(v)) : v === '' ? NaN : Number(v));
    if (isNaN(n)) throw new Error(`${sendAction} needs a value`);
    return valueRequest(conf, d, TYPE_OF[sendAction], n);
  }
  const command = COMMAND_OF[sendAction] ?? sendAction;
  if (!Object.values(schemaForEnums.enums.DeviceActionType || {}).includes(command)) throw new Error(`this Core has no action "${sendAction}"`);
  return commandRequest(d, command, plain);
}

const tagMap = loadSchema().tagMap;
const dec = makeDecoder(schemaForEnums), enc = makeEncoder(schemaForEnums, { strict: true });
const s = await openSession({ ...cfg.session(), tagMap });
const conf = expandConf(dec.message(s.reconnectRaw, 'MessageBase'), dec), devices = conf.Devices || [];
const dev = devices.find((d) => d.ID === deviceId);
if (!dev) { console.error(`device ${deviceId} not found`); s.close(); process.exit(1); }
const vals = (d) => Object.fromEntries(Object.entries(d.CurrentValues || {}).map(([k, v]) => [k, v && typeof v === 'object' ? ('Value' in v ? v.Value : 0) : v]));
console.log(`[device] ${dev.ID} "${dev.Name}" ${dev.Model}  now ${JSON.stringify(vals(dev))}`);

let request;
try { request = isNewCore(conf) ? newRequest(conf, dev) : null; if (!request) oldBody(dev.Name); } catch (e) { console.error(`[refused] ${e.message}`); s.close(); process.exit(1); }
const frameOf = (rid) => (request ? enc.message({ ...request, RequestsId: rid }, 'MessageBase') : P.wrap(101, oldBody(dev.Name), rid));
if (process.env.DRY) {
  console.log(`[dry] ${sendAction}(${sendParams.join(', ')})`, JSON.stringify(dec.message(frameOf(2), 'MessageBase')), frameOf(2).toString('hex'));
  s.close(); await new Promise((r) => setTimeout(r, 300)); process.exit(0);
}
s.requireTested(`${sendAction} on device ${dev.ID}`);
const rid = s.newRequestId();
const frame = frameOf(rid);
console.log(`[send] ${sendAction}(${sendParams.join(', ')}) RequestsId=${rid} ${frame.length} bytes`);
s.conn.sendBinary(frame);

const WATCH = Number(process.env.WATCH ?? 4) * 1000;
let replyAt = null;
const t0 = Date.now();
const handle = (raw) => {
  const m = P.unwrap(raw, tagMap);
  if (m.tag === 383) { for (const f of P.all(m.body, 1)) handle(f.v); return; }
  if (m.requestsId === rid && m.type === P.TYPE.Response) {
    replyAt = Date.now();
    const d = dec.message(raw, 'MessageBase');
    const flags = d.ResponseFlagsId ?? 0;
    console.log(`[reply] +${replyAt - t0} ms ${m.name} flags=${flags} (${['', 'Handled', 'Failed', 'Handled|Failed'][flags] || 'None'})` +
      `${d.ErrorMessage ? ' error="' + d.ErrorMessage + '"' : ''}${d.ErrorCode ? ' code=' + d.ErrorCode : ''}`);
    return;
  }
  const c = changedValues(raw, dec);
  if (c?.id === deviceId) for (const [name, v] of c.values) console.log(`[value] +${Date.now() - t0} ms ${name} = ${typeof v === 'object' ? JSON.stringify(v) : v}`);
};
while (Date.now() - t0 < 15000 && !(replyAt && Date.now() - replyAt > WATCH)) {
  let raw;
  try { raw = await s.next(500); } catch { continue; }
  if (!raw) { console.log('[closed]'); break; }
  handle(raw);
}
if (!replyAt) console.log('[reply] none within 15 s');
s.close();
setTimeout(() => process.exit(0), 300);
