// Changes in two steps, for a program that lets the user approve each change in between (the MCP server does):
//   node change.mjs plan <request.json>   checks the request against the live Core and prints the plan. Sends nothing.
//   node change.mjs apply <plan.json>     carries out a plan made by "plan". Run it only after the user approved the plan.
// "-" instead of a file reads the JSON from stdin. Both print one JSON object. A refused request or change is { "ok": false, "error": "…" }, with exit code 0.
//
// request.json, one of:
//   { "kind": "control", "actions": [ { "device": "<id | name>", "value": 1, "value_type": "SwitchState" } ] }   value_type is optional
//   { "kind": "create_rule", "rule": { TriggerModel without Id } }
//   { "kind": "update_rule", "rule": "<id | name>", "edits": [ … ] }     see applyEdits below
//   { "kind": "delete_rule", "rule": "<id | name>" }
//   { "kind": "undo", "plan": { … }, "result": { … } }                   takes back an applied rule change
//
// Unlike rule-edit.mjs and rules-full.mjs, this one works on any rule. What keeps it safe:
//   - the rule is encoded strictly, and has to decode back to what was asked for (order of keys and default values aside)
//   - a rule this client can't read completely is neither changed nor deleted (lossless.mjs); an undo is still possible
//   - a device the rule newly refers to has to exist
//   - a script or formula has to parse, with the variables the rule defines (unless its previous version didn't either)
//   - a rule with an empty list of variables gets a warning in the plan, because the Core reports an error for it
//   - a password that rule.mjs hides (•••) is not stored as if it were the real one, and the plan doesn't show passwords
//   - apply refuses when the rule changed on the Core after the plan was made
//   - the Core also stores a script that doesn't parse. When it reports such an error right after storing, apply puts the
//     previous version back (or deletes the new rule)
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import * as P from './proto.mjs';
import { WIRE_ORDER } from './schema.mjs';
import { HIDDEN, connect, dec, enc, errorLine, hideSecrets, isSecret, makeRuleDescriber, multiValueStates, ruleScriptOptions, ruleTexts, schema, J } from './lib.mjs';
import { deviceValueType, valueRequest } from './action.mjs';
import { changedValues } from './light.mjs';
import { checkScript } from './script-parser.mjs';
import { readsLosslessly, LOSSY } from './lossless.mjs';

const hash = (b) => createHash('sha256').update(b).digest('hex');
class Refused extends Error {}
const refuse = (m) => { throw new Refused(m); };

