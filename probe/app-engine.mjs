// Runs the script engine of the installed TapHome Windows app through tools/script-check (.NET). The tools check scripts
// with their own parser (script-parser.mjs); this one serves script-check.mjs --app and --eval, and build-script-language.mjs.
// Needs the TapHome Windows app (found as in appdir.mjs) and the .NET SDK (10 or newer). The program is built once per
// app version into out/script-check/<version>/.
import { existsSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { REPO } from './lib.mjs';
import { loadConfig } from './config.mjs';
import { findCommonDll } from './appdir.mjs';

// -> { version, run(args) }; run returns the text it printed
export function appEngine() {
  let appDir;
  try { appDir = loadConfig().appDir; } catch { /* no config.json: the Store app is still found */ }
  const dll = findCommonDll(appDir);
  if (!dll) throw new Error('TapHome app not found: install "TapHome" from the Microsoft Store or set "appDir" in config.json');
  const version = basename(dirname(dirname(dll))).match(/_(\d+\.\d+\.\d+)/)?.[1] || 'app';
  const outDir = join(REPO, 'out', 'script-check', version);
  const exe = join(outDir, process.platform === 'win32' ? 'ScriptCheck.exe' : 'ScriptCheck');
  // rebuild when the program's source is newer than the build (e.g. after a pull)
  const src = join(REPO, 'tools', 'script-check', 'Program.cs');
  if (!existsSync(exe) || statSync(src).mtimeMs > statSync(exe).mtimeMs) {
    console.error(`[script-check] building the app's engine from ${dirname(dll)} ...`);
    try {
      execFileSync('dotnet', ['build', join(REPO, 'tools', 'script-check', 'ScriptCheck.csproj'), '-c', 'Release', '-o', outDir,
        `-p:TapHomeAppDir=${dirname(dll)}`, '-p:BaseIntermediateOutputPath=' + join(REPO, 'out', 'script-check', 'obj') + '/', '-nologo', '-v:q'], { stdio: ['ignore', 'pipe', 'inherit'] });
    } catch (e) { throw new Error(`build failed (needs the .NET SDK 10+): ${e.stdout || e.message}`); }
  }
  return { version, run: (args) => execFileSync(exe, args, { encoding: 'utf8', maxBuffer: 1 << 28 }) };
}
