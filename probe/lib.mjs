// Shared helpers for the tools: one session with the live configuration, request/reply, name lookup, and the
// pretty-printers for value history, device logs, script values and smart rules.
//
//   const th = await connect();            // live session; OFFLINE=1 reads out/reconnect.json instead
//   const dev = th.idx.resolveDevice('kuchyňa');
//   const reply = await th.ask({ $type: 'MessageGetDeviceLogRequest', DeviceId: dev.ID });
//   th.close();
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as P from './proto.mjs';
import { loadSchema, makeDecoder, makeEncoder, writeDayUnit } from './schema.mjs';
import { openSession } from './session.mjs';
import { loadConfig } from './config.mjs';
import { expandConf, propertyRequest, addProperties, valueTypeName, multiValueStates, dataValue } from './light.mjs';

export const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
export const schema = loadSchema();
export const dec = makeDecoder(schema);
export const enc = makeEncoder(schema, { strict: true });
export const J = (o, sp) => JSON.stringify(o, (k, v) => (typeof v === 'bigint' ? v.toString() : Number.isNaN(v) ? 'NaN' : v), sp);
export { valueTypeName, multiValueStates };
// the value type of a rule's variable or request: a name up to protocol 89, a number since then
export const vltOf = (x) => x.ValueLogType ?? valueTypeName(x.ValueTypeId ?? 0, schema.enums);
export const EMPTY_GUID = '00000000-0000-0000-0000-000000000000';

// ---------- time ----------
export const TH_EPOCH = Date.UTC(2016, 0, 1); // TapHomeTime = seconds since 2016-01-01 UTC
export const thDate = (s) => new Date(TH_EPOCH + (s ?? 0) * 1000);
export const localTime = (d) => (d instanceof Date ? d : new Date(d)).toLocaleString('sv-SE');
export function ago(d, now = Date.now()) {
  const s = Math.max(0, Math.round((now - (d instanceof Date ? d : new Date(d)).getTime()) / 1000)); // clamp PC/Core clock skew
  return s < 120 ? `${s}s` : s < 7200 ? `${Math.round(s / 60)}m` : s < 172800 ? `${(s / 3600).toFixed(1)}h` : `${Math.round(s / 86400)}d`;
}
// TimeSpan "58500s" (time of day) -> "16:15"; >= 24 h means the next day ("115200s" -> "08:00+1d")
export function clock(v) {
  const m = /^(\d+)s$/.exec(String(v));
  if (!m) return v;
  const s = Number(m[1]), h = Math.floor(s / 3600) % 24, mm = Math.floor((s % 3600) / 60);
  return `${String(h).padStart(2, '0')}:${String(mm).padStart(2, '0')}${s >= 86400 ? '+1d' : ''}`;
}

// ---------- names ----------
// optional config.json "translations": a TapHome.Translations .resx, to resolve built-in names stored as ${translation_key}
export function translator(cfg) {
  const tr = {};
  if (cfg.translations) {
    const unxml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
    for (const m of readFileSync(cfg.translations, 'utf8').matchAll(/<data name="([^"]+)"[^>]*>\s*<value>([\s\S]*?)<\/value>/g)) tr[m[1]] = unxml(m[2]);
  }
  return (s) => (typeof s === 'string' ? s.replace(/\$\{(\w+)\}/g, (all, k) => tr[k] ?? all) : s);
}
// for searching: lower case, no diacritics ("Kuchyňa" -> "kuchyna")
// DeviceStatus packs counts, as the app's DeviceExtensions.GetErrorCount reads them: bits 8-15 errors, 16-23 warnings,
// 24-31 infos; the low byte is a status code (0 = OK). 256 = 1 error, 512 = 2 errors.
export function deviceStatusText(v) {
  const n = Number(v) | 0, parts = [];
  for (const [shift, what] of [[8, 'error'], [16, 'warning'], [24, 'info']]) {
    const c = (n >>> shift) & 0xff;
    if (c) parts.push(`${c} ${what}${c > 1 ? 's' : ''}`);
  }
  if (n & 0xff) parts.push(`code ${n & 0xff}`);
  return parts.join(', ') || 'OK';
}

export const fold = (s) => String(s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
// does folded text h contain the folded word w? Words of 5+ letters also match without their last two letters,
// so Slovak inflections find each other ("teplota" finds "teploty", "kuchyna" finds "kuchyni")
export const hasWord = (h, w) => h.includes(w) || (w.length >= 5 && h.includes(w.slice(0, w.length - 2)));

// ---------- smart rules ----------
// TriggerInputs / LimitingConditionInputs: the device ids whose changes wake the rule
export const connIds = (c) => [...new Set([
  ...Object.values(c?.InstantConnections?.Connections || {}).flat(),
  ...Object.values(c?.AggregatedConnections?.Connections || {}).flatMap((m) => Object.values(m || {}).flat()),
])].filter((x) => typeof x === 'number');

// Passwords, the alarm's code, user names and PIN hashes (a short PIN can be found from its hash) are not printed. HIDDEN
// stands in their place, and change.mjs refuses to store it.
export const HIDDEN = '•••';
export const isSecret = (key) => /pass(word|code|phrase)?$|pwd|token|secret|api_?key|^user(name)?$|login$|PinHash$/i.test(key);
export function hideSecrets(v, key = '') {
  if (Array.isArray(v)) return v.map((x) => hideSecrets(x, key));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, hideSecrets(x, k)]));
  return v != null && v !== '' && isSecret(key) ? HIDDEN : v;
}

