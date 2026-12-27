// Core 2026.1 (protocol 90 and newer) sends the configuration in parts: devices without their properties and values
// (SerializedLightDevices), a snapshot of all values with a diff to it, the interfaces, and what affects each device.
// The properties have to be asked for. This module puts the parts together into what an older Core sends in one piece
// (Devices with DeviceProperties and CurrentValues, Ccus), so the tools work the same way with both.
//
//   expandConf(conf, dec, schema)        fills conf.Devices and conf.Ccus; does nothing for an older Core
//   propertyRequest(conf)                the request for all DeviceProperties (null for an older Core)
//   addProperties(conf, reply)           puts its reply into conf.Devices
import * as P from './proto.mjs';
import { loadSchema } from './schema.mjs';

const TH_EPOCH = Date.UTC(2016, 0, 1);
const buf = (b64) => Buffer.from(b64, 'base64');

// ---------- value types ----------
// Up to protocol 89 a value type is a number of the enum ValueLogType. Now it is a struct of bits (DeviceValueType.cs):
// 0-9 the type itself, 10 information about the value (since when it holds, the previous one), 11 its operation mode,
// 12-14 derivate (1 value when on, 2 on/off part, 3 set point), 15-21 property (minimum, step, icon…), 22-24 flavor
// (0 = the value in the Core, others = what is written to or read from the hardware), 25-31 index.
export const splitValueType = (n) => ({ type: n & 0x3ff, info: !!(n & 0x400), mode: !!(n & 0x800),
  derivate: (n >>> 12) & 7, property: (n >>> 15) & 0x7f, flavor: (n >>> 22) & 7, index: n >>> 25 });
// 48 -> "SwitchState", 2097 (49 + 0x800) -> "MultiValueSwitchState.OperationMode", 163889 -> "MultiValueSwitchState.OffValue"
export function valueTypeName(n, enums = loadSchema().enums) {
  n = Number(n);
  const s = splitValueType(n);
  const base = enums.ValueLogType?.[n & 0x73ff] ?? enums.PrimaryValueType?.[n & 0x73ff]
    ?? `${enums.ValueLogType?.[s.type] ?? s.type}${s.derivate ? `.${enums.ValueTypeDerivate?.[s.derivate] ?? s.derivate}` : ''}`;
  return [base, s.property && (enums.ValueTypeProperty?.[s.property] ?? `property${s.property}`), s.mode && 'OperationMode', s.info && 'Info',
    s.flavor && (enums.ValueTypeFlavor?.[s.flavor] ?? `flavor${s.flavor}`), s.index && `#${s.index}`].filter(Boolean).join('.');
}

// ---------- DataType ----------
// a value as DataTypeSerializationProxy.cs writes it -> { kind, value }. A bool is 0/1, as the older Core sends it.
const NUM = { 1: 'readInt32LE', 2: 'readUInt32LE', 3: 'readFloatLE', 4: 'readDoubleLE', 5: 'readInt8', 6: 'readUInt8', 7: 'readInt16LE', 8: 'readUInt16LE', 9: 'readBigInt64LE', 10: 'readBigUInt64LE', 11: 'readUInt8', 12: 'readUInt16LE' };
const STRUCT = { DateTime: 'DataTypeDateTime', HttpRequest: 'DataTypeHttpRequest', HttpResponse: 'DataTypeHttpResponse', RGBColor: 'DataTypeRGBColor', HSVColor: 'DataTypeHSVColor',
  TimeSpan: 'DataTypeTimeSpan', ReceivedMessage: 'DataTypeReceivedMessage', Blob: 'DataTypeBlob', GroupValue: 'GroupDeviceValue' };
