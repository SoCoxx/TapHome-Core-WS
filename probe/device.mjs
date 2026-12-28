// How one device or module is set up and what its scripts did last. Read-only. Prints:
//   - the device, its interface and module, live values and errors
//   - its settings, scripts, module variables and service attributes (the app's service settings), with their live values
//   - the debugger's last run of each script (variable values per step)
//   - for a module, the devices on it with their values; on Modbus also its register record
// Passwords and user names in the settings are not printed; a script is printed as it is.
//
// Usage: node device.mjs <device id | name words> [--no-runs]
//   --no-runs   leave out the scripts' last runs
import { connect, errorLine, lastRunLines, multiValueStates, ago, thDate } from './lib.mjs';
import { moduleHealth } from './modbus-health.mjs';

const args = process.argv.slice(2), runs = !args.includes('--no-runs');
const query = args.filter((a) => !a.startsWith('--')).join(' ');
if (!query) { console.error('usage: node device.mjs <device id | name words> [--no-runs]'); process.exit(2); }
const th = await connect({ offline: false });
const { idx, conf } = th;
let d;
try { d = idx.resolveDevice(query); } catch (e) { console.error(e.message); th.close(); process.exit(1); }

const props = d.DeviceProperties || {};
const isScript = (k, v) => /Script|Formulas/.test(k) || /^(Read|Write)[A-Z]\w*$/.test(k);
const SECRET = /pass(word|phrase)?$|pwd|token|secret|api_?key|^user(name)?$|login$/i;
const NOISE = /^(ZoneId|CategoryId|HardwareParentId|IconId|IsIgnored|DeviceType|Value\d+(Index|Name|IconId)|ValueDescriptionsSerialized|O(n|ff)State(IconId|SerializedIcon)|SerializedIcon|ID|Name|Model|SerialNumber|PropertiesVersion)$/; // shown elsewhere, or only for the app's looks
const block = (text, pad = '    | ') => text.split(/\r?\n/).map((l) => `${pad}${l}`).join('\n');
const parse = (v) => { try { const x = JSON.parse(v); return x && typeof x === 'object' ? x : null; } catch { return null; } };

// ---------- the device ----------
const where = [idx.groupName(d.ZoneId), idx.groupName(d.CategoryId)].filter(Boolean).join(' / ');
const ccu = (conf.Ccus || []).find((c) => c.CcuId === d.CcuId);
const parent = d.HardwareParentId || Number(props.HardwareParentId) || 0;
console.log(`${idx.devName(d.ID)}  [${d.Model}]${where ? `  ${where}` : ''}${d.IsIgnored ? '  (ignored)' : ''}`);
if (ccu) console.log(`  interface: ${idx.show(ccu.Name)} [${ccu.Model}]`);
if (parent) console.log(`  module: ${idx.devName(parent)} [${idx.devById.get(parent)?.Model ?? '?'}]`);
console.log(`  now: ${Object.keys(idx.values(d)).map((k) => idx.valueText(d, k, { since: true })).join('  ') || '(no values)'}`);
const errs = (await th.ask({ $type: 'MessageGetDeviceErrorsRequest', DeviceId: d.ID }))?.DeviceErrors || [];
for (const e of errs) console.log(`  error: ${errorLine(e, 'Device', idx)}`);
const M = d.ManualChangeTimeout; // see rule-types.md
if (M !== undefined) console.log(`  manual changes: ${M === 0 ? 'not allowed (0), a rule puts its value back at once' : M === -2 ? 'until the next automatic change (-2)' : M === -1 ? 'kept until switched back to automatic (-1)' : `kept for ${M} s`}`);
// protocol 90 and up: one of seven modes. A device that was never set has none and follows the default, which matters only where a rule writes to it
const MODES = { UntilNextAChange: 'until the next automatic change', OverridingAutomaticIsDisabled: 'refused while a rule holds the device', UntilEndedByUser: 'kept until the user ends manual mode',
  EnabledForTime: 'kept for a time', EnabledForTimeThenUntilNextAChange: 'kept for a time, then until the next automatic change', ManualActionIsDisabled: 'always refused', UntilSwitchedToAutomatic: 'kept until switched to automatic' };
