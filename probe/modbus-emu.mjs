// A test Modbus TCP slave for a TEST Modbus TCP interface: it answers one unit id, logs every request the Core
// sends (function, register, count, values) and changes one input register over time. Run it on any machine the
// Core can reach, point a TEST module at it, check, then delete the interface. Stop it with Ctrl+C (or kill its PID).
//
// Usage: node probe/modbus-emu.mjs [port=47102]
// env: EMU_UNIT  the unit (slave) id it answers (default 7); requests for other ids get no answer, like a missing slave
//      EMU_SET   start values, e.g. "H0=1,H4=2200,C3=1" (C coil, D discrete input, H holding, A input register)
//      EMU_RTU=1 RTU framing over TCP (unit, PDU, CRC-16, no MBAP header), as a serial-to-Ethernet converter passes it;
//                a frame with a wrong CRC is logged and gets no answer
// Registers 0..999 of each type. Start values: coil 0 = 0, discrete input 0 = 1, holding 20 = 215,
// input 100..101 = float 21.75 (high word first), input 30 counts up every 5 s.
// Function codes 1, 2, 3, 4, 5, 6, 15, 16; an address past 999 gets exception 2, another function exception 1.
import net from 'node:net';

const port = Number(process.argv[2] || 47102);
const unit = Number(process.env.EMU_UNIT || 7);
const N = 1000;
const coils = new Uint8Array(N), discrete = new Uint8Array(N), holding = new Uint16Array(N), input = new Uint16Array(N);
discrete[0] = 1;
holding[20] = 215;
const f = Buffer.alloc(4); f.writeFloatBE(21.75); input[100] = f.readUInt16BE(0); input[101] = f.readUInt16BE(2);
for (const kv of (process.env.EMU_SET || '').split(',').filter(Boolean)) {
  const m = /^([CDHA])(\d+)=(\d+)$/i.exec(kv.trim());
  if (!m) throw new Error(`EMU_SET: bad entry ${kv}`);
  ({ C: coils, D: discrete, H: holding, A: input })[m[1].toUpperCase()][Number(m[2])] = Number(m[3]);
}
const rtu = process.env.EMU_RTU === '1';
function crc16(b) {
  let c = 0xffff;
  for (const x of b) { c ^= x; for (let i = 0; i < 8; i++) c = c & 1 ? (c >> 1) ^ 0xa001 : c >> 1; }
  return c;
}
setInterval(() => { input[30] = (input[30] + 1) & 0xffff; }, 5000);

const ts = () => new Date().toISOString();
const log = (...a) => console.log(ts(), ...a);
const REG = { 1: 'C', 2: 'D', 3: 'H', 4: 'A', 5: 'C', 6: 'H', 15: 'C', 16: 'H' };

