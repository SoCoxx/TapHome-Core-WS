// Create or update complete smart rules (TEST names only), several in one MessageUpdateTriggerModelsRequest (299),
// as the app does when it stores or reorders rules.
//   node rules-full.mjs <file.json>          check only: strict encode + decode-back, sends nothing
//   node rules-full.mjs <file.json> --send   store on the Core
// file.json = one TriggerModel or an array. No Id = a new rule (the Core may reuse the id of a deleted rule);
// an Id must belong to a live rule named "TEST …". Copy the shape from an existing rule of the same type
// (out/config/smartrules/), set Version from the Core's TriggerVersions, and leave TriggerInputs,
// LimitingConditionInputs and Priorities out of a new rule: the Core derives them. To change priorities, pull the
// rules with rule-edit.mjs, edit Priorities in each and send them together.
// The reply is one MessageGenericResponse (ErrorCode 1 = ok, 16 = incompatible smart rule version); the 300 broadcast
// carries each stored rule, printed with its Id, Priorities and TriggerInputs.
import { readFileSync } from 'node:fs';
import * as P from './proto.mjs';
import { loadSchema, makeDecoder, makeEncoder } from './schema.mjs';
import { openSession } from './session.mjs';
import { loadConfig } from './config.mjs';
import { readsLosslessly, LOSSY } from './lossless.mjs';
const [, , file, flag] = process.argv;
const send = flag === '--send';
if (!file) { console.error('usage: node rules-full.mjs <file.json> [--send]'); process.exit(2); }
const schema = loadSchema();
const dec = makeDecoder(schema), enc = makeEncoder(schema, { strict: true });
const J = (o) => JSON.stringify(o, (k, v) => (typeof v === 'bigint' ? v.toString() : Number.isNaN(v) ? 'NaN' : v));
let models = JSON.parse(readFileSync(file, 'utf8'));
if (!Array.isArray(models)) models = [models];

let ok = true;
const blobs = models.map((m) => {
  if (!/^TEST /.test(m.Name || '')) { console.error(`[abort] name must start with "TEST ": ${m.Name}`); ok = false; }
  try {
    const b = enc.message(m, 'TriggerModel');
    if (J(dec.message(b, 'TriggerModel')) !== J(m)) { console.error(`[abort] ${m.Name}: does not decode back identically`); console.error(J(dec.message(b, 'TriggerModel'))); ok = false; }
    console.log(`[check] ${m.Id ? `update #${m.Id}` : 'new'} "${m.Name}" type ${m.TriggerTypeId}: ${b.length} bytes, decodes back identically`);
    return b;
  } catch (e) { console.error(`[abort] ${m.Name}: ${e.message}`); ok = false; return null; }
});
if (!ok) process.exit(1);
if (!send) { console.log('[dry] not sent (add --send)'); process.exit(0); }

const cfg = loadConfig();
const s = await openSession({ ...cfg.session(), tagMap: schema.tagMap, log: () => {} });
const liveBytes = (dec.message(s.reconnectRaw, 'MessageBase').SmartRules || []).map((b) => Buffer.from(b, 'base64'));
const live = liveBytes.map((b) => dec.message(b, 'TriggerModel'));
for (const m of models) if (m.Id) {
  const l = live.find((r) => r.Id === m.Id && !r.IsDeleted);
  if (!l || !/^TEST /.test(l.Name || '')) { console.error(`[abort] #${m.Id} is not a live TEST rule`); s.close(); process.exit(1); }
  if (!readsLosslessly(schema, liveBytes[live.indexOf(l)])) { console.error(`[abort] #${m.Id}: ${LOSSY}`); s.close(); process.exit(1); }
}
s.requireTested('MessageUpdateTriggerModelsRequest (TEST rules)');
const rid = s.newRequestId();
s.conn.sendBinary(P.wrap(299, Buffer.concat(blobs.map((b) => P.fBytes(1, b))), rid));
console.log(`[send] MessageUpdateTriggerModelsRequest, ${models.length} rule(s)`);
const t0 = Date.now();
let reply = null; const stored = [];
const handle = (raw) => {
  const m = P.unwrap(raw, schema.tagMap);
  if (m.tag === 383) { for (const f of P.all(m.body, 1)) handle(f.v); return; }
  if (m.requestsId === rid && m.type === P.TYPE.Response) {
    reply = dec.message(raw, 'MessageBase');
    console.log(`[reply] +${Date.now() - t0} ms ErrorCode=${reply.ErrorCode ?? 0} "${reply.ErrorMessage ?? ''}"`);
  } else if (m.tag === 300) {
    for (const b of dec.message(raw, 'MessageBase').TriggerModels || []) stored.push(dec.message(Buffer.from(b, 'base64'), 'TriggerModel'));
  }
};
while (Date.now() - t0 < 15000 && !(reply && stored.length >= models.length)) {
  let raw;
  try { raw = await s.next(500); } catch { continue; }
  if (!raw) { console.log('[closed]'); break; }
  handle(raw);
}
for (const r of stored) console.log(`[stored] #${r.Id} "${r.Name}" enabled=${!!r.IsEnabled} Priorities=${J(r.Priorities)} TriggerInputs=${J(r.TriggerInputs?.InstantConnections?.Connections)}`);
if (stored.length < models.length) console.log(`[broadcast] only ${stored.length} of ${models.length} stored rules seen within 15 s`);
s.close(); setTimeout(() => process.exit(0), 300);
