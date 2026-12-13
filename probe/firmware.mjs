// Module firmware versions and whether a newer one is available, like the app's "Aktualizácie softvéru" page.
// Read-only: it never installs anything.
//
// How the app does it (SoftwareUpdatesPage / SoftwareUpdatesHelper.CheckModuleForFirmwareUpdates):
//   1. For each module it sends MessageGetModuleInfoRequest {ModuleId}. The reply carries BoardSwVersion (the
//      firmware version shown as "Verzia"), BoardHwRevision and ArchitectureTypeId. Until the replies come back the
//      page shows "Kontrolujú sa aktualizácie…".
//   2. It picks the module's upgrade list from the TapHome upgrade rules (by the serial-number prefix and the
//      architecture) and chooses a version with UpgradeRuleEvaluation.GetFirmwareUpgradeRules, done the same way here.
// The rules come from the TapHome cloud. The app keeps the last download in its local folder as sw-updates/rules.bin,
// AES-128-ECB encrypted with the app's own VirtualDeviceID (from its client.db). This tool reads that cache and never
// contacts the cloud, so the answer is as fresh as the app's last visit to that page (the date is printed).
//
// Usage: node firmware.mjs [module name words] [--rules <app data folder>] [--json]
//   --rules  the folder holding client.db and sw-updates/ (default: the Windows app's folders under %LOCALAPPDATA%)
import { readFileSync, copyFileSync, existsSync, readdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createDecipheriv, createHash } from 'node:crypto';
import { connect, fold, hasWord } from './lib.mjs';

// node:sqlite still prints an ExperimentalWarning when loaded; keep the output clean
const emit = process.emitWarning;
process.emitWarning = (w, ...a) => (String(w?.message ?? w).includes('SQLite') ? undefined : emit.call(process, w, ...a));
const { DatabaseSync } = await import('node:sqlite');

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args.splice(i, 2)[1] : d; };
const rulesDir = opt('--rules', null);
const asJson = args.includes('--json');
const query = args.filter((a) => !a.startsWith('--')).join(' ');

// ---------- the app's cached upgrade rules ----------
function appDataDirs() {
  if (rulesDir) return [rulesDir];
  const la = process.env.LOCALAPPDATA;
  if (!la) return [];
  const dirs = [join(la, 'TapHome')];
  const pk = join(la, 'Packages');
  if (existsSync(pk)) for (const p of readdirSync(pk)) if (/^TapHome\.TapHome_/i.test(p)) dirs.push(join(pk, p, 'LocalCache', 'Local', 'TapHome'));
  return dirs;
}
// System.Guid.ToByteArray(): the first three groups little-endian
const guidToNetBytes = (g) => {
  const b = Buffer.from(g.replace(/-/g, ''), 'hex');
  return Buffer.concat([Buffer.from(b.subarray(0, 4)).reverse(), Buffer.from(b.subarray(4, 6)).reverse(), Buffer.from(b.subarray(6, 8)).reverse(), b.subarray(8)]);
};
function readRules(dir) {
  const db = join(dir, 'client.db'), bin = join(dir, 'sw-updates', 'rules.bin');
  if (!existsSync(db) || !existsSync(bin)) return null;
  const tmp = mkdtempSync(join(tmpdir(), 'th-fw-'));
  try {
    copyFileSync(db, join(tmp, 'client.db')); // the app may hold the db open
    const d = new DatabaseSync(join(tmp, 'client.db'), { readOnly: true });
    const row = d.prepare("SELECT StringValue FROM GenericKeyValueStorage WHERE Key='VirtualDeviceID' AND LocationId=? AND UserId=?")
      .get('00000000-0000-0000-0000-000000000000', '00000000-0000-0000-0000-000000000000')
      ?? d.prepare("SELECT StringValue FROM GenericKeyValueStorage WHERE Key='VirtualDeviceID'").get();
    d.close();
    if (!row?.StringValue) return null;
    const dc = createDecipheriv('aes-128-ecb', guidToNetBytes(row.StringValue), null);
    const rules = JSON.parse(Buffer.concat([dc.update(readFileSync(bin)), dc.final()]).toString('utf8'));
    if ((rules.fileversion ?? Infinity) > 1) return null; // the app ignores newer formats too
    return rules;
  } catch { return null; } finally { rmSync(tmp, { recursive: true, force: true }); }
}
// ChooseRulesSource: the newer file wins
const rules = appDataDirs().map(readRules).filter(Boolean).sort((a, b) => Date.parse(b.modified) - Date.parse(a.modified))[0] ?? null;

