# Access control (cards, PIN codes, readers, week plans)

Who gets in through which reader and when. `node probe/access.mjs [days] [--log]` prints all of it read-only: readers, cards and their flags, week plans with slots and date ranges, the card–reader–plan links and the access log summed up. Sources: the app's `AccessCommunicationHelper`, `AccessData`, `AccessCardBasePage`, `AccessCardPropertiesPage`, `AccessLogPage` and `TapHome.Core.Lib.Model`. Creating and deleting week plans is tested (`writing.md`). Adding, changing, linking and deleting a card was tested on a TEST card (below). How a reader decides, PIN codes, learning and copying cards were tested on 2026-12-28 on an empty 2026.1 Core on a PC, with card numbers and PINs fed into the Core's own reader code instead of a real reader ("How a reader decides"). The rest is from the decompiled app and from reads.

## Model

- **Reader:** any device with the value type `AccessControlAuthorisationResult` (`AccessData.CardReaders`). For example a `TapHomeBusWiegandInput` (a Wiegand input of a TapHome Bus module); `access.mjs` lists them. The app's "service card reader" (`Storage.GetServiceCardReader`) is the reader it uses to learn new cards.
- **Card** (`AccessCardWithoutHash`): `Id`, `Name`, `UserId` (the TapHome user it belongs to), `AddedOnTUtc`, `AssignedOnTUtc`, `LostOnTUtc`, `ValidFromTUtc`, `ValidToTUtc` (.NET ticks), `IsPinSet` and `Properties` flags:
  - 1 `Disabled`,
  - 2 `AccessEverywhere`: the card opens **every reader at any time**, with no plan needed (the app then hides the per-reader plan list),
  - 4 `DeletedCard`: a deleted card stays in the list with this flag,
  - 8 `Virtual`: a PIN code without a physical card.

  A card can have a card number, a PIN, or both (then both are needed). **The validity counts in whole days** of the Core's local time, from 00:00 of the first day to 23:59:59 of the last one; the time of day in the fields is ignored. A card "valid for an hour" works until midnight. This holds for week plans and date ranges too.

  The Core never returns the hashes (`CardNumberHash`, `PinCodeHash` exist only on the Core side).
- **Week plan** `{Id, Name, Priority, ValidFromTUtc, ValidToTUtc}` with slots `WeekPlanProperty {PlanId, WeekDay (bits, 0 = Sunday), StartTime, EndTime (seconds of the day)}`. All days 0–86400 is "always". Date ranges `WeekPlanDateRange {WeekPlanId, DateRangeId, Properties: 1 include / 2 exclude}` add or take out date periods.
- **Link** `WeekPlansAndCards {DeviceId (reader), CardId, PlanId}`: that card may use that reader during that plan. A card without `AccessEverywhere` and without a link opens nothing.
- **Access log** `AccessLog {AccessOnTUtc, DeviceId (reader), CardId, UserId, ErrorCode}`. `ErrorCode` is `AccessControlAuthorisationResult`: 0 None, 1 AccessGranted, 2 NoUserAssignedToCard, 3 AccessWithLostCard, 4 AccessWithExpiredCard, 5 AccessInTooShortTime, 6 WrongPinCodeForCard, 7 AccessWithUnknownPinCode, 8 AccessCardAdded, 9 AccessCardAddingError, 10 NoValidWeekPlanForAccessCard, 11 AccessWithDisabledCard, 12 AccessWithUnknownCard.

**Hashes** (`Password.PasswordHash(code, 1)`): one SHA-512 over the UTF-8 code plus a fixed suffix built into the app, as lowercase hex. A PIN is hashed as typed. A card number typed in as a decimal number is hashed as its upper-case hex string (`{result:X}`).

**Reading the log:** AccessInTooShortTime is the same card read again within a few seconds, right after an AccessGranted in the same minute. With no links at all, access rests entirely on `AccessEverywhere`. What this installation has is in `site-notes.md`.

