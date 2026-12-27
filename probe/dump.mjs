// Dumps the full Core configuration (the decoded MessageReconnectResponse) to out/reconnect.json.
// On a Core with protocol 90 and up the parts it sends are put together first (light.mjs), so the file looks the same.
// Usage: node dump.mjs
// env: MODE=cloud (TapHome account from config.json), CORE_IP (overrides config.json host)
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect, dec } from './lib.mjs';

const th = await connect({ offline: false });
const doc = th.conf;

const outDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'out');
mkdirSync(outDir, { recursive: true });
const json = JSON.stringify(doc, (k, v) => (typeof v === 'bigint' ? v.toString() : v), 1);
writeFileSync(join(outDir, 'reconnect.json'), json);
writeFileSync(join(outDir, 'reconnect.bin'), th.reconnectRaw); // raw bytes, for roundtrip.mjs
console.log(`[dump] out/reconnect.json ${(json.length / 1e6).toFixed(1)} MB`);

const errCount = {};
for (const e of dec.errors) errCount[e] = (errCount[e] || 0) + 1;
console.log('[decode errors]', errCount);
const shape = Object.fromEntries(Object.entries(doc).map(([k, v]) => [k, Array.isArray(v) ? `array(${v.length})` : v && typeof v === 'object' ? `object(${Object.keys(v).length})` : v]));
console.log(shape);
th.close();
