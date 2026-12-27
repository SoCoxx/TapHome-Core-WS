// Finds TapHome.Core.Lib.Common.dll of the installed TapHome Windows app (auth.mjs can read the password salt from it,
// script-check.mjs parses scripts with it). Order: an explicit path, config.json "appDir", then the Store app
// (Get-AppxPackage). The app keeps its assemblies in a subfolder: TapHome.Client.Desktop.Avalonia since 2026.1.42761,
// TapHome.Client.Desktop.Wpf before.
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

export const COMMON_DLL = 'TapHome.Core.Lib.Common.dll';
const SUBFOLDERS = ['', 'TapHome.Client.Desktop.Avalonia', 'TapHome.Client.Desktop.Wpf'];

// a file, or a folder holding the dll directly or in one of the app's subfolders -> the dll path, else null
export function dllAt(p) {
  if (!p || !existsSync(p)) return null;
  if (statSync(p).isFile()) return p;
  for (const sub of SUBFOLDERS) if (existsSync(join(p, sub, COMMON_DLL))) return join(p, sub, COMMON_DLL);
  return null;
}

// -> path of the dll, or null when the app isn't found
export function findCommonDll(appDir) {
  const fromCfg = dllAt(appDir);
  if (fromCfg) return fromCfg;
  if (process.platform === 'win32') {
    try {
      const loc = execFileSync('powershell', ['-NoProfile', '-Command', '(Get-AppxPackage -Name TapHome.TapHome).InstallLocation'], { encoding: 'utf8' }).trim();
      return dllAt(loc);
    } catch { /* not installed */ }
  }
  return null;
}