## Requests

| Action | Request |
|---|---|
| Cards | `MessageGetAccessCardsRequest` (optionally `AccessCardIds`) → `AccessCards[]` |
| Log | `MessageGetAccessLogsRequest {DeviceId (0 = all), UserId?, FromUtc, ToUtc}` |
| Plans, slots, ranges | `MessageGetWeekPlansRequest`, `MessageGetWeekPlanProperties {WeekPlanId:[…]}`, `MessageGetWeekPlanDateRangeRequest {WeekPlanIds}` |
| Links | `MessageGetWeekPlansAndCardsRequest {DeviceId, CardId, PlanId}`. **-1 means any** (the app's `AccessData` sends -1, -1, -1). 0 is not a wildcard: with 0 in any field the reply was empty even when a link existed |
| Add a card | `MessageAddAccessCardRequest {Name, CardCodeHash, PinCodeHash, ValidFromUtc, ValidToUtc}` → `AccessCard`. The app sends `DateTime.MinValue`/`MaxValue` and the name `${access_card}` or `${general_pin_code}` |
| Learn a card on a reader | `MessageSetAddAccessCardModeRequest {DeviceId (reader), SetAddCardMode, ValidFromUtc, ValidToUtc, Name}`: the next card read there is added, once, with `AccessEverywhere`. The reader reports result 8 and the new card's id in `AccessControlCardAdded`, or 9 if the card exists already. Neither is in the access log. The app sends `false` when its dialog closes; do the same, otherwise the next stranger's card gets in |
| Identify a card | `MessageIdentifyAccessCardModeRequest {DeviceId, IdentifyMode}`: the next card read only sets `AccessControlCardIdentified` to its id, -1 if unknown. It opens nothing and isn't logged. The app has the helper but no page that calls it |
| Change a card | `MessageUpdateAccessCardRequest {AccessCard: <the whole card>, PinCodeHash}`: flags (`AccessEverywhere`, `Disabled`), user, validity, lost, PIN. **`PinCodeHash: ""` keeps the PIN** (what the app sends), a hash sets it, `"REMOVE"` removes it. **Leaving the field out erases the PIN**: see below |
| Duplicate a card | `MessageCopyAccessCardRequest {FromCardId, ToCardId}`: the app first adds the new card, then copies the old one's settings to it. It copies the flags, user, validity and links, and replaces the links the target had. It doesn't copy the name, the PIN or "lost". The old card keeps working until it is disabled, marked as lost or deleted |
| Delete a card | `MessageDeleteAccessCardRequest {CardId}` (sets `DeletedCard`) |
| Links | `MessageUpdateWeekPlanAndCardRequest {AddWeekPlanAndCard[], RemoveWeekPlanAndCard[]}` (what the app sends), or `MessageAdd…`/`MessageDeleteWeekPlanAndCardRequest {WeekPlanAndCard}` |
| Plan date ranges | `MessageUpdateWeekPlanDateRangeRequest {AddWeekPlanDateRanges[], RemoveWeekPlanDateRanges[]}` (tested on a TEST plan, see `writing.md`; change include/exclude with a remove, then an add, in two requests) |
| Week plans | see `writing.md` (tested) |

## How a reader decides

Tested on 2026.1; the source of 2025.2 makes the same checks. The result goes to the reader's `AccessControlAuthorisationResult` and to the log.

1. **Card number.** Unknown → 12. If the card has a PIN, the reader reports nothing yet and waits `MaxTimeBetweenCardSwipingAndPinEnter` for it. A wrong PIN → 6. After that time the PIN counts as one typed alone.
2. **PIN alone.** Only PIN codes without a card (`Virtual`) open; the PIN of a card gives 7, as does an unknown one. Zeros at the start count.
3. **The card or PIN itself,** in this order: disabled → 11, lost → 3, outside its validity (before or after) → 4, the same card on the same reader within `MinTimeBetweenCardSwiping` of the last granted access → 5. Another reader lets it in at once.
4. **`AccessEverywhere`** → 1, granted. Otherwise a link to this reader is needed: no link or no valid plan → 10.
5. **Week plans: only those with the highest `Priority` count.** If a card has "always" with priority 0 and "weekends" with priority 5 on a reader, it doesn't work on weekdays. Give the plans of one card the same priority unless one is meant to restrict the others. Plans of the same priority add up, and a plan without slots allows nothing.

- **`AccessControlCardAuthorised`** is the card of the last granted access and stays after a refusal. On 2026.1 `AccessControlCardIdentified` also changes with a refusal of a known card; an unknown card or PIN leaves the old id in both, so read the result first.
- **PIN codes without a card are unique:** the Core refuses a second one with the same PIN (`ErrorCode` 3, "card exist" when adding, "Unable to update PIN code" when changing), which also tells the person that the PIN is in use. A card may have the same PIN as a PIN code; then the PIN works alone, too.
- **Deleting a week plan** removes its links, so its cards stop working. **Deleting a card** removes its number, PIN and links; the number can be added again, as a new card with `AccessEverywhere`.
- **Reacting to it** with a rule: type 43 in `rule-types.md`.

**A change without `PinCodeHash` erases the PIN**, with `ErrorCode` 1. A card that needed its PIN then opens without it, and a PIN code stops working. Tested on 2026.1; the code of 2025.2 is the same. The hashes can't be read, so nobody but the owner of the PIN can put it back. Always send `PinCodeHash: ""`, and compare `IsPinSet` after the change.

## Safety

Anything that adds a way in is a security change: a card or PIN with `AccessEverywhere`, a link, a longer validity or a re-enabled card. Changes to real cards, links and the reader need the user's explicit yes. **A new card gets `AccessEverywhere` at once** (tested below), so it opens every reader from the moment it is added. A TEST card may therefore only be added:
- **without a PIN.** A Wiegand reader can have a keypad, and a PIN card with `AccessEverywhere` would open the door with that PIN.
- **with a random card-number hash** no physical card has.
- **with a validity of today only**, not the app's `MinValue`/`MaxValue`. It can't be shorter than the day, so it is no substitute for the next point.
- **checked right after adding.** Clear `AccessEverywhere` and set `Disabled` at once, read the flags back, and delete it at the end.

## Tested on a TEST card (2026-12-13)

All on one card "TEST karta", added with a random 128-hex-digit card hash, no PIN and one hour of validity; the existing reader and plan for the link. Each request answered `ErrorCode` 1.

1. **Add:** `MessageAddAccessCardRequest {Name, CardCodeHash, ValidFromUtc, ValidToUtc}` without `PinCodeHash` → `MessageAddAccessCardResponse` with the new card: `Properties` **2 (`AccessEverywhere`)**, no user, `AddedOnTUtc` now, the validity as sent.
2. **Change:** `MessageUpdateAccessCardRequest {AccessCard: <the whole card as read, Properties: 1>}` → read back with `Properties` 1 (`Disabled` only), everything else unchanged. It was sent without `PinCodeHash`, which was harmless only because this card had no PIN: send `PinCodeHash: ""`.
3. **Link:** `MessageUpdateWeekPlanAndCardRequest {AddWeekPlanAndCard: [{DeviceId: <reader>, PlanId: <plan>, CardId: <card>}]}` → the link appeared (read with -1 wildcards); the same with `RemoveWeekPlanAndCard` took it away.
4. **Delete:** `MessageDeleteAccessCardRequest {CardId}` → the card stays in the list with `Properties` 5 (`Disabled` + `DeletedCard`), and the Core cleared its validity. Deleted cards can't be removed from the list.

Afterwards readers, plans, links and every other card were unchanged, and the access log had no entry for the TEST card. `access.mjs` now reads links with -1.
