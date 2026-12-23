# Mobile resume plan

The mobile client was deferred past V1 with its infrastructure kept (ADR 0015). The owner
has set the order: finish the Sprint 7 slices, then resume mobile, then later features.
This is the hand-over for whoever picks the phone up: what exists, what the server now has
that the phone does not, and the order to close the gap. **No mobile code is written by
this plan.**

## What exists

- Expo React Native app under `apps/mobile`: `SignInScreen`, `TodayScreen`,
  `DoseDetailsSheet`; SQLite with an on-device schema (`SCHEMA_VERSION = 2`) and an
  outbox for offline recording; local reminders scheduled from plans
  (`src/notifications/reminders.ts`) for the `Daily`, `SelectedWeekdays` and `EveryNDays`
  patterns; snapshot of the workspace and the Today list (`src/data/snapshot.ts`).
- CI runs `pnpm typecheck:mobile` and `pnpm check:mobile-migration` on every commit, and
  `MobileContractTests` on the server pins the fields the phone reads from `/workspace`
  and `/today`.
- **Release channel, decided by the owner on 2026-10-05:** the owner's Android phone over
  USB from the owner's own computer, no EAS Build (it has a quota). The runbook is
  `docs/mobile-device-install.md`; a cloud session cannot do that step, a session on the
  owner's computer does. No store listing and no internal distribution: the app reaches
  the phones somebody plugs into a computer with this repository on it.

## What the server gained in Sprint 7 that the phone does not know

Ordered by what would be wrong on the phone, not by size.

