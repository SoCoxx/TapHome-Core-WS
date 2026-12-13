// A test device for TEST Packet Parser TCP and UDP modules: a line protocol on TCP and UDP that logs every byte
// the Core sends. Run it on any machine the Core can reach, point a TEST module at it, check, then delete the
// interface. Stop it with Ctrl+C (or kill its PID).
//
// Usage: node probe/packet-emu.mjs [tcpPort=47103] [udpPort=47104]
// Commands, one per line ("\n", "\r\n", or a literal backslash-n, so a script that sends "\n" unescaped works too):
//   GET      -> "TEMP=<t>;SW=<sw>\n"
//   SW=<0|1> -> sets the switch, answers "SW=<sw>\n"
// env: EMU_PUSH=<s>  every <s> seconds add 0.5 to TEMP and send "TEMP=<t>\nSW=<sw>\nPING\n" unasked, three messages
//                    in ONE TCP write / UDP datagram, to every TCP client and the last UDP peer (shows framing)
//      EMU_TLS_CERT, EMU_TLS_KEY  PEM files: the TCP port speaks TLS instead of plain TCP (for UseSSL), and
//                    failed handshakes are logged. A self-signed pair:
//                    openssl req -x509 -newkey rsa:2048 -nodes -days 7 -subj /CN=emu -keyout key.pem -out cert.pem
import net from 'node:net';
import tls from 'node:tls';
import fs from 'node:fs';
import dgram from 'node:dgram';

const tcpPort = Number(process.argv[2] || 47103), udpPort = Number(process.argv[3] || 47104);
let temp = 21.5, sw = 0, pushes = 0, gets = 0;
const clients = new Set();
const ts = () => new Date().toISOString();
const log = (...a) => console.log(ts(), ...a);
const hex = (b) => Buffer.from(b).toString('hex').replace(/(..)/g, '$1 ').trim();

function handle(line) {
  const l = line.trim();
  if (/^GET$/i.test(l)) { gets++; return `TEMP=${temp};SW=${sw}\n`; }
  const m = /^SW=(\d+)/i.exec(l);
  if (m) { sw = Number(m[1]) ? 1 : 0; return `SW=${sw}\n`; }
  return `ERROR ${l}\n`;
}

function feed(buf, carry, send, who) {
  log(`${who} <- ${JSON.stringify(buf.toString('latin1'))}  [${hex(buf)}]`);
  const parts = (carry + buf.toString('latin1')).split(/\r\n|\n|\\n/);
  const rest = parts.pop();
  for (const p of parts) {
    if (!p.trim()) continue;
    const a = handle(p);
    log(`${who} -> ${JSON.stringify(a)}`);
    send(a);
  }
  return rest;
}

const tlsOpts = process.env.EMU_TLS_CERT
  ? { cert: fs.readFileSync(process.env.EMU_TLS_CERT), key: fs.readFileSync(process.env.EMU_TLS_KEY) } : null;
const onTcp = (sock) => {
  const who = `${tlsOpts ? 'tls' : 'tcp'} ${sock.remoteAddress}:${sock.remotePort}`;
  log(`${who} connected${tlsOpts ? ` (${sock.getProtocol()}, ${sock.getCipher()?.name}, SNI ${sock.servername || '-'})` : ''}`);
  let carry = '';
  const send = (s) => sock.write(s, 'latin1');
  clients.add(send);
  sock.on('data', (b) => { carry = feed(b, carry, send, who); });
  sock.on('close', () => { clients.delete(send); log(`${who} closed (unparsed tail ${JSON.stringify(carry)})`); });
  sock.on('error', (e) => log(`${who} error ${e.message}`));
};
const server = tlsOpts ? tls.createServer(tlsOpts, onTcp) : net.createServer(onTcp);
if (tlsOpts) server.on('tlsClientError', (e, s) => log(`tls ${s.remoteAddress}:${s.remotePort} handshake failed: ${e.code || ''} ${e.message}`));
server.listen(tcpPort, () => log(`${tlsOpts ? 'TLS' : 'TCP'} listening on ${tcpPort}`));

const udp = dgram.createSocket('udp4');
let udpPeer = null;
udp.on('message', (b, r) => {
  const who = `udp ${r.address}:${r.port}`;
  const send = (s) => udp.send(Buffer.from(s, 'latin1'), r.port, r.address);
  if (udpPeer) clients.delete(udpPeer);
  clients.add(udpPeer = send);
  // a datagram is one message: an unterminated command still counts
  const rest = feed(b, '', send, who);
  if (rest.trim()) { const a = handle(rest); log(`${who} -> ${JSON.stringify(a)}`); send(a); }
});
udp.bind(udpPort, () => log(`UDP listening on ${udpPort}`));

if (Number(process.env.EMU_PUSH) > 0) setInterval(() => {
  temp += 0.5; pushes++;
  const msg = `TEMP=${temp}\nSW=${sw}\nPING\n`;
  log(`push #${pushes} -> ${JSON.stringify(msg)} (to ${clients.size} client(s); GET answers so far ${gets})`);
  for (const send of clients) send(msg);
}, Number(process.env.EMU_PUSH) * 1000);