const ENUM = { HeatingMode: 'Mode' };
export function dataValue(d, dec, schema = loadSchema()) {
  const id = d?.DataTypeProtobuf ?? 0, kind = schema.enums.EDataTypeProtobuf?.[id] ?? `type${id}`;
  if (id === 0) {
    const k = ['DoubleAsFloatValue', 'IntValue', 'DoubleValue', 'FloatValue'].find((x) => d?.[x] !== undefined);
    return k ? { kind: k === 'IntValue' ? 'Int' : k === 'FloatValue' ? 'Float' : 'Double', value: k === 'IntValue' ? d[k] | 0 /* a negative int arrives as a uint */ : k === 'DoubleAsFloatValue' || k === 'FloatValue' ? +d[k].toPrecision(7) : d[k] } : { kind: 'Null', value: null };
  }
  if (id === 13 || id === 24) return { kind: 'String', value: d.Bytes ? buf(d.Bytes).toString('utf8') : d.ProtoString ?? '' };
  if (id === 16) return { kind: 'Double', value: +(d.DoubleAsFloatValue ?? 0).toPrecision(7) };
  if (id >= 19 && id <= 22) return { kind: 'Int', value: id - 18 }; // Int1..Int4
  if (id === 17) return { kind: 'Double', value: NaN };
  if (id === 18) return { kind: 'Double', value: 1 };
  if (id === 23) return { kind: 'Bool', value: 1 };
  if (NUM[id]) {
    const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(d.SerializerValueBytes ?? 0));
    return { kind, value: Number(b[NUM[id]]()) };
  }
  if (id >= 32 && id < 70) return { kind, value: d.SerializerValueBytes ?? 0, label: schema.enums[ENUM[kind] ?? kind]?.[d.SerializerValueBytes ?? 0] };
  if (id === 70) return { kind, value: collection(d, dec, schema) };
  const cls = STRUCT[kind] ?? kind;
  return { kind, value: schema.classes[cls] && dec ? dec.message(buf(d.Bytes ?? ''), cls) : d.Bytes ?? null };
}
// DataTypeCollection: a container { 1 GenericParam { 1 EDataType }, 2 the items, for numbers packed in field 1 }
function collection(d, dec, schema) {
  if (!d.Bytes || !dec) return null;
  const c = dec.message(buf(d.Bytes), 'DataTypeCollectionSerializationContainer'), of = c.GenericParam?.ValueType ?? c.GenericParam;
  const b = buf(c.Bytes ?? '');
  if (['Int', 'UInt', 'Int64', 'UInt64', 'Int16', 'UInt16', 'Bool'].includes(of) && b[0] === 0x0a) {
    const out = [];
    for (let i = 2 + (b[1] > 127 ? 1 : 0); i < b.length;) { let r = 0n, s = 0n, x; do { x = b[i++]; r |= BigInt(x & 0x7f) << s; s += 7n; } while (x & 0x80); out.push(Number(BigInt.asIntN(64, r))); }
    return out;
  }
  return { of, bytes: c.Bytes };
}

// ---------- values ----------
// snapshot + diff -> Map(device id -> Map(value type number -> DataType))
const FIXED = { DeviceValuesNull: 0, DeviceValuesNaNDouble: 17, DeviceValues0Double: 4, DeviceValues1Double: 18, DeviceValuesNaNFloat: 17, DeviceValues0Float: 3,
  DeviceValues1Float: 18, DeviceValuesFalseBool: 11, DeviceValuesTrueBool: 23, DeviceValues0Int: 1, DeviceValues1Int: 19, DeviceValuesEmptyString: 24 };
export function valueMaps(snapshot, diff) {
  const all = new Map();
  const set = (id, type, v) => { if (!all.has(id)) all.set(id, new Map()); all.get(id).set(type, v); };
  const key = (k) => { const b = BigInt(k); return [Number(BigInt.asIntN(32, b)), Number(b >> 32n)]; }; // low half = device, high half = value type
  for (const [list, code] of Object.entries(FIXED)) for (const k of snapshot?.[list] || []) set(...key(k), { DataTypeProtobuf: code });
  for (const [k, v] of Object.entries(snapshot?.OtherDeviceValuesInstant || {})) set(...key(k), v);
  for (const [id, m] of Object.entries(diff?.instantValues || {})) for (const [t, v] of Object.entries(m)) set(Number(id), Number(t), v);
  for (const [id, l] of Object.entries(diff?.deletedValueTypes || {})) for (const t of l) all.get(Number(id))?.delete(t);
  for (const id of diff?.deletedDevices || []) all.delete(id);
  return all;
}
// a broadcast of changed values -> { id, values: [[name, value]] }, null for any other message. Up to protocol 89 a message
// carries one value (107), since then all values of a device that changed together (504).
export function changedValues(raw, dec, schema = loadSchema()) {
  const { tag } = P.unwrap(raw, schema.tagMap);
  if (tag !== 107 && tag !== 504) return null;
  const m = dec.message(raw, 'MessageBase'), id = m.DeviceId ?? 0;
  if (tag === 107) return { id, values: [[valueTypeName(m.ValueTypeId ?? 0, schema.enums), m.Value ?? 0]] };
  return { id, values: (m.Values || []).filter((v) => { const s = splitValueType(v.ValueType ?? 0); return !v.Aggregation && !s.flavor && !s.info; })
    .map((v) => { const x = dataValue(v.Value, dec, schema); return [valueTypeName(v.ValueType ?? 0, schema.enums), x.label ?? x.value]; }) };
}
// the values of one device in the shape of an older Core: { CurrentValues, ValueSettings, ManualOverride }
function deviceValues(map, dec, schema) {
  const CurrentValues = {}, ValueSettings = {}, modes = [], since = {};
  let ManualOverride;
  for (const [n, d] of map || []) {
    const s = splitValueType(n), v = dataValue(d, dec, schema);
    if (s.flavor) continue; // the same value on the way to or from the hardware
    if (s.info) { const t = Date.parse(v.value?.Current?.CurrentValueValidFromOnUtc); if (t) since[n & ~0x400] = Math.round((t - TH_EPOCH) / 1000); }
    else if (s.type === 109) ManualOverride = { mode: schema.enums.ManualOverrideMode?.[v.value?.ModeId] ?? 'Default', seconds: v.value?.MinimumMTimeInSeconds };
    else if (s.property) { if (v.value !== null) ValueSettings[valueTypeName(n, schema.enums)] = v.value; }
    else if (s.mode) modes.push(v.value ?? 0);
    else CurrentValues[valueTypeName(n, schema.enums)] = { ValueTypeId: n, Value: v.value };
  }
  for (const v of Object.values(CurrentValues)) if (since[v.ValueTypeId]) v.ChangedOnTHUtc = since[v.ValueTypeId];
  // A device had one operation mode, now each of its values has its own (flags of DeviceOperationMode). As the app sums
  // them up: manual counts only as an override of something automatic (a holding rule 64, a timer 256).
  const overridden = modes.some((m) => (m & 1) && !(m & 2) && (m & 0x140));
  if (!CurrentValues.OperationMode) CurrentValues.OperationMode = { Value: overridden ? 1 : modes.some((m) => m & 2) ? 2 : 0 };
  return { CurrentValues, ValueSettings, ...(ManualOverride && { ManualOverride }) };
}