1. **The governing-version rule changed** (PR #52). A day is governed by the latest
   version that had started, provided it has not ended — no longer by the highest
   version covering the day. The phone's local due computation and reminder scheduling
   must mirror this exactly, or a plan the household ended on the web keeps reminding on
   the phone. `ScheduledSlots.Governing` and `PlanEndTests` are the reference.
2. **Two new recurrence patterns** (PR #54): `DayOfMonth` and `EveryNMonths`, with the
   month's last day as the clamp. The phone's `pattern` type, its SQLite plan table
   (`day_of_month`, `interval_months`) and `upcomingInstants` need them; Expo's date
   triggers cover monthly instants the same way `EveryNDays` is handled today.
3. **`conflicts` on Today rows** (PR #55, ADR 0016). An array, empty when nothing
   matched; the phone should render it in red with the same attribution line and never
   block. Until it does, the field is additive and the contract test is unaffected.
4. **Ended and restarted plans** (PR #52). `effectiveTo` set in the past means ended;
   a later version with a future `effectiveFrom` means restarted. The phone already
   stores both dates; the rule in (1) is what makes them mean the right thing.
5. **Fields the phone has no surface for yet**: box labels, coverage, the expected end
   date, do-not-take-with tags on the definition. Inventory and refill settings are not
   on the phone; nothing to do until they are.

## Still missing from V1's point of view

Rows 28 and 29 were deferred past V1 (ADR 0015). They were delivered afterwards, run on
the owner's phone and released as `mobile-v1.0.1`; on 2026-12-23 they became `DONE`
(ADR 0015 addendum).

## The order

0. **The release channel** — answered on 2026-10-05: USB from the owner's computer, per
   `docs/mobile-device-install.md`. The install itself is the first thing a session on
   that computer does; until it has run, nothing below has reached a phone.
1. **Schema v3** — done, PR #58: `day_of_month`, `interval_months`, `conflicts`; the
   on-device migration check upgrades frozen v1 and v2 fixtures and asserts the defaults.
2. **Due-day rule alignment** — done, PR #58: `src/notifications/schedule.ts` mirrors
   `RecurrenceRule` and the governing rule; `schedule.test.ts` takes its cases from
   `PlanEndTests` and `MonthlyRecurrenceTests` (20 tests, `pnpm test:mobile` in CI).
3. **Today renders `conflicts`** — done, PR #58, in red with the matched words and whose
   tag it was, never blocking; `MobileContractTests` pins `conflicts`, `dayOfMonth` and
   `intervalMonths`.
4. **Reminders** — done, PR #58: a repeating OS trigger only for a started, open-ended
   daily or weekly version; an end date, a future start, every-N-days and the monthly
   patterns are bounded runs of exact instants. A plan ended on the web no longer keeps
   reminding on the phone.
5. **Physical-device acceptance** (rows 28, 29) — done, 2026-10-12 and 2026-12-21/22, on
   the owner's Android 10 phone: offline recording, sync, reboot, force stop, app update,
   permission revocation, time-zone change, DST and Doze (`docs/v1-progress.md`,
   *Device evidence*).
6. **Version**: the app reports `1.0.1` (its `app.json`) since the `v1.0.1` cut, meaning it
   understands everything the `v1.0.1` server sends for the screens it has. The
   `mobile-v1.0.1` tag is created when a build has been verified on the owner's device —
   done 2026-12-23, on `c495e70`, the build installed and tested on the phone
   (`docs/releases/mobile-v1.0.1.md`). The server became `v1.1.0` on 2026-12-23: the
   additions the phone needed (PRs #64 to #68) are a MINOR change under ADR 0017
   (`docs/releases/v1.1.0.md`). The phone stays at `1.0.1` until the parity list below is
   empty for its screens. That happened with part 11, which needs the `v1.2.0` server:
   since PR #86 the app reports `1.2.0`, and the release is tagged `mobile-v1.2.0` at
   `00823b3`, the build checked on the device on 2026-12-24 (ADR 0017 rule 2: the number
   is the server version it is at parity with; `docs/releases/mobile-v1.2.0.md`).
   Then the plans, stock, people and history surfaces, and later reports, export and
   counting, as their own slices — the owner's priority is closing the gap to the web.

## Progress after the resume

- PR #58: schema v3, the server's due-day rule, the monthly patterns, `conflicts` on
  Today, reminders that stop at a version's end.
- PR #61: the app reports `1.0.1`.
- PR #62: a three-tab bar; read-only **Stock** (boxes with name, state, remaining, expiry,
  holder, active-box and coverage badges, loose amount) and **Plans** (grouped by person,
  schedule in the web's words, status, dates, past plans); schema v4. Nothing seen on a
  device yet.
- PR #63: a five-tab bar; read-only **People** (active people with their plan count and a
  paused badge, archived people below) and **History** (the server's activity feed cached
  in a new `activity_entries` table — stock movements in the web's words with the box,
  reason and signed amount; recorded doses with outcome, untracked-source and lateness
  badges; stock-source corrections — plus, above them all, the doses this device recorded
  and the server has not acknowledged yet); schema v5. Still nothing seen on a device.
- PR #64: the phone's first commands besides a dose, through the outbox so they work
  offline — pause and resume a plan, add stock, make a box the active one, mark a box
  lost or disposed. A new `commands` queue (schema v6) sent in creation order together
  with the doses; each command's effect is applied to the cached snapshot at once and
  re-applied after every refresh until the server has it; a refusal is shown with its
  reason and dismissed, never retried forever. The server's add-stock endpoint gained an
  idempotency key (replayed through the sync receipts), and retiring a box twice is one
  decision. Still nothing seen on a device.
- PR #65: a sixth tab, **Reports** — the web's screen, read from the server (the phone
  never computes a report itself, so the two clients cannot disagree), with the period
  selector, the per-person-and-medicine tallies, the household total, the inventory rows
  with their low-stock and refill-gap badges, and the last answer cached and shown with
  its time when the server cannot be reached; **export** hands the server's JSON file,
  under the server's name, to the share sheet; **counting** is a sheet on the Stock
  screen (one number per medicine, or box by box), queued as a command with the server's
  idempotency key and applied to the cached stock at once. Past counts and corrections
  stay on the web. Still nothing seen on a device.
- PR #66: the remaining box and plan decisions, through the outbox — end and restart a
  plan (a date, today offered), clear the active box, bring a lost box back, edit a box's
  name, expiry, coverage, lot number, storage place and note, assign a box to a person,
  lend it and mark it returned. Schema v7 caches the owner, the loan and the details the
  edit sheet must send back whole. On the server a replayed restart answers with the
  restarted version, the same owner twice writes no second event, and a loan replayed to
  the borrower who already holds it answers with that loan; a reinstated box reinstated
  again and a returned loan returned again stay refusals on the web and are read as
  "already done" by the phone. Still nothing seen on a device.
- **Where this leaves parity.** Everything the web can *decide* about existing people,
  medicines, boxes and plans is on the phone, offline, and so is *creating* a person, a
  medicine or a plan (PR #67: the phone chooses the id, the three create endpoints take
  an idempotency key, a second send answers with the first create). What the web can do
  and the phone still cannot: **edit** a person's name, a medicine's definition
  (strength, cautions, tags, coverage default) or a plan's dose and schedule; archive and
  restore people and medicines; correct an accepted count (revisions) and a dose's stock
  source (allocation corrections); delete a plan made by mistake. The medicine sheet
  asks the everyday fields only; cautions and tags are the web's larger form, once the
  medicine has synced.
- **Sprint 8, 2026-12-23:** a person's name and a medicine's definition can be edited
  on the phone, and people and medicines archived and restored, through the outbox.
  - **What the medicine sheet sends.** It shows the add sheet's fields (name, form,
    strength, usual box size, coverage). Everything else (brand, manufacturer,
    ingredients, category, tags, notes, the five cautions, do-not-take-with tags) goes
    back exactly as cached, because the server replaces the whole definition.
  - **Schema v9** caches those fields. A row the phone has not refreshed since the
    upgrade has no form, and the sheet refuses to edit it until the next sync, so blanks
    never overwrite real cautions.
  - **The unit.** It is kept while the form is unchanged; on a form change the server
    derives it.
  - **The box size** is seeded as exact text ("1/2", "1 2/5") so an unedited size goes
    back as the same pair.
  - **Archive** asks first, with the web's message. It pauses the plans and clears their
    due doses on the phone, as the server's cascade does.
  - **Restore** does not ask, and leaves the plans paused.
  - **A plan whose person or medicine is archived** shows the web's "restore first" text
    in place of pause/resume.
  - **On the server**, archiving what is already archived, restoring a medicine that is
    not archived, and a definition save that changes nothing are now no-ops. They write
    no event and do not move the archive date, so a replay after a lost answer leaves no
    trace.
  - **Tests.** `MobileContractTests` pins the replays and that a definition sent back
    whole from the workspace changes nothing.
  - **Seen on a device, 2026-12-23, 11 minutes** (Huawei SNE-LX1, Android 10). The build
    was main f472c3d, installed over 1.0.1; the v8 to v9 upgrade and the first sync were
    clean. Data used: a new synthetic person and a new synthetic medicine, Sachet, box
    size 1 2/5.
    - Offline rename, edit and archive showed at once, each with its queued line;
      archive asked first in the web's words.
    - After the network came back, the sync drained the queue and the server returned
      every change.
    - Online restore needed no confirmation.
    - The edit sheet seeded the box size as `1 2/5` (the display form would have read
      `12/5`), and the server sent 1 2/5 back after the round trip.
    - Found: the unit shows untranslated (`0 sachet`). This predates part 9 and affects
      the web too; it is in the Backlog.
- **Sprint 8, part 10, 2026-12-23:** a plan's dose and schedule can be edited on the
  phone, and a plan made by mistake deleted, through the outbox.
  - **The edit sheet** shows the add sheet's schedule, timing, meal and date cards (now a
    shared `PlanFields`), seeded from the current version; the dose as exact text, so
    1/2 goes back as 1/2. The person and medicine are shown, not offered: the phone does
    not reassign a plan. The start defaults to today (or the version's later start), as
    on the web, and may not be cleared: a version with no start would govern every past
    day. A start before the current version's is refused, as the server does.
  - **Schema v10** caches the minimum gap and the instructions, which the server's PUT
    would drop if omitted, and sends them back exactly as cached. Both may be null, so
    `details_cached` says whether they are on the phone; a row not refreshed since the
    upgrade cannot be edited until the next sync.
  - **On the phone** an edit appends a version as a restart does: the old one goes to
    the history, the new one waits under `pending:<plan>:<n>` (one id per version, so two
    queued appends both remind in their own span), the pause rides forward, and the
    scheduled due rows from the new start that nothing recorded are dropped; the
    as-needed row stays, since the server takes an as-needed dose against an older
    version and Today offers the dose only through that row. An edit that equals the
    cached version is skipped, so re-applying it after a refresh stacks nothing.
  - **A Save that changes nothing but the start queues nothing.** The start defaults to
    today, so an untouched form for a plan that started earlier differs from the cached
    version in the start alone, and the server, which counts the start, would append a
    version from today: today's doses would hide until the sync, then a dose already
    recorded under the old version would show as due again. Only a body identical to
    the latest version, start included, is a no-op on the server.
  - **The exact time and a part of the day:** the phone, like the web, sends a time
    only when no part of the day is chosen, so editing a plan made through the API with
    both keeps the part of the day and drops the time. `MobileContractTests` pins it.
  - **Delete** asks first, in the web dialog's words, on every card, current and past.
    It drops the plan, its history and its due rows locally; recorded doses stay.
  - **On the server**, a plan save that changes nothing appends no version and writes no
    event, and deleting a deleted plan is a 204 with no event; an unknown plan is still
    a 404. An edit may now point only at this household's person and medicine (archived
    ones allowed), as a create may: the PUT did not check before.
  - **Deploy the server first:** a phone build against the old server appends a
    duplicate version on a replayed edit and shows a replayed delete as refused.
  - **Tests.** `MobileContractTests` pins both replays, the hidden details surviving a
    body sent back whole from the workspace, and the household check.
  - Open for the owner: an edit sends the device's zone, as the web sends the viewer's;
    every-N-days and every-N-months re-anchor on the edit's start (web parity).
  - **Seen on a device, 2026-12-23, 9 minutes.** The build was main 647952e; the v9 to
    v10 upgrade and the first sync were clean. A synthetic plan was made: 1/2 sachet,
    every day at 23:30.
    - Offline, the edit sheet seeded the dose as `1/2`. Changing it to `1 1/2` showed
      at once as 1½ with its queued line, and the server returned 1½ after the sync.
    - Offline, an untouched Save on a plan that started on 12 Oct queued nothing. The
      queue held only the test edit.
    - Offline delete asked first in the web's words and removed the card. After the
      sync the plan did not come back, and its 23:30 reminder was gone from the
      alarms.
    - Found: Android capitalises the dialog's button as `PLANI SIL`, not `PLANI SİL`.
      This is cosmetic and is in the Backlog.
- **Sprint 8, part 11, 2026-12-23:** an accepted count and a dose's stock source can be
  corrected on the phone, through the outbox, and Android dialog buttons keep their
  translated case.
  - **Dialog buttons.** Android upper-cased alert buttons in the device's locale, not the
    app's, so "Planı sil" read `PLANI SIL`. A config plugin
    (`apps/mobile/plugins/with-alert-buttons-as-written.js`, registered in `app.json`)
    gives the dialog theme buttons with `textAllCaps` off, in both the app and the
    framework attribute; the buttons now read as translated. It is applied at
    `expo prebuild`, so a checkout that already has `android/` needs
    `npx expo prebuild --platform android` once. A unit test pins the styles, that the
    plugin is idempotent on its own output, and that it is registered.
  - **Past counts.** Every sync caches the server's newest 20 counts in `snapshot_meta`
    (no schema change); when only that read fails, the refresh still lands and the last
    list stays. The counting sheet lists them below the form, in the web's words: the
    time, the revision badge, "a newer revision exists", and each row's before → counted
    with the difference or "count matched".
  - **Correcting a count.** Only the newest link of a chain offers "Correct". The form is
    prefilled with what was recorded, as exact text, and only with what the sheet shows:
    a box line while the box is still sealed or opened, a whole line unless the same
    count counted that medicine box by box. Anything else is left out and the sheet says
    so. (The web prefills hidden rows too; a separate fix.) The correction is queued as
    `inventory.revise` with its key in the body and applied to the stock like a count. A
    correction queued here has no id yet, so its count shows as waiting and cannot be
    corrected again until it syncs.
  - **Someone else corrected first:** the server refuses with `stale_revision`, shown
    in the web's words; the next refresh brings the newer link. A resend after a lost
    answer is answered as the same revision, even after a third party revised it:
    the receipt is read before the stale check. No server change; `MobileContractTests`
    pins it.
  - **A dose's stock source.** History offers "Correct the stock source" on a dose that
    drew on tracked stock. The sheet (the web dialog's fields) lists the dose's
    allocations, the boxes it may move to (sealed or opened, not in someone else's
    hands; one too small is shown disabled) and the loose stock, and a reason. The
    phone refuses what the server would: no box, the same source, a target that does
    not hold the whole amount (compared exactly). Queued as `allocation.correct`; the
    phone moves the amount between the two boxes at once and leaves the total alone,
    then shows the dose as waiting.
  - **Schema v11** caches each listed dose's active allocations
    (`activity_allocations`, empty until the next sync after the upgrade). The queued
    move replaces the row with a `pending:` one, so applying it again moves nothing;
    once the server has made the correction, the feed lists the replacement instead.
  - **On the server**, `/activity` lists each dose's active allocations. A correction
    sent again finds its allocation superseded by an active one on the requested
    source and is answered as made (`replayed: true`), with nothing written; a box
    marked lost since does not change that. A different source asked for on a
    superseded allocation is still refused as `allocation_not_active`. A correction
    reason or a count note longer than the ledger's 200 characters is now a 400, not a
    500 that a phone would retry forever. `MobileContractTests` pins all of it.
  - **Deploy the server first:** an older server lists no allocations, so the phone
    offers no correction; with allocations but no replay rule, a resend after a lost
    answer would show as refused.
  - **Tests.** Unit tests for the seed, the delta, the correction request, the refusal
    codes and both new kinds; a Node SQLite test for the two local effects (applied
    twice, and over a refresh before and after the server made the correction).
  - **Device check passed on 2026-12-24, 00:06–00:19 (13 minutes)**, build e4fbac5
    (main 0d0b642 plus the dependency update of PR #85), synthetic records only,
    archived afterwards. The upgrade to schema v11 and the first sync were clean. Two
    sachet boxes were added to the synthetic medicine. A count of 4 → 3½ was saved
    online and listed under past counts with a Correct button. Offline, it was
    corrected to 3 ("Correction: 1 row · waiting to sync"), and after the network came
    back it synced as revision 2, with the first count marked as having a newer
    revision. A dose drawn from Box 1 was moved to Box 2 offline: History showed the
    move waiting and the stock moved at once (Box 1 2/2, Box 2 1/2, total unchanged).
    After the sync, History listed the dose under Box 2. The plan-delete dialog's
    buttons read "Vazgeç" and "Planı sil", in their written case. The phone was left on
    the home screen with Wi-Fi, mobile data and automatic time on, and with only the
    three existing reminders armed.
  - **Found there, fixed in PR #86:** an amount with a plain fraction was written with
    no space, so 7/5 showed as `12/5`. The add-stock sheet put that text into its
    capacity field and would have saved 12/5. The dose sheet put `½` into its amount
    field, which the parser cannot read. Both clients now write `1 2/5`. Both sheets fill
    their fields with typeable text. A reminder's signature now includes its words, so
    an armed alarm picks up the new text.
- **Still web-only:** nothing the web decides about existing records. One shortcut
  differs: right after a dose is recorded, the web's Today screen offers "Correct the
  stock source" for it. The phone records a dose offline, so the server has not yet
  chosen the dose's stock source, and there is nothing to correct. Once the dose has
  synced, the same correction is offered in History. Both clients list the newest 20
  accepted counts (the endpoint's default), so older counts are not a gap between them.

## Known gap, closed (PR #68)

The workspace used to send each plan's latest version only. The server's rule gives a
day to the highest-numbered version that had started by then, so an edit dated in the
future left the *previous* version governing until the new one started — and the phone
did not have it, so its local reminders for those in-between days were missing. Since
PR #68 the workspace lists every version under each plan, the phone keeps them (schema
v8) and applies the same rule itself (`governedVersions`, a port of
`ScheduledSlots.Governing`), so the earlier version reminds until the day before the new
one starts. The Today list was always the server's and was never wrong.
