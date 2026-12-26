// Read-only Modbus health report: for every Modbus module, the Core's per-register record of the last successful and
// the last failed read/write (MessageModbusRegistersInfoRequest), summarised. problems.mjs uses it too.
//
// Usage: node modbus-health.mjs [hours=24]   (failures older than `hours` are not listed)
// env: JSON=<file> also writes the raw per-module replies to that file
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { connect, J } from './lib.mjs';

const ago = (iso, now) => { const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000)); /* clamp PC/Core clock skew */ return s < 120 ? `${s}s` : s < 7200 ? `${Math.round(s / 60)}m` : `${(s / 3600).toFixed(1)}h`; };
export function modbusModules({ conf }) {
  const ccus = new Set((conf.Ccus || []).filter((c) => /Modbus/i.test(c.Model)).map((c) => c.CcuId));
  return (conf.Devices || []).filter((d) => ccus.has(d.CcuId) && d.Model === 'ModbusModule');
}
// one module -> { raw, head, error } or { raw, head, summary, stale, fails }: fails and stale are printable lines
export async function moduleHealth({ ask, idx }, mod, hours) {
  let raw;
  for (let i = 0; i < 3; i++) { // a bug of the Core: now and then it answers with a NullReferenceException
    raw = await ask({ $type: 'MessageModbusRegistersInfoRequest', DeviceId: mod.ID });
    if (!/NullReferenceException/.test(raw?.ErrorMessage ?? '')) break;
  }
  const now = Date.now(), cutoff = now - hours * 3600e3, byId = idx.devById, name = (id) => byId.get(id)?.Name ?? `#${id}`;
  const props = mod.DeviceProperties || {};
  const head = `${mod.ID} ${mod.Name}  (slave ${props.SlaveId ?? '?'}, module poll ${props.InternalPollInterval ?? '?'} ms)`;
  if (!raw || raw.ErrorMessage) return { raw, head, error: raw ? `the Core can't report the registers now (${raw.ErrorMessage.split(/\r?\n/)[0]})` : 'no reply' };
  // Index 0 is not on the wire (protobuf default), so a missing Index means 0
  const regs = Object.entries(raw.Registers || {}).flatMap(([type, list]) => (list || []).map((x) => ({ type, ...x, Index: x.Index ?? 0 })));
  // a register is stale when its last good read is older than 3x the fastest poll interval of the devices using it (min 15 min)
  const pollOf = (x) => Math.min(...(x.Devices || []).map((id) => Number(byId.get(id)?.DeviceProperties?.InternalPollInterval) || Infinity));
  const staleAfter = (x) => Math.max(15 * 60e3, 3 * (Number.isFinite(pollOf(x)) ? pollOf(x) : 0) + 60e3);
  const okRt = regs.map((x) => x.LastSuccessfulReadTransaction?.ResponseTime).filter((v) => v != null);
  const lastOk = regs.map((x) => x.LastSuccessfulReadTransaction?.UtcTime).filter(Boolean).sort().pop();
  const fails = regs.flatMap((x) => [['read', x.LastUnsuccessfulReadTransaction], ['write', x.LastUnsuccessfulWriteTransaction]]
    .filter(([, t]) => t?.UtcTime && Date.parse(t.UtcTime) >= cutoff).map(([op, t]) => ({ x, op, t })))
    .sort((a, b) => b.t.UtcTime.localeCompare(a.t.UtcTime));
  const stale = regs.filter((x) => x.LastSuccessfulReadTransaction?.UtcTime && now - Date.parse(x.LastSuccessfulReadTransaction.UtcTime) > staleAfter(x));
  return {
    raw, head,
    summary: `${regs.length} registers, last good read ${lastOk ? ago(lastOk, now) + ' ago' : 'never'}, response time avg ${okRt.length ? Math.round(okRt.reduce((a, b) => a + b, 0) / okRt.length) : '-'} ms / max ${okRt.length ? Math.max(...okRt) : '-'} ms`,
    stale: stale.length ? `${stale.length} register(s) overdue (no good read for 3x their poll interval): ${stale.slice(0, 6).map((x) => `${x.type}${x.Index}`).join(', ')}${stale.length > 6 ? ' …' : ''}` : null,
    fails: fails.map(({ x, op, t }) => `${op} ${x.type}${x.Index} failed ${ago(t.UtcTime, now)} ago: ${t.CommunicationErrorMessage ?? (t.Response?.ExceptionMessage ? `slave answered ${t.Response.ExceptionMessage}` : 'no response')}  [${(x.Devices || []).map(name).join(', ')}]`),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const hours = Number(process.argv[2] || 24), raw = {};
  const th = await connect({ offline: false });
  console.log(`Modbus health, ${new Date().toLocaleString('sv-SE')}, failures listed for the last ${hours} h\n`);
  for (const mod of modbusModules(th)) {
    const h = await moduleHealth(th, mod, hours);
    raw[mod.ID] = h.raw;
    console.log(h.head);
    if (h.error) { console.log(`  ! ${h.error}\n`); continue; }
    console.log(`  ${h.summary}`);
    if (h.stale) console.log(`  ${h.stale}`);
    if (!h.fails.length) console.log(`  no failures in the last ${hours} h`);
    for (const l of h.fails.slice(0, 8)) console.log(`  ${l}`);
    if (h.fails.length > 8) console.log(`  … ${h.fails.length - 8} more`);
    console.log('');
  }
  if (process.env.JSON) writeFileSync(process.env.JSON, J(raw, 1));
  th.close();
}
