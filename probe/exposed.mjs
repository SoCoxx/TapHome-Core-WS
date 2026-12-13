// Lists the Core's exposed-device interfaces (Settings → Expose devices) and the devices on each, read-only.
// For the TapHome API it maps every API id (the id the REST TapHomeApi, its webhook and anything built on them use)
// to the device's id and name on the Core: the two numberings are different.
// Never prints the API token (Parameter1) or the webhook URL and headers.
//
// Usage: node probe/exposed.mjs [<query>] [--json]
//   query  only devices whose name, API id or Core id matches (words, any case, diacritics optional)
import { connect, fold, translator } from './lib.mjs';
import { loadConfig } from './config.mjs';

const args = process.argv.slice(2);
const asJson = args.includes('--json');
const query = args.filter((a) => a !== '--json').join(' ');
const TYPES = ['', 'ModbusRS485RTU', 'ModbusRS485ASCII', 'ModbusTCP', 'KNX', 'TapHomeProtocolRS485', 'TapHomeProtocolTCP',
  'TapHomeProtocolUDP', 'Alexa', 'Integromat', 'TapHomeApiV1', 'TapHomeApiV2'];

// field 1 (varint) = ExternalId, field 2 (string) = Description of TapHomeApiSlaveDeviceParameters
function apiParams(b) {
  if (!b) return {};
  const buf = typeof b === 'string' ? Buffer.from(b, 'base64') : Buffer.from(b);
  const o = {}; let i = 0;
  const v = () => { let x = 0, s = 0, c; do { c = buf[i++]; x += (c & 127) * 2 ** s; s += 7; } while (c & 128); return x; };
  while (i < buf.length) {
    const k = v(), f = Math.floor(k / 8), w = k & 7;
    if (w === 0) o[f] = v();
    else if (w === 2) { const l = v(); o[f] = buf.subarray(i, i + l).toString('utf8'); i += l; }
    else break;
  }
  return { ExternalId: o[1], Description: o[2] };
}

// settings without secrets, by type (as the app's expose pages read Parameter1..6)
function settings(si) {
  const t = TYPES[si.SlaveInterfaceTypeId] || String(si.SlaveInterfaceTypeId);
  const p = (n) => si['Parameter' + n];
  if (/^TapHomeApi/.test(t)) {
    let c = {};
    try { c = JSON.parse(p(2) || '{}'); } catch { c = { unreadable: true }; }
    return { token: p(1) ? 'set' : 'not set', name: c.Name, cloudAccess: c.CloudAccessEnabled, localAccess: c.LocalAccessEnabled,
      readOnly: c.IsReadOnly, webhook: c.WebHookEnabled ? (c.WebHookUrl ? 'on' : 'on, no URL') : 'off', webhookHeaders: c.WebHookHeaders?.length ?? 0 };
  }
  if (t === 'ModbusTCP') return { tcpPort: p(1), slaveId: p(6) || '1' };
  if (/^ModbusRS485/.test(t) || t === 'TapHomeProtocolRS485') return { port: p(1), baud: p(2), dataBits: p(3), parity: p(4), stopBits: p(5), [t === 'TapHomeProtocolRS485' ? 'interfaceId' : 'slaveId']: p(6) };
  if (t === 'TapHomeProtocolTCP' || t === 'TapHomeProtocolUDP') return { port: p(1), autoSend: p(2), header: p(3), interfaceId: p(6) };
  if (t === 'KNX') return { gatewayDevice: p(1) };
  return {};
}

const T = translator(loadConfig());
const th = await connect();
const byId = new Map((th.conf.Devices || []).map((d) => [d.ID, d]));
const sis = (await th.ask({ $type: 'MessageGetSlaveInterfacesRequest' }))?.SlaveInterfaces || [];
const out = [];
for (const si of sis) {
  const type = TYPES[si.SlaveInterfaceTypeId] || String(si.SlaveInterfaceTypeId);
  const devs = (await th.ask({ $type: 'MessageGetSlaveInterfaceDevicesRequest', SlaveInterfaceId: si.SlaveInterfaceId }))?.SlaveInterfaceDevices || [];
  const rows = devs.map((x) => {
    const d = byId.get(x.DeviceId);
    const r = { deviceId: x.DeviceId, name: d ? T(d.Name) : '(not on the Core)', model: d?.Model };
    if (/^TapHomeApi/.test(type)) Object.assign(r, (({ ExternalId, Description }) => ({ apiId: ExternalId, description: Description }))(apiParams(x.SerializedParameters)));
    if (type === 'ModbusTCP' || /^ModbusRS485/.test(type)) r.startAddress = x.Parameter2;
    else if (x.Parameter1 != null || x.Parameter2 != null) Object.assign(r, { p1: x.Parameter1, p2: x.Parameter2 });
    return r;
  }).filter((r) => !query || fold(query).split(/\s+/).every((w) => fold(`${r.name} ${r.apiId ?? ''} ${r.deviceId} ${r.description ?? ''}`).includes(w)))
    .sort((a, b) => (a.apiId ?? a.deviceId) - (b.apiId ?? b.deviceId));
  out.push({ id: si.SlaveInterfaceId, type, settings: settings(si), devices: rows, total: devs.length });
}
if (asJson) console.log(JSON.stringify(out, null, 1));
else {
  if (!out.length) console.log('no exposed-device interfaces');
  for (const s of out) {
    console.log(`interface ${s.id} ${s.type}  ${JSON.stringify(s.settings)}  ${s.total} device(s)${query ? `, ${s.devices.length} matching` : ''}`);
    for (const r of s.devices) {
      const id = r.apiId != null ? `API ${String(r.apiId).padStart(4)} -> ` : r.startAddress != null ? `@${String(r.startAddress).padStart(5)}  ` : '';
      console.log(`  ${id}${String(r.deviceId).padStart(5)}  ${r.name}${r.model ? `  [${r.model}]` : ''}${r.description && r.description !== r.name ? `  "${r.description}"` : ''}${r.p1 != null || r.p2 != null ? `  p1=${r.p1 ?? ''} p2=${r.p2 ?? ''}` : ''}`);
    }
  }
}
th.close();
