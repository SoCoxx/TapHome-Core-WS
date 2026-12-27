// Regenerates schema/script-language.json (the functions, data types and enums of the script language, each with the first
// protocol version that has it) from the installed TapHome Windows app. Only needed when a new app version adds some; the
// tools read the committed file. Needs the app and the .NET SDK, see app-engine.mjs.
// Usage: node build-script-language.mjs
// Prints what changed against the current file. Check "node probe/script-check.mjs out/config --app" afterwards.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { appEngine } from './app-engine.mjs';
import { LANGUAGE_FILE } from './script-parser.mjs';

const app = appEngine();
const { functions, types } = JSON.parse(app.run(['--language']));
if (existsSync(LANGUAGE_FILE)) {
  const old = JSON.parse(readFileSync(LANGUAGE_FILE, 'utf8'));
  for (const [what, a, b] of [['function', old.functions, functions], ['type', old.types, types]])
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)]))
      if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) console.log(`${what} ${k}: ${!a[k] ? 'new' : !b[k] ? 'gone' : 'changed'}${b[k] ? ` (since protocol ${b[k].since})` : ''}`);
}
// one entry per line, so that a new version is easy to compare
const lines = (o) => Object.entries(o).map(([k, v]) => `    ${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(',\n');
writeFileSync(LANGUAGE_FILE, `{\n  "source": ${JSON.stringify(`TapHome app ${app.version}`)},\n  "functions": {\n${lines(functions)}\n  },\n  "types": {\n${lines(types)}\n  }\n}\n`);
console.log(`[script-language] ${LANGUAGE_FILE}: ${Object.keys(functions).length} functions, ${Object.keys(types).length} types (TapHome app ${app.version})`);
