// The request that sets a value of a device or sends it a command, as the TapHome app builds it.
//   up to protocol 89    MessageDeviceAction (101) {DeviceId, DeviceName, Action: "switch", ProtoParameters}
//   protocol 90 and up   MessageExecuteActions (502) {Actions: [{DeviceActionParameters}]}. Core 2026.1 refuses the old one:
//                        "InvalidOperationException: obsolete".
// Both are answered with MessageGenericResponse. The values and commands are given here by the names and numbers of the new
// Core; the older one has fewer of them.
//
//   valueRequest(conf, d, type, value)     conf from expandConf, d one of its Devices, type a name such as SwitchState
//   commandRequest(d, command, params)     Stop, Toggle, ForceUpForTime… (protocol 90 and up)
import { loadSchema } from './schema.mjs';

export const isNewCore = (conf) => !!conf.DeviceAffectingObjects;

// a number as DataTypeSerializationProxy.cs writes a double
export const doubleValue = (v) => (Number.isNaN(v) ? { DataTypeProtobuf: 17 } : v === 0 ? { DataTypeProtobuf: 4 } : v === 1 ? { DataTypeProtobuf: 18 }
  : Math.fround(v) === v ? { DoubleAsFloatValue: v } : { DoubleValue: v });
export const boolValue = (v) => ({ DataTypeProtobuf: v ? 23 : 11 });
const intValue = (v) => (v ? { IntValue: v } : { DataTypeProtobuf: 1 });
const uint16Value = (v) => ({ DataTypeProtobuf: 8, ...(v && { SerializerValueBytes: v }) });

// ---------- up to protocol 89: action key and parameter by value type ----------
const num = (v) => ({ $type: 'ProtoParameterDouble', GenericValue: v });
const bool = (v) => ({ $type: 'ProtoParameterBool', GenericValue: v > 0 });
const click = (v) => ({ $type: 'ProtoParameterClickKind', GenericValue: loadSchema().enums.ClickKind[v] });
const OLD = {
  SwitchState: ['switch', bool], MultiValueSwitchState: ['multi-value-switch', num], MultiValueSwitchDesiredState: ['multi-value-switch', num],
  AnalogOutputValue: ['dim-level', num], AnalogOutputDesiredValue: ['dim-level', num], TemperatureSetPoint: ['temperature', num], VariableState: ['variable-set-value', num],
  BlindsLevel: ['blind-level', num], BlindsSlope: ['blind-slope', num], SlideLevel: ['slide-level', num], ButtonPressed: ['push-button', click], ButtonHeldState: ['push-button-held', bool],
  CorrelatedColorTemperature: ['cct', num], HueBrightness: ['hue-brightness', num], AlarmMode: ['alarm', (v) => ({ $type: 'ProtoParameterAlarmMode', GenericValue: v })],
};

// ---------- protocol 90 and up ----------
// An older Core has one SwitchState and one TemperatureSetPoint; the new one names the value they belong to.
const RENAMED = {
  SwitchState: ['AnalogOutputValueSwitchState', 'HueBrightnessSwitchState', 'MultiValueSwitchStateSwitchState'], TemperatureSetPoint: ['RealTemperatureSetPoint'],
  AnalogOutputDesiredValue: ['AnalogOutputValueWhenOn'], HueBrightnessDesiredValue: ['HueBrightnessWhenOn'], MultiValueSwitchDesiredState: ['MultiValueSwitchStateWhenOn'],
  SlideLevel: ['BlindsLevel'],
};
const has = (d, t) => t in (d.CurrentValues || {}) || t in (d.SupportedValueLogTypes || {});
// the name the device itself uses for a value type, undefined when it has no such value
export const deviceValueType = (d, type) => (has(d, type) ? type : RENAMED[type]?.find((t) => has(d, t)));
function typeId(name) {
  const { PrimaryValueType, ValueLogType } = loadSchema().enums;
  const id = [PrimaryValueType, ValueLogType].flatMap((e) => Object.entries(e || {})).find(([, n]) => n === name)?.[0];
  if (id === undefined) throw new Error(`unknown value type ${name}`);
  return Number(id);
}
const execute = (d, request) => ({ $type: 'MessageExecuteActions', Actions: [{ DeviceActionParameters: { OutputDeviceId: d.ID, ValueTypeValueRequests: [request], ActionOperationMode: 'Manual' } }] });
const withParams = (p) => (Object.keys(p).length ? { Parameters: { Parameters: p } } : {});