// ---------- UpgradeRuleEvaluation, for module firmware, as the app calls it (stable branch, no debug mode) ----------
const fwNum = (s) => { // ConvertFirmwareVersionToNumber
  if (!s) return null;
  const i = String(s).search(/[-(\[;,$#_.]/);
  if (i === 0) return null;
  const t = i > 0 ? s.slice(0, i) : String(s);
  return /^\s*[+-]?\d+\s*$/.test(t) ? Number(t) : null;
};
const coreNum = (s) => { // ConvertCoreVersionToNumber (2017+ versions; the app guesses parts for old build-only ones)
  const v = String(s ?? '').split(/[,;-]/)[0].trim();
  if (!v) return null;
  const parts = v.split('.'), seg = [0, 0, 0];
  for (let i = parts.length - 1, j = 2; i >= 0 && j >= 0; i--, j--) seg[j] = /^\d+$/.test(parts[i]) ? Number(parts[i]) : 0;
  if (!seg[0] && !seg[1] && !seg[2]) return null;
  return (BigInt(seg[0] & 0xfffff) << 40n) | (BigInt(seg[1] & 0xfffff) << 20n) | BigInt(seg[2] & 0xfffff);
};
const buildNum = (s) => { const v = String(s ?? '').split(/[,;-]/)[0].trim().split('.'); const n = Number(v[v.length - 1]); return Number.isFinite(n) ? n : null; };
function matchRange(cur, min, max, conv) { // -> null (no condition), true, false
  if (!min && !max) return null;
  if (min) { const n = conv(min); if (n != null && n > 0 && n > cur) return false; }
  if (max) { const n = conv(max); if (n != null && n > 0 && n < cur) return false; }
  return true;
}
const two = (a, b) => (a == null && b == null ? true : b == null ? a : a == null ? b : a || b); // EvalTwoVersionConditions
function isToxic(toxic, version, rule) {
  if (!toxic || rule?.branch?.toLowerCase() === 'devel') return false;
  const v = fwNum(version) ?? 0;
  for (const t of toxic) {
    if (t.version && String(t.version).toLowerCase() === String(version).toLowerCase()) return true;
    const hasFrom = !!t.fromversion, hasTo = !!t.toversion;
    if ((!hasFrom || (fwNum(t.fromversion) ?? 0) <= v) && (!hasTo || (fwNum(t.toversion) ?? 0) >= v) && (hasFrom || hasTo)) return true;
  }
  return false;
}
function inGroup(groups, name, locationId) { // LocationGroupGate / HashedLocationIdList "th-grouphash-v1"
  const n = (name || 'ea').toLowerCase();
  const g = (groups || []).find((x) => (x?.name || 'ea').toLowerCase() === n);
  if (!g || !locationId || g.format !== 'th-grouphash-v1' || !(g.bytesperentry >= 1 && g.bytesperentry <= 32)) return false;
  const salt = Buffer.from(g.salt || '', 'base64'), entries = Buffer.from(g.entries || '', 'base64');
  if (salt.length !== 16 || entries.length % g.bytesperentry) return false;
  const want = createHash('sha256').update(Buffer.concat([salt, Buffer.from(locationId.replace(/-/g, ''), 'hex')])).digest().subarray(0, g.bytesperentry);
  for (let i = 0; i < entries.length; i += g.bytesperentry) if (entries.subarray(i, i + g.bytesperentry).equals(want)) return true;
  return false;
}
const BRANCHES = ['stable', 'next', 'develop', 'devel'];
const branchSort = (b) => ({ devel: 1, next: 2, stable: 2, develop: 2 })[String(b).toLowerCase()] ?? 0;
function chooseFirmware(mod, { coreNr, fw, hw, groups, locationId, now = Date.now() }) {
  const list = [];
  for (const r of mod.versions || []) {
    const hidden = r.hidden ?? 0, files = r.files || [];
    // RuleShouldBeIgnoredForDownload
    if (hidden === 1 || hidden > 4 || !r.version || !r.branch || r.precommit || !files[0]?.name || files.some((f) => !f.name || !f.hash)) continue;
    if (r.releasedate && now < Date.parse(r.releasedate)) continue; // CheckRuleReleaseTime
    // CheckHiddenState with no installed branch and no debug mode: only public rules, or the location's group
    if (hidden === 2 || hidden === 3) continue;
    if (hidden === 4 && !inGroup(groups, r.group, locationId)) continue;
    if (BRANCHES.indexOf(String(r.branch).toLowerCase()) !== 0) continue; // MatchBranch: the app's branch is stable
    if (!files.some((f) => (f.encryption ?? 0) === 0)) continue;
    if (isToxic(mod.toxic, r.version, r)) continue;
    if (!two(matchRange(coreNr, r.mincoreversion, r.maxcoreversion, coreNum), matchRange(coreNr, r.mincoreversion2, r.maxcoreversion2, coreNum))) continue;
    if (!two(matchRange(fw, r.minversion, r.maxversion, fwNum), matchRange(fw, r.minversion2, r.maxversion2, fwNum))) continue;
    if (!two(matchRange(hw, r.minhwversion, r.maxhwversion, fwNum), matchRange(hw, r.minhwversion2, r.maxhwversion2, fwNum))) continue;
    const n = fwNum(r.version);
    if (n == null || n - fw <= 0) continue;
    if (!list.some((x) => x.id === r.id)) list.push(r);
  }
  // AdjustPrivateBuildsPriority: newest first (branch, version, build date, match tag)
  list.sort((x, y) => branchSort(y.branch) - branchSort(x.branch) || fwNum(y.version) - fwNum(x.version)
    || (Date.parse(y.builddate ?? 0) || 0) - (Date.parse(x.builddate ?? 0) || 0) || (x.matchtagage ?? 0) - (y.matchtagage ?? 0)
    || -String(x.matchtag ?? '').localeCompare(String(y.matchtag ?? ''), undefined, { sensitivity: 'accent' }));
  // a "safe version" on the way is installed first: drop everything newer than the oldest safe one
  for (let i = list.length - 1; i >= 0; i--) if (list[i].safeversion) { list.splice(0, i); break; }
  return { chosen: list[0] ?? null, newer: list.slice(1) };
}

// ---------- the modules ----------
const IGNORED = ['httpapimodule', 'zigbeemodule', 'modbusmodule'];
const canBeUpdated = (d) => (d.DeviceType === 'Module' || d.DeviceType === 7001 || d.Interface === 'ITapHomeBusModule')
  && d.Interface !== 'Clock' && !IGNORED.includes(String(d.Model).toLowerCase()) && !/^packetparsermodule/i.test(d.Model ?? '');
const ARCH = { 0: 'Xmega', 1: 'Xmega', 2: 'STM', 3: 'GD' };

const th = await connect({ offline: false });
const coreVersion = th.versions?.live?.version ?? '';
const coreNr = coreNum(coreVersion);
let modules = th.conf.Devices.filter(canBeUpdated);
if (query) {
  const words = fold(query).split(/\s+/).filter(Boolean);
  modules = modules.filter((d) => String(d.ID) === query || words.every((w) => hasWord(fold(`${d.Name} ${d.SerialNumber}`), w)));
}
modules.sort((a, b) => String(a.Name).localeCompare(String(b.Name), 'sk', { numeric: true }));

const out = [];
if (!asJson) {
  console.log(`Core ${coreVersion.split(',').slice(0, 2).join(' ')} (protocol ${th.versions?.live?.protocolVersion})`);
  console.log(rules ? `upgrade rules: the app's copy from ${new Date(rules.modified).toLocaleString('sv-SE')} (refreshed when the app's software updates page is opened)`
    : 'upgrade rules: none found (open "Aktualizácie softvéru" in the TapHome app once, or pass --rules <folder>); showing versions only');
  if ((buildNum(coreVersion) ?? 0) < 9849) console.log('  the app does not update module firmware on a Core this old');
}
for (const d of modules) {
  const r = await th.ask({ $type: 'MessageGetModuleInfoRequest', ModuleId: d.ID }, { timeout: 8000 });
  const row = { id: d.ID, name: d.Name, serial: d.SerialNumber, module: String(d.SerialNumber ?? '').split('-')[0] };
  if (r?.$type !== 'MessageGetModuleInfoResponse') {
    row.error = r ? `${r.$type}${r.ErrorCode != null ? ` ErrorCode ${r.ErrorCode}` : ''}` : 'no reply';
  } else {
    row.version = r.BoardSwVersion ?? 0; row.hw = r.BoardHwRevision ?? 0;
    row.arch = r.ArchitectureTypeId ? r.ArchitectureTypeId : 1; // GetFixedArchitectureType: 0 means Xmega
    row.port = r.CommunicationPort;
    const mod = rules?.firmware?.modules?.find((m) => String(m.module).toLowerCase() === row.module.toLowerCase() && m.arch === row.arch);
    if (rules && !mod) row.status = 'not in the upgrade rules';
    else if (mod) {
      const cur = String(row.version);
      row.toxic = isToxic(mod.toxic, cur, mod.versions?.[0]);
      row.safe = !!mod.versions?.find((v) => String(v.version).toLowerCase() === cur)?.safeversion;
      const { chosen, newer } = chooseFirmware(mod, { coreNr, fw: row.version, hw: row.hw, groups: rules.groups, locationId: th.locationId });
      row.upgradeTo = chosen?.version ?? null;
      row.then = newer.map((v) => v.version);
      row.latest = Math.max(...(mod.versions || []).filter((v) => String(v.branch).toLowerCase() === 'stable' && !(v.hidden > 0)).map((v) => fwNum(v.version) ?? 0));
      row.status = chosen ? `update to ${chosen.version}${row.then.length ? ` (then ${row.then.join(', ')})` : ''}` : 'latest version';
    }
  }
  out.push(row);
  if (!asJson) {
    const ver = row.error ? `no info (${row.error})` : `version ${row.version}  hw ${row.hw}  ${ARCH[row.arch] ?? `arch ${row.arch}`}`;
    const flags = [row.toxic && 'CURRENT VERSION IS MARKED FAULTY', row.safe && 'safe version'].filter(Boolean).join(', ');
    console.log(`${String(d.Name).padEnd(28)} ${String(d.SerialNumber ?? '').padEnd(24)} ${ver.padEnd(26)} ${row.status ?? ''}${flags ? `  [${flags}]` : ''}`);
  }
}
if (asJson) console.log(JSON.stringify({ core: coreVersion, rulesModified: rules?.modified ?? null, modules: out }, null, 1));
else {
  const n = out.filter((r) => r.upgradeTo).length;
  console.log(`\n${out.length} module(s), ${n} with a newer firmware${out.some((r) => r.error) ? `, ${out.filter((r) => r.error).length} without an answer` : ''}`);
}
th.close();