// one request PDU -> answer PDU (without the MBAP header)
function pdu(fc, b, who) {
  const addr = b.readUInt16BE(0), cnt = b.length >= 4 ? b.readUInt16BE(2) : 0;
  const ex = (code) => { log(`${who} -> exception ${code}`); return Buffer.from([fc | 0x80, code]); };
  if (!REG[fc]) { log(`${who} fc ${fc} unknown`); return ex(1); }
  if (fc === 1 || fc === 2) {
    log(`${who} read ${REG[fc]}${addr} x${cnt}`);
    if (addr + cnt > N || cnt < 1) return ex(2);
    const src = fc === 1 ? coils : discrete, out = Buffer.alloc(Math.ceil(cnt / 8));
    for (let i = 0; i < cnt; i++) if (src[addr + i]) out[i >> 3] |= 1 << (i & 7);
    log(`${who} -> [${[...src.slice(addr, addr + cnt)]}]`);
    return Buffer.concat([Buffer.from([fc, out.length]), out]);
  }
  if (fc === 3 || fc === 4) {
    log(`${who} read ${REG[fc]}${addr} x${cnt}`);
    if (addr + cnt > N || cnt < 1) return ex(2);
    const src = fc === 3 ? holding : input, out = Buffer.alloc(cnt * 2);
    for (let i = 0; i < cnt; i++) out.writeUInt16BE(src[addr + i], i * 2);
    log(`${who} -> [${[...src.slice(addr, addr + cnt)]}]`);
    return Buffer.concat([Buffer.from([fc, out.length]), out]);
  }
  if (addr >= N) { log(`${who} write ${REG[fc]}${addr}`); return ex(2); }
  if (fc === 5) { coils[addr] = cnt === 0xff00 ? 1 : 0; log(`${who} write C${addr} = ${coils[addr]} (0x${cnt.toString(16)})`); return Buffer.concat([Buffer.from([fc]), b.subarray(0, 4)]); }
  if (fc === 6) { holding[addr] = cnt; log(`${who} write H${addr} = ${cnt}`); return Buffer.concat([Buffer.from([fc]), b.subarray(0, 4)]); }
  if (addr + cnt > N) return ex(2);
  if (fc === 15) {
    for (let i = 0; i < cnt; i++) coils[addr + i] = (b[5 + (i >> 3)] >> (i & 7)) & 1;
    log(`${who} write C${addr} x${cnt} = [${[...coils.slice(addr, addr + cnt)]}]`);
  } else {
    for (let i = 0; i < cnt; i++) holding[addr + i] = b.readUInt16BE(5 + i * 2);
    log(`${who} write H${addr} x${cnt} = [${[...holding.slice(addr, addr + cnt)]}]`);
  }
  return Buffer.concat([Buffer.from([fc]), b.subarray(0, 4)]);
}

net.createServer((sock) => {
  const who = `${sock.remoteAddress}:${sock.remotePort}`;
  log(`${who} connected`);
  let buf = Buffer.alloc(0);
  sock.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    if (rtu) {
      // request length from the function code: 8 bytes for 1-6, 9 + byte count for 15 and 16
      while (buf.length >= 8) {
        const fc = buf[1], len = fc === 15 || fc === 16 ? (buf.length >= 7 ? 9 + buf[6] : 0) : 8;
        if (!len || buf.length < len) break;
        const frame = buf.subarray(0, len); buf = buf.subarray(len);
        const tag = `${who} rtu unit ${frame[0]}`;
        if (crc16(frame.subarray(0, len - 2)) !== frame.readUInt16LE(len - 2)) { log(`${tag} bad CRC [${frame.toString('hex')}], no answer`); buf = Buffer.alloc(0); break; }
        if (frame[0] !== unit) { log(`${tag} fc ${fc}: not my unit id, no answer`); continue; }
        const body = Buffer.concat([Buffer.from([frame[0]]), pdu(fc, frame.subarray(2, len - 2), tag)]);
        const crc = Buffer.alloc(2); crc.writeUInt16LE(crc16(body));
        sock.write(Buffer.concat([body, crc]));
      }
      return;
    }
    while (buf.length >= 8) {
      const len = buf.readUInt16BE(4);
      if (buf.length < 6 + len) break;
      const frame = buf.subarray(0, 6 + len); buf = buf.subarray(6 + len);
      const tid = frame.readUInt16BE(0), uid = frame[6], fc = frame[7];
      const tag = `${who} tid ${tid} unit ${uid}`;
      if (uid !== unit) { log(`${tag} fc ${fc}: not my unit id, no answer`); continue; }
      const ans = pdu(fc, frame.subarray(8), tag);
      const head = Buffer.alloc(7); head.writeUInt16BE(tid, 0); head.writeUInt16BE(0, 2); head.writeUInt16BE(ans.length + 1, 4); head[6] = uid;
      sock.write(Buffer.concat([head, ans]));
    }
  });
  sock.on('close', () => log(`${who} closed`));
  sock.on('error', (e) => log(`${who} error ${e.message}`));
}).listen(port, () => log(`Modbus ${rtu ? 'RTU over TCP' : 'TCP'} listening on ${port}, unit id ${unit}`));