export function valueRequest(conf, d, type, value) {
  if (!isNewCore(conf)) {
    if (!OLD[type]) throw new Error(`no action sets ${type}`);
    const [Action, param] = OLD[type];
    return { $type: 'MessageDeviceAction', DeviceId: d.ID, DeviceName: d.Name, Action, ProtoParameters: [param(value)] };
  }
  const own = deviceValueType(d, type);
  if (!own) throw new Error(`the device has no ${type}`);
  if (/SwitchState$/.test(own) && own !== 'MultiValueSwitchState') return execute(d, { ActionType: value > 0 ? 'On' : 'Off', ValueTypeId: typeId(own) });
  const click = own === 'ButtonPressed';
  return execute(d, { ActionType: click ? 'PerformClick' : 'SetValue', ValueTypeId: typeId(own), ...withParams({ Value: click || own === 'ButtonHeldState' ? intValue(value) : doubleValue(value) }) });
}

// commands without a value of their own; blinds list which ones they can do
const VALUE_OF = { Toggle: ['SwitchState'], On: ['SwitchState'], Off: ['SwitchState'], NextValue: ['MultiValueSwitchState'], PreviousValue: ['MultiValueSwitchState'],
  AddValue: ['AnalogOutputValue', 'HueBrightness', 'RealTemperatureSetPoint', 'VariableState', 'BlindsLevel', 'BlindsSlope'] };
VALUE_OF.SubtractValue = VALUE_OF.AddValue;
export function commandRequest(d, command, [a, b] = []) {
  if (VALUE_OF[command]) {
    const own = VALUE_OF[command].map((t) => deviceValueType(d, t)).find(Boolean);
    if (!own) throw new Error(`the device has no value for ${command}`);
    const p = /^(Next|Previous)/.test(command) ? { RotationEnabled: boolValue(true), OnlyOnValues: boolValue(false) } : /^(Add|Sub)/.test(command) ? { Value: doubleValue(Number(a)) } : {};
    return execute(d, { ActionType: command, ValueTypeId: typeId(own), ...withParams(p) });
  }
  const types = Object.entries(d.SupportedCommands || {}).find(([, l]) => l.includes(command))?.[0];
  if (!types) throw new Error(`the device doesn't support ${command}; it supports ${(d.SupportedActionTypes || []).join(', ') || 'no such commands'}`);
  const p = /ForTime$/.test(command) ? { TimeMs: uint16Value(Number(a)), IgnoreBorders: boolValue(b === true || b === 'true') } : {};
  return execute(d, { ActionType: command, ValueTypes: types.split(',').map(Number), ...withParams(p) });
}
// keys of the old message -> what the new Core calls the same
export const COMMAND_OF = { 'blind-stop': 'Stop', 'blind-alarm-stop': 'AlarmStop', 'blind-force-up-for-time': 'ForceUpForTime', 'blind-force-down-for-time': 'ForceDownForTime',
  'blind-force-up-indefinetely-start': 'ForceUpIndefinitelyStart', 'blind-force-up-indefinetely-stop': 'ForceUpIndefinitelyStop',
  'blind-force-down-indefinetely-start': 'ForceDownIndefinitelyStart', 'blind-force-down-indefinetely-stop': 'ForceDownIndefinitelyStop',
  'module-led-start': 'ModuleStartBlinkingLed', 'module-led-stop': 'ModuleStopBlinkingLed', 'module-identification-start': 'ModuleStartIdentification', 'module-identification-stop': 'ModuleStopIdentification' };
export const TYPE_OF = Object.fromEntries(Object.entries(OLD).filter(([t]) => !/Desired/.test(t)).map(([t, [key]]) => [key, t]));
