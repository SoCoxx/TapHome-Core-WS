// Opens a working /Core session: /Identify -> login (throwaway socket) -> reconnect (+DbHash retry),
// or straight to the reconnect with a stored session (see sessionFile below).
// Returns { conn, next, reconnectRaw, send, close } where reconnectRaw is the full MessageBase buffer
// of the successful MessageReconnectResponse.
import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as P from './proto.mjs';
import { brotliDecompressSync } from 'node:zlib';
import { connectRaw, messageStream } from './rawws.mjs';
import { SCHEMA_DIR, writeDayUnit } from './schema.mjs';

// schema/tested.json: what this client sends (client), the Core it was last tested against (core) and the last one of each
// older protocol it still works with (olderCores). TapHome changes the protocol from time to time, so every session compares
// the Core's reconnect reply with them: when it is none of them,
// reads go on with a warning and writes are refused (UNTESTED_OK=1 overrides). node probe/version.mjs checks a new
// Core and records it as tested.
export const TESTED_FILE = join(SCHEMA_DIR, 'tested.json');
export const TESTED = JSON.parse(readFileSync(TESTED_FILE, 'utf8'));
const SW_VERSION = TESTED.client.softwareVersion;
const PROTO_VER = TESTED.client.protocolVersion;
const TOO_OLD = 'the Core rejects this client as too old (AppTooOld): TapHome changed the protocol. Regenerate the schema '
  + 'from the current app, then raise client.protocolVersion and client.softwareVersion in schema/tested.json '
  + '(README: "When TapHome updates the protocol")';

// the Core's versions from a MessageReconnectResponse body: 9 CurrentProtocolVersion, 27 TriggerVersions
// (smart rule type -> format version, a Dictionary<int,int> = repeated {1 key, 2 value}), 28 CoreVersionString
export function coreVersions(body) {
  const triggerVersions = {};
  for (const f of P.all(body, 27)) {
    const e = P.decode(f.v);
    triggerVersions[Number(P.get(e, 1)?.v ?? 0n)] = Number(P.get(e, 2)?.v ?? 0n);
  }
  return { version: P.str(P.get(body, 28)), protocolVersion: Number(P.get(body, 9)?.v ?? 0n), triggerVersions };
}
// the tested Core to compare a live one with: the one with its protocol, otherwise the newest
export const testedCore = (live) => (TESTED.olderCores || []).find((c) => c.protocolVersion === live.protocolVersion) ?? TESTED.core;
// what differs from the tested Core; [] = it is the tested one
export function versionDiffs(live, tested = testedCore(live)) {
  const d = [];
  if (live.version !== tested.version) d.push(`core "${live.version}" (tested "${tested.version}")`);
  if (live.protocolVersion !== tested.protocolVersion) d.push(`protocol ${live.protocolVersion} (tested ${tested.protocolVersion})`);
  const lt = live.triggerVersions, tt = tested.triggerVersions;
  const rules = [...new Set([...Object.keys(lt), ...Object.keys(tt)])].filter((k) => lt[k] !== tt[k]).map((k) => `type ${k} ${tt[k] ?? '-'}->${lt[k] ?? '-'}`);
  if (rules.length) d.push(`smart rule formats ${rules.join(', ')}`);
  return d;
}

// From protocol 90 the Core sends large messages as MessageCompressed (tag 99): 1 data, 2 compression (1 = Brotli),
// 3 length once decompressed, 4 chunk index, 5 chunk count, 6 chunk group. The type and length can come with any chunk.
// Returns a function for each received frame -> the message inside, or null while chunks are missing.
export function decompressor(tagMap) {
  const groups = new Map();
  return (raw) => {
    const m = P.unwrap(raw, tagMap);
    if (m.tag !== 99) return raw;
    const num = (f) => Number(P.get(m.body, f)?.v ?? 0n);
    const total = Math.max(1, num(5)), id = num(6);
    const g = (total > 1 && groups.get(id)) || { parts: [], got: 0, type: 0, length: 0 };
    g.type ||= num(2);
    g.length ||= num(3);
    if (!g.parts[num(4)]) g.got++;
    g.parts[num(4)] = Buffer.from(P.get(m.body, 1)?.v ?? []);
    if (g.got < total) { groups.set(id, g); return null; }
    groups.delete(id);
    if (g.type !== 1) throw new Error(`unknown compression type ${g.type} of a message from the Core`);
    const out = brotliDecompressSync(Buffer.concat(g.parts));
    if (out.length !== g.length) throw new Error(`decompressed message has ${out.length} bytes, expected ${g.length}`);
    return out;
  };
}

