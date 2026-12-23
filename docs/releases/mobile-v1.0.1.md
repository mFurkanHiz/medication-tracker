# mobile-v1.0.1: the first mobile release

Tagged on 2026-12-23 at `c495e70` on `main`. This build was installed on the owner's
phone on 2026-12-22 and the last device checks ran on it. Every later commit up to this
release changes documentation only (`git diff c495e70 -- apps/` is empty). The owner
decided on 2026-12-23 to release it ("1. A, 2. A").

## Why it exists

ADR 0015 moved the offline mobile client past V1. `v1.0.1` (2026-10-08) was therefore a
web release with mobile infrastructure in place, and it did not include the client. This
release delivers that client afterwards. Acceptance rows 28 and 29 are `DONE` as of this
release (ADR 0015 addendum). The record of `v1.0.1` stays as it was.

## Number and parity (ADR 0017)

`apps/mobile/app.json` says `1.0.1`. The phone understands what the server at `main`
sends; that server reports `1.0.1` on `GET /api/version`. Since the `v1.0.1` tag, every
server change has been one the phone needs:
- PR #64: an add-stock key, and retiring a box already in that state is a no-op;
- PR #66: a replayed restart or lend answers with the first result, and assigning a box
  to its current owner writes nothing;
- PR #67: an optional client id and key on the three create endpoints;
- PR #68: a `versions` list under each workspace plan.

A phone at this release therefore needs a server at `060d093` or later. The deployed
server, the project's single test environment (ADR 0018), has been there since
2026-10-10.

**Where this departs from ADR 0017.**
- **The version number.** Under rule 5, the contract additions of PR #67 and #68 make
  a MINOR change, so the server would have been `v1.1.0` and this release
  `mobile-v1.1.0`. The server was not re-versioned at the time, and the owner chose
  the name `mobile-v1.0.1`. *(Closed for the server on 2026-12-23: `VERSION` became
  `1.1.0`, see `docs/releases/v1.1.0.md`. The phone keeps `1.0.1` until parity is
  complete.)*
- **Parity.** Rule 3's parity claim is not complete. Editing people, medicines and
  plans, archiving and restoring, count and stock-source corrections, and plan deletion
  are still web-only (see *Known limits*).

## Install

The only channel is a release APK installed over USB from the owner's computer
(`docs/mobile-device-install.md`). There is no store listing, no EAS build and no
internal distribution.

## What the phone does

- **Six tabs: Today, Stock, Plans, People, History, Reports.** Each is a cached snapshot
  in SQLite (on-device schema v8) and renders with no network.
- **Recording a dose and every everyday command works offline.** These go through a
  durable outbox:
  - pause and resume, end and restart a plan;
  - add stock, set or clear the active box, mark a box lost or disposed and bring it back;
  - edit a box's details, assign it to a person, lend it and mark it returned;
  - count stock;
  - create a person, a medicine or a plan.

  A resend never doubles an effect. Doses, add stock, count and the three creates carry
  the server's idempotency key. For the other commands the server treats a repeat as a
  no-op or replays its first answer, and the phone reads the remaining refusals
  ("already done") as success.
- **Reports and export are the server's.** The phone never computes a report itself.
- **Local reminders follow the server's governing-version rule.** A repeating trigger is
  used for an open-ended daily or weekly plan in the device's zone. Every other plan gets
  a bounded run of exact instants.
- **Reminders recover.**
  - **After an app update** they recover by themselves.
  - **After a reboot** (PR #72) they recover by themselves when the phone lets the app
    start at boot. On EMUI's default setting they come back when the app is next opened.
  - **After a force stop** (PR #73) they come back when the app is next opened; Android
    runs nothing of a force-stopped app until then.
  - Duplicates left by older builds are cleared (PR #74).
- **On Huawei, Honor, Xiaomi, Redmi, POCO, Oppo, Realme, OnePlus, vivo and iQOO,** Today shows a
  one-time note naming the auto-launch setting that keeps reminders after a restart
  (PR #76).

## Verified on a device

The device was a Huawei SNE-LX1 (EMUI 12, Android 10). Details are in
`docs/v1-progress.md`, *Device evidence*. Only the 2026-12-22 checks ran on `c495e70`
itself. The others ran on earlier builds:
- 2026-10-12: the 1.0.0-era install;
- reboot: the PR #72 build;
- force stop: the PR #73 build.

Each of those builds already carried the fix its check verified.
- **2026-10-12:** a dose recorded offline survived `am force-stop` and synced once. A
  reminder fired on the minute, and fired under forced Doze.
- **2026-12-21, reboot:** with auto-launch off, reminders came back on the next open.
  With it on, they came back without the app being opened.
- **2026-12-21, force stop:** reminders came back on the next open.
- **2026-12-22, app update:** the alarms kept their identifiers.
- **2026-12-22, permission:** revoking it emptied the alarms and showed
  `Hatırlatıcılar kapalı`. Re-granting it re-armed them.
- **2026-12-22, time zone:** after a change from Istanbul to London, reminders kept
  their Istanbul minute.
- **2026-12-22, DST, offline:** with no network, a 02:05 London reminder fired at 02:05
  BST on the day the clocks changed.

## Known limits

- **No `SCHEDULE_EXACT_ALARM`.** Android may defer a reminder under Doze. Android 12 and
  later have not been seen on a device.
- **Not run on the device:** replaying the same key after a lost response, and a
  server conflict. Both rest on the API's tests.
- **No reminder for a plan with only a named period** ("morning"). The product does not
  invent an hour.
- **The first reminder after a time-zone change can fire at the old moment** if the app
  is not opened in between.
- **Still on the web only:** editing a person's name, a medicine's definition, or a
  plan's dose and schedule; archiving and restoring; correcting a count or a dose's stock
  source; deleting a plan. See `docs/mobile-resume-plan.md`.
- **Still deferred:** the mobile accessibility audit and the mobile secure-storage
  review, which are the mobile halves of rows 34 and 37.

## Migrations

None on the server beyond `v1.0.1`'s eighteen. On the device, schemas 1 to 8 upgrade in
place; `pnpm check:mobile-migration` proves this on every commit.
