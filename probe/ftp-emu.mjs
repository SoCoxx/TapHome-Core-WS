// A test FTP server for TEST Packet Parser FTP modules: files live in memory, every command is logged, passive
// mode only, no TLS (AUTH is refused). Any user and password are accepted (logged without the password).
// Run it on any machine the Core can reach, check, then delete the interface. Stop it with Ctrl+C (or kill its PID).
//
// Usage: node probe/ftp-emu.mjs [port=47106] [pasvFrom=47107] [pasvTo=47110]
// Starts with /data.txt = "TEMP=19.5;HUM=55\n"; EMU_CHANGE=<s> adds 0.5 to TEMP in it every <s> seconds.
import net from 'node:net';

const port = Number(process.argv[2] || 47106), pFrom = Number(process.argv[3] || 47107), pTo = Number(process.argv[4] || 47110);
let temp = 19.5;
const files = new Map([['/data.txt', Buffer.from(`TEMP=${temp};HUM=55\n`)]]);
if (Number(process.env.EMU_CHANGE) > 0) setInterval(() => { temp += 0.5; files.set('/data.txt', Buffer.from(`TEMP=${temp};HUM=55\n`)); }, Number(process.env.EMU_CHANGE) * 1000);
const ts = () => new Date().toISOString();
const log = (...a) => console.log(ts(), ...a);
const show = (b) => JSON.stringify(b.toString('latin1').slice(0, 200));
let nextPasv = pFrom;

net.createServer((sock) => {
  const who = `${sock.remoteAddress}:${sock.remotePort}`;
  const myIp = sock.localAddress.replace(/^::ffff:/, '');
  let cwd = '/', pasv = null, pending = null, renameFrom = null, carry = '';
  log(`${who} connected`);
  const reply = (s) => { log(`${who} -> ${s}`); sock.write(s + '\r\n'); };
  const abs = (p) => { const x = p.startsWith('/') ? p : (cwd.endsWith('/') ? cwd : cwd + '/') + p; return x.replace(/\/+/g, '/'); };

  // passive data connection: resolves with the socket once the client connects
  function openPasv() {
    if (pasv) pasv.server.close();
    const p = nextPasv; nextPasv = nextPasv >= pTo ? pFrom : nextPasv + 1;
    const server = net.createServer();
    const ready = new Promise((resolve) => server.once('connection', (d) => { server.close(); resolve(d); }));
    server.on('error', (e) => log(`${who} pasv error ${e.message}`));
    server.listen(p);
    pasv = { server, ready, port: p };
    return p;
  }
  async function withData(fn) {
    if (!pasv) return reply('425 Use PASV or EPSV first');
    const { ready } = pasv; pasv = null;
    reply('150 Opening data connection');
    const d = await ready;
    await fn(d);
  }

  async function cmd(line) {
    const sp = line.indexOf(' ');
    const C = (sp < 0 ? line : line.slice(0, sp)).toUpperCase(), arg = sp < 0 ? '' : line.slice(sp + 1);
    log(`${who} <- ${C === 'PASS' ? 'PASS ***' : line}`);
    switch (C) {
      case 'USER': return reply('331 Password required');
      case 'PASS': return reply('230 Logged in');
      case 'AUTH': return reply('502 TLS not available');
      case 'SYST': return reply('215 UNIX Type: L8');
      case 'FEAT': sock.write('211-Features:\r\n EPSV\r\n PASV\r\n SIZE\r\n MDTM\r\n UTF8\r\n211 End\r\n'); return log(`${who} -> 211 features`);
      case 'OPTS': return reply('200 OK');
      case 'TYPE': return reply('200 Type set');
      case 'MODE': case 'STRU': return reply('200 OK');
      case 'NOOP': return reply('200 OK');
      case 'PWD': case 'XPWD': return reply(`257 "${cwd}" is the current directory`);
      case 'CWD': cwd = abs(arg || '/'); return reply('250 OK');
      case 'CDUP': cwd = cwd.replace(/\/[^/]*\/?$/, '') || '/'; return reply('250 OK');
      case 'MKD': return reply(`257 "${abs(arg)}" created`);
      case 'PASV': { const p = openPasv(); return reply(`227 Entering Passive Mode (${myIp.replace(/\./g, ',')},${p >> 8},${p & 255})`); }
      case 'EPSV': { const p = openPasv(); return reply(`229 Entering Extended Passive Mode (|||${p}|)`); }
      case 'SIZE': { const f = files.get(abs(arg)); return f ? reply(`213 ${f.length}`) : reply('550 No such file'); }
      case 'MDTM': return files.has(abs(arg)) ? reply('213 20261213120000') : reply('550 No such file');
      case 'DELE': return files.delete(abs(arg)) ? reply('250 Deleted') : reply('550 No such file');
      case 'RNFR': renameFrom = abs(arg); return files.has(renameFrom) ? reply('350 Ready') : reply('550 No such file');
      case 'RNTO': if (renameFrom && files.has(renameFrom)) { files.set(abs(arg), files.get(renameFrom)); files.delete(renameFrom); } renameFrom = null; return reply('250 Renamed');
      case 'RETR': {
        const f = files.get(abs(arg));
        if (!f) return reply('550 No such file');
        return withData(async (d) => { d.end(f); log(`${who} sent ${abs(arg)} ${show(f)}`); reply('226 Transfer complete'); });
      }
      case 'STOR': case 'APPE': {
        const path = abs(arg);
        return withData((d) => new Promise((resolve) => {
          const chunks = [];
          d.on('data', (c) => chunks.push(c));
          d.on('end', () => {
            const data = Buffer.concat(chunks);
            files.set(path, C === 'APPE' && files.has(path) ? Buffer.concat([files.get(path), data]) : data);
            log(`${who} ${C === 'APPE' ? 'appended' : 'stored'} ${path}: ${show(data)} (now ${files.get(path).length} bytes)`);
            reply('226 Transfer complete'); resolve();
          });
        }));
      }
      case 'LIST': case 'NLST': case 'MLSD': {
        const dir = abs(arg && !arg.startsWith('-') ? arg : cwd);
        const names = [...files.keys()].filter((k) => k.startsWith(dir.endsWith('/') ? dir : dir + '/'));
        const text = names.map((k) => C === 'NLST' ? k.split('/').pop()
          : C === 'MLSD' ? `type=file;size=${files.get(k).length}; ${k.split('/').pop()}`
          : `-rw-r--r-- 1 ftp ftp ${files.get(k).length} Dec 13 12:00 ${k.split('/').pop()}`).join('\r\n');
        return withData(async (d) => { d.end(text ? text + '\r\n' : ''); reply('226 Transfer complete'); });
      }
      case 'QUIT': reply('221 Bye'); return sock.end();
      default: return reply('502 Command not implemented');
    }
  }

  reply('220 TEST FTP emulator');
  let chain = Promise.resolve();
  sock.on('data', (b) => {
    const parts = (carry + b.toString('latin1')).split(/\r?\n/);
    carry = parts.pop();
    for (const l of parts) if (l.trim()) chain = chain.then(() => cmd(l.trim())).catch((e) => log(`${who} error ${e.message}`));
  });
  sock.on('close', () => { if (pasv) pasv.server.close(); log(`${who} closed`); });
  sock.on('error', (e) => log(`${who} error ${e.message}`));
}).listen(port, () => log(`FTP listening on ${port}, passive ${pFrom}-${pTo}`));
