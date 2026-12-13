// Read-only MQTT 3.1.1 subscriber, no dependencies: connects to a broker (by default the Core's own MQTT Broker
// interface, host from config.json), subscribes to a topic filter and prints each message for a while. Use it to see
// what a device really publishes before writing a listener script, or to check that the broker gets the messages at
// all when a Packet Parser MQTT device stays NaN. It only subscribes (QoS 0, clean session); it never publishes.
//
// Usage: node mqtt-sub.mjs [topicFilter=#] [seconds=20] [--host <ip>] [--port 1883] [--user <u> --pass <p>] [--full]
//   --user/--pass  log in (plain text, as any MQTT client does; the Core's broker stores only a hash)
//   --full  print whole payloads (default: first 200 characters)
// [connack] rc=4 or 5 means the broker refused the login (bad or missing user/password).
import net from 'node:net';
import { loadConfig } from './config.mjs';

process.stdout.on('error', (e) => { if (e.code === 'EPIPE') process.exit(0); throw e; }); // output piped into head
const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(name); if (i < 0) return def; const v = args[i + 1]; args.splice(i, 2); return v; };
const full = args.includes('--full'); if (full) args.splice(args.indexOf('--full'), 1);
let host = opt('--host', null);
const port = +opt('--port', 1883);
const user = opt('--user', null), pass = opt('--pass', null);
if (!host) { try { host = loadConfig().host; } catch { /* no config.json */ } }
if (!host) { console.error('no host: pass --host <ip> or set "host" in config.json'); process.exit(2); }
const [filter = '#', secs = '20'] = args;

const str = (s) => { const b = Buffer.from(s, 'utf8'); return Buffer.concat([Buffer.from([b.length >> 8, b.length & 255]), b]); };
const varLen = (n) => { const o = []; do { let d = n % 128; n = Math.floor(n / 128); if (n > 0) d |= 128; o.push(d); } while (n > 0); return Buffer.from(o); };
const packet = (header, body) => Buffer.concat([Buffer.from([header]), varLen(body.length), body]);

const sock = net.connect(port, host, () => {
  // CONNECT: protocol "MQTT" level 4, clean session (0x02), user name (0x80) and password (0x40) flags, keep-alive 60 s
  const flags = 0x02 | (user != null ? 0x80 : 0) | (pass != null ? 0x40 : 0);
  const auth = [user != null ? str(user) : null, pass != null ? str(pass) : null].filter(Boolean);
  sock.write(packet(0x10, Buffer.concat([str('MQTT'), Buffer.from([4, flags, 0, 60]), str('th-mqtt-sub-' + process.pid), ...auth])));
  // SUBSCRIBE packet id 1, QoS 0
  sock.write(packet(0x82, Buffer.concat([Buffer.from([0, 1]), str(filter), Buffer.from([0])])));
});
let buf = Buffer.alloc(0), count = 0;
sock.on('data', (d) => {
  buf = Buffer.concat([buf, d]);
  for (;;) {
    if (buf.length < 2) return;
    let mul = 1, len = 0, i = 1, b;
    do { if (i >= buf.length) return; b = buf[i++]; len += (b & 127) * mul; mul *= 128; } while (b & 128);
    if (buf.length < i + len) return;
    const first = buf[0], body = buf.subarray(i, i + len);
    buf = buf.subarray(i + len);
    const type = first >> 4;
    if (type === 2) console.log(`[connack] rc=${body[1]}${body[1] ? ' (refused)' : ''}`);
    else if (type === 9) console.log(`[suback] ${body[2] === 0x80 ? 'refused' : 'ok'} ${filter}`);
    else if (type === 3) {
      const qos = (first >> 1) & 3, retain = first & 1;
      const tl = body.readUInt16BE(0), topic = body.subarray(2, 2 + tl).toString();
      const payload = body.subarray(2 + tl + (qos ? 2 : 0)).toString();
      count++;
      console.log(`${new Date().toLocaleTimeString()} ${topic}${retain ? ' (retained)' : ''}  ${full ? payload : payload.slice(0, 200)}`);
    }
  }
});
sock.on('error', (e) => { console.error(`[error] ${e.message}`); process.exit(1); });
setTimeout(() => { console.log(`-- ${count} message(s) in ${secs} s`); sock.destroy(); }, +secs * 1000);
