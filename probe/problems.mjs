// What is wrong in the house right now, in one session. Read-only. Prints:
//   - devices whose status reports errors or warnings, with the texts of the errors
//   - devices without a usable value (every measured value is NaN), grouped by module
//   - smart rules with errors
//   - Packet Parser modules whose requests fail (the Core's counters), and Modbus failures and overdue registers
//   - devices switched by hand that a rule would control otherwise (not a fault, but often the answer to "why doesn't it")
//
// Usage: node problems.mjs [hours=24]   (how far back Modbus failures are listed)
import { connect, deviceStatusText, errorLine, localTime } from './lib.mjs';
import { modbusModules, moduleHealth } from './modbus-health.mjs';

const hours = Number(process.argv[2] || 24);
const th = await connect({ offline: false });
const { idx, conf } = th;
const devices = [...idx.devById.values()].filter((d) => !d.IsIgnored && String(d.DeviceProperties?.IsIgnored) !== 'True');
const parentOf = (d) => d.HardwareParentId || Number(d.DeviceProperties?.HardwareParentId) || 0;
const since = (v) => (v?.at ? ` since ${localTime(v.at).slice(5, 16)}` : '');
const MAX = 40;
let found = 0;
const section = (title, lines, count = lines.length) => {
  if (!lines.length) return;
  found += count;
  console.log(`\n${title}\n${lines.slice(0, MAX * 2).map((l) => `  ${l}`).join('\n')}${lines.length > MAX * 2 ? `\n  … ${lines.length - MAX * 2} more lines` : ''}`);
};

// ---------- device status ----------
const bad = devices.filter((d) => idx.values(d).DeviceStatus?.value);
const lines = [];
for (const [i, d] of bad.entries()) {
  const v = idx.values(d).DeviceStatus;
  lines.push(`${idx.devName(d.ID)}  [${d.Model}]  ${deviceStatusText(v.value)}${since(v)}${parentOf(d) ? `  on module ${idx.devName(parentOf(d))}` : ''}`);
  if (i >= MAX) continue; // the texts of the first ones are enough
  const errs = (await th.ask({ $type: 'MessageGetDeviceErrorsRequest', DeviceId: d.ID }, { timeout: 5000 }))?.DeviceErrors || [];
  for (const e of errs.slice(0, 5)) lines.push(`    ${errorLine(e, 'Device', idx)}`);
}
section('DEVICES THAT REPORT ERRORS OR WARNINGS', lines, bad.length);

// ---------- no usable value ----------
// A sensor often carries a value it never measures (e.g. Humidity on a pure thermometer), so only a device with nothing but NaN counts
const noValue = devices.filter((d) => {
  const v = Object.entries(idx.values(d)).filter(([k]) => !['DeviceStatus', 'OperationMode'].includes(k));
  return v.length && v.every(([, x]) => Number.isNaN(x.value));
});
const groups = Map.groupBy ? Map.groupBy(noValue, parentOf) : noValue.reduce((m, d) => m.set(parentOf(d), [...(m.get(parentOf(d)) ?? []), d]), new Map());
section('DEVICES WITHOUT A VALUE (NaN; normal for an unused input or an appliance that is off)', [...groups].flatMap(([p, l]) => [`${p ? `on module ${idx.devName(p)}` : 'without a module'}:`, ...l.map((d) => `    ${idx.devName(d.ID)}  [${d.Model}]${since(Object.values(idx.values(d)).filter((x) => Number.isNaN(x.value))[0])}`)]), noValue.length);

// ---------- rules ----------
const ruleLines = [], badRules = Object.entries(conf.SmartRuleErrorStatuses || {}).filter(([, s]) => s).map(([id]) => Number(id));
for (const id of badRules) {
  const r = idx.ruleById.get(id);
  ruleLines.push(`#${id} ${r?.Name ?? '?'}${r?.IsEnabled ? '' : '  (disabled)'}`);
  for (const e of ((await th.ask({ $type: 'MessageGetTriggerErrorsRequest', TriggerId: id }))?.TriggerErrors || []).slice(0, 5)) ruleLines.push(`    ${errorLine(e, 'Trigger', idx)}`);
}
section('SMART RULES WITH ERRORS', ruleLines, badRules.length);

// ---------- communication ----------
const comm = [];
for (const d of devices.filter((x) => /^PacketParserModule/.test(x.Model))) {
  const a = (await th.ask({ $type: 'MessageGetServiceAttributeValuesRequest', ObjectIdTypeId: 0, ObjectId: d.ID, AttributeName: 'd_AdapterTaskSuccess' }, { timeout: 5000 }))?.Attributes?.find((x) => x.Definition?.Name?.trim() === 'd_AdapterTaskSuccess');
  const m = /total: (\d+), failed: (\d+)/.exec(a?.StringValue ?? '');
  if (m && Number(m[2])) comm.push([Number(m[2]) / Number(m[1]), `${idx.devName(d.ID)}  ${m[2]} of ${m[1]} requests failed since the Core started (${(100 * m[2] / m[1]).toFixed(2)} %)`]);
}
section('PACKET PARSER MODULES WITH FAILED REQUESTS', comm.sort((a, b) => b[0] - a[0]).map((x) => x[1]));
const modbus = [];
let failing = 0;
for (const mod of modbusModules(th)) {
  const h = await moduleHealth(th, mod, hours), l = [h.error && `! ${h.error}`, h.stale, ...(h.fails ?? []).slice(0, 8), h.fails?.length > 8 && `… ${h.fails.length - 8} more`].filter(Boolean);
  if (l.length) { failing++; modbus.push(h.head, ...(h.summary ? [`    ${h.summary}`] : []), ...l.map((x) => `    ${x}`)); }
}
section(`MODBUS, LAST ${hours} H (only the last failure of each register is known, so this shows when, not how often)`, modbus, failing);

console.log(found ? '' : '\nNo problems found.');

// ---------- by hand ----------
const manual = devices.filter((d) => idx.values(d).OperationMode?.value === 1 && (idx.byDevice.get(d.ID) || []).some((x) => x.role === 'output' && x.rule.IsEnabled));
if (manual.length) {
  console.log(`NOT A FAULT: SWITCHED BY HAND, so a rule doesn't control them at the moment (${manual.length})`);
  for (const d of manual.slice(0, MAX)) console.log(`  ${idx.devName(d.ID)}  ${idx.valuesLine(d)}${since(idx.values(d).OperationMode)}`);
  if (manual.length > MAX) console.log(`  … ${manual.length - MAX} more`);
}
console.log(`\nchecked: ${devices.length} devices, ${idx.rules.length} rules, ${modbusModules(th).length} Modbus modules`);
th.close();