// generic, type-independent rule summary (used by export.mjs for smartrules.txt). devName(id) -> '12 "Name"'
export function makeRuleDescriber(devName) {
  function describeRequest(q) { // ValueLogTypeValueRequest
    const np = q.Parameters?.Parameters; // DataTypes by name since protocol 90, as a rule only Value
    const p = np ? Object.entries(np).map(([k, v]) => (k === 'Value' ? dataType(v) : `${k} ${dataType(v)}`)).join(' ') : q.Parameters?.DoubleParameters?.Value ?? q.Parameters?.RangeParameters ?? '';
    const t = q.TimingParameters ? ` [${q.TimingParameters.$type.replace(/TimingParameters$/, '')}${q.TimingParameters.PulseWidthMs ? ' ' + q.TimingParameters.PulseWidthMs + ' ms' : ''}${q.TimingParameters.DelayMs ? ' delay ' + q.TimingParameters.DelayMs + ' ms' : ''}]`
      : q.TimerParameters ? ` [${q.TimerParameters.Type ?? 'timer'}${Object.entries(q.TimerParameters.Parameters || {}).map(([k, v]) => ` ${k} ${dataType(v)}`).join('')}]` : '';
    return `${q.ActionType ?? 'None'} ${vltOf(q)}${p !== '' ? ' ' + (typeof p === 'object' ? JSON.stringify(p) : p) : ''}${t}`;
  }
  function describeAction(a, own = []) { // ActionModel; own = the rule's devices, for an action that names none
    if (/^Notify/.test(a.ActionType)) { const n = a.NotifyActionParameters ?? a.Parameters ?? {}; return `notify "${n.Title ?? ''}" ${n.Message ?? ''}`.trim(); }
    const p = a.DeviceActionParameters ?? a.Parameters ?? {};
    return `${p.OutputDeviceId ? devName(p.OutputDeviceId) : own.map(devName).join(', ')}: ${(p.ValueTypeValueRequests ?? p.ValueLogTypeValueRequests ?? []).map(describeRequest).join(', ')}`;
  }
  // protocol 90 and up: what starts a rule is a list of { Parameters: { DeviceTrigger }, DeviceIds, Actions } or { DeviceId, Parameters: [{ ValueType }] }
  function describeTrigger(t, own = []) {
    if (t.Abbreviation) return `${devName(t.DeviceId)}.${vltOf(t)}`; // a script's variable
    if (t.DeviceId) return `${devName(t.DeviceId)}.${(t.Parameters || []).map((p) => valueTypeName(p.ValueType, schema.enums)).join('/')}`;
    const d = t.Parameters?.DeviceTrigger, tt = t.Parameters?.TimeTrigger;
    if (tt) return `time ${tt.TimeFrame ?? ''} ${when(tt.TimeStart)} .. ${when(tt.TimeEnd)}`;
    if (!d) return J(t.Parameters ?? {});
    const press = (s) => (d.ValueType === 52 ? s.replace(/\d+/g, (n) => schema.enums.ClickKind?.[n]?.replace('Tripple', 'Triple') ?? n) : s);
    const args = Object.entries(d.Parameters || {}).map(([k, v]) => `${/^Value/.test(k) ? '' : `${k} `}${press(dataType(v).replace(/^Collection /, ''))}`).join(' ');
    return `${(t.DeviceIds ?? own).map(devName).join(', ')}.${valueTypeName(d.ValueType, schema.enums)} ${d.TriggerType ?? 'changes'} ${args}`.trim();
  }
  // SchedulableTimeModel: day of the time frame, seconds from its start or from sunrise / sunset
  const when = (s = {}) => { const o = (s.TimeOffset ?? 0) | 0; return `day ${s.Day ?? 0} ${/^Sun/.test(s.OffsetFrom) ? `${s.OffsetFrom}${o ? ` ${o > 0 ? '+' : ''}${+(o / 60).toFixed(1)} min` : ''}` : clock(`${o}s`)}`; };
  // *Ids / *Id fields name devices, *Actions fields hold ActionModel lists
  return function describeRule(r) {
    const tp = hideSecrets(r.TriggerParameters || {});
    const lines = [`#${r.Id} ${r.Name}  [${r.TriggerParameters?.$type?.replace(/(Trigger|SmartRule)Parameters$/, '') ?? `type ${r.TriggerTypeId}`}]${r.IsEnabled ? '' : '  (disabled)'}`];
    for (const [k, v] of Object.entries(tp)) {
      if (k === '$type') continue;
      if (/Ids?$/.test(k) && (typeof v === 'number' || Array.isArray(v))) lines.push(`  ${k}: ${[].concat(v).map(devName).join(', ')}`);
      else if (/Triggers?$/.test(k) && v && typeof v === 'object') for (const t of [v].flat()) {
        lines.push(`  ${k}: ${describeTrigger(t, tp.DeviceIds)}`);
        for (const a of t.Actions || []) lines.push(`    -> ${describeAction(a)}`);
      } else if (k === 'ScheduledActions') for (const s of v) lines.push(`  ${when(s.SchedulableTime)} -> ${describeAction(s.ActionModel ?? {}, tp.DeviceIds)}`);
      else if (/Actions$/.test(k) && v && !Array.isArray(v) && Array.isArray(Object.values(v)[0])) for (const [n, l] of Object.entries(v)) for (const a of l) lines.push(`  ${k} ${n} -> ${describeAction(a)}`);
      else if (/Actions$/.test(k) && Array.isArray(v)) for (const a of v) lines.push(`  ${k} -> ${describeAction(a)}`);
      else if (/Actions$/.test(k) && v && typeof v === 'object') lines.push(`  ${k}: ${Object.entries(v).map(([id, x]) => [id, x && typeof x === 'object' ? J(x) : x]).map(([id, x]) => `${devName(id)}=${x}`).join(', ')}`);
      else if (/Script|Formula/.test(k) && typeof v === 'string') lines.push(`  ${k}: ${v.split(/\r?\n/).length} line(s), see file`);
      else if (Array.isArray(v) && v[0]?.Abbreviation) lines.push(`  ${k}: ${v.map((x) => `${x.Abbreviation}=${devName(x.DeviceId)}.${vltOf(x)}`).join(', ')}`);
      else if (typeof v !== 'object') lines.push(`  ${k}: ${/Time/.test(k) ? clock(v) : v}`);
    }
    // limiting condition: the rule only acts while it holds
    const lc = r.LimitingConditionParameters;
    if (lc) {
      const kind = lc.$type.replace(/LimitingConditionParameters$/, '');
      let detail = '';
      if (lc.Boundaries) detail = ` ${lc.TimeFrame ?? ''}, ${lc.IsFirstIntervalLimiting ? 'blocked' : 'allowed'} first, changes at ${lc.Boundaries.map(when).join(', ')}`; // protocol 90 and up
      else
      if (lc.NonLimitingTimeStart !== undefined || lc.NonLimitingTimeEnd !== undefined) // Time: acts inside start..end
        detail = ` ${clock(lc.NonLimitingTimeStart ?? '0s')}..${clock(lc.NonLimitingTimeEnd ?? '0s')}`;
      else if (lc.SwitchId !== undefined) // Switch: acts only while the switch is in a marked state (Is…Limiting = allowed, the name is misleading)
        detail = ` ${devName(lc.SwitchId)} acts only when ${[lc.IsOffValueLimiting && 'off', lc.IsOnValueLimiting && 'on'].filter(Boolean).join('/') || '(never)'}`;
      else if (lc.MultiValueSwitchId !== undefined) {
        const allowed = Object.keys(lc).map((k) => k.match(/^IsValue(\d+)Limiting$/)).filter((m) => m && lc[m[0]]).map((m) => m[1]);
        detail = ` ${devName(lc.MultiValueSwitchId)} acts only at value ${allowed.join('/') || '(none)'}`;
      }
      lines.push(`  condition${r.IsLimitingConditionEnabled ? '' : ' (disabled)'}: ${kind}${detail}`);
      if (lc.InputVariables?.length)
        lines.push(`    variables: ${lc.InputVariables.map((x) => `${x.Abbreviation}=${devName(x.DeviceId)}.${vltOf(x)}`).join(', ')}`);
      if (lc.EvaluationFormula) for (const l of lc.EvaluationFormula.split(/\r?\n/)) if (l.trim()) lines.push(`    | ${l}`);
    }
    return lines.join('\n');
  };
}
// script/formula texts of a rule, by key (TriggerParameters.Script, .EvaluationFormula, the condition's formula)
export function ruleTexts(r) {
  const texts = Object.fromEntries(Object.entries(r.TriggerParameters || {}).filter(([k, v]) => /Script|Formula/.test(k) && typeof v === 'string'));
  if (r.LimitingConditionParameters?.EvaluationFormula) texts.ConditionFormula = r.LimitingConditionParameters.EvaluationFormula;
  return texts;
}
// what the Core knows when it reads one of these texts: options for checkScript (script-parser.mjs). From the Core's source:
// ScriptTrigger, EvaluationTrigger, FormulaTrigger, FormulaLimitingCondition and their old versions.
export function ruleScriptOptions(r, key) {
  const p = r.TriggerParameters || {}, names = (...lists) => lists.flatMap((l) => l || []).map((x) => x.Abbreviation).filter(Boolean);
  if (key === 'ConditionFormula') return { deviceVars: names(r.LimitingConditionParameters?.InputVariables), customErrors: false };
  const type = p.$type ?? '';
  // Classes without a version came after protocol 89. In a script they define only its own variables, no TriggerVariable (tested).
  if (type === 'ScriptSmartRuleParameters') return { vars: names(p.ReadOnlyVariables, p.ReadWriteVariables), customErrors: false };
  const known = /V\d+$/.test(type) || /^(Formula|Equation)SmartRuleParameters$/.test(type); // not strict in one not seen yet
  const sleep = /^(ScriptSmartRuleParametersV10|FormulaSmartRuleParametersV1[01])$/.test(type);
  if (/^Script/.test(type)) return { vars: ['TriggerVariable', ...names(p.ReadOnlyVariables, p.ReadWriteVariables)], sleep, customErrors: false, assume: !known };
  return { deviceVars: names(p.Variables, p.InputVariables), constants: ['LastState'], sleep, customErrors: false, assume: !known };
}
// every {Abbreviation, DeviceId, ValueLogType} a rule reads (script variables, formula inputs, condition variables)
export function ruleVariables(r) {
  const out = [];
  for (const [k, v] of Object.entries(r.TriggerParameters || {}))
    if (Array.isArray(v) && v[0]?.Abbreviation) for (const x of v) out.push({ where: k, ...x });
  for (const x of r.LimitingConditionParameters?.InputVariables || []) out.push({ where: 'condition', ...x });
  for (const x of out) x.ValueLogType = vltOf(x);
  const seen = new Set();
  return out.filter((x) => { const key = `${x.Abbreviation}|${x.DeviceId}|${x.ValueLogType}`; if (seen.has(key)) return false; seen.add(key); return true; });
}