// ---------- device control ----------
// what may be set and to which values; action.mjs makes the request. Arming the alarm and forced or calibration moves of
// blinds are left out on purpose.
const oneOf = (...l) => [(v) => l.includes(v), `one of ${l.join(', ')}`];
const LEVEL = [(v) => v >= 0 && v <= 1, 'from 0 to 1 (1 = 100 %)'], ANY = [() => true, ''];
export const CONTROL = {
  MultiValueSwitchState: ANY,
  SwitchState: oneOf(0, 1),
  BlindsLevel: LEVEL,
  BlindsSlope: LEVEL,
  SlideLevel: LEVEL,
  AnalogOutputValue: LEVEL,
  TemperatureSetPoint: ANY,
  VariableState: ANY,
  ButtonPressed: oneOf(1, 2, 3, 4),
  HueBrightness: LEVEL,
  CorrelatedColorTemperature: ANY,
  // the names of protocol 90 and up; SwitchState and TemperatureSetPoint work there as well
  AnalogOutputValueSwitchState: oneOf(0, 1),
  HueBrightnessSwitchState: oneOf(0, 1),
  MultiValueSwitchStateSwitchState: oneOf(0, 1),
  RealTemperatureSetPoint: ANY,
};
function planAction(idx, q) {
  const d = resolve(() => idx.resolveDevice(q.device));
  const can = Object.keys(CONTROL).filter((t) => deviceValueType(d, t) === t);
  if (!can.length) refuse(`"${idx.name(d)}" [${d.Model}] has no value that can be set`);
  const type = (q.value_type && (deviceValueType(d, q.value_type) ?? q.value_type)) ?? (['MultiValueSwitchState', 'BlindsLevel'].find((t) => can.includes(t)) || (can.length === 1 ? can[0] : null));
  if (!type) refuse(`"${idx.name(d)}" has several values that can be set, name one as value_type: ${can.join(', ')}`);
  if (!can.includes(type)) refuse(`"${idx.name(d)}" has no ${type}; it has ${can.join(', ')}`);
  const [ok, allowed] = CONTROL[type];
  if (!Number.isFinite(q.value) || !ok(q.value)) refuse(`${type} must be ${allowed || 'a number'}`);
  let label = '';
  if (type === 'MultiValueSwitchState') {
    const states = multiValueStates(d), s = states.find((x) => x.value === q.value);
    if (!s) refuse(`"${idx.name(d)}" has no state ${q.value}; its states: ${states.map((x) => `${x.value} = ${idx.show(x.name)}`).join(', ')}`);
    label = idx.show(s.name);
  }
  if (type === 'ButtonPressed') label = schema.enums.ClickKind[q.value].replace('Tripple', 'Triple');
  return {
    target: { id: d.ID, name: idx.name(d), where: [idx.groupName(d.ZoneId), idx.groupName(d.CategoryId)].filter(Boolean).join(' / ') },
    value: { type, now: idx.valueText(d, type).split('=').slice(1).join('='), to: q.value, label },
  };
}
const planControl = ({ idx }, q) => ({ kind: 'control', actions: q.actions.map((a) => planAction(idx, a)) });
async function applyControl(th, plan) {
  const results = [];
  for (const a of plan.actions) results.push({ name: a.target.name, ...await applyAction(th, a) });
  return { ok: results.every((r) => r.ok), results };
}
async function applyAction(th, a) {
  const d = th.idx.devById.get(a.target.id);
  if (!d || th.idx.name(d) !== a.target.name) return { ok: false, error: 'the device was renamed or deleted in the meantime' };
  const { type, to } = a.value;
  th.requireTested(`${type} on device ${d.ID}`);
  const values = {};
  const each = (raw) => {
    const c = changedValues(raw, dec);
    if (c?.id === d.ID) Object.assign(values, Object.fromEntries(c.values));
  };
  const r = await th.ask(valueRequest(th.conf, d, type, to), { each });
  if (!r) return { ok: false, error: 'the Core did not answer, the device may or may not have changed' };
  if (!((r.ResponseFlagsId ?? 0) & 1)) return { ok: false, error: `the Core refused it${r.ErrorMessage ? `: ${r.ErrorMessage}` : ''}` };
  await th.listen(1500, each); // the values that follow
  return { ok: true, values };
}

// ---------- rules ----------
const DERIVED = ['TriggerInputs', 'LimitingConditionInputs', 'Priorities']; // the Core fills these in
const FIXED = ['Id', 'TriggerTypeId', 'Version', 'IsDeleted', 'ChangesetId', ...DERIVED];
const CONDITION = ['LimitingConditionTypeId', 'LimitingConditionVersion', 'IsLimitingConditionEnabled', 'LimitingConditionParameters'];
const without = (o, keys) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));
const resolve = (f) => { try { return f(); } catch (e) { refuse(e.message); } };

// Edits work on the definition that rule.mjs --definition prints. Paths are JSON Pointers (RFC 6901), a "-" at the end
// appends to a list:
//   { op: "set", path, value }   { op: "remove", path }
//   { op: "replace_text", path, old_text, new_text }   old_text has to occur exactly once (for scripts)
export function applyEdits(rule, edits) {
  const out = structuredClone(rule);
  for (const [n, e] of edits.entries()) {
    const at = `edit ${n + 1} (${e.path})`;
    const keys = String(e.path).split('/').slice(1).map((k) => k.replace(/~1/g, '/').replace(/~0/g, '~'));
    if (!String(e.path).startsWith('/') || !keys.length) refuse(`${at}: the path must look like /TriggerParameters/Script`);
    if (keys.some((k) => ['__proto__', 'constructor', 'prototype'].includes(k))) refuse(`${at}: wrong path`);
    if (FIXED.includes(keys[0])) refuse(`${at}: ${keys[0]} can't be edited`);
    const last = keys.pop();
    let o = out;
    for (const k of keys) { o = o !== null && typeof o === 'object' && Object.hasOwn(o, k) ? o[k] : undefined; if (o === undefined) refuse(`${at}: there is no "${k}"`); }
    if (o === null || typeof o !== 'object') refuse(`${at}: its parent is not an object or a list`);
    const list = Array.isArray(o), has = Object.hasOwn(o, last) && !(list && !/^\d+$/.test(last));
    if (e.op === 'set') {
      if (e.value === undefined || e.value === null) refuse(`${at}: "value" is missing (use op "remove" to delete)`);
      if (!list) o[last] = e.value;
      else if (last === '-' || Number(last) === o.length) o.push(e.value);
      else if (has) o[last] = e.value;
      else refuse(`${at}: the list has ${o.length} items`);
    } else if (e.op === 'remove') {
      if (!has) refuse(`${at}: there is nothing to remove`);
      if (list) o.splice(Number(last), 1); else delete o[last];
    } else if (e.op === 'replace_text') {
      if (!has || typeof o[last] !== 'string') refuse(`${at}: there is no text`);
      if (typeof e.old_text !== 'string' || !e.old_text || typeof e.new_text !== 'string') refuse(`${at}: old_text and new_text are needed`);
      // scripts are stored with \r\n, a client usually sends \n
      const crlf = o[last].includes('\r\n'), eol = (s) => (crlf ? s.replace(/\r?\n/g, '\r\n') : s), parts = o[last].split(eol(e.old_text));
      if (parts.length !== 2) refuse(`${at}: old_text occurs ${parts.length - 1} times, it has to occur exactly once`);
      o[last] = parts.join(eol(e.new_text));
    } else refuse(`${at}: op must be set, remove or replace_text`);
  }
  if (!out.LimitingConditionParameters) for (const k of [...CONDITION, 'LimitingConditionInputs']) delete out[k];
  return out;
}