const own = d.ManualOverride, mode = own?.mode ?? (conf.DeviceAffectingObjects?.some((a) => a.DeviceId === d.ID && a.AffectingObjectTypeId === 1) ? 'UntilNextAChange' : null);
if (mode) console.log(`  manual changes: ${MODES[mode] ?? mode} (${mode}${own?.seconds ? `, ${own.seconds} s` : ''}${own ? '' : ', default'})`);

// ---------- settings ----------
const states = multiValueStates(d);
const plain = Object.entries(props).filter(([k, v]) => v != null && v !== '' && !NOISE.test(k) && !isScript(k, v));
console.log('\nSETTINGS');
if (states.length) console.log(`  states: ${states.map((s) => `${s.value}=${idx.show(s.name)}${s.hidden ? ' (hidden)' : ''}`).join(', ')}`);
for (const [k, v] of plain) {
  const o = parse(v);
  if (o && !Object.keys(o).length) continue;
  console.log(SECRET.test(k) ? `  ${k}: (set, not shown)` : o ? `  ${k}:\n${block(Object.entries(o).map(([n, x]) => (Array.isArray(o) ? '' : `${n}: `) + JSON.stringify(x)).join('\n'))}` : `  ${k}: ${idx.show(String(v))}`);
}

// ---------- service attributes ----------
const attrs = (await th.ask({ $type: 'MessageGetServiceAttributeValuesRequest', ObjectIdTypeId: 0, ObjectId: d.ID }, { timeout: 8000 }))?.Attributes || [];
if (attrs.length) console.log('\nSERVICE ATTRIBUTES (live; d_… are counters of the Core itself)');
for (const a of attrs) console.log(`  ${a.Definition?.Name?.trim()} = ${a.StringValue ?? ''}${a.Result && a.Result !== 'OK' ? `  (${a.Result})` : ''}`);

// ---------- scripts ----------
const scripts = Object.entries(props).filter(([k, v]) => typeof v === 'string' && v.trim() && isScript(k, v) && !(parse(v) && !Object.keys(parse(v)).length));
console.log(`\nSCRIPTS${scripts.length ? '' : ': none'}`);
for (const [k, v] of scripts) {
  const list = parse(v);
  if (Array.isArray(list)) { // service attributes and actions: a list of named scripts
    console.log(`\n  ${k}:`);
    for (const x of list) console.log(`    ${x.AttributeDefinition?.Name ?? x.ActionDefinition?.Name ?? '?'}\n${block(x.ReadFormula ?? x.Script ?? JSON.stringify(x), '      | ')}`);
    continue;
  }
  console.log(`\n  ${k}:\n${block(v)}`);
  if (!runs) continue;
  const r = await th.ask({ $type: 'MessageGetScriptLastRunValuesRequest', LastRunId: { ObjectIdType: 'Device', ObjectId: d.ID, ScriptKey: k } }, { timeout: 5000 });
  for (const l of lastRunLines(r)) console.log(`    ${l}`);
}

// ---------- a module: its devices, its registers ----------
const children = [...idx.devById.values()].filter((x) => (x.HardwareParentId || Number(x.DeviceProperties?.HardwareParentId)) === d.ID);
if (children.length) {
  console.log(`\nDEVICES ON THIS MODULE (${children.length})`);
  for (const x of children.slice(0, 80)) console.log(`  ${idx.devName(x.ID)}  [${x.Model}]  ${idx.valuesLine(x) || '-'}`);
  if (children.length > 80) console.log(`  … ${children.length - 80} more`);
}
if (d.Model === 'ModbusModule') {
  const h = await moduleHealth(th, d, 24);
  console.log(`\nMODBUS\n  ${h.error ? `! ${h.error}` : h.summary}`);
  if (h.stale) console.log(`  ${h.stale}`);
  if (!h.error && !h.fails.length) console.log('  no failures in the last 24 h');
  for (const l of h.fails?.slice(0, 15) ?? []) console.log(`  ${l}`);
}
const changed = Object.values(idx.values(d)).map((v) => v.at).filter(Boolean).sort((a, b) => b - a)[0];
if (changed && changed > thDate(0)) console.log(`\nlast change of a value: ${ago(changed)} ago`);
th.close();