// ---------- configuration index ----------
// conf = the decoded MessageReconnectResponse (live from connect(), or out/reconnect.json)
export function makeIndex(conf, T = (s) => s) {
  const show = (s) => T(s)?.replace?.(/\$\{(\w+)\}/g, '$1') ?? s; // untranslated ${Presence_Away} -> Presence_Away
  const devById = new Map((conf.Devices || []).map((x) => [x.ID, x]));
  const dashById = new Map((conf.Dashboards || []).map((x) => [x.DashboardId, x]));
  const name = (x) => show(x?.Name);
  const devName = (id) => `${id} "${devById.has(Number(id)) ? name(devById.get(Number(id))) : 'missing'}"`;
  const groupName = (id) => (id && id !== EMPTY_GUID ? show(dashById.get(id)?.Name) ?? id : null);
  const rules = (conf.SmartRules || []).map((b) => dec.message(Buffer.from(b, 'base64'), 'TriggerModel')).filter((r) => !r.IsDeleted);
  for (const r of rules) r.Name = show(r.Name);
  const ruleById = new Map(rules.map((r) => [r.Id, r]));
  const ruleName = (id) => (id === -1 ? 'rule -1 (deleted)' : `rule ${id}${ruleById.has(id) ? ` "${ruleById.get(id).Name}"` : ''}`);

  // which rules read or write a device: role input (wakes the rule), condition, variable, output (writes it)
  const byDevice = new Map();
  const add = (id, r, role) => { const l = byDevice.get(id) || []; if (!l.some((x) => x.rule === r && x.role === role)) l.push({ rule: r, role }); byDevice.set(id, l); };
  for (const r of rules) {
    for (const id of connIds(r.TriggerInputs)) add(id, r, 'input');
    for (const id of connIds(r.LimitingConditionInputs)) add(id, r, 'condition');
    for (const v of ruleVariables(r)) add(v.DeviceId, r, v.where === 'condition' ? 'condition' : 'variable');
  }
  // the devices a rule writes to -> its priority there. In the rule itself up to protocol 89, a list of its own since then.
  const written = new Map(rules.map((r) => [r.Id, new Map(Object.entries(r.Priorities || {}).map(([id, p]) => [Number(id), p]))]));
  for (const a of conf.DeviceAffectingObjects || []) if (a.AffectingObjectTypeId === 1) written.get(a.AffectingObjectId)?.set(a.DeviceId, a.Priority ?? 0);
  const outputs = (r) => written.get(r.Id) ?? new Map();
  for (const r of rules) for (const id of outputs(r).keys()) add(id, r, 'output');

  // current values: {ValueLogType: {value, at}} (protobuf omits 0, so a missing Value is 0)
  function values(x) {
    const out = {};
    for (const [k, v] of Object.entries(x?.CurrentValues || {})) {
      if (!v || typeof v !== 'object') { out[k] = { value: v }; continue; }
      out[k] = { value: 'Value' in v ? v.Value : 0, at: v.ChangedOnTHUtc ? thDate(v.ChangedOnTHUtc) : null };
    }
    return out;
  }
  // multi-value switch: state N is slot N (ValueNName). ValueNIndex is only the slot's place in the
  // app's list, 64 and up = hidden (app: MultiValueSwitchValue, DeviceActionHelperV1). A state with
  // no visible slot shows as "--" in the app.
  function valueLabel(x, type, v) {
    if (type === 'OperationMode') return ` (${schema.enums.DeviceOperationMode?.[v] ?? '?'})`;
    if (type === 'DeviceStatus') return ` (${deviceStatusText(v)})`;
    if (!/MultiValueSwitch/.test(type) || v == null) return '';
    if (!/^MultiValueSwitch(Desired)?State$/.test(type)) return ''; // the on/off part and the value when on are plain numbers
    const s = multiValueStates(x).find((q) => q.value === v);
    return !s ? '' : s.hidden ? ' (hidden slot: the app shows --)' : s.name ? ` (${show(s.name)})` : '';
  }
  const fmtVal = (v) => (v == null ? 'null' : typeof v === 'number' && !Number.isInteger(v) ? String(+v.toFixed(3)) : String(v));
  // one value: "SwitchState=1" or "MultiValueSwitchState=6 (Legionella)"; with {since} also " since 11-24 16:00"
  function valueText(x, type, { since = false } = {}) {
    const v = values(x)[type];
    if (!v) return `${type}=?`;
    return `${type}=${fmtVal(v.value)}${valueLabel(x, type, v.value)}${since && v.at ? ` since ${localTime(v.at).slice(5, 16)}` : ''}`;
  }
  // the values worth showing: OperationMode only when 1 (Manual = manual override active; 0 = no mode, 2 = Automatic),
  // DeviceStatus only when not 0 (OK), and not the SwitchState/DesiredState a multi-value switch mirrors
  function interesting(x) {
    const vals = values(x);
    return Object.keys(vals).filter((k) => !/^(MultiValueSwitchState|AnalogOutputValue|HueBrightness)(SwitchState|WhenOn)$/.test(k)).filter((k) => !(k === 'OperationMode' && vals[k].value !== 1) && !(k === 'DeviceStatus' && !vals[k].value)
      && !(k === 'SwitchState' && 'MultiValueSwitchState' in vals) && !(k === 'MultiValueSwitchDesiredState' && 'MultiValueSwitchState' in vals));
  }
  const valuesLine = (x, opts) => interesting(x).map((k) => valueText(x, k, opts)).join('  ');

  // running timers (Device.Timers, e.g. a rule action "on for 60 s" or a PWM pulse), one line each:
  // "timer SwitchState: PWM 20 s on / 1 s off ×1, rule #50 …, started 01:59:45, ends ~02:00:06 (in 12 s)".
  // The timer has no start time of its own; the value's last change (when the timer set it) stands in for it.
  function timerLines(x, now = Date.now()) {
    const out = [];
    for (const t of Object.values(x?.Timers?.DeviceTimerInformation || {})) {
      const type = schema.enums.ValueLogType?.[t.ValueTypeId] ?? `value ${t.ValueTypeId}`;
      const n = Object.fromEntries(Object.entries(t.TimerParameters?.Parameters || {}).map(([k, v]) => [k, parseFloat(dataType(v)) || 0])); // from protocol 90
      const p = t.TimingParameters || (t.TimerParameters ? { ...n, $type: `${t.TimerParameters.Type}TimingParameters` } : {}), delay = p.DelayMs || 0, s = (ms) => `${+(ms / 1000).toFixed(1)} s`;
      let what = p.$type?.replace(/TimingParameters$/, '') ?? '?', total = null;
      if (p.$type === 'DurationTimingParameters') { total = delay + (p.DurationMs ?? 10000); what = `hold ${s(p.DurationMs ?? 10000)}`; }
      else if (p.$type === 'PWMTimingParameters') {
        const pulse = p.PulseWidthMs || (p.OnDurationMs || 0) + (p.OffDurationMs || 0), on = p.OnDurationMs ?? pulse * (p.PWMValue ?? 0), cycles = p.NumberOfCycles ?? 1;
        what = `PWM ${s(on)} on / ${s(pulse - on)} off ×${cycles < 0 ? '∞' : cycles}`;
        if (cycles > 0) total = delay + pulse * cycles;
      } else if (p.$type === 'FadeTimingParameters') what = `fade${p.AnimationDurationMs ? ` ${s(p.AnimationDurationMs)}` : ''}`;
      const rule = t.SmartRuleId || (t.AffectingObjectId?.AffectingObjectType === 'SmartRule' && t.AffectingObjectId.AffectingObjectId);
      const by = rule ? ruleName(rule) : t.Origin ?? '';
      const at = values(x)[type]?.at, end = at && total != null ? new Date(at.getTime() + total) : null;
      out.push(`timer ${type}: ${what}${delay ? ` after ${s(delay)}` : ''}${by ? `, ${by}` : ''}`
        + `${at ? `, started ${localTime(at).slice(11, 19)}` : ''}${end ? `, ends ~${localTime(end).slice(11, 19)} (${end > now ? `in ${Math.round((end - now) / 1000)} s` : 'overdue'})` : ''}`);
    }
    return out;
  }

  // search: every word of the query must appear in the device's name, zone or category (no diacritics, any case)
  const haystack = (x) => fold(`${name(x)} ${groupName(x.ZoneId) ?? ''} ${groupName(x.CategoryId) ?? ''}`);
  function findDevices(q) {
    if (/^\d+$/.test(String(q).trim())) { const x = devById.get(Number(q)); return x ? [x] : []; }
    const words = fold(q).split(/\s+/).filter(Boolean);
    const hits = [...devById.values()].filter((x) => words.every((w) => hasWord(haystack(x), w)));
    // exact name first, then all words literally in the name, then inflected in the name, then the rest
    const exact = (x) => (fold(name(x)) === fold(q) ? 0 : words.every((w) => fold(name(x)).includes(w)) ? 1 : words.every((w) => hasWord(fold(name(x)), w)) ? 2 : 3);
    return hits.sort((a, b) => exact(a) - exact(b) || name(a).localeCompare(name(b), 'sk'));
  }
  function findRules(q) {
    if (/^#?\d+$/.test(String(q).trim())) { const r = ruleById.get(Number(String(q).replace('#', ''))); return r ? [r] : []; }
    const words = fold(q).split(/\s+/).filter(Boolean);
    return rules.filter((r) => words.every((w) => hasWord(fold(r.Name), w))).sort((a, b) => a.Id - b.Id);
  }
  const ambiguous = (what, q, list, line) => new Error(`${list.length ? `"${q}" matches ${list.length} ${what}s, be more specific or use the id:` : `no ${what} matches "${q}"`}\n${list.slice(0, 25).map((x) => `  ${line(x)}`).join('\n')}${list.length > 25 ? '\n  …' : ''}`);
  function resolveDevice(q) {
    const l = findDevices(q);
    if (l.length === 1) return l[0];
    const exact = l.filter((x) => fold(name(x)) === fold(q));
    if (exact.length === 1) return exact[0];
    throw ambiguous('device', q, l, (x) => `${x.ID}  ${name(x)}  [${x.Model}]${groupName(x.ZoneId) ? `  ${groupName(x.ZoneId)}` : ''}`);
  }
  function resolveRule(q) {
    const l = findRules(q);
    if (l.length === 1) return l[0];
    const exact = l.filter((r) => fold(r.Name) === fold(q));
    if (exact.length === 1) return exact[0];
    throw ambiguous('rule', q, l, (r) => `#${r.Id}  ${r.Name}`);
  }
  const describeRule = makeRuleDescriber(devName);
  return { conf, devById, dashById, rules, ruleById, byDevice, outputs, name, devName, ruleName, groupName, values, valueText, valuesLine, timerLines,
    findDevices, findRules, resolveDevice, resolveRule, describeRule, show };
}

// ---------- session ----------
// One session for the whole tool run: the live configuration comes with it (the reconnect), so no dump is needed.
// OFFLINE=1 (or { offline: true }) reads out/reconnect.json instead and has no ask().
export async function connect({ offline = !!process.env.OFFLINE } = {}) {
  const cfg = loadConfig();
  const T = translator(cfg);
  if (offline) {
    const f = join(REPO, 'out', 'reconnect.json');
    if (!existsSync(f)) throw new Error('OFFLINE: no out/reconnect.json, run node probe/dump.mjs');
    const conf = JSON.parse(readFileSync(f, 'utf8'));
    writeDayUnit((conf.CurrentProtocolVersion ?? 0) >= 90); // as openSession() does
    return { conf, idx: makeIndex(conf, T), live: false, ask: async () => { throw new Error('OFFLINE: no session'); }, close() {} };
  }
  const tagMap = schema.tagMap;
  const s = await openSession({ ...cfg.session(), tagMap, log: () => {} });
  const conf = expandConf(dec.message(s.reconnectRaw, 'MessageBase'), dec);
  // send one request and return its decoded reply (null on timeout). Unrelated messages that arrive meanwhile are dropped,
  // or handed raw to each(). send() is ask() for a body that is already encoded.
  const rawParts = (raw) => { const m = P.unwrap(raw, tagMap); return m.tag === 383 ? P.all(m.body, 1).map((f) => f.v) : [raw]; }; // 383 = container of several messages
  async function exchange(frame, rid, { timeout = 15000, each = null } = {}) {
    s.conn.sendBinary(frame);
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      let raw;
      try { raw = await s.next(500); } catch { continue; }
      if (!raw) return null;
      let reply = null;
      for (const r of rawParts(raw)) {
        const u = P.unwrap(r, tagMap);
        if (u.requestsId === rid && u.type === P.TYPE.Response) reply = r; else each?.(r);
      }
      if (reply) return dec.message(reply, 'MessageBase');
    }
    return null;
  }
  const ask = (req, opts) => { const rid = s.newRequestId(); return exchange(enc.message({ ...req, RequestsId: rid }, 'MessageBase'), rid, opts); };
  const send = (tag, body, opts) => { const rid = s.newRequestId(); return exchange(P.wrap(tag, body, rid), rid, opts); };
  // take what arrives during the next ms milliseconds
  async function listen(ms, each = null) {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      let raw;
      try { raw = await s.next(Math.max(1, Math.min(500, ms - (Date.now() - t0)))); } catch { continue; }
      if (!raw) return;
      if (each) for (const r of rawParts(raw)) each(r);
    }
  }
  const props = propertyRequest(conf); // one more question on a Core with protocol 90 and up
  if (props) addProperties(conf, await ask(props, { timeout: 30000 }));
  return { conf, idx: makeIndex(conf, T), live: true, ask, send, listen, locationId: s.locationId, versions: s.versions, requireTested: s.requireTested, reconnectRaw: s.reconnectRaw,
    close() { s.close(); setTimeout(() => process.exit(0), 300); } };
}

