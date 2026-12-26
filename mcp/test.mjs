// Tests the MCP server. Without options it needs no Core: masking, argument checks, documentation, protocol.
// --live also calls every tool on the Core from config.json (read-only) and prints only sizes, no house data.
//
// Usage: node mcp/test.mjs [--live]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { redact, checkArgs, sections, TOOLS } from './tools.mjs';

// ---------- masking ----------
const hidden = (text, secret, secrets) => { const r = redact(text, secrets); assert(!r.includes(secret), `not masked: ${r}`); };
hidden('GET http://x/api?token=abc123&value=1', 'abc123');
hidden('http://admin:s3cret@192.168.1.60/x', 's3cret');
hidden('Authorization: Basic YWRtaW46aGVzbG8=', 'YWRtaW46');
hidden('Authorization: Bearer abcdefgh.ijk', 'abcdefgh');
hidden('VAR password := "hunter2";', 'hunter2');
hidden('{"apiKey": "k-998877"}', 'k-998877');
hidden('the text has MyLongPass inside', 'MyLongPass', ['MyLongPass']);
for (const same of ['RealTemperature=21 since 12-26 20:11', 'http://192.168.1.60:8080/x', 'IF Te + 2 < Se THEN 1 ELSE 0 END'])
  assert.equal(redact(same, ['1', '', undefined]), same);

// ---------- arguments ----------
const tool = (n) => TOOLS.find((t) => t.name === n);
for (const [n, a, ok] of [
  ['find', { queries: ['kitchen'] }, true], ['find', {}, false], ['find', { queries: [] }, false], ['find', { queries: ['--json'] }, false],
  ['find', { queries: [5] }, false], ['find', { queries: ['a'], x: 1 }, false], ['find', { queries: ['a'], toString: 1 }, false],
  ['explain_device', { device: '12', log_lines: 5 }, true], ['explain_device', { device: '12', log_lines: 0 }, false], ['explain_device', { device: ' -x' }, false],
  ['history', { device: '12', value_type: 'RealTemperature', hours: 24, resolution: '1h' }, true],
  ['history', { device: '12', value_type: '--cloud' }, false], ['history', { device: '12', resolution: '2h' }, false], ['history', { device: '12', hours: '5' }, false],
  ['read_docs', {}, true], ['read_docs', [], false],
]) assert.equal(checkArgs(tool(n), a) === null, ok, `${n} ${JSON.stringify(a)}: ${checkArgs(tool(n), a)}`);

// ---------- documents ----------
const s = sections('# T\nintro\n## A\na\n### A1\na1\n```\n## not a heading\n```\n## B\nb');
assert.deepEqual(s.heads.map((h) => h.title), ['A', 'A1', 'B']);
assert(s.heads[0].text.includes('a1') && !s.heads[0].text.includes('## B') && s.intro === '# T\nintro');

// ---------- the server process ----------
const p = spawn(process.execPath, [fileURLToPath(new URL('server.mjs', import.meta.url))], { stdio: ['pipe', 'pipe', 'inherit'] });
const waiting = new Map();
let nextId = 1, lastError = null;
createInterface({ input: p.stdout }).on('line', (l) => {
  const m = JSON.parse(l); // throws when anything but JSON gets to stdout
  if (m.id === null) lastError = m.error; else { waiting.get(m.id)?.(m); waiting.delete(m.id); }
});
const rpc = (method, params) => new Promise((r) => { const id = nextId++; waiting.set(id, r); p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`); });
const call = async (name, args) => (await rpc('tools/call', { name, arguments: args })).result;
const text = (r) => r.content[0].text;

const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
assert.equal(init.result.protocolVersion, '2025-06-18');
assert.equal((await rpc('initialize', { protocolVersion: '1999-01-01' })).result.protocolVersion, '2025-11-25');
p.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
p.stdin.write('not json\n');
assert.deepEqual((await rpc('ping')).result, {});
assert.equal(lastError.code, -32700);
const { tools } = (await rpc('tools/list')).result;
assert.deepEqual(tools.map((t) => t.name), ['find', 'explain_device', 'get_rule', 'history', 'read_docs']);
assert(tools.every((t) => t.annotations.readOnlyHint && t.inputSchema.additionalProperties === false));
assert.equal((await rpc('resources/list')).error.code, -32601);
assert.equal((await rpc('tools/call', { name: 'control', arguments: {} })).error.code, -32602);
assert((await call('find', { queries: ['--rules'] })).isError);

const list = text(await call('read_docs', {}));
const names = [...list.matchAll(/^([a-z-]+): /gm)].map((m) => m[1]);
assert(names.includes('rule-types') && !names.includes('writing') && !names.includes('protocol'));
for (const topic of names) assert(!(await call('read_docs', { topic })).isError);
assert((await call('read_docs', { topic: 'writing' })).isError);
assert((await call('read_docs', { topic: '../../../../config' })).isError);
assert.match(text(await call('read_docs', { topic: 'core-engine', section: 'default priorities' })), /PushButton/);
console.log('offline tests: ok');

if (process.argv.includes('--live')) {
  const show = async (name, args, label) => {
    const t0 = Date.now(), r = await call(name, args);
    console.log(`${label}: ${r.isError ? 'ERROR' : 'ok'}, ${text(r).length} characters, ${Date.now() - t0} ms`);
    return r;
  };
  const found = text(await show('find', { queries: ['1', 'a'], include_rules: true }, 'find'));
  const dev = /^\s+(\d+)\s{2}\S/m.exec(found)[1], rule = /^\s+rule #(\d+)/m.exec(found)[1];
  assert(!(await show('explain_device', { device: dev }, 'explain_device')).isError);
  assert(!(await show('get_rule', { rule }, 'get_rule')).isError);
  assert(!(await show('history', { device: dev, hours: 24 }, 'history')).isError);
  const both = await Promise.all([call('find', { queries: [dev] }), call('find', { queries: [dev] })]); // queued, not mixed up
  assert(both.every((r) => !r.isError));
  const none = await show('explain_device', { device: 'zzz no such device' }, 'unknown device (an error is right)');
  assert(none.isError && /no device matches/.test(text(none)) && !/file:|\bat /.test(text(none)));
  console.log('live tests: ok');
}
p.stdin.end();