// ---------- configuration ----------
export function expandConf(conf, dec, schema = loadSchema()) {
  if (!conf.SerializedLightDevices) return conf;
  const part = (b64, cls) => (b64 ? dec.message(buf(b64), cls) : null);
  const values = valueMaps(part(conf.SerializedDeviceValuesSnapshot, 'DeviceValuesSnapshot'), part(conf.SerializedDeviceValuesSnapshotDiff, 'DeviceValuesDiff'));
  conf.Devices = conf.SerializedLightDevices.map((b) => {
    const { Id, SupportedValueTypeDescriptions, SupportedCommandTypes, EnabledValueTypeAggregations, ...d } = dec.message(buf(b), 'LightDevice');
    const named = (o) => o && Object.fromEntries(Object.entries(o).filter(([n]) => { const s = splitValueType(Number(n)); return !s.info && !s.mode && !s.property && !s.flavor; })
      .map(([n, v]) => [valueTypeName(n, schema.enums), v]));
    const x = { ID: Id, ...d, ...deviceValues(values.get(Id), dec, schema), SupportedValueLogTypes: named(SupportedValueTypeDescriptions) };
    if (EnabledValueTypeAggregations) x.EnabledValueAggregations = named(EnabledValueTypeAggregations);
    if (SupportedCommandTypes) { x.SupportedActionTypes = [...new Set(Object.values(SupportedCommandTypes).flat())]; x.SupportedCommands = SupportedCommandTypes; }
    const timers = conf.DeviceTimers?.[Id];
    if (timers) x.Timers = { DeviceTimerInformation: Object.fromEntries(timers.map((t, i) => [t.ValueTypeId ?? i, t])) };
    return x;
  });
  // an array written as a message: each interface in field 1
  if (conf.SerializedGenericCcuList) conf.Ccus = dec.list(buf(conf.SerializedGenericCcuList), 'GenericCcu');
  // which rule writes to which device, with what priority (up to protocol 89: TriggerModel.Priorities)
  conf.DeviceAffectingObjects = (conf.SerializedDeviceAffectingObjects || []).map((b) => part(b, 'DeviceAffectingObjectBasicInfo'));
  for (const k of ['SerializedLightDevices', 'SerializedDeviceValuesSnapshot', 'SerializedDeviceValuesSnapshotDiff', 'SerializedGenericCcuList', 'SerializedDeviceAffectingObjects']) delete conf[k];
  return conf;
}
export const propertyRequest = (conf) => (conf.DeviceAffectingObjects ? { $type: 'MessageGetDevicePropertiesRequest', DeviceIds: conf.Devices.map((d) => d.ID) } : null);
export function addProperties(conf, reply) {
  if (!reply?.DeviceProperties) throw new Error('the Core did not send the device properties');
  for (const d of conf.Devices) {
    const p = reply.DeviceProperties[d.ID] ?? {};
    d.DeviceProperties = p;
    if (Number(p.PollInterval)) d.PollInterval = Number(p.PollInterval);
  }
  return conf;
}

// ---------- multi-value switches ----------
// the states of a multi-value switch: [{ value, name, hidden }]. Properties ValueNName and ValueNIndex up to protocol 89
// (an index of 64 and up = hidden), one JSON list ValueDescriptionsSerialized since then.
export function multiValueStates(d) {
  const p = d?.DeviceProperties || {};
  if (p.ValueDescriptionsSerialized) {
    try { return JSON.parse(p.ValueDescriptionsSerialized).map((s) => ({ value: s.value, name: s.name ?? '', hidden: s.enabled === false })); } catch { return []; }
  }
  return Object.keys(p).map((k) => /^Value(\d+)Name$/.exec(k)?.[1]).filter(Boolean)
    .map((n) => ({ value: Number(n), name: p[`Value${n}Name`] ?? '', hidden: Number(p[`Value${n}Index`]) >= 64 })).filter((s) => s.name);
}
