// A test slave for the TCP and UDP integration interfaces (TapHomeProtocolTcpCCU / …UdpCCU): it speaks the
// TapHome "Integration protocol" (ASCII, CRLF lines) the way a Core's exposed interface does, and logs every
// byte the Core sends. Run it on any machine the Core can reach, point an empty TEST integration interface at
// it, scan, check, then delete the interface. Stop it with Ctrl+C (or kill its PID).
//
// Usage: node probe/integration-emu.mjs [tcpPort=47100] [udpPort=47101]
// env: EMU_ADDR  the Interface ID it answers to (default 1); commands for other addresses get no answer
//      EMU_HEADER=on  answer in header-on format (the docs' examples); the Core as client accepts only header off
//      EMU_PUSH=<s>   every <s> seconds flip the switch and add 1 to the variable, then push both unasked, in the
//                     GET answer format, to every TCP client and the last UDP peer (only while PUSHALL is ON,
//                     unless EMU_PUSH_ALWAYS=1; EMU_PUSH_PREFIX=off sends them without the "!<addr>:" prefix)
// The Core scans with "!0:LIST ALL" … "!31:LIST ALL", then polls "!<addr>:GET <id>" and switches with
// "!<addr>:SET <id> <status> <value>" (references/interfaces.md, TCP, UDP and serial integration).
import net from 'node:net';
import dgram from 'node:dgram';

const tcpPort = Number(process.argv[2] || 47100), udpPort = Number(process.argv[3] || 47101);
const addr = process.env.EMU_ADDR || '1';
const devices = {
  1: { type: 'Switch', name: 'TEST emul spinac', status: 0, values: { SwitchState: 0 } },
  2: { type: 'Variable', name: 'TEST emul premenna', status: 0, values: { VariableState: 12.5 } },
};
let header = process.env.EMU_HEADER === 'on';
let pushAll = false;
const clients = new Set(); // send functions of the connected TCP clients and the last UDP peer
const ts = () => new Date().toISOString();
const log = (...a) => console.log(ts(), ...a);
const hex = (b) => Buffer.from(b).toString('hex').replace(/(..)/g, '$1 ').trim();

function listLine(id) {
  const d = devices[id];
  return header ? `ID:${id},Type:${d.type},Name:${d.name},Status:OK` : `${id},${d.type},${d.name},OK`;
}

function state(id) {
  const d = devices[id];
  const vals = Object.entries(d.values);
  return header
    ? `ID:${id},DeviceStatus:${d.status},${vals.map(([k, v]) => `${k}:${v}`).join(',')}`
    : `${id},${d.status},${vals.map(([, v]) => v).join(',')}`;
}

// returns the answer lines for one command line
function handle(line) {
  let prefix = '';
  const m = /^!(\d+):(.*)$/.exec(line);
  if (m) {
    if (m[1] !== addr) return []; // a real interface answers only its own Interface ID
    prefix = `!${m[1]}:`; line = m[2];
  }
  const [cmd, ...args] = line.trim().split(/\s+/);
  const C = (cmd || '').toUpperCase();
  let out;
  if (C === 'LIST') out = Object.keys(devices).map(listLine); // LIST and the Core's LIST ALL
  else if (C === 'GET') out = devices[args[0]] ? [state(args[0])] : [`ERROR unknown id ${args[0]}`];
  else if (C === 'SET') {
    const d = devices[args[0]];
    if (!d) out = [`ERROR unknown id ${args[0]}`];
    else {
      Object.keys(d.values).forEach((k, i) => { if (args[2 + i] !== undefined) d.values[k] = Number(args[2 + i]); });
      out = [state(args[0])];
    }
  } else if (C === 'HEADER') { if (args[0]) header = args[0].toUpperCase() === 'ON'; out = [`HEADER ${header ? 'ON' : 'OFF'}`]; }
  else if (C === 'PUSHALL') {
    if (args[0]) pushAll = args[0].toUpperCase() === 'ON';
    out = [`PUSHALL ${pushAll ? 'ON' : 'OFF'}`];
  }
  else if (C === 'HELP') out = ['HELP, LIST, GET [ID], SET [ID ST VAL1..VALN], ACTION [ID NUM VAL], HEADER [ON/OFF], PUSHALL [ON/OFF]'];
  else out = [`ERROR unknown command ${cmd}`];
  return out.map((l) => prefix + l);
}

function feed(buf, carry, send, who) {
  log(`${who} <- ${JSON.stringify(buf.toString('latin1'))}  [${hex(buf)}]`);
  let text = carry + buf.toString('latin1');
  const parts = text.split(/\r\n|\n|\r/);
  text = parts.pop();
  for (const line of parts) {
    if (!line.trim()) continue;
    const answer = handle(line);
    for (const a of answer) log(`${who} -> ${a}`);
    if (answer.length) send(answer.map((a) => a + '\r\n').join(''));
  }
  return text;
}

net.createServer((sock) => {
  const who = `tcp ${sock.remoteAddress}:${sock.remotePort}`;
  log(`${who} connected`);
  let carry = '';
  const send = (s) => sock.write(s);
  clients.add(send);
  sock.on('close', () => clients.delete(send));
  sock.on('data', (b) => { carry = feed(b, carry, (s) => sock.write(s), who); });
  sock.on('close', () => log(`${who} closed (unparsed tail ${JSON.stringify(carry)})`));
  sock.on('error', (e) => log(`${who} error ${e.message}`));
}).listen(tcpPort, () => log(`TCP listening on ${tcpPort}, Interface ID ${addr}, header ${header ? 'on' : 'off'}`));

const udp = dgram.createSocket('udp4');
let udpPeer = null;
udp.on('message', (b, r) => {
  const who = `udp ${r.address}:${r.port}`;
  // one line per datagram: the Core reads only the first line of a datagram
  const send = (s) => { for (const l of s.split(/(?<=\r\n)/)) udp.send(l, r.port, r.address); };
  if (udpPeer) clients.delete(udpPeer);
  clients.add(udpPeer = send);
  feed(b, '', send, who);
});
udp.bind(udpPort, () => log(`UDP listening on ${udpPort}`));

if (Number(process.env.EMU_PUSH) > 0) setInterval(() => {
  devices[1].values.SwitchState ^= 1;
  devices[2].values.VariableState += 1;
  if (!pushAll && process.env.EMU_PUSH_ALWAYS !== '1') { log(`changed values, not pushed (PUSHALL OFF): ${state(1)} | ${state(2)}`); return; }
  const prefix = process.env.EMU_PUSH_PREFIX === 'off' ? '' : `!${addr}:`;
  const lines = [1, 2].map((id) => prefix + state(id));
  for (const l of lines) log(`push -> ${l} (to ${clients.size} client(s))`);
  for (const send of clients) send(lines.map((l) => l + '\r\n').join(''));
}, Number(process.env.EMU_PUSH) * 1000);
