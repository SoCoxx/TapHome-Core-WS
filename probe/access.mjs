// Access control overview, read-only: card readers, cards (with their flags), week plans with their time slots and
// date ranges, which card may use which reader under which plan, and the access log summed up per reader, card and
// result. The Core never returns card or PIN hashes, and this tool sends nothing that changes anything.
//
// Usage: node probe/access.mjs [days=30] [--log] [--json]
//   days   how far back to read the access log
//   --log  also list every log entry (time, reader, card, user, result)
import { connect, localTime, translator } from './lib.mjs';
import { loadConfig } from './config.mjs';

const args = process.argv.slice(2);
const days = Number(args.find((a) => /^\d+(\.\d+)?$/.test(a)) || 30);
const listLog = args.includes('--log'), asJson = args.includes('--json');
const RESULT = ['None', 'AccessGranted', 'NoUserAssignedToCard', 'AccessWithLostCard', 'AccessWithExpiredCard', 'AccessInTooShortTime',
  'WrongPinCodeForCard', 'AccessWithUnknownPinCode', 'AccessCardAdded', 'AccessCardAddingError', 'NoValidWeekPlanForAccessCard',
  'AccessWithDisabledCard', 'AccessWithUnknownCard'];
const FLAGS = ['Disabled', 'AccessEverywhere', 'DeletedCard', 'Virtual'];
const MAX_TICKS = '3155378975999999999';
const flags = (p) => FLAGS.filter((_, i) => p & (1 << i));
// .NET ticks (100 ns since 0001-01-01) -> Date
const ticks = (t) => (t == null || String(t) === MAX_TICKS || String(t) === '0' ? null : new Date(Number((BigInt(t) - 621355968000000000n) / 10000n)));
const day = (s) => { const d = []; for (let i = 0; i < 7; i++) if (s & (1 << i)) d.push(['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'][i]); return s === 127 ? 'every day' : d.join(','); };
const hm = (s) => `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}`;

const T = translator(loadConfig());
const th = await connect();
const devs = th.conf.Devices || [];
const name = (id) => T(devs.find((d) => d.ID === id)?.Name) ?? `#${id}`;
// users by full name only (the list also holds e-mail addresses, which this tool never prints)
const users = new Map(((await th.ask({ $type: 'MessageGetUsersListRequest' }))?.Users || []).filter((u) => u.FullName).map((u) => [u.Id, u.FullName]));
const user = (g) => (g ? users.get(g) ?? g.slice(0, 8) : '-');

const cards = (await th.ask({ $type: 'MessageGetAccessCardsRequest' }))?.AccessCards || [];
const plans = (await th.ask({ $type: 'MessageGetWeekPlansRequest' }))?.WeekPlans || [];
const planIds = plans.map((p) => p.Id);
const slots = planIds.length ? (await th.ask({ $type: 'MessageGetWeekPlanProperties', WeekPlanId: planIds }))?.Properties || [] : [];
const ranges = planIds.length ? (await th.ask({ $type: 'MessageGetWeekPlanDateRangeRequest', WeekPlanIds: planIds }))?.WeekPlanDateRanges || [] : [];
const links = (await th.ask({ $type: 'MessageGetWeekPlansAndCardsRequest', DeviceId: -1, CardId: -1, PlanId: -1 }))?.WeekPlansAndCards || [];
const now = new Date();
const logs = (await th.ask({ $type: 'MessageGetAccessLogsRequest', DeviceId: 0, FromUtc: new Date(now - days * 864e5).toISOString(), ToUtc: now.toISOString() }))?.AccessLogs || [];
// card readers: devices with the value type AccessControlAuthorisationResult (as AccessData.CardReaders), plus any reader in the log
const readerIds = new Set(logs.map((l) => l.DeviceId));
for (const d of devs) if (Object.keys(d.SupportedValueLogTypes || {}).some((k) => /AccessControlAuthorisationResult/.test(k)) || /Wiegand|CardReader|Reader/i.test(d.Model || '')) readerIds.add(d.ID);

