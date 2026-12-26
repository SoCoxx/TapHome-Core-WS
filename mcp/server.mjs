// MCP server for a TapHome Core, read-only (see tools.mjs). An MCP client such as Claude Code or Claude Desktop starts
// it and talks to it over stdin/stdout: one JSON-RPC message per line. Nothing else may be printed to stdout.
//
// Usage: node mcp/server.mjs     (normally started by the client, see the README)
import { createInterface } from 'node:readline';
import { TOOLS, INSTRUCTIONS, toolList, checkArgs } from './tools.mjs';

const VERSIONS = ['2025-11-25', '2025-06-18', '2024-11-05']; // newest first; any other request gets the newest
const send = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
const error = (id, code, message) => send({ id, error: { code, message } });

async function handle(m) {
  if (!m || typeof m !== 'object' || Array.isArray(m) || m.jsonrpc !== '2.0') return error(null, -32600, 'invalid request');
  if (typeof m.method !== 'string') return; // a response; this server sends no requests
  if (m.id === undefined) return;           // a notification (initialized, cancelled): nothing to do
  switch (m.method) {
    case 'initialize': {
      const asked = m.params?.protocolVersion;
      return send({ id: m.id, result: {
        protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'taphome-core', title: 'TapHome Core (read-only)', version: '0.1.0' },
        instructions: INSTRUCTIONS,
      } });
    }
    case 'ping': return send({ id: m.id, result: {} });
    case 'tools/list': return send({ id: m.id, result: { tools: toolList() } });
    case 'tools/call': {
      const tool = TOOLS.find((t) => t.name === m.params?.name);
      if (!tool) return error(m.id, -32602, `unknown tool: ${m.params?.name}`);
      const args = m.params.arguments ?? {};
      const bad = checkArgs(tool, args);
      if (bad) return send({ id: m.id, result: { content: [{ type: 'text', text: bad }], isError: true } });
      try { return send({ id: m.id, result: await tool.run(args) }); }
      catch (e) { console.error(e); return error(m.id, -32603, 'internal error'); }
    }
    default: return error(m.id, -32601, `unknown method: ${m.method}`);
  }
}

// When the client closes stdin, calls still running finish and the process ends by itself.
createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  let m;
  try { m = JSON.parse(line); } catch { return error(null, -32700, 'parse error'); }
  handle(m);
});