// ---------- reply decoders ----------
// MessageGetAffectingObjectsInfoResponse -> [{ id, status }] of the rules that write a device. Up to protocol 89 the Core
// sends { TriggerId, Status }; since then a list of everything that affects the device, with what each one applied.
export function writingRules(r) {
  if (!r?.AffectingObjectInfo) return Object.values(r?.Actions || {}).map((a) => ({ id: a.TriggerId, status: a.Status ?? 'NoInfo' }));
  return r.AffectingObjectInfo.filter((x) => x.Id?.AffectingObjectType === 'SmartRule').map((x) => ({ id: x.Id.AffectingObjectId ?? 0,
    status: x.AffectingObjectIsDisabled || x.DisabledOnThisDevice ? 'Disabled' : x.IsLimited ? 'LimitedByCondition'
      : (x.Parameters || []).map((p) => p.DeviceActionApplicationStatus).find(Boolean) ?? 'ReturnedNoAction' }));
}
// HistoryItemsSerializer.ProcessDeserializedContainer: per session a start time, time deltas (s) and one value array.
// The Core stores NaN as int.MinValue and lets the differences to and from it wrap around in 32 bits, so the sum has to wrap too.
// Returns [isoUtc, value, sessionId] points.
export function historyPoints(container) {
  const pts = [];
  for (const s of container.HistoryItemsSessions || []) {
    const n = (s.TimeDifferences?.length ?? 0) + 1;
    let t = TH_EPOCH + (s.StartedOn ?? 0) * 1000, acc = s.FirstIntValue ?? 0;
    for (let i = 0; i < n; i++) {
      if (i > 0) t += s.TimeDifferences[i - 1] * 1000;
      let v;
      if (s.SingleValues) v = s.SingleValues[i];
      else if (s.DoubleValues) v = s.DoubleValues[i];
      else if (s.BitValues) v = (s.BitValues[i >> 5] >>> (i % 32)) & 1;
      else {
        const abs = Object.entries(s).find(([k]) => /^AbsoluteInt\d+Values$/.test(k));
        const rel = Object.entries(s).find(([k]) => /^RelativeInt\d+Values$/.test(k));
        if (abs) { const raw = abs[1][i], sc = +abs[0].match(/\d+/)[0]; v = raw < -8000000 ? NaN : raw / sc; }
        else if (rel) { if (i > 0) acc = (acc + rel[1][i - 1]) | 0; const sc = +rel[0].match(/\d+/)[0]; v = acc < -8000000 ? NaN : acc / sc; }
      }
      pts.push([new Date(t).toISOString(), v, s.SessionId ?? 0]);
    }
  }
  return pts;
}
// the history reply's Container (base64 HistoryItemsContainer) -> points
// What a reader of a history has to know before drawing conclusions from it -> lines to print. points: all of them, also
// those without a value. live: { value, since (ms) } = the device's current value; raw: not a statistic; hours: the range.
// A live value that differs from the last recorded one means that the history is incomplete or was read wrongly.
export function historyNotes(points, { live = null, raw = true, hours = 0, now = Date.now() } = {}) {
  const none = (v) => v === null || v === undefined || Number.isNaN(v), notes = [];
  const empty = points.filter((p) => none(p[1])).length;
  if (empty) notes.push(`${points.length} points, ${empty} of them without a value (NaN, e.g. after a failed read); they are left out below`);
  if (!raw || !live || none(live.value) || typeof live.value !== 'number' || now - live.since < 120e3) return notes; // just changed
  const check = 'this can be a fault of this tool, so don\'t conclude that recording stopped';
  const last = points.filter((p) => !none(p[1])).at(-1);
  if (!last) { if (points.length || hours >= 2) notes.push(`! no recorded value in this range, but the live value is ${live.value}; ${check}`); }
  else if (Math.abs(last[1] - live.value) > Math.max(0.06, Math.abs(live.value) * 0.02))
    notes.push(`! the last recorded value ${+last[1].toFixed(3)} (${localTime(last[0])}) differs from the live value ${+live.value.toFixed(3)} (since ${localTime(live.since)}); ${check}`);
  return notes;
}
export const replyPoints = (r) => (r?.Container ? historyPoints(dec.message(Buffer.from(r.Container, 'base64'), 'HistoryItemsContainer')) : []);