function deviceId() {
  const f = process.env.TAPHOME_DEVICE_ID_FILE || join(dirname(fileURLToPath(import.meta.url)), 'device-id.txt');
  if (!existsSync(f)) writeFileSync(f, randomBytes(16).toString('hex'));
  return readFileSync(f, 'utf8').trim();
}

function readStore(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return {}; }
}

async function open(host, path) {
  const conn = await connectRaw(host, path, process.env.FRAMES ? { log: (m) => console.error(m) } : {});
  const q = [];
  let waiter = null, closed = null;
  messageStream(conn, {
    onMessage: (m) => { q.push(m); waiter?.(); },
    onClose: (c) => { closed ||= c; waiter?.(); },
  });
  conn.next = async (ms = 15000) => {
    const t0 = Date.now();
    while (!q.length) {
      if (closed) return null;
      if (Date.now() - t0 > ms) throw new Error(`timeout on ${path}`);
      await new Promise((r) => { waiter = r; setTimeout(r, 200); });
    }
    return q.shift();
  };
  conn.closeInfo = () => closed;
  return conn;
}

// sessionFile: reuse a stored SessionId (skips /Identify and the login) and remember the last DbHash; falls back to a
// fresh login when the Core rejects the stored session. fresh: always log in (and store the new session).
// noLogin: use only the stored session, never the password (throws when there is none or it is rejected).
// warn: print the untested-Core warning to stderr (version.mjs turns it off and reports by itself).
export async function openSession({ host, cred, salt = P.PASSWORD_SALT, tagMap, log = console.log, sessionFile = null, fresh = false, noLogin = false, warn = true }) {
  const dev = deviceId();
  const login = cred.u.toLowerCase();
  const key = `${cred.isLocal ? 'local' : 'cloud'}:${host}:${login}`;
  const store = sessionFile ? readStore(sessionFile) : {};
  const saved = fresh ? null : store[key];
  if (noLogin && !saved) throw new Error('no stored session');

  async function fullLogin() {
    const idc = await open(host, '/Identify');
    const idf = P.decode(await idc.next());
    idc.close();
    const locationId = P.decGuid(P.get(idf, 1));
    log(`[identify] ${P.str(P.get(idf, 2))} @ ${host}`);

    let secret = cred.p;
    if (!cred.isLocal) {
      const r = await fetch('https://cloudapi.taphome.com/api/user/login2', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ DeviceId: dev, Platform: 'Windows', SoftwareVersion: SW_VERSION, Email: cred.u, Password: cred.p, LanguageCode: 'en-US', DeviceName: 'ws-probe' }),
      });
      if (!r.ok) throw new Error(`cloud login HTTP ${r.status}`);
      // An account can have several locations, each with its own token. Match the Core we are talking to by the
      // LocationId from /Identify: the cloud's ipOnLocalNetwork can be stale, and two houses can share a LAN IP.
      const locs = (await r.json()).myInfo?.myLocations ?? [];
      const loc = locs.find((l) => String(l.locationId).toLowerCase() === String(locationId).toLowerCase());
      if (!loc) {
        const names = locs.map((l) => `${l.name} (${l.ipOnLocalNetwork ?? 'no ip'})`).join(', ') || 'none';
        throw new Error(`the cloud account has no access to location ${locationId} at ${host}; its locations: ${names}`);
      }
      secret = String(loc.authorizationToken).toLowerCase();
    }

    const lc = await open(host, '/Core');
    lc.sendBinary(P.wrap(108, Buffer.concat([
      P.fGuid(1, locationId), P.fString(2, login), P.fString(3, P.passwordHash(secret, salt)),
      P.fString(4, 'Windows'), P.fString(5, SW_VERSION), P.fString(6, dev), P.fString(7, 'ws-probe'),
      P.fBool(9, cred.isLocal), P.fVarint(10, PROTO_VER),
    ])));
    let lr;
    const receive = receiver(lc);
    for (;;) {
      const m = await receive();
      if (!m) throw new Error('login socket closed');
      lr = P.unwrap(m, tagMap);
      if (lr.tag === 109) break;
    }
    lc.close();
    const loginResult = Number(P.get(lr.body, 1)?.v ?? 0n);
    if (loginResult === 6) throw new Error(TOO_OLD);
    if (loginResult !== 1) throw new Error(`login failed, LoginResult=${loginResult}`);
    log(`[login] ok as ${login} (${cred.isLocal ? 'local' : 'cloud'})`);
    return { locationId, sessionId: P.decGuid(P.get(lr.body, 2)) };
  }

  const toAck = [];
  const stamp = (m) => {
    if (m.type == null || m.type === P.TYPE.Acknowledgement || m.type === P.TYPE.Stream) return;
    toAck.push((BigInt(m.type) << 32n) | BigInt.asUintN(32, BigInt(m.requestsId)));
  };

  // the next message, decompressed. A compressed message is acknowledged as it arrived; the one inside needs no ack.
  function receiver(conn, ack = () => {}) {
    const decompress = decompressor(tagMap);
    return async (ms = 15000) => {
      for (const until = Date.now() + ms; ;) {
        const raw = await conn.next(Math.max(1, until - Date.now()));
        if (!raw) return raw;
        ack(P.unwrap(raw, tagMap));
        const msg = decompress(raw);
        if (msg) return msg;
      }
    };
  }

  async function reconnect({ locationId, sessionId }, dbHash) {
    const c = await open(host, '/Core');
    const receive = receiver(c, stamp);
    c.sendBinary(P.wrap(110, Buffer.concat([
      P.fGuid(1, locationId), P.fString(2, login), P.fGuid(3, sessionId), P.fBool(4, cred.isLocal),
      P.fString(5, 'Windows'), P.fString(6, SW_VERSION), P.fString(7, dev), P.fString(8, 'ws-probe'),
      P.fVarint(11, PROTO_VER), ...(dbHash ? [P.fBytes(24, dbHash)] : []),
    ]), 1));
    for (;;) {
      const raw = await receive(60000);
      if (!raw) throw new Error(`reconnect socket closed ${JSON.stringify(c.closeInfo())}`);
      const m = P.unwrap(raw, tagMap);
      if (m.tag === 111) return { c, receive, rr: m, raw, res: Number(P.get(m.body, 1)?.v ?? 0n), hash: dbHash };
    }
  }
  async function attempt(sess, dbHash) {
    let r = await reconnect(sess, dbHash);
    if (r.res === 4) { // FaultyStorageClient: retry with the Core's DbHash
      r.c.close(); toAck.length = 0;
      r = await reconnect(sess, Buffer.from(P.get(r.rr.body, 37)?.v ?? []));
    }
    return r;
  }

  let sess = saved ? { locationId: saved.locationId, sessionId: saved.sessionId } : await fullLogin();
  let r;
  try { r = await attempt(sess, saved?.dbHash ? Buffer.from(saved.dbHash, 'hex') : null); }
  catch (e) { if (!saved) throw e; r = { res: -1, err: e.message }; }
  if (saved && r.res !== 1) {
    r.c?.close(); toAck.length = 0;
    const why = r.err || `ReconnectResult=${r.res}`;
    if (noLogin) throw new Error(`stored session rejected (${why})`);
    log(`[session] stored session rejected (${why}), logging in`);
    sess = await fullLogin();
    r = await attempt(sess, null);
  }
  if (r.res === 6) throw new Error(TOO_OLD);
  if (r.res !== 1) throw new Error(`reconnect failed, ReconnectResult=${r.res}`);
  const { c, receive, raw } = r;
  const live = coreVersions(r.rr.body);
  writeDayUnit(live.protocolVersion >= 90);
  const diffs = versionDiffs(live);
  if (diffs.length && warn)
    console.error(`[version] UNTESTED Core: ${diffs.join('; ')}. Reads may decode wrongly and writes are refused; check it with node probe/version.mjs`);
  log(`[reconnect] ok${saved && sess.sessionId === saved.sessionId ? ' (stored session)' : ''}, ${raw.length} bytes`);
  if (sessionFile) {
    store[key] = { ...sess, dbHash: r.hash?.length ? r.hash.toString('hex') : null, savedAt: new Date().toISOString() };
    writeFileSync(sessionFile, JSON.stringify(store, null, 2), { mode: 0o600 });
  }

  let nextId = 2;
  const ackT = setInterval(() => { if (toAck.length) c.sendBinary(P.wrap(100, Buffer.concat(toAck.splice(0).map((s) => P.fVarint(1, s))))); }, 4000);
  const pingT = setInterval(() => c.ping(), 6000);
  const close = () => { clearInterval(ackT); clearInterval(pingT); c.close(1000); };
  return {
    conn: c,
    reconnectRaw: raw,
    locationId: sess.locationId,
    stamp,
    versions: { live, tested: testedCore(live), diffs },
    // write tools call this right before sending a write: on an untested Core it prints why and exits (code 3)
    requireTested(what = 'write') {
      if (!diffs.length) return;
      if (process.env.UNTESTED_OK) { console.error(`[version] UNTESTED_OK: sending ${what} to an untested Core`); return; }
      console.error(`[refused] ${what}: the Core is not the tested version (${diffs.join('; ')}).\n`
        + '  Check it with node probe/version.mjs; when its checks pass, node probe/version.mjs accept records it as tested.\n'
        + '  UNTESTED_OK=1 sends anyway.');
      close();
      process.exit(3);
    },
    newRequestId: () => nextId++,
    next: receive,
    close,
  };
}
