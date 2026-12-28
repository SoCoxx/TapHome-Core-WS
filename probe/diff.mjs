// Offline, read-only: what changed in the Core configuration between a snapshot and now, the check after a write
// (step 6 of the skill's safety routine). Compares two reconnect dumps by object id, not array position, so an
// added or deleted object doesn't shift every later one:
//   devices (by ID, names shown; CurrentValues/AggregatedValues ignored), smart rules (decoded, by Id),
//   dashboards (by DashboardId), dashboard sets, CCUs (by CcuId).
// Values whose key looks like a credential are shown as <changed>, never printed.
//
// Usage: node probe/dump.mjs && node probe/diff.mjs <snapshot.json> [current=out/reconnect.json]
// Exit code: 0 = no difference, 1 = differences listed.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadSchema, makeDecoder } from './schema.mjs';

const [before, after = join(import.meta.dirname, '..', 'out', 'reconnect.json')] = process.argv.slice(2);
if (!before) {
  console.error('usage: node probe/diff.mjs <snapshot.json> [current=out/reconnect.json]');
  process.exit(2);
}
const load = (f) => JSON.parse(readFileSync(f, 'utf8'));
const A = load(before), B = load(after);
const dec = makeDecoder(loadSchema());

const J = (v) => JSON.stringify(v, (k, x) => (typeof x === 'bigint' ? x.toString() : x));
const IGNORE = new Set(['CurrentValues', 'AggregatedValues', 'RequestsId']);
const SECRET = /pass|token|secret|PinHash|ActionConfirmation|Parameter1|salt|AccessKey/i;
const short = (v) => {
  const s = J(v);
  return s === undefined ? '(none)' : s.length > 100 ? s.slice(0, 97) + '…' : s;
};

let count = 0, lines = [];
const out = (label, path, x, y) => {
  const secret = SECRET.test(path);
  lines.push(`  ${label}${path}: ${secret ? '<changed>' : `${short(x)} -> ${short(y)}`}`);
};
// deep diff of two values, printing leaf changes under `label`
const walk = (label, x, y, path = '') => {
  if (IGNORE.has(path.split('.').pop())) return;
  const obj = (v) => v !== null && typeof v === 'object';
  if (!obj(x) || !obj(y)) {
    if (J(x) !== J(y)) out(label, path, x, y);
    return;
  }
  for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) walk(label, x[k], y[k], path ? `${path}.${k}` : k);
};
// match two arrays by an id function and diff each pair
const byId = (title, xs = [], ys = [], id, name) => {
  const mx = new Map(xs.map((o, i) => [id(o, i), o])), my = new Map(ys.map((o, i) => [id(o, i), o]));
  lines = [];
  for (const [k, o] of my) if (!mx.has(k)) lines.push(`  + added ${k} ${name(o)}`);
  for (const [k, o] of mx) if (!my.has(k)) lines.push(`  - removed ${k} ${name(o)}`);
  for (const [k, o] of my) if (mx.has(k)) walk(`${k} ${name(o)}: `, mx.get(k), o);
  if (lines.length) console.log(`${title}\n${lines.join('\n')}\n`);
  count += lines.length;
};

const rules = (c) => (c.SmartRules || []).map((b) => dec.message(Buffer.from(b, 'base64'), 'TriggerModel'));
const ruleName = (r) => r.Name || '(unnamed)' + (r.IsDeleted ? ' [deleted]' : '');

byId('devices', A.Devices, B.Devices, (d) => d.ID, (d) => d.Name);
byId('smart rules', rules(A), rules(B), (r) => r.Id, ruleName);
byId('dashboards (zones)', A.Dashboards, B.Dashboards, (d) => d.DashboardId, (d) => d.Name);
byId('dashboard sets', A.DashboardSets, B.DashboardSets, (_, i) => i, () => '');
byId('CCUs', A.Ccus, B.Ccus, (c) => c.CcuId, (c) => c.Name);

console.log(count ? `${count} difference(s)` : 'no difference');
process.exit(count ? 1 : 0);
