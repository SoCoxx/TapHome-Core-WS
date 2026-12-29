// Value history of one device, with the request built for you and a summary. Read-only.
//
// Usage: node history.mjs <device id | name words> [ValueLogType] [--hours N | --days N] [--agg raw|1h|1d|1m]
//                         [--fn Avg|Min|Max|Count|SumOrIntegral|CurrentValue|Derivate] [--cloud] [--all] [--csv]
//   ValueLogType  default: the only recorded one, else RealTemperature, else the first recorded one
//   range         default 5 h raw (the Core keeps raw values about 5 h, hourly about 8 days, daily/monthly 1 year)
//   --agg         default: raw up to 5 h, hourly up to 8 days, daily beyond (with --cloud: raw up to 31 days)
//   --cloud       also read the TapHome cloud, as the app does, for the part the Core no longer keeps
//                 (needs "cloud" in config.json; see cloud-history.mjs)
//   --fn          the statistics function of an aggregation (default Avg)
//   --all         print every point (default: at most 60, evenly thinned, plus the summary)
//   --csv         only "local time;value" lines, for plotting or a spreadsheet
// Raw state values (0/1 switches, multi-value switches) are summarised per state: how often it started, how long it
// lasted in total and per occurrence, and the gaps between occurrences, instead of min/max/avg.
import { connect, historyNotes, replyPoints, localTime, thDate } from './lib.mjs';
import { loadSchema } from './schema.mjs';
import { cloudHistory } from './cloud-history.mjs';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args.splice(i, 2)[1] : d; };
const hours = Number(opt('--days', 0)) * 24 || Number(opt('--hours', 5));
const AGG = { '1h': 'Period1H', '1d': 'Period1D', '1m': 'Period1M' };
const cloud = args.includes('--cloud');
const agg = opt('--agg', hours <= (cloud ? 31 * 24 : 5) ? 'raw' : hours <= 8 * 24 ? '1h' : '1d');
const fn = opt('--fn', 'Avg');
const all = args.includes('--all'), csv = args.includes('--csv');
const words = args.filter((a) => !a.startsWith('--'));
if (!words.length || (agg !== 'raw' && !AGG[agg])) {
  console.error('usage: node history.mjs <device id | name words> [ValueLogType] [--hours N | --days N] [--agg raw|1h|1d|1m] [--fn Avg] [--all] [--csv]');
  process.exit(2);
}

const th = await connect({ offline: false });
const { idx } = th;
// the last word is the ValueLogType when it looks like one (PascalCase, known to the device or the schema)
let vlt = null;
const last = words.at(-1);
if (words.length > 1 && /^[A-Z][A-Za-z]+$/.test(last)) { vlt = last; words.pop(); }
let dev;
try { dev = idx.resolveDevice(words.join(' ')); } catch (e) { console.error(e.message); th.close(); process.exit(1); }

const recorded = Object.keys(dev.EnabledValueAggregations || {});
if (!vlt) vlt = recorded.length === 1 ? recorded[0] : recorded.includes('RealTemperature') ? 'RealTemperature' : recorded[0];
if (!vlt) {
  console.log(`${idx.devName(dev.ID)} records no history. Turn it on first (references/writing.md, value history); values: ${idx.valuesLine(dev) || '-'}`);
  th.close(); process.exit(0);
}
if (!recorded.includes(vlt)) console.log(`! ${vlt} is not recorded on this device (recorded: ${recorded.join(', ') || 'none'}); the reply will be empty`);
const enabledAggs = (dev.EnabledValueAggregations?.[vlt] || []).map((a) => (a.Period ? `${a.StatisticsFunction ?? 'CurrentValue'}/${a.Period}` : 'raw'));
const want = agg === 'raw' ? 'raw' : `${fn}/${AGG[agg]}`;
if (recorded.includes(vlt) && !enabledAggs.includes(want)) console.log(`! ${want} is not among the recorded aggregations (${enabledAggs.join(', ')}); the reply may be empty`);
if (agg === 'raw' && hours > 5 && !cloud) console.log('! the Core keeps raw values only about 5 h; add --cloud for older ones, or use --agg 1h');

// the request carries the ValueLogType as its number (ValueTypeId, uint) since the 2026.1 schema
function valueTypeId(name) {
  const own = dev.CurrentValues?.[name]?.ValueTypeId; // the only source for a combined type of Core 2026.1, e.g. RealTemperatureSetPoint = 12293
  if (own) return own;
  const e = Object.entries(loadSchema().enums.ValueLogType || {}).find(([, v]) => v === name);
  if (!e) throw new Error(`unknown ValueLogType ${name}`);
  return Number(e[0]);
}

