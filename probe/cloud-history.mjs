// Value history from the TapHome cloud, read the way the app's HistoryDataAccessService does it. Read-only.
// The Core keeps raw values only about 5 h (hourly about 8 days) and pushes everything to the cloud every hour;
// the app merges the two. Steps:
//   1. POST cloudapi.taphome.com/api/user/login2 with the TapHome account (config.json "cloud") -> token
//   2. GET  cloudapi.taphome.com/api/history/signature/?tableName=<table>  (Authorization: Bearer <token>)
//      -> a SAS token for that one Azure table
//   3. GET  thdevhistory.table.core.windows.net/<table>?$filter=PartitionKey eq '<pk>' and RowKey in range&<sas>
//      -> rows {PartitionKey, RowKey, V}; V is a serialized HistoryItemsContainer (the same format as the Core's
//      history reply), one row per block of up to 3 h, keyed by the block's start time.
// Names (HistoryItemEntityDefinition):
//   table  "i" (raw) or "a" (aggregated) + "x" + locationId with "-" replaced by "y" + "x" + deviceId
//   pk     raw: "<valueTypeId>"; aggregated: "<valueTypeId>_<Period>_<StatisticsFunction>_<PeriodType>" (enum ints)
//   RowKey TapHomeTime (s since 2016-01-01 UTC) in base 60 (the alphabet has no W/w), 6 characters
import { loadConfig } from './config.mjs';
import { TESTED } from './session.mjs';
import { schema, dec, historyPoints, TH_EPOCH } from './lib.mjs';

const API = 'https://cloudapi.taphome.com/api/';
const TABLES = 'https://thdevhistory.table.core.windows.net/';
const CH = '0123456789ABCDEFGHIJKLMNOPQRSTUVXYZabcdefghijklmnopqrstuvxyz';
const BLOCK_MS = 3 * 3600e3;

const rowKey = (ms) => {
  let n = Math.max(0, Math.floor((ms - TH_EPOCH) / 1000)), s = '';
  while (n > 0) { s = CH[n % CH.length] + s; n = Math.floor(n / CH.length); }
  return s.padStart(6, '0');
};
const enumId = (en, name) => {
  const e = Object.entries(schema.enums[en] || {}).find(([, v]) => v === name);
  if (!e) throw new Error(`unknown ${en} ${name}`);
  return Number(e[0]);
};

let tokenP = null;
async function cloudToken() {
  tokenP ||= (async () => {
    const c = loadConfig();
    const prev = process.env.MODE;
    process.env.MODE = 'cloud';
    let cred;
    try { cred = loadConfig().cred(); } finally { if (prev === undefined) delete process.env.MODE; else process.env.MODE = prev; }
    const r = await fetch(API + 'user/login2', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ DeviceId: 'ws-probe-history', Platform: 'Windows', SoftwareVersion: TESTED.client.softwareVersion, Email: cred.u, Password: cred.p, LanguageCode: 'en-US', DeviceName: 'ws-probe' }),
    });
    if (!r.ok) throw new Error(`cloud login HTTP ${r.status} (check "cloud" in ${c.file})`);
    const j = await r.json();
    if (!j.token) throw new Error('cloud login: no token in the reply');
    return j.token;
  })();
  return tokenP;
}

// points [isoUtc, value, sessionId] of one value of one device between from and to (Date or ms).
// aggregation: null/{} for raw values, else {StatisticsFunction, PeriodType, Period} as names (e.g. Avg, CurrentPeriod, Period1H)
export async function cloudHistory({ locationId, deviceId, valueTypeId, aggregation = null, from, to }) {
  if (!locationId) throw new Error('cloudHistory: no locationId');
  const raw = !aggregation?.Period || aggregation.Period === 'InstantValue';
  const table = `${raw ? 'i' : 'a'}x${String(locationId).toLowerCase().replace(/-/g, 'y')}x${deviceId}`;
  const pk = raw ? String(valueTypeId)
    : `${valueTypeId}_${enumId('ValueHistoryPeriod', aggregation.Period)}_${enumId('DeviceValueStatisticsFunction', aggregation.StatisticsFunction ?? 'CurrentValue')}_${enumId('ValueHistoryPeriodType', aggregation.PeriodType ?? 'CurrentPeriod')}`;
  const fromMs = +new Date(from), toMs = +new Date(to);

  const token = await cloudToken();
  const sig = await fetch(`${API}history/signature/?tableName=${encodeURIComponent(table)}`, { headers: { Authorization: `Bearer ${token}` } });
  if (!sig.ok) throw new Error(`cloud history signature HTTP ${sig.status}`);
  const sj = await sig.json();
  const sas = sj.saSToken ?? sj.SaSToken ?? sj.sasToken;
  if (!sas) throw new Error('cloud history signature: no SAS token in the reply');

  // a row holds the block that starts at its key, so begin one block earlier
  const base = `${TABLES}${table}?$filter=(PartitionKey%20eq%20'${pk}')%20and%20((RowKey%20ge%20'${rowKey(fromMs - BLOCK_MS)}')%20and%20(RowKey%20le%20'${rowKey(toMs)}'))&${sas}`;
  const pts = [];
  for (let next = '', page = 0; page < 1000; page++) {
    const q = await fetch(base + next, { headers: { Accept: 'application/json;odata=nometadata', 'x-ms-version': '2023-08-03', 'x-ms-date': new Date().toUTCString() } });
    if (q.status === 404) break; // TableNotFound: the device never recorded this kind of history
    if (!q.ok) throw new Error(`cloud history table HTTP ${q.status}`);
    const j = await q.json();
    for (const e of j.value ?? []) if (e.V) pts.push(...historyPoints(dec.message(Buffer.from(e.V, 'base64'), 'HistoryItemsContainer')));
    const np = q.headers.get('x-ms-continuation-NextPartitionKey'), nr = q.headers.get('x-ms-continuation-NextRowKey');
    if (!np || !nr) break;
    next = `&NextPartitionKey=${encodeURIComponent(np)}&NextRowKey=${encodeURIComponent(nr)}`;
  }
  return pts.filter((p) => { const t = Date.parse(p[0]); return t >= fromMs && t <= toMs; }).sort((a, b) => a[0].localeCompare(b[0]));
}