// ValueChangedDeviceLogEntry: TapHomeTime, Values [{Key: ValueLogType, Value}], ChangeOriginId (enum ChangeOrigin),
// HandlingStatus {LastTriggerId = smart rule (-1 = rule no longer exists), SourceUserId, FirstDeviceId = what started it}; from protocol 90 see logOrigin.
// idx (optional) adds rule and device names.
const ORIGIN = schema.enums.ChangeOrigin || {};
// Device log entries of a MessageGetDeviceLogResponse or MessageDeviceLogSubscribedBroadcast. A protocol-89 Core
// (2025.2) answers in the V1 lists (values as doubles); newer Cores add the lists without V1 (values as DataType).
export const logEntries = (r) => [...(r?.ValueChangedLogEntriesV1 || r?.AddedValueChangedLogEntriesV1 || []),
  ...(r?.ValueChangedLogEntries || r?.AddedValueChangedLogEntries || [])];
// What caused a log entry -> { rule, device, user, iface }. From protocol 90 the rule is in AffectingObjectId (-1, a deleted
// rule, comes as 4294967295) and the device in SourceDeviceId; a V1 entry has LastTriggerId and FirstDeviceId.
export function logOrigin(e) {
  const h = e.HandlingStatus || {}, o = h.AffectingObjectId, id = o?.AffectingObjectId ?? 0;
  const object = o?.AffectingObjectType && o.AffectingObjectType !== 'SmartRule' ? `${o.AffectingObjectType} ${id}` : null; // a group or a scene, not seen yet
  return { rule: o ? (object ? 0 : id | 0) : h.LastTriggerId ?? 0, object, device: h.SourceDeviceId ?? h.FirstDeviceId ?? 0, user: h.SourceUserId, iface: h.SourceSlaveInterfaceId ?? 0 };
}
// The upgrade to Core 2026.1 gave converted rules new numbers, but the older log entries keep the old ones, and such a number can
// belong to another rule today. Entries from before the upgrade have on/off values as numbers, newer ones as bool or with an
// operation mode. -> for each entry (oldest first) true = from before the upgrade, false = after it, null = can't be told
export function logBeforeUpgrade(entries) {
  const known = entries.map((e) => {
    if (/V1$/.test(e.$type ?? '')) return false; // a Core up to protocol 89: nothing was converted
    for (const { Key, Value: v } of e.Values || []) {
      if ((Key >> 11) & 1) return false; // an operation mode
      if (/(^|[a-z])SwitchState$/.test(valueTypeName(Key, schema.enums)) && Key !== 49) return ![11, 23].includes(v?.DataTypeProtobuf);
    }
    return null;
  });
  const lastOld = known.lastIndexOf(true), firstNew = known.indexOf(false);
  return known.map((k, i) => k ?? (i < lastOld ? true : firstNew >= 0 && i > firstNew ? false : null));
}
// The rule's name, unless the number may have meant another rule. It is taken for the same one when it writes the device and reads
// what started the change; otherwise there is no name, or a note after it when the age of the entry isn't known.
function logRule(id, idx, deviceId, source, old) {
  const r = idx.ruleById.get(id);
  if (!r || old === false || !deviceId) return idx.ruleName(id);
  const fits = (idx.byDevice.get(source) || []).some((x) => x.rule.Id === id);
  if (!idx.outputs(r).has(deviceId) || (old && !fits)) return `rule ${id} (its number before the upgrade to Core 2026.1, it can be another rule now)`;
  return idx.ruleName(id) + (fits ? '' : ' (not certain: the number may be from before the upgrade to Core 2026.1)');
}
// deviceId: the device of the log. old: see logBeforeUpgrade; false for an entry that has just arrived
export function logLine(e, idx = null, deviceId = 0, old = false) {
  const t = localTime(thDate(e.TapHomeTime));
  const num = (v) => (typeof v === 'object' && v ? dataType(v) : Number.isNaN(v) ? 'NaN' : v);
  const vals = (e.Values || []).map((v) => `${typeof v.Key === 'number' ? valueTypeName(v.Key, schema.enums) : v.Key}=${num(v.Value)}`).join(' ');
  const o = logOrigin(e);
  const via = [o.rule && (idx ? logRule(o.rule, idx, deviceId, o.device, old) : `rule ${o.rule}`), o.object,
    o.device && o.device !== deviceId && (o.device === 1 && !idx?.devById.has(1) ? 'from device 1 (the clock)' : `from device ${idx ? idx.devName(o.device) : o.device}`),
    o.iface && `interface ${o.iface}`,
    o.user && `user ${o.user.slice(0, 8)}`].filter(Boolean).join(', ');
  return `${t}  ${vals}  [${ORIGIN[e.ChangeOriginId ?? 0] ?? e.ChangeOriginId}]${via ? `  ${via}` : ''}`;
}