const to = new Date(), from = new Date(to.getTime() - hours * 3600e3);
const aggregation = agg === 'raw' ? {} : { StatisticsFunction: fn, PeriodType: 'CurrentPeriod', Period: AGG[agg] };
const r = await th.ask({
  $type: 'MessageDeviceValueHistoryDataRequest', DeviceId: dev.ID, ValueTypeId: valueTypeId(vlt),
  ValueAggregation: aggregation, DateTimeFromUtc: from.toISOString(), DateTimeToUtc: to.toISOString(),
});
let pts = replyPoints(r), cloudNote = null;
if (cloud && r) {
  // like the app: the cloud up to the Core's last flush, the Core for the rest; a point both have counts once
  const flush = r.LastHistoryCloudFlushOnTUtc && Date.parse(r.LastHistoryCloudFlushOnTUtc) > 0 ? new Date(r.LastHistoryCloudFlushOnTUtc) : to;
  let cpts = [];
  try {
    cpts = await cloudHistory({ locationId: th.locationId, deviceId: dev.ID, valueTypeId: valueTypeId(vlt), aggregation, from, to: flush < to ? flush : to });
  } catch (e) { console.error(`! cloud: ${e.message}`); }
  const byTime = new Map(cpts.map((p) => [p[0], p]));
  for (const p of pts) byTime.set(p[0], p);
  pts = [...byTime.values()].sort((a, b) => a[0].localeCompare(b[0]));
  cloudNote = `  (${cpts.length} points from the cloud up to ${localTime(flush).slice(0, 16)}, ${replyPoints(r).length} from the Core)`;
}
pts = pts.filter((p) => Date.parse(p[0]) >= from.getTime() - 3600e3);
const cur = /WhenOn$/.test(vlt) ? null : dev.CurrentValues?.[vlt]; // a "when on" value is recorded only while the device is on
const notes = r ? historyNotes(pts, { live: cur && { value: cur.Value, since: thDate(cur.ChangedOnTHUtc).getTime() }, raw: agg === 'raw', hours }) : [];
pts = pts.filter((p) => !Number.isNaN(p[1]) && p[1] != null);
const fmt = (v) => (Number.isInteger(v) ? String(v) : String(+v.toFixed(3)));

if (csv) { for (const n of notes) console.error(n); for (const p of pts) console.log(`${localTime(p[0])};${p[1]}`); th.close(); }
else {
  console.log(`${idx.devName(dev.ID)}  ${vlt}  ${agg === 'raw' ? 'raw' : `${fn} per ${agg}`}  ${localTime(from).slice(0, 16)} .. ${localTime(to).slice(0, 16)}`);
  console.log(`  now: ${idx.valueText(dev, vlt, { since: true })}`);
  if (cloudNote) console.log(cloudNote);
  for (const n of notes) console.log(`  ${n}`);
  if (!r) console.log('  no reply');
  else if (!pts.length) console.log('  no points in this range');
  else {
    const vals = pts.map((p) => p[1]);
    const states = [...new Set(vals)].sort((a, b) => a - b);
    const isState = agg === 'raw' && vals.every(Number.isInteger) && states.length <= 10;
    if (isState) { // per state: starts, total time, durations, gaps; a raw point is stored on change (plus hourly repeats)
      const runs = []; // [value, startMs, endMs], consecutive equal points merged
      for (let i = 0; i < pts.length; i++) {
        const t0 = Math.max(Date.parse(pts[i][0]), from.getTime()), t1 = i + 1 < pts.length ? Date.parse(pts[i + 1][0]) : to.getTime();
        if (runs.length && runs.at(-1)[0] === pts[i][1]) runs.at(-1)[2] = t1; else runs.push([pts[i][1], t0, t1]);
      }
      const min = (ms) => ms / 60000, med = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : NaN; };
      console.log(`  ${pts.length} points, ${runs.length} state period(s) in ${(hours).toFixed(0)} h`);
      for (const v of states) {
        const rs = runs.filter((x) => x[0] === v), total = rs.reduce((a, x) => a + x[2] - x[1], 0);
        const durs = rs.map((x) => min(x[2] - x[1])), gaps = rs.slice(1).map((x, i) => min(x[1] - rs[i][1]));
        const label = idx.valueText({ ...dev, CurrentValues: { [vlt]: { Value: v } } }, vlt).replace(/^[^=]*=/, '');
        console.log(`  ${label}: ${rs.length}×, ${min(total).toFixed(0)} min (${((total / (to - from)) * 100).toFixed(1)} %)`
          + `, each ${durs.length ? `median ${med(durs).toFixed(1)} min, max ${Math.max(...durs).toFixed(1)}` : '-'}`
          + (gaps.length ? `, start to start median ${med(gaps).toFixed(0)} min, min ${Math.min(...gaps).toFixed(0)}` : ''));
      }
    } else {
      const min = Math.min(...vals), max = Math.max(...vals), avg = vals.reduce((a, b) => a + b, 0) / vals.length;
      const at = (v) => localTime(pts[vals.indexOf(v)][0]).slice(5, 16);
      console.log(`  ${pts.length} points  min ${fmt(min)} (${at(min)})  max ${fmt(max)} (${at(max)})  avg ${fmt(avg)}  first ${fmt(vals[0])}  last ${fmt(vals.at(-1))}`);
    }
    const step = all || pts.length <= 60 ? 1 : Math.ceil(pts.length / 60);
    if (step > 1) console.log(`  (every ${step}. point of ${pts.length}; --all for all, --csv for a table)`);
    for (let i = 0; i < pts.length; i += step) console.log(`  ${localTime(pts[i][0])}  ${fmt(pts[i][1])}`);
    if (step > 1 && (pts.length - 1) % step) console.log(`  ${localTime(pts.at(-1)[0])}  ${fmt(pts.at(-1)[1])}`);
  }
  th.close();
}