// what the wire can't tell apart: the order of keys, and a default value from a missing one
function plain(v) {
  if (Array.isArray(v)) return v.map((x) => plain(x) ?? null);
  if (v && typeof v === 'object') {
    const e = Object.keys(v).sort().map((k) => [k, plain(v[k])]).filter(([, x]) => x !== undefined && !(Array.isArray(x) && !x.length));
    return Object.fromEntries(e);
  }
  if (typeof v === 'bigint') return v.toString();
  if (Number.isNaN(v)) return 'NaN';
  return v === 0 || v === false || v === '' || v === null ? undefined : v;
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export function diff(a, b, at = '', out = []) {
  if (same(a, b)) return out;
  if (a && b && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b))
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) diff(a[k], b[k], `${at}/${k}`, out);
  else out.push({ path: at || '/', from: a, to: b });
  return out;
}
const fields = (a, b) => diff(plain(without(a, [...DERIVED, 'ChangesetId'])), plain(without(b, [...DERIVED, 'ChangesetId'])));
const shown = (list) => list.map((f) => { const key = f.path.split('/').pop(); return { path: f.path, from: hideSecrets(f.from, key), to: hideSecrets(f.to, key) }; });
export const hiddenPath = (v, at = '') => (v && typeof v === 'object' ? Object.entries(v).map(([k, x]) => (x === HIDDEN && isSecret(k) ? `${at}/${k}` : hiddenPath(x, `${at}/${k}`))).find(Boolean) : undefined);
// the order of map entries on the wire, so that untouched parts stay byte for byte the same
function copyOrder(from, to) {
  if (!from || !to || typeof from !== 'object' || typeof to !== 'object') return;
  if (from[WIRE_ORDER]) to[WIRE_ORDER] = from[WIRE_ORDER];
  for (const k of Object.keys(to)) if (Object.hasOwn(from, k)) copyOrder(from[k], to[k]);
}
function encode(rule) {
  const at = hiddenPath(rule);
  if (at) refuse(`${at}: "${HIDDEN}" stands for a password that is not shown. Leave it as it is with small edits, or have the user give the real one`);
  let bytes;
  try { bytes = enc.message(rule, 'TriggerModel'); } catch (e) { refuse(`the rule doesn't fit the Core's format: ${e.message}`); }
  const d = diff(plain(rule), plain(dec.message(bytes, 'TriggerModel')));
  if (d.length) refuse(`the rule can't be stored as asked: ${d.slice(0, 5).map((x) => `${x.path} would become ${JSON.stringify(x.to) ?? 'empty'} instead of ${JSON.stringify(x.from) ?? 'empty'}`).join('; ')}`);
  return bytes;
}
// ids of devices in fields such as OutputDeviceId, PushButtonIds or DeviceId
function deviceRefs(v, key = '', out = new Set()) {
  if (Array.isArray(v)) for (const x of v) deviceRefs(x, key, out);
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) deviceRefs(x, k, out);
  else if (typeof v === 'number' && v > 0 && /Ids?$/.test(key) && !/User|Group|Card|Type|Rule|Trigger/.test(key)) out.add(v);
  return out;
}
const parts = (r) => ({ a: r.TriggerParameters, b: r.LimitingConditionParameters });
function checkDevices(idx, rule, before) {
  const known = before ? deviceRefs(parts(before)) : new Set();
  const missing = [...deviceRefs(parts(rule))].filter((id) => !known.has(id) && !idx.devById.has(id));
  if (missing.length) refuse(`there is no device with the id ${missing.join(', ')}`);
}
// The Core stores a script it can't read and only then reports the error, so it is parsed here before anyone is asked.
export function checkScripts(protocol, rule, before) {
  const check = (r, key, t) => checkScript(t, { protocol, ...ruleScriptOptions(r, key) });
  const old = before ? ruleTexts(before) : {};
  for (const [key, t] of Object.entries(ruleTexts(rule))) {
    const r = check(rule, key, t);
    if (r.ok || (key in old && !check(before, key, old[key]).ok)) continue;
    const line = t.split(/\r?\n/)[r.line - 1]?.trim();
    refuse(`the Core couldn't read ${key === 'ConditionFormula' ? "the condition's formula" : key}: line ${r.line}${line ? ` ("${line.slice(0, 120)}")` : ''}: ${r.error}`);
  }
}
// A Script, Formula or Equation rule with an empty list of variables: the Core reports MissingVariable, also when the rule runs
// well (a script still runs), so this is a warning. Which lists: from the Core's source and tested on protocol 89, on protocol 104
// only a Script rule that writes nothing. One started by a button or by triggers of its own needs no variables on protocol 89.
export function missingVariables(rule) {
  const p = rule.TriggerParameters ?? {}, type = /^(Script|Formula|Equation)SmartRuleParameters/.exec(p.$type)?.[1], none = (...l) => l.every((x) => !(Array.isArray(x) ? x.length : x));
  if (!type || p.EvaluationMode === 'OnUniversalTrigger' || p.EvaluationMode === 1 || (type === 'Script' && p.PushButtonId != null)) return [];
  const reads = { Script: [p.ReadOnlyVariables, p.Triggers, p.ReadOnlyVariableTriggers, p.EvalScriptTriggers], Formula: [p.InputVariables], Equation: [p.Variables] }[type];
  const writes = { Script: [p.ReadWriteVariables], Formula: [p.OutputVariables, p.OutputVariable] }[type]; // an Equation rule has actions instead
  return [...(none(...reads) ? ['nothing_read'] : []), ...(writes && none(...writes) ? ['nothing_written'] : [])];
}
const newGaps = (rule, before) => { const old = before ? missingVariables(before) : []; return missingVariables(rule).filter((w) => !old.includes(w)); };
// the whole rule as text, with names instead of ids
function text(idx, r) {
  const by = makeRuleDescriber((id) => (idx.devById.has(Number(id)) ? `"${idx.name(idx.devById.get(Number(id)))}"` : `(${id})`));
  const lines = [by({ ...r, Name: idx.show(r.Name) }).replace(/^#\S+ /, '').replace(/\n +\w+: \d+ line\(s\), see file/g, '')];
  for (const [k, v] of Object.entries(ruleTexts(r))) if (k !== 'ConditionFormula') lines.push(`  ${k}:`, ...v.split(/\r?\n/).map((l) => `    | ${l}`));
  return lines.join('\n');
}
const liveRules = (conf) => (conf.SmartRules || []).map((s) => Buffer.from(s, 'base64')).map((b) => ({ b, r: dec.message(b, 'TriggerModel') })).filter((x) => !x.r.IsDeleted);
function liveRule(th, q) {
  const { Id } = resolve(() => th.idx.resolveRule(String(q)));
  return liveRules(th.conf).find((x) => x.r.Id === Id);
}
function rulePlan(kind, { idx }, { live, rule, bytes, warnings = [], undo = false }) {
  if (live && !undo && !readsLosslessly(schema, live.b)) refuse(LOSSY); // an undo sends the stored bytes back or deletes a rule made here
  const r = rule ?? live.r;
  if (rule && rule.IsEnabled) warnings.push('evaluated_now'); // the Core may evaluate a rule once as soon as it is stored
  return {
    kind, target: { id: live?.r.Id ?? 0, name: idx.show(r.Name) }, warnings,
    before: live ? text(idx, live.r) : '', after: rule ? text(idx, rule) : '',
    fields: rule ? shown(fields(live?.r ?? {}, rule)) : [],
    payload: { base: live ? hash(live.b) : null, previous: live?.b.toString('base64') ?? null, bytes: bytes?.toString('base64') ?? null },
  };
}
function planCreate(th, given, before) {
  if (!given || typeof given !== 'object' || Array.isArray(given)) refuse('"rule" must be the definition of the new rule');
  for (const k of Object.keys(given)) if (['Id', 'IsDeleted', 'ChangesetId', ...DERIVED].includes(k)) refuse(`leave ${k} out of a new rule, the Core sets it`);
  if (typeof given.Name !== 'string' || !given.Name.trim()) refuse('the rule needs a Name');
  const type = given.TriggerTypeId, Version = th.conf.TriggerVersions?.[type], warnings = [];
  if (!Version) refuse(`this Core has no rule type ${type}`);
  const rule = { ...structuredClone(given), Version, IsEnabled: given.IsEnabled ?? true };
  const like = liveRules(th.conf).find((x) => x.r.TriggerTypeId === type);
  if (!rule.TriggerParameters?.$type) refuse('the rule needs TriggerParameters with a $type');
  if (!like) warnings.push('no_example');
  else if (like.r.Version === Version && like.r.TriggerParameters?.$type !== rule.TriggerParameters.$type) refuse(`rule type ${type} uses ${like.r.TriggerParameters?.$type}, not ${rule.TriggerParameters.$type}`);
  checkDevices(th.idx, rule);
  checkScripts(th.versions.live.protocolVersion, rule, before);
  warnings.push(...newGaps(rule, before));
  return rulePlan('create_rule', th, { rule, bytes: encode(rule), warnings });
}
function planUpdate(th, { rule: q, edits }) {
  const live = liveRule(th, q);
  if (!Array.isArray(edits) || !edits.length) refuse('"edits" is missing');
  const rule = applyEdits(live.r, edits);
  if (typeof rule.Name !== 'string' || !rule.Name.trim()) refuse('the rule needs a Name');
  copyOrder(live.r, rule);
  checkDevices(th.idx, rule, live.r);
  checkScripts(th.versions.live.protocolVersion, rule, live.r);
  const bytes = encode(rule);
  if (!fields(live.r, rule).length) refuse('the edits change nothing');
  return rulePlan('update_rule', th, { live, rule, bytes, warnings: newGaps(rule, live.r) });
}
function planUndo(th, { plan, result }) {
  if (!result?.ok || !plan?.payload) refuse('only a rule change that was carried out can be undone');
  const previous = plan.payload.previous && Buffer.from(plan.payload.previous, 'base64');
  if (plan.kind === 'delete_rule') { // comes back as a new rule
    const old = dec.message(previous, 'TriggerModel');
    const p = planCreate(th, { ...without(old, ['Id', 'Version', 'IsDeleted', 'ChangesetId', ...DERIVED]), IsEnabled: !!old.IsEnabled }, old);
    return { ...p, warnings: [...p.warnings, 'new_id'] };
  }
  const live = liveRules(th.conf).find((x) => x.r.Id === result.id);
  if (!live || (plan.kind === 'create_rule' && th.idx.show(live.r.Name) !== plan.target.name)) refuse('the rule no longer exists');
  const warnings = result.stored && hash(live.b) !== result.stored ? ['changed_since'] : [];
  if (plan.kind === 'create_rule') return rulePlan('delete_rule', th, { live, warnings, undo: true });
  const rule = dec.message(previous, 'TriggerModel');
  if (!fields(live.r, rule).length) refuse('the rule already has its previous version');
  return rulePlan('update_rule', th, { live, rule, bytes: previous, warnings, undo: true });
}

const ruleErrors = async (th, TriggerId) => (await th.ask({ $type: 'MessageGetTriggerErrorsRequest', TriggerId }))?.TriggerErrors || [];
const SCRIPT_ERRORS = [201, 203, 501, 503]; // the script or formula doesn't parse
async function store(th, bytes, id) {
  const stored = [];
  const each = (raw) => {
    if (P.unwrap(raw, schema.tagMap).tag !== 300) return;
    for (const s of dec.message(raw, 'MessageBase').TriggerModels || []) { const b = Buffer.from(s, 'base64'); stored.push({ b, r: dec.message(b, 'TriggerModel') }); }
  };
  const sent = dec.message(bytes, 'TriggerModel'), mine = () => stored.findLast((x) => (id ? x.r.Id === id : x.r.Name === sent.Name && x.r.TriggerTypeId === sent.TriggerTypeId));
  const reply = await th.send(299, P.fBytes(1, bytes), { each });
  if (reply && reply.ErrorCode !== 1) return { refused: `the Core refused the rule (error ${reply.ErrorCode ?? 0}${reply.ErrorMessage ? `: ${reply.ErrorMessage}` : ''})` };
  for (let i = 0; i < 20 && !mine(); i++) await th.listen(500, each);
  return { sent, stored: mine() };
}
async function remove(th, id) {
  const reply = await th.ask({ $type: 'MessageDeleteTriggerModelsRequest', TriggerIds: [id] });
  return !reply ? 'the Core did not answer' : reply.ErrorCode !== 1 ? `the Core refused it (error ${reply.ErrorCode ?? 0}${reply.ErrorMessage ? `: ${reply.ErrorMessage}` : ''})` : null;
}
async function applyRule(th, plan) {
  const { base, previous, bytes } = plan.payload, { id } = plan.target;
  if (base && hash(liveRules(th.conf).find((x) => x.r.Id === id)?.b ?? '') !== base) refuse('the rule was changed on the Core after this change was prepared, prepare it again');
  th.requireTested(plan.kind);
  if (plan.kind === 'delete_rule') {
    const error = await remove(th, id);
    return error ? { ok: false, error } : { ok: true, id };
  }
  const old = base ? await ruleErrors(th, id) : [], before = old.map((e) => e.ErrorCodeId ?? 0);
  const s = await store(th, Buffer.from(bytes, 'base64'), id);
  if (s.refused) return { ok: false, error: s.refused };
  if (!s.stored) return { ok: false, error: 'the Core did not confirm the rule within 15 seconds; look at it again before trying once more' };
  const newId = s.stored.r.Id;
  await th.listen(3000);
  // An error stays listed until the rule runs well again, so one from before the change says nothing about the new version.
  // Core 2026.1 runs a rule whose writes are one-time only at its next trigger: a broken script would show up only then.
  const errors = (await ruleErrors(th, newId)).filter((e) => !old.some((o) => o.ErrorCodeId === e.ErrorCodeId && o.TapHomeTime === e.TapHomeTime));
  const lines = errors.map((e) => errorLine(e, 'Trigger', th.idx));
  if (errors.some((e) => SCRIPT_ERRORS.includes(e.ErrorCodeId ?? 0)) && !before.some((c) => SCRIPT_ERRORS.includes(c))) {
    const back = previous ? await store(th, Buffer.from(previous, 'base64'), id) : { error: await remove(th, newId) };
    const failed = back.refused || back.error || (previous && !back.stored && 'no confirmation');
    return { ok: false, error: `the Core can't read the script or formula of the rule. ${failed ? `PUTTING THE PREVIOUS STATE BACK FAILED TOO: ${failed}` : 'The previous state was put back.'}`, errors: lines };
  }
  return { ok: true, id: newId, stored: hash(s.stored.b), differs: shown(fields({ ...s.sent, Id: newId }, s.stored.r)), errors: lines };
}

// ---------- command line ----------
async function main() {
  const [, , step, file] = process.argv;
  if (!['plan', 'apply'].includes(step) || !file) { console.error('usage: node change.mjs plan <request.json> | apply <plan.json>'); process.exit(2); }
  let input = '';
  if (file === '-') for await (const c of process.stdin.setEncoding('utf8')) input += c; else input = readFileSync(file, 'utf8');
  const q = JSON.parse(input);
  const PLAN = { control: planControl, create_rule: (th, x) => planCreate(th, x.rule), update_rule: planUpdate, delete_rule: (th, x) => rulePlan('delete_rule', th, { live: liveRule(th, x.rule) }), undo: planUndo };
  const APPLY = { control: applyControl, create_rule: applyRule, update_rule: applyRule, delete_rule: applyRule };
  const run = (step === 'plan' ? PLAN : APPLY)[q.kind];
  const th = await connect({ offline: false });
  let out;
  try { out = run ? await run(th, q) : refuse(`unknown kind "${q.kind}"`); } catch (e) { if (!(e instanceof Refused)) throw e; out = { ok: false, error: e.message }; }
  if (step === 'plan') { out.ok ??= true; if (th.versions.diffs.length && out.ok && !process.env.UNTESTED_OK) out = { ok: false, error: `the Core has a version this client was not tested with (${th.versions.diffs.join('; ')}), so nothing is changed` }; }
  console.log(J(out, 1));
  th.close();
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