export function logLines(entries, idx = null, deviceId = 0) {
  const old = logBeforeUpgrade(entries);
  return entries.map((e, i) => logLine(e, idx, deviceId, old[i]));
}

// Script variable value (DataType): SerializerValueTypeId = EDataTypeProtobuf, the number sits in the low bytes of
// SerializerValueBytes (an int64 used as raw memory, little endian), strings/objects in ProtoString (JSON for objects)
const DT = { 0: 'Null', 1: 'Int', 2: 'UInt', 3: 'Float', 4: 'Double', 5: 'Int8', 6: 'UInt8', 7: 'Int16', 8: 'UInt16', 9: 'Int64', 10: 'UInt64', 11: 'Bool', 12: 'Char', 13: 'String' };
// Field 2 is SerializerValueTypeId in app 2025.2 and DataTypeProtobuf in the 2026.1 schema (same wire field). 2026.1 also
// has compact codes that carry the value in the code itself or in fields 6-9; a 2025.2 Core sends only codes 0-13.
const COMPACT = { 17: 'NaN', 18: '1', 19: '1', 20: '2', 21: '3', 22: '4', 23: 'true', 24: '""' };
export function dataType(d) {
  if (!d) return 'null';
  const id = d.DataTypeProtobuf ?? d.SerializerValueTypeId ?? 0;
  if (COMPACT[id]) return COMPACT[id];
  if (d.Bytes !== undefined || id === 16 || id >= 32 || ['DoubleAsFloatValue', 'DoubleValue', 'IntValue', 'FloatValue'].some((k) => d[k] !== undefined)) {
    const v = dataValue(d, dec, schema);
    if (typeof v.value === 'string' && v.kind === 'String') return JSON.stringify(v.value.length > 200 ? `${v.value.slice(0, 200)}…` : v.value);
    if (v.label) return `${v.value} (${v.label})`;
    return v.value && typeof v.value === 'object' ? `${v.kind} ${J(v.value).slice(0, 300)}` : `${v.value}`;
  }
  const t = DT[id] ?? `type${id}`;
  if (d.ProtoString !== undefined) return t === 'String' ? JSON.stringify(d.ProtoString.length > 200 ? `${d.ProtoString.slice(0, 200)}…` : d.ProtoString) : `${t} ${d.ProtoString}`;
  const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(d.SerializerValueBytes ?? 0));
  const v = { Null: 'null', Int: b.readInt32LE(), UInt: b.readUInt32LE(), Float: b.readFloatLE(), Double: b.readDoubleLE(), Int8: b.readInt8(), UInt8: b.readUInt8(),
    Int16: b.readInt16LE(), UInt16: b.readUInt16LE(), Int64: b.readBigInt64LE(), UInt64: b.readBigUInt64LE(), Bool: !!b[0], Char: JSON.stringify(String.fromCharCode(b.readUInt16LE())) }[t];
  return v === undefined ? `${t} raw=${d.SerializerValueBytes}` : `${v}${['Double', 'Float', 'Int', 'Bool', 'String', 'Null'].includes(t) ? '' : ` (${t})`}`;
}
// MessageGetScriptLastRunValuesReponse -> printable lines
export function lastRunLines(r) {
  const v = r?.Values;
  if (!v) return ['no last run recorded'];
  const lines = [`ran ${v.RunTimestampUtc ? localTime(v.RunTimestampUtc) : '?'} in ${v.RunDuration ?? '0s'}, result = ${dataType(v.Result)}`];
  for (const [step, vars] of Object.entries(v.ValuesParameter || {}))
    for (const [name, d] of Object.entries(vars)) lines.push(`step ${step}  ${name} = ${dataType(d)}`);
  return lines;
}
// DeviceErrors / TriggerErrors -> "2025-09-17 10:12  Code (Severity) text [devices]"
export function errorLine(e, kind = 'Device', idx = null) {
  const code = schema.enums[`${kind}ErrorCode`]?.[e.ErrorCodeId ?? 0] ?? e.ErrorCodeId ?? 0;
  const sev = schema.enums[`${kind}ErrorSeverity`]?.[e.SeverityId ?? 0] ?? e.SeverityId ?? 0;
  const devs = e.DeviceIds?.length ? `  [${e.DeviceIds.map((id) => (idx ? idx.devName(id) : id)).join(', ')}]` : '';
  // what the error is about, e.g. TriggerVariableType 4 = ReadWrite: which list of variables is empty
  const what = (e.ErrorSpecifiers || []).map((x) => { const k = schema.enums.TriggerErrorSpecifierCode?.[x.ErrorSpecifierCodeId ?? 0]; return `${k ?? x.ErrorSpecifierCodeId} ${schema.enums[k]?.[x.IntValue ?? 0] ?? x.IntValue ?? 0}`; }).join(', ');
  return `${localTime(thDate(e.TapHomeTime))}  ${code}${what && `: ${what}`} (${sev})${e.CustomText ? `  ${e.CustomText}` : ''}${devs}`;
}
