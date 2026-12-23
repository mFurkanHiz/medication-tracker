# mobile-v1.2.0: the phone at parity with the server

Tagged on 2026-12-24 at `00823b3` on `main`. The release APK built from that tree was
installed on the owner's phone and checked there the same night. The number comes from
ADR 0017 rule 2: the phone now understands everything the `v1.2.0` server sends. The
Inspector chose this number over the planned `mobile-v1.1.0` on 2026-12-24. The planned
name predated the server's move to `1.2.0`, which part 11 itself needed.

## Number and parity (ADR 0017)

`apps/mobile/app.json` says `1.2.0`, and so does the About line. A phone at this release
needs a server at `0d0b642` or later. Before that commit, `/activity` lists no
allocations, so the phone offers no stock-source correction. The deployed server, the
single test environment (ADR 0018), reports `1.2.0`.

The parity list in `docs/mobile-resume-plan.md` is empty for the phone's screens. One
shortcut differs, and it is not a missing capability:
- **The shortcut.** Right after a dose is recorded, the web's Today screen offers
  "Correct the stock source" for it.
- **Why the phone has no such shortcut.** The phone records a dose offline. Until it
  syncs, the server has not chosen a stock source for the dose, so there is nothing to
  correct yet.
- **Where the phone offers it.** Once the dose has synced, History offers the same
  correction.

Both clients list the newest 20 accepted counts, which is the endpoint's default.

## What changed since mobile-v1.0.1

Everything the web decides about existing records is now on the phone and works
offline. Each change goes through the outbox, and a resend never doubles an effect.
- **Part 9 (PR #80):** edit a person's name and a medicine's definition; archive and
  restore people and medicines.
- **Part 10 (PR #82):**
  - **Plan edits:** edit a plan's dose and schedule as a new effective-dated version. An
    untouched save sends nothing.
  - **Plan deletion:** delete a plan made by mistake. Its recorded doses stay in History.
- **Part 11 (PR #84):**
  - **Count correction:** correct an accepted count as a new revision. Only the rows that
    changed are sent.
  - **Stock-source correction:** move a recorded dose's stock source to another box, or
    to the loose stock. The total does not change.
  - **Dialog buttons:** Android dialog buttons keep their translated case ("Planı sil",
    not "PLANI SIL").
- **PR #85:**
  - **Expo:** SDK 57 patch updates.
  - **Overrides:** the minimatch override for the fingerprint tool. The fingerprint hash
    is unchanged.
- **PR #86:**
  - **Amounts:** an amount with a plain fraction is written with a space, so 7/5 shows as
    `1 2/5`. Before, it showed as `12/5`.
  - **Pre-filled fields:** the add-stock and dose sheets fill their fields with text
    that reads back as the same amount.
  - **Reminders:** a reminder that was already armed picks up the new wording, because
    its signature now includes the medicine, dose and person.

The on-device schema goes from v8 to v11. Every step upgrades in place, and
`pnpm check:mobile-migration` proves that on every commit.

## Verified on a device

The device was a Huawei SNE-LX1 (EMUI 12, Android 10). Only synthetic records were used,
and they were archived afterwards. Each check took under 30 minutes.
- **2026-12-23, part 9** (11 minutes, `f472c3d`):
  - People and medicines edited, archived and restored through the outbox, then
    synced (details in `docs/mobile-resume-plan.md`).
- **2026-12-23, part 10** (9 minutes):
  - **Edit:** a plan's dose edited offline from 1/2 to 1 1/2, then synced.
  - **Untouched save:** an untouched save on a past plan queued nothing.
  - **Delete:** a plan deleted offline. Its alarm was gone after the sync.
- **2026-12-24, part 11** (13 minutes, `e4fbac5`, the PR #85 build):
  - **Count correction:** a count of 4 → 3½ was corrected to 3 offline. It synced as
    revision 2.
  - **Stock-source correction:** a dose was moved from Box 1 to Box 2 offline. The stock
    moved at once, the total stayed the same, and History listed the dose under Box 2
    after the sync.
  - **Dialog buttons:** the dialog buttons read "Vazgeç" and "Planı sil".
- **2026-12-24, this release** (3 minutes, the `00823b3` tree):
  - **Version:** About reads `v1.2.0`.
  - **Pre-filled field:** the add-stock sheet fills the capacity as `1 2/5`. On the
    part 11 build it filled `12/5`, which would have saved 2.4.
  - **Reminders:** the three existing reminders stayed armed at their minutes.

## Known limits

- **No `SCHEDULE_EXACT_ALARM`.** Android may defer a reminder under Doze. Android 12 and
  later have not been seen on a device.
- **The language is not saved.** The app starts in Turkish until EN is tapped, and
  reminder text uses the language of the last full rebuild.
- **Concurrent edits:** two edits of the same record from two devices are both accepted,
  and the last one wins. Using If-Match is in the Backlog.
- **Still deferred:** the mobile accessibility audit and the mobile secure-storage
  review, which are the mobile halves of rows 34 and 37.

## Migrations

None on the server beyond `v1.2.0`. On the device, schemas 1 to 11 upgrade in place.
