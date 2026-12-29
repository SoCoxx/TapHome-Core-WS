// Offline tests of the decoders: made-up examples whose right answer was worked out by hand, not with the code under test.
// They need no Core and no config.json. Usage: node --test
import test from 'node:test';
import assert from 'node:assert/strict';
import { clock, dec, enc, historyNotes, historyPoints, localTime, logLine, replyPoints, TH_EPOCH, thDate, valueTypeName } from '../probe/lib.mjs';
import { dataValue } from '../probe/light.mjs';

const MIN = -2147483648; // how the Core stores NaN
const session = (o) => ({ HistoryItemsSessions: [{ StartedOn: 100, SessionId: 1, ...o }] });
const values = (o) => historyPoints(session(o)).map((p) => p[1]);
// through the wire format too, as a reply of the Core arrives
const wired = (o) => replyPoints({ Container: Buffer.from(enc.message(session(o), 'HistoryItemsContainer')).toString('base64') }).map((p) => p[1]);
const both = (o, expected) => { assert.deepEqual(values(o), expected); assert.deepEqual(wired(o), expected); };

test('history: times are seconds since 2016-01-01 UTC, then differences', () => {
  assert.deepEqual(historyPoints(session({ TimeDifferences: [5, 3600], AbsoluteInt1Values: [1, 2, 3] })),
    [['2016-01-01T00:01:40.000Z', 1, 1], ['2016-01-01T00:01:45.000Z', 2, 1], ['2016-01-01T01:01:45.000Z', 3, 1]]);
});

test('history: absolute values in every scale, with NaN', () => {
  for (const [scale, ints, expected] of [[1, [7, MIN, -3], [7, NaN, -3]], [10, [215, MIN, -35], [21.5, NaN, -3.5]], [100, [1234, MIN, -5], [12.34, NaN, -0.05]],
    [200, [101, MIN, -1], [0.505, NaN, -0.005]], [1000, [1500, MIN, -2], [1.5, NaN, -0.002]], [10000, [2500, MIN, -10], [0.25, NaN, -0.001]]])
    both({ TimeDifferences: [1, 1], [`AbsoluteInt${scale}Values`]: ints }, expected);
});

test('history: relative values in every scale', () => {
  for (const [scale, first, diffs, expected] of [[1, 7, [1, -10], [7, 8, -2]], [10, 215, [5, -255], [21.5, 22, -3.5]], [100, 1234, [1, -1240], [12.34, 12.35, -0.05]],
    [200, 101, [1, -103], [0.505, 0.51, -0.005]], [1000, 1500, [500, -2002], [1.5, 2, -0.002]], [10000, 2500, [100, -2610], [0.25, 0.26, -0.001]]])
    both({ TimeDifferences: [1, 1], FirstIntValue: first, [`RelativeInt${scale}Values`]: diffs }, expected);
});

test('history: values after a NaN are kept (differences wrap around in 32 bits)', () => {
  // 20, NaN, 20, 22 in 1/10000: -2147483648 - 200000 = -2147683648, which wraps to 2147283648 - and back with the opposite sign
  both({ TimeDifferences: [3, 3, 3], FirstIntValue: 200000, RelativeInt10000Values: [2147283648 | 0, -2147283648, 20000] }, [20, NaN, 20, 22]);
  // 33.5, NaN, NaN, 33 in 1/10: -2147483648 - 335 wraps to 2147483313
  both({ TimeDifferences: [1, 1, 1], FirstIntValue: 335, RelativeInt10Values: [2147483313, 0, -2147483318] }, [33.5, NaN, NaN, 33]);
  // starts with NaN, then a negative value: -50 - -2147483648 = 2147483598
  both({ TimeDifferences: [1], FirstIntValue: MIN, RelativeInt10Values: [2147483598] }, [NaN, -5]);
});

test('history: floats, doubles and bits', () => {
  both({ TimeDifferences: [1, 1], SingleValues: [1.5, NaN, -0.25] }, [1.5, NaN, -0.25]);
  both({ TimeDifferences: [1], DoubleValues: [0.1, 1e9] }, [0.1, 1e9]);
  // 34 points: point 0 and 31 in the first word (0x80000001), point 33 in the second (2)
  const on = historyPoints(session({ TimeDifferences: Array(33).fill(1), BitValues: [0x80000001 | 0, 2] })).map((p) => p[1]);
  assert.deepEqual(on.flatMap((v, i) => (v ? [i] : [])), [0, 31, 33]);
  assert.equal(on.length, 34);
});