const data = {
  readers: [...readerIds].map((id) => ({ id, name: name(id), model: devs.find((d) => d.ID === id)?.Model })),
  cards: cards.map((c) => ({ id: c.Id, name: T(c.Name), flags: flags(c.Properties), pin: !!c.IsPinSet, user: user(c.UserId),
    added: ticks(c.AddedOnTUtc), validFrom: ticks(c.ValidFromTUtc), validTo: ticks(c.ValidToTUtc), lost: ticks(c.LostOnTUtc) })),
  plans: plans.map((p) => ({ id: p.Id, name: T(p.Name), priority: p.Priority ?? 0, validFrom: ticks(p.ValidFromTUtc), validTo: ticks(p.ValidToTUtc),
    slots: slots.filter((s) => s.PlanId === p.Id).map((s) => `${day(s.WeekDay)} ${hm(s.StartTime ?? 0)}-${hm(s.EndTime ?? 0)}`),
    dateRanges: ranges.filter((r) => r.WeekPlanId === p.Id).map((r) => ({ id: r.DateRangeId, kind: (r.Properties & 1) ? 'include' : 'exclude' })) })),
  links: links.map((l) => ({ reader: name(l.DeviceId), card: l.CardId, plan: l.PlanId })),
  log: { days, entries: logs.length, summary: {} },
};
for (const l of logs) {
  const k = `${name(l.DeviceId)} | card ${l.CardId ?? '-'} | ${RESULT[l.ErrorCode] ?? l.ErrorCode}`;
  data.log.summary[k] = (data.log.summary[k] || 0) + 1;
}
if (listLog) data.log.list = logs.map((l) => ({ at: ticks(l.AccessOnTUtc), reader: name(l.DeviceId), card: l.CardId, user: user(l.UserId), result: RESULT[l.ErrorCode] ?? l.ErrorCode }));

if (asJson) console.log(JSON.stringify(data, null, 1));
else {
  const d8 = (x) => (x ? localTime(x).slice(0, 16) : '');
  console.log(`readers: ${data.readers.map((r) => `${r.id} ${r.name} [${r.model}]`).join('; ') || 'none'}`);
  const active = data.cards.filter((c) => !c.flags.includes('DeletedCard'));
  console.log(`cards: ${data.cards.length} (${data.cards.length - active.length} deleted)`);
  for (const c of active) console.log(`  ${String(c.id).padStart(3)}  ${c.name}  [${c.flags.join('+') || 'no flags'}]${c.pin ? ' PIN' : ''}  user ${c.user}  added ${d8(c.added)}${c.validTo ? `  valid to ${d8(c.validTo)}` : ''}${c.lost ? `  lost ${d8(c.lost)}` : ''}`);
  console.log(`week plans: ${data.plans.length}`);
  for (const p of data.plans) console.log(`  ${String(p.id).padStart(3)}  ${p.name}  ${p.slots.join('; ') || 'no slots'}${p.dateRanges.length ? `  date ranges: ${p.dateRanges.map((r) => r.kind).join(',')}` : ''}${p.validTo ? `  valid to ${d8(p.validTo)}` : ''}`);
  console.log(`card-reader-plan links: ${data.links.length}${data.links.length ? '' : ' (cards without AccessEverywhere then open nothing)'}`);
  for (const l of data.links) console.log(`  ${l.reader}  card ${l.card}  plan ${l.plan}`);
  console.log(`access log, last ${days} days: ${logs.length} entries`);
  for (const [k, n] of Object.entries(data.log.summary).sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(4)}  ${k}`);
  if (listLog) for (const e of data.log.list) console.log(`  ${d8(e.at)}  ${e.reader}  card ${e.card ?? '-'}  ${e.user}  ${e.result}`);
}
th.close();
