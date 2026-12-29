// Checks TapHome scripts offline, before they go to the Core. The Core accepts any script (ErrorCode Ok) and only fails
// when it parses it: a module ReadScript that doesn't parse stops the whole module, and all its devices go NaN with an
// error status. Run this on every script before sending it.
//
// Usage: node script-check.mjs <file|folder> [...] [--vars a,b] [--rule] [--protocol N] [--app] [--eval]
//   file    a script as text; a folder is searched for *.txt (e.g. out/config/interfaces = every exported script)
//   and for exported service scripts, *.Service<Attributes|Actions>….json: JSON lists of service attributes
//   (ReadFormula) and service actions (Script, with their parameters' Abbreviation as variables), one check each,
//   reported as <file>#<attribute or action name>
//   A file inside an exported module folder (out/config/interfaces/<interface>/<module>/) gets that module's variables
//   from _module.json. Names the parser still doesn't know (device values like Mu, Le) are assumed and listed.
//   A script exported next to its smart rule (out/config/smartrules) is checked as in that rule, with the rule's variables only.
//   --vars      more variable names to define
//   --rule      check as a smart rule script or formula, where the Core doesn't allow SLEEP or ADDERROR (interface scripts do)
//   --protocol  the Core's protocol version (default: of the Core in the last dump, out/reconnect.json, without one of the
//               Core in schema/tested.json); a function or type that only newer Cores have is an error
//   --app       also parse with the TapHome Windows app's own engine and report where it disagrees
//   --eval      also run the script in the app's engine (no I/O: Modbus registers read 0, HTTP fails); implies --app
// Needs nothing but Node; --app and --eval need the TapHome Windows app and the .NET SDK, see app-engine.mjs.
// Exit code 1 when a script fails to parse.
import { existsSync, readdirSync, statSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { REPO, ruleScriptOptions } from './lib.mjs';
import { checkScript, testedProtocol } from './script-parser.mjs';
import { appEngine } from './app-engine.mjs';

// a Core 2025.2 (protocol 89) doesn't know the functions of the newest one, so the tested version would be the wrong default there
function dumpedProtocol() {
  try { return JSON.parse(readFileSync(join(REPO, 'out', 'reconnect.json'), 'utf8')).CurrentProtocolVersion; } catch { return undefined; }
}
const USAGE = 'usage: node script-check.mjs <file|folder> [...] [--vars a,b] [--rule] [--protocol N] [--app] [--eval]';
const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(k); return i < 0 ? null : args.splice(i, 2)[1]; };
const flag = (k) => { const i = args.indexOf(k); return i >= 0 && !!args.splice(i, 1); };
const extra = (opt('--vars') || '').split(',').filter(Boolean), protocol = Number(opt('--protocol') ?? dumpedProtocol() ?? testedProtocol());
const rule = flag('--rule'), evalIt = flag('--eval'), app = flag('--app') || evalIt;
if (!args.length || args.some((a) => a.startsWith('--')) || !Number.isInteger(protocol)) { console.error(USAGE); process.exit(2); }