test('history: a reply without a container has no points', () => { assert.deepEqual(replyPoints({}), []); assert.deepEqual(replyPoints(null), []); });

test('history notes: points without a value are counted, a differing live value is reported', () => {
  const now = Date.UTC(2026, 0, 2), at = (v, i) => [new Date(now - 3600e3 + i * 1000).toISOString(), v, 1], live = (value, ago = 600e3) => ({ value, since: now - ago });
  const notes = (vs, o) => historyNotes(vs.map(at), { now, hours: 5, ...o });
  assert.deepEqual(notes([20, 21], { live: live(21) }), []);
  assert.match(notes([20, NaN, 21], { live: live(21) }).join(), /^3 points, 1 of them without a value/);
  assert.match(notes([NaN, NaN], { live: live(20) })[1], /^! no recorded value .* live value is 20/);
  assert.match(notes([], { live: live(20) })[0], /^! no recorded value/);
  assert.deepEqual(notes([], { live: live(20), hours: 1 }), []); // an unchanged value is repeated only once an hour
  assert.match(notes([20, 22], { live: live(30) })[0], /^! the last recorded value 22 .* live value 30/);
  assert.deepEqual(notes([20, 22], { live: live(30, 5e3) }), []); // the live value has just changed
  assert.deepEqual(notes([20], { live: live(30), raw: false }), []); // an average is not the live value
  for (const v of [null, NaN]) assert.deepEqual(notes([20], { live: live(v) }), []);
  assert.deepEqual(notes([21.5], { live: live(21.54) }), []); // rounding
});

test('value types: plain, combined and with a property', () => {
  for (const [n, name] of [[5, 'RealTemperature'], [48, 'SwitchState'], [58, 'LastMeasuredFrequency'], [12293, 'RealTemperatureSetPoint'],
    [2097, 'MultiValueSwitchState.OperationMode'], [163889, 'MultiValueSwitchState.OffValue']]) assert.equal(valueTypeName(n), name);
});

test('values: numbers, negative ints, NaN, bool and text', () => {
  const v = (d) => dataValue(d, dec).value;
  assert.equal(v({ IntValue: 4294967295 }), -1);
  assert.equal(v({ DataTypeProtobuf: 9, SerializerValueBytes: -5 }), -5);
  assert.equal(v({ DataTypeProtobuf: 21 }), 3);
  assert.equal(v({ DataTypeProtobuf: 23 }), 1);
  assert(Number.isNaN(v({ DataTypeProtobuf: 17 })));
  assert.equal(v({ DataTypeProtobuf: 4, SerializerValueBytes: '4612811918334230528' }), 2.5); // 0x4004000000000000
  assert.equal(v({ DataTypeProtobuf: 13, Bytes: Buffer.from('žltá').toString('base64') }), 'žltá');
});

test('times', () => {
  assert.equal(TH_EPOCH, 1451606400000);
  assert.equal(thDate(86400).toISOString(), '2016-01-02T00:00:00.000Z');
  assert.equal(clock('58500s'), '16:15');
  assert.equal(clock('115200s'), '08:00+1d');
});

test('device log: a line of Core 2025.2 and one of 2026.1', () => {
  const t = localTime(thDate(60));
  assert.equal(logLine({ $type: 'ValueChangedDeviceLogEntryV1', TapHomeTime: 60, Values: [{ Key: 48, Value: 1 }], HandlingStatus: { LastTriggerId: 7, FirstDeviceId: 12 } })
    .replace(/\[.*?\]/, '[]'), `${t}  SwitchState=1  []  rule 7, from device 12`);
  assert.equal(logLine({ TapHomeTime: 60, Values: [{ Key: 62, Value: { DataTypeProtobuf: 17 } }], HandlingStatus: { AffectingObjectId: { AffectingObjectType: 'SmartRule', AffectingObjectId: 4294967295 }, SourceDeviceId: 12 } })
    .replace(/\[.*?\]/, '[]'), `${t}  VariableState=NaN  []  rule -1, from device 12`);
});
