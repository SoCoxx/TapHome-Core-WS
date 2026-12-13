// Turn a TapHome library template (an XML file from taphome-official/modbus_templates or
// taphome-official/packetparser_templates) into the TemplateConfiguration JSON the app sends when you import it,
// the way XmlTemplateImport + BaseTemplateConfigurationPage build it: every $[Id] placeholder is replaced by its
// import parameter, the DeviceNamePrefix the app adds goes in front of every module and device name, and only the
// selected devices of the first module are kept. Prints the JSON (one line) on stdout and a summary on stderr.
// It sends nothing: give the JSON to ask.mjs as ConfigJson of MessageModbusConfigRequest (Modbus templates) or
// MessageHttpApiConfigRequest (Packet Parser templates).
//
// Usage: node probe/template.mjs <file.xml> [Id=value ...] [--prefix "TEST "] [--select <regex on device names>]
//   e.g. node probe/template.mjs "Intesis/IntesisBOX DK-AC-MBS-1.xml" SlaveId=7 IpAddress=192.168.1.50 --prefix "TEST "
// A parameter not given keeps the template's default Value (shown in the summary).
import fs from 'node:fs';

const args = process.argv.slice(2);
if (!args.length) { console.error('usage: node probe/template.mjs <file.xml> [Id=value ...] [--prefix P] [--select RE]'); process.exit(1); }
const file = args.shift();
const given = {}; let select = null;
while (args.length) {
  const a = args.shift();
  if (a === '--prefix') given.DeviceNamePrefix = args.shift();
  else if (a === '--select') select = new RegExp(args.shift(), 'i');
  else { const i = a.indexOf('='); if (i < 1) throw new Error(`bad argument ${a}`); given[a.slice(0, i)] = a.slice(i + 1); }
}

// a small XML reader: elements, attributes, text, CDATA, comments, the five entities and numeric references
function parseXml(src) {
  src = src.replace(/^﻿/, '');
  const ent = (t) => t.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (m, e) =>
    e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)))
      : { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }[e.toLowerCase()]);
  let pos = 0;
  const root = { name: '#root', attrs: {}, children: [], text: '' };
  const stack = [root];
  while (pos < src.length) {
    const lt = src.indexOf('<', pos);
    const top = stack[stack.length - 1];
    if (lt < 0) break;
    if (lt > pos) top.text += ent(src.slice(pos, lt));
    if (src.startsWith('<!--', lt)) { pos = src.indexOf('-->', lt) + 3; continue; }
    if (src.startsWith('<![CDATA[', lt)) { const e = src.indexOf(']]>', lt); top.text += src.slice(lt + 9, e); pos = e + 3; continue; }
    if (src.startsWith('<?', lt) || src.startsWith('<!', lt)) { pos = src.indexOf('>', lt) + 1; continue; }
    const gt = src.indexOf('>', lt);
    const tag = src.slice(lt + 1, gt);
    pos = gt + 1;
    if (tag[0] === '/') { stack.pop(); continue; }
    const selfClose = tag.endsWith('/');
    const m = /^([^\s/]+)([\s\S]*?)\/?$/.exec(tag);
    const el = { name: m[1], attrs: {}, children: [], text: '' };
    for (const a of m[2].matchAll(/([\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) el.attrs[a[1]] = ent(a[3] ?? a[4]);
    top.children.push(el);
    if (!selfClose) stack.push(el);
  }
  return root;
}
const child = (el, n) => el?.children.find((c) => c.name === n);
const kids = (el, n) => el?.children.filter((c) => c.name === n) ?? [];
const val = (el, n) => child(el, n)?.text;
const props = (el) => Object.fromEntries((el?.children ?? []).map((c) => [c.name, c.text]));

const root = child(parseXml(fs.readFileSync(file, 'utf8')), 'Templates');
if (!root) throw new Error('Templates node not found');
const format = Number(root.attrs.format ?? -1);
if (format < 0 || format > 2) throw new Error(`Unsupported format version: ${format}`);
const protocolVersion = Number(root.attrs.protocolVersion ?? -1);
const tpls = kids(root, 'Template');
if (tpls.length !== 1) console.error(`note: ${tpls.length} templates in the file, using the first`);
const t = tpls[0];

const Z = '00000000-0000-0000-0000-000000000000';
const device = (el) => ({ Name: val(el, 'Name'), Id: Number(val(el, 'Id') || 0), Model: val(el, 'Model'), HardwareParentId: 0, CategoryId: Z, ZoneId: Z, DeviceProperties: props(child(el, 'DeviceProperties')) });
const modules = kids(t, 'Module').map((m) => ({ ...device(m), Devices: kids(child(m, 'Devices'), 'Device').map(device) }));
const devices = kids(t, 'Device').map(device);

// import parameters: the template's own plus DeviceNamePrefix, which the app adds to every module and device name
const params = kids(child(t, 'ImportParameters'), 'Parameter').map((p) => ({ Id: val(p, 'Id'), Name: val(p, 'Name'), Value: val(p, 'Value') }));
params.push({ Id: 'DeviceNamePrefix', Name: 'Device name prefix', Value: null });
for (const m of modules) { m.Name = '$[DeviceNamePrefix]' + m.Name; for (const d of m.Devices) d.Name = '$[DeviceNamePrefix]' + d.Name; }
for (const p of params) if (p.Id in given) p.Value = given[p.Id];
for (const id of Object.keys(given)) if (!params.some((p) => p.Id === id)) throw new Error(`the template has no import parameter ${id}`);

// the app lets you pick the devices of the first module
if (select && modules[0]) modules[0].Devices = modules[0].Devices.filter((d) => select.test(d.Name));

const fill = (s) => { if (!s) return s; for (const p of params) s = s.split(`$[${p.Id}]`).join(p.Value ?? ''); return s; };
const fillDev = (d) => { d.Name = fill(d.Name); for (const k of Object.keys(d.DeviceProperties)) d.DeviceProperties[k] = fill(d.DeviceProperties[k]); d.Devices?.forEach(fillDev); };
modules.forEach(fillDev); devices.forEach(fillDev);

const config = { Name: fill(val(t, 'Name')), ProtocolVersion: protocolVersion, Devices: devices, Modules: modules, Id: t.attrs.id || Z, Revision: t.attrs.revision ?? null };

const suggested = props(child(t, 'SuggestedCCUParameters'));
console.error(`${config.Name} (${val(t, 'Producer') ?? ''} ${val(t, 'Model') ?? ''}), revision ${config.Revision}, protocolVersion ${protocolVersion}, for ${val(t, 'CcuModel')}`);
for (const p of params) console.error(`  parameter ${p.Id} = ${JSON.stringify(p.Value)}${p.Id in given ? '' : ' (default)'}`);
if (Object.keys(suggested).length) console.error(`  suggested interface settings (the app offers to apply them with MessageUpdateCcuPropertiesRequest): ${JSON.stringify(suggested)}`);
for (const m of modules) {
  console.error(`  module ${m.Name} [${m.Model}] ${JSON.stringify(m.DeviceProperties)}`);
  for (const d of m.Devices) console.error(`    ${d.Name} [${d.Model}]`);
}
for (const d of devices) console.error(`  device ${d.Name} [${d.Model}]`);
const left = JSON.stringify(config).match(/\$\[[^\]]+\]/g);
if (left) console.error(`  warning: unreplaced placeholders ${[...new Set(left)].join(', ')}`);
console.log(JSON.stringify(config));
