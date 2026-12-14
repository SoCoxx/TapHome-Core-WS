// Checks TapHome scripts offline with the TapHome app's own formula engine, before they go to the Core.
// The Core accepts any script (ErrorCode Ok) and only fails when it parses it: a module ReadScript that doesn't parse
// stops the whole module, and all its devices go NaN with an error status. Run this on every script before sending it.
//
// Usage: node script-check.mjs <file|folder> [...] [--vars a,b] [--eval] [--rule]
//   file    a script as text; a folder is searched for *.txt (e.g. out/config/interfaces = every exported script)
//   and for exported service scripts, *.Service<Attributes|Actions>….json: JSON lists of service attributes
//   (ReadFormula) and service actions (Script, with their parameters' Abbreviation as variables), one check each,
//   reported as <file>#<attribute or action name>
//   A file inside an exported module folder (out/config/interfaces/<interface>/<module>/) gets that module's variables
//   from _module.json. Names the parser still doesn't know (device values like Mu, Le) are assumed and listed.
//   --vars  more variable names to define;  --eval  also run the script (no I/O: Modbus registers read 0, HTTP fails)
//   --rule  check as a smart rule script or formula, where the Core doesn't allow SLEEP (interface scripts do)
// Needs the TapHome Windows app (found as for auth.mjs) and the .NET SDK (10 or newer). The checker is built once per
// app version into out/script-check/<version>/. Exit code 1 when a script fails to parse.
import { existsSync, readdirSync, statSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname, basename, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { REPO } from './lib.mjs';
import { loadConfig } from './config.mjs';
import { findCommonDll } from './appdir.mjs';

const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(k); return i < 0 ? null : args.splice(i, 2)[1]; };
const extra = (opt('--vars') || '').split(',').filter(Boolean);
const evalIt = args.includes('--eval') ? (args.splice(args.indexOf('--eval'), 1), true) : false;
const rule = args.includes('--rule') ? (args.splice(args.indexOf('--rule'), 1), true) : false;
if (!args.length) { console.error('usage: node script-check.mjs <file|folder> [...] [--vars a,b] [--eval] [--rule]'); process.exit(2); }

let appDir;
try { appDir = loadConfig().appDir; } catch { /* no config.json: the Store app is still found */ }
const dll = findCommonDll(appDir);
if (!dll) { console.error('TapHome app not found: install "TapHome" from the Microsoft Store or set "appDir" in config.json'); process.exit(2); }
const version = basename(dirname(dirname(dll))).match(/_(\d+\.\d+\.\d+)/)?.[1] || 'app';
const outDir = join(REPO, 'out', 'script-check', version);
const exe = join(outDir, process.platform === 'win32' ? 'ScriptCheck.exe' : 'ScriptCheck');
// rebuild when the checker's source is newer than the build (e.g. after a pull)
const src = join(REPO, 'tools', 'script-check', 'Program.cs');
if (!existsSync(exe) || statSync(src).mtimeMs > statSync(exe).mtimeMs) {
  console.error(`[script-check] building the checker against ${dirname(dll)} ...`);
  try {
    execFileSync('dotnet', ['build', join(REPO, 'tools', 'script-check', 'ScriptCheck.csproj'), '-c', 'Release', '-o', outDir,
      `-p:TapHomeAppDir=${dirname(dll)}`, '-p:BaseIntermediateOutputPath=' + join(REPO, 'out', 'script-check', 'obj') + '/', '-nologo', '-v:q'], { stdio: ['ignore', 'pipe', 'inherit'] });
  } catch (e) { console.error(`[script-check] build failed (needs the .NET SDK 10+): ${e.stdout || e.message}`); process.exit(2); }
}

// files to check, each with its module's variables
const files = [], serviceFiles = [];
const isService = (p) => /\.Service(Attributes|Actions)\w*\.json$/i.test(p);
const walk = (p, top) => {
  if (statSync(p).isDirectory()) return readdirSync(p).forEach((f) => walk(join(p, f)));
  if (isService(p)) serviceFiles.push(resolve(p));
  else if (/\.txt$/i.test(p) || top) files.push(resolve(p));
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
const jobs = files.map((file) => ({ file, vars: [...moduleVars(file), ...extra], eval: evalIt, rule }));
const tmpDir = join(REPO, 'out', 'script-check', 'service');
mkdirSync(tmpDir, { recursive: true });
// service scripts: each entry goes to its own temp file; `labels` maps it back to <file>#<name> in the output
const labels = new Map(), badLists = [];
for (const file of serviceFiles) {
  let list;
  // the Core ignores the whole list when it isn't valid JSON (e.g. unescaped quotes in a script): no attribute or action
  try { list = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { badLists.push(`FAIL ${file}: not valid JSON, so the Core ignores every entry: ${e.message}`); continue; }
  (Array.isArray(list) ? list : []).forEach((x, i) => {
    const def = x.AttributeDefinition || x.ActionDefinition || {};
    const script = x.ReadFormula ?? x.Script;
    if (typeof script !== 'string' || !script.trim()) return;
    const params = ['NumericParameters', 'BoolParameters', 'EnumParameters'].flatMap((k) => def[k] || []).map((q) => q.Abbreviation).filter(Boolean);
    const tmp = join(tmpDir, `${labels.size}.txt`);
    writeFileSync(tmp, script);
    labels.set(tmp, `${file}#${def.Name ?? i}`);
    jobs.push({ file: tmp, vars: [...moduleVars(file), ...params, ...extra], eval: evalIt });
  });
}
const jobFile = join(REPO, 'out', 'script-check', 'jobs.json');
writeFileSync(jobFile, JSON.stringify(jobs));
let out, code = 0;
try { out = execFileSync(exe, [jobFile], { encoding: 'utf8' }); } catch (e) { out = e.stdout || ''; code = e.status ?? 1; }
const rel = (s) => s.split(REPO + (process.platform === 'win32' ? '\\' : '/')).join('');
const relabel = (l) => { for (const [tmp, label] of labels) if (l.includes(tmp)) return l.replace(tmp, label); return l; };
const lines = [...badLists, ...out.trim().split(/\r?\n/).filter(Boolean).map(relabel)].map(rel);
const fails = lines.filter((l) => l.startsWith('FAIL'));
for (const l of jobs.length > 20 ? fails : lines) console.log(l);
const svc = labels.size ? ` (${labels.size} of them service attributes/actions)` : '';
const bad = badLists.length ? `, ${badLists.length} service list(s) not valid JSON` : '';
console.log(`[script-check] ${jobs.length} script(s)${svc}, ${fails.length - badLists.length} failed to parse${bad} (TapHome app ${version})`);
process.exit(fails.length ? 1 : code);