// files to check, each with its module's or rule's variables
const files = [], serviceFiles = [];
const isService = (p) => /\.Service(Attributes|Actions)\w*\.json$/i.test(p);
const walk = (p, top) => {
  if (statSync(p).isDirectory()) return readdirSync(p).forEach((f) => walk(join(p, f)));
  if (isService(p)) serviceFiles.push(resolve(p));
  else if (top || (/\.txt$/i.test(p) && !/[\\/]smartrules\.txt$/i.test(p))) files.push(resolve(p)); // smartrules.txt: the export's summary
};
for (const a of args) { if (!existsSync(a)) { console.error(`no such file: ${a}`); process.exit(2); } walk(a, true); }
const moduleVars = (file) => {
  const m = join(dirname(file), '_module.json');
  if (!existsSync(m)) return [];
  try {
    const p = JSON.parse(readFileSync(m, 'utf8')).DeviceProperties || {};
    return JSON.parse(p.CustomVariables || p.ModuleVariables || '[]').map((v) => v.Name);
  } catch { return []; }
};
// <rule>.<Script|…Formula>.txt next to <rule>.json
const ofRule = (file) => {
  const m = /^(.*)\.(\w*(?:Script|Formula))\.txt$/.exec(file);
  if (!m || !existsSync(`${m[1]}.json`)) return null;
  try {
    const r = JSON.parse(readFileSync(`${m[1]}.json`, 'utf8'));
    return r.TriggerTypeId ? ruleScriptOptions(r, m[2]) : null;
  } catch { return null; }
};
const jobs = files.map((file) => {
  const o = ofRule(file) ?? { vars: moduleVars(file), assume: true, sleep: !rule, customErrors: !rule };
  return { label: file, text: readFileSync(file, 'utf8'), ...o, vars: [...o.vars ?? [], ...extra] };
});
const badLists = [];
let services = 0;
for (const file of serviceFiles) {
  let list;
  // the Core ignores the whole list when it isn't valid JSON (e.g. unescaped quotes in a script): no attribute or action
  try { list = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { badLists.push(`FAIL ${file}: not valid JSON, so the Core ignores every entry: ${e.message}`); continue; }
  (Array.isArray(list) ? list : []).forEach((x, i) => {
    const def = x.AttributeDefinition || x.ActionDefinition || {};
    const script = x.ReadFormula ?? x.Script;
    if (typeof script !== 'string' || !script.trim()) return;
    const params = ['NumericParameters', 'BoolParameters', 'EnumParameters'].flatMap((k) => def[k] || []).map((q) => q.Abbreviation).filter(Boolean);
    services++;
    jobs.push({ label: `${file}#${def.Name ?? i}`, text: script, vars: [...moduleVars(file), ...params, ...extra], assume: true, sleep: true, customErrors: true });
  });
}

let engine = null, theirs = null;
if (app) {
  try { engine = appEngine(); } catch (e) { console.error(`[script-check] ${e.message}`); process.exit(2); }
  const jobFile = join(REPO, 'out', 'script-check', 'jobs.json');
  mkdirSync(dirname(jobFile), { recursive: true });
  writeFileSync(jobFile, JSON.stringify({ protocol, eval: evalIt, scripts: jobs.map(({ label, ...j }) => j) }));
  theirs = JSON.parse(engine.run([jobFile]));
}
const rel = (s) => s.split(REPO + (process.platform === 'win32' ? '\\' : '/')).join('');
const said = (r) => (r.ok ? 'fine' : `${r.line ? `line ${r.line}: ` : ''}${r.error}`);
const lines = [...badLists];
let failed = 0, differ = 0;
for (const [i, j] of jobs.entries()) {
  const mine = checkScript(j.text, { protocol, ...j }), its = theirs?.[i];
  if (!mine.ok) failed++;
  const value = its?.value !== undefined && its.value !== null ? `  = ${its.value}` : its?.evalError ? `  (running it failed: ${its.evalError})` : '';
  lines.push(mine.ok ? `OK   ${j.label}${value}${mine.assumed.length ? `  (assumed: ${mine.assumed.join(', ')})` : ''}` : `FAIL ${j.label}: ${said(mine)}`);
  if (its && its.ok !== mine.ok) { differ++; lines.push(`DIFF ${j.label}: the app's engine says: ${said(its)}`); }
}
for (const l of jobs.length > 20 ? lines.filter((l) => !l.startsWith('OK')) : lines) console.log(rel(l));
const svc = services ? ` (${services} of them service attributes/actions)` : '';
const bad = badLists.length ? `, ${badLists.length} service list(s) not valid JSON` : '';
console.log(`[script-check] ${jobs.length} script(s)${svc}, ${failed} failed to parse${bad} (protocol ${protocol}${engine ? `; the engine of TapHome app ${engine.version} disagrees on ${differ}` : ''})`);
process.exit(failed || differ || badLists.length ? 1 : 0);
