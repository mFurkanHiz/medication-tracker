using System.Net.Http.Json;
using System.Net;
using System.Text.Json;
using MedicationTracker.Api.Modules.Administrations;
using MedicationTracker.Api.Modules.Audit;
using Microsoft.EntityFrameworkCore;

namespace MedicationTracker.Api.Tests;

/// <summary>
/// The server contract an offline mobile client reads.
/// </summary>
/// <remarks>
/// <para>
/// The owner deferred mobile feature code to a version after V1 and kept the mobile
/// infrastructure, with server work to continue "mobile-compatible". This file is what
/// makes that phrase mean something. Compatibility that nobody checks is not a plan, it
/// is a hope, and the thing hoping is a client that is not being written and therefore
/// cannot complain.
/// </para>
/// <para>
/// A deferred client is the worst kind of consumer to break. While it is being written
/// a dropped field is a failing build on somebody's screen. While it is deferred the same
/// drop is silent for months, and the cost lands on whoever finally picks the work up —
/// as server work they did not budget for, discovered after the mobile estimate was given.
/// </para>
/// <para>
/// So these tests pin the field set the phone consumes: the two reads the Expo client
/// already makes (<c>/workspace</c> and <c>/today</c>), plus the fields the deferred
/// slices will need, which the server already sends and the web already uses.
/// </para>
/// <para>
/// They assert <b>presence and type, not exhaustiveness</b>. Adding a field must stay
/// free — an additive change breaks no client. Removing or renaming one is what fails
/// here, and failing here is the point: the fix is either to keep the field or to change
/// this list deliberately, having decided what it costs the phone.
/// </para>
/// <para>All data is synthetic.</para>
/// </remarks>
public sealed class MobileContractTests
{
    /// <summary>
    /// Every field the phone's Today screen needs, including the deferred slices'.
    /// </summary>
    /// <remarks>
    /// The first block is already stored in the device's <c>due_doses</c> table. The
    /// second is what the deferred caution-notes and minimum-gap slices will read — kept
    /// here rather than added later, because the reason the server grew them (Sprint 3)
    /// applies to whoever is holding the box, not to whichever screen they are holding.
    /// </remarks>
    private static readonly string[] TodayRowFields =
    [
        "planId", "planVersionId", "personId", "medicationDefinitionId",
        "dose", "kind", "localTime", "dayPeriod", "mealRelation",
        "scheduledFor", "hasEnoughStock", "recordedOutcome", "recordedAdministrationId",

        "cautions", "minimumIntervalMinutes", "lastTakenAt", "nextDoseAllowedFrom",

        // Read since mobile schema v3: the "do not take with" warnings (ADR 0016).
        "conflicts",
    ];

    /// <summary>Every field the phone's cached plan row needs.</summary>
    private static readonly string[] WorkspacePlanFields =
    [
        "id", "versionId", "personId", "medicationDefinitionId", "dose", "kind",
        "pattern", "weekdayMask", "intervalDays", "effectiveFrom", "effectiveTo",
        "localTime", "timeZoneId", "dayPeriod", "mealRelation", "isPaused",

        // Read since mobile schema v10: the plan edit sheet sends both back whole.
        "minimumIntervalMinutes", "instructions",

        // Read since mobile schema v3: the monthly patterns of server Sprint 7.
        "dayOfMonth", "intervalMonths",

        // Read since mobile schema v8: every version, for the governing-version rule.
        "versionNumber", "versions",
    ];

    /// <summary>Every field the phone's cached plan-version row needs (mobile schema v8).</summary>
    private static readonly string[] WorkspacePlanVersionFields =
    [
        "versionId", "versionNumber", "dose", "kind", "pattern", "weekdayMask", "intervalDays",
        "dayOfMonth", "intervalMonths", "effectiveFrom", "effectiveTo", "localTime", "timeZoneId",
        "dayPeriod", "mealRelation", "isPaused",
    ];

    /// <summary>Every field the phone's cached medication row needs.</summary>
    private static readonly string[] WorkspaceMedicationFields =
    [
        "id", "name", "strength", "unit", "isArchived",
        "total", "packageCount", "packages", "cautions", "notes",

        // Read since mobile schema v4, for the Stock screen.
        "coverage",

        // Read since mobile schema v6, to offer the box size when stock is added.
        "defaultPackageCapacity",

        // Read since mobile schema v9: the edit sheet sends every detail back whole.
        "form", "brand", "manufacturer", "activeIngredients", "category", "tags", "doNotTakeWithTags",
    ];

    /// <summary>Every field the phone's cached box row needs (mobile schema v4).</summary>
    private static readonly string[] WorkspacePackageFields =
    [
        "id", "ordinal", "label", "state", "isEmpty", "nominalCapacity", "remaining", "unit",
        "expiresOn", "ownerPersonId", "holderPersonId", "isPinned", "coverage",

        // Read since mobile schema v7: the edit sheet sends every detail back whole.
        "acquiredOn", "lotNumber", "barcode", "source", "storageLocation", "note",
    ];

    [PostgreSqlFact]
    public async Task The_today_row_still_carries_every_field_the_phone_reads()
    {
        await using var harness = new ApiTestHarness();
        var (client, household) = await harness.NewHouseholdAsync();
        var (person, definition) = await SyntheticHouseholdAsync(client, household);

        await PlanAsync(client, household, person, definition);

        var today = await client.GetOk($"/api/households/{household}/today");
        var row = today.GetProperty("due").EnumerateArray().Single();

        AssertEveryFieldPresent(row, TodayRowFields);

        // The dose is a numerator/denominator pair all the way to the client, never a
        // decimal. Half a tablet is 1/2, and no device may be handed 0.5 to round.
        var dose = row.GetProperty("dose");
        Assert.Equal(1, dose.GetProperty("numerator").GetInt32());
        Assert.Equal(2, dose.GetProperty("denominator").GetInt32());
    }

    [PostgreSqlFact]
    public async Task The_workspace_still_carries_every_field_the_phone_caches()
    {
        await using var harness = new ApiTestHarness();
        var (client, household) = await harness.NewHouseholdAsync();
        var (person, definition) = await SyntheticHouseholdAsync(client, household);

        await PlanAsync(client, household, person, definition);

        var workspace = await client.GetOk($"/api/households/{household}/workspace");

        AssertEveryFieldPresent(
            workspace.GetProperty("plans").EnumerateArray().Single(), WorkspacePlanFields);
        var medication = workspace.GetProperty("medications").EnumerateArray().Single();
        AssertEveryFieldPresent(medication, WorkspaceMedicationFields);
        var packageEntry = medication.GetProperty("packages").EnumerateArray().Single();
        AssertEveryFieldPresent(packageEntry.GetProperty("view"), WorkspacePackageFields);

        // The loan id rides beside the view; the phone needs it to return the box.
        Assert.True(packageEntry.TryGetProperty("activeLoanId", out _), "the package entry lost activeLoanId");

        // The phone filters archived people out of its reminder query, so it has to be
        // told which they are rather than having them silently withheld.
        var personRow = workspace.GetProperty("people").EnumerateArray().Single();
        Assert.True(personRow.TryGetProperty("id", out _));
        Assert.True(personRow.TryGetProperty("name", out _));
        Assert.Equal(JsonValueKind.False, personRow.GetProperty("isArchived").ValueKind);
    }

    [PostgreSqlFact]
    public async Task A_paused_plan_is_still_sent_to_the_phone_and_still_says_so()
    {
        await using var harness = new ApiTestHarness();
        var (client, household) = await harness.NewHouseholdAsync();
        var (person, definition) = await SyntheticHouseholdAsync(client, household);

        var planId = await PlanAsync(client, household, person, definition);

        await client.PostOk($"/api/households/{household}/plans/{planId}/paused", new
        {
            isPaused = true,
        });

        var workspace = await client.GetOk($"/api/households/{household}/workspace");
        var plan = workspace.GetProperty("plans").EnumerateArray().Single();

        // Withholding a paused plan would be the more obvious design and it would be
        // wrong twice: the phone would have nothing to resume from, and a device that
        // synced during the pause could not tell "set aside" from "deleted" — so it
        // would keep its old reminders for a plan it believed had merely vanished.
        Assert.Equal(JsonValueKind.True, plan.GetProperty("isPaused").ValueKind);
    }

    [PostgreSqlFact]
    public async Task The_caution_notes_reach_both_reads_in_the_same_shape()
    {
        await using var harness = new ApiTestHarness();
        var (client, household) = await harness.NewHouseholdAsync();
        var (person, definition) = await SyntheticHouseholdAsync(client, household);

        await PlanAsync(client, household, person, definition);

        var workspace = await client.GetOk($"/api/households/{household}/workspace");
        var today = await client.GetOk($"/api/households/{household}/today");

        var fromWorkspace = workspace.GetProperty("medications").EnumerateArray().Single()
            .GetProperty("cautions");
        var fromToday = today.GetProperty("due").EnumerateArray().Single()
            .GetProperty("cautions");

        // One wire shape for every reader. A phone that had to parse the notes differently
        // depending on which endpoint it asked would eventually render them differently,
        // and the household would have to work out which screen to believe.
        Assert.Equal(fromWorkspace.GetRawText(), fromToday.GetRawText());
        Assert.Equal("Synthetic pharmacist warning", fromToday.GetProperty("warning").GetString());
    }

    [PostgreSqlFact]
    public async Task A_monthly_plan_reaches_the_phone_with_its_pattern_fields_and_an_empty_conflict_list()
    {
        await using var harness = new ApiTestHarness();
        var (client, household) = await harness.NewHouseholdAsync();
        var (person, definition) = await SyntheticHouseholdAsync(client, household);

        await client.PostOk($"/api/households/{household}/plans", new
        {
            personId = person,
            medicationDefinitionId = definition,
            doseNumerator = 1,
            doseDenominator = 1,
            timeZoneId = "UTC",
            kind = "Scheduled",
            pattern = "DayOfMonth",
            dayOfMonth = 15,
            localTime = "08:00:00",
        });

        var workspace = await client.GetOk($"/api/households/{household}/workspace");
        var plan = workspace.GetProperty("plans").EnumerateArray().Single();

        // The phone's due-day rule mirrors the server's clamp-to-month arithmetic, so it
        // needs the day exactly as written, and the other pattern's field honestly null.
        Assert.Equal("DayOfMonth", plan.GetProperty("pattern").GetString());
        Assert.Equal(15, plan.GetProperty("dayOfMonth").GetInt32());
        Assert.Equal(JsonValueKind.Null, plan.GetProperty("intervalMonths").ValueKind);

        // A day the plan is due on, so there is a Today row to look at.
        var today = await client.GetOk($"/api/households/{household}/today?date=2026-11-15");
        var row = today.GetProperty("due").EnumerateArray().Single();

        // An empty array, never absent and never null: the phone stores it as JSON and
        // renders each entry, so "nothing matched" must look like a list with nothing in it.
        Assert.Equal(JsonValueKind.Array, row.GetProperty("conflicts").ValueKind);
        Assert.Empty(row.GetProperty("conflicts").EnumerateArray());
    }

    /// <summary>Every field the phone's History screen caches from the activity feed (mobile schema v5).</summary>
    private static readonly string[] ActivityInventoryFields =
    [
        "id", "medicationDefinitionId", "entryType", "packageLabel", "quantity",
        "occurredAt", "recordedAt", "reason",
    ];

    private static readonly string[] ActivityAdministrationFields =
    [
        "id", "personId", "medicationDefinitionId", "outcome", "stockSource", "actualQuantity",
        "scheduledFor", "occurredAt", "recordedAt", "latenessMinutes",

        // Read since mobile schema v11: a dose's active allocations, to correct its source.
        "allocations",
    ];

    /// <summary>One active allocation of a dose, as the phone caches it (mobile schema v11).</summary>
    private static readonly string[] ActivityAllocationFields = ["id", "packageId", "packageLabel", "quantity"];

    private static readonly string[] ActivityCorrectionFields =
    [
        "id", "administrationEventId", "fromPackageLabel", "toPackageLabel", "quantity",
        "reason", "recordedAt",
    ];

    [PostgreSqlFact]
    public async Task The_activity_feed_still_carries_every_field_the_phone_caches()
    {
        await using var harness = new ApiTestHarness();
        var (client, household) = await harness.NewHouseholdAsync();
        var (person, definition) = await SyntheticHouseholdAsync(client, household);

        await PlanAsync(client, household, person, definition);

        // One tracked dose, so a dose row and its allocation have fields to pin.
        await client.PostOk($"/api/households/{household}/administrations", new
        {
            personId = person,
            medicationDefinitionId = definition,
            outcome = "ExtraDose",
            actualQuantityNumerator = 1,
        });

        var activity = await client.GetOk($"/api/households/{household}/activity");

        // Three streams, each always present as an array: the phone replaces its cache
        // wholesale from them and an absent stream would read as "everything vanished".
        foreach (var stream in new[] { "inventory", "administrations", "allocationCorrections" })
        {
            Assert.Equal(JsonValueKind.Array, activity.GetProperty(stream).ValueKind);
        }

        // Adding the synthetic stock wrote an Acquire entry and the dose a Consume one; the
        // stream is newest first, so every row is pinned and the Acquire one is found by type.
        var entries = activity.GetProperty("inventory").EnumerateArray().ToList();
        foreach (var entry in entries)
        {
            AssertEveryFieldPresent(entry, ActivityInventoryFields);
        }

        Assert.Contains(entries, entry => entry.GetProperty("entryType").GetString() == "Acquire");
        Assert.Contains(entries, entry => entry.GetProperty("entryType").GetString() == "Consume");

        foreach (var row in activity.GetProperty("administrations").EnumerateArray())
        {
            AssertEveryFieldPresent(row, ActivityAdministrationFields);
            Assert.Equal(JsonValueKind.Array, row.GetProperty("allocations").ValueKind);
        }

        var dose = Assert.Single(activity.GetProperty("administrations").EnumerateArray());
        var allocation = Assert.Single(dose.GetProperty("allocations").EnumerateArray());
        AssertEveryFieldPresent(allocation, ActivityAllocationFields);
        Assert.Equal(1, allocation.GetProperty("packageLabel").GetInt32());
        Assert.Equal("1", allocation.GetProperty("quantity").Quantity());

        foreach (var row in activity.GetProperty("allocationCorrections").EnumerateArray())
        {
            AssertEveryFieldPresent(row, ActivityCorrectionFields);
        }
    }

    /// <summary>
    /// The phone queues "add stock" offline and retries it on reconnect with the same key.
    /// A retry after a lost answer must bring back the boxes already created, never a
    /// second set.
    /// </summary>
    [PostgreSqlFact]
    public async Task Adding_stock_with_the_same_key_twice_creates_the_boxes_once()
    {
        await using var harness = new ApiTestHarness();
        var (client, household) = await harness.NewHouseholdAsync();
        var (_, definition) = await SyntheticHouseholdAsync(client, household);

        var body = new
        {
            fullPackages = 2,
            capacityNumerator = 20,
            capacityDenominator = 1,
            openedPackages = new[] { new { remainingNumerator = 8, remainingDenominator = 1 } },
            idempotencyKey = Guid.NewGuid().ToString(),
        };

        var first = await client.PostOk($"/api/households/{household}/inventory/{definition}/stock", body);
        var second = await client.PostOk($"/api/households/{household}/inventory/{definition}/stock", body);

        Assert.False(first.GetProperty("replayed").GetBoolean());
        Assert.True(second.GetProperty("replayed").GetBoolean());

        static HashSet<Guid> Ids(JsonElement response) =>
            response.GetProperty("packages").EnumerateArray().Select(p => p.GetProperty("id").GetGuid()).ToHashSet();

        Assert.Equal(3, Ids(first).Count);
        Assert.Equal(Ids(first), Ids(second));

        // One synthetic box of 20 from the household, plus 2 × 20 and 8: nothing doubled.
        var inventory = await client.GetOk($"/api/households/{household}/inventory/{definition}");
        Assert.Equal(4, inventory.GetProperty("packageCount").GetInt32());
        Assert.Equal("68", inventory.GetProperty("total").Quantity());
    }

    /// <summary>
    /// The other commands the phone queues answer the same way on a replay: making a box
    /// active twice is fine, marking it lost twice writes one loss, and pinning a box that
    /// is no longer in use is refused with the code the phone translates.
    /// </summary>
    [PostgreSqlFact]
    public async Task The_commands_the_phone_queues_can_be_replayed()
    {
        await using var harness = new ApiTestHarness();
        var (client, household) = await harness.NewHouseholdAsync();
        var (_, definition) = await SyntheticHouseholdAsync(client, household);

        var inventory = await client.GetOk($"/api/households/{household}/inventory/{definition}");
        var box = inventory.GetProperty("packages").EnumerateArray().Single().GetProperty("id").GetGuid();
        var pinPath = $"/api/households/{household}/inventory/packages/{box}/pin";
        var retirePath = $"/api/households/{household}/inventory/packages/{box}/retire";

        Assert.Equal(HttpStatusCode.NoContent, (await client.PostAsync(pinPath, null)).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await client.PostAsync(pinPath, null)).StatusCode);

        var retire = new { state = "Lost", reason = "synthetic reason" };
        Assert.Equal(HttpStatusCode.NoContent, (await client.PostAsJsonAsync(retirePath, retire)).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await client.PostAsJsonAsync(retirePath, retire)).StatusCode);

        var activity = await client.GetOk($"/api/households/{household}/activity");
        var losses = activity.GetProperty("inventory").EnumerateArray()
            .Count(entry => entry.GetProperty("entryType").GetString() == "Loss");
        Assert.Equal(1, losses);

        var after = await client.GetOk($"/api/households/{household}/inventory/{definition}");
        Assert.Equal("0", after.GetProperty("total").Quantity());

        var pinRetired = await client.PostAsync(pinPath, null);
        Assert.Equal(HttpStatusCode.Conflict, pinRetired.StatusCode);
        Assert.Equal("package_not_available", await pinRetired.RefusalCode());
    }

    /// <summary>Every field the phone's Reports screen reads from the two reports.</summary>
    private static readonly string[] AdherenceTallyFields =
    [
        "scheduledDoses", "onScheduleDoses", "missedDoses", "skipped", "partialDoses", "extraDoses", "onScheduleRatio",
    ];

    private static readonly string[] InventoryReportRowFields =
    [
        "medicationDefinitionId", "name", "strength", "unit", "isArchived", "total", "packageCount",
        "isForecastable", "projectedDepletionOn", "daysOfStockRemaining", "isLowStock", "hasRefillGap", "refillGapDays",
    ];

    [PostgreSqlFact]
    public async Task The_reports_still_carry_every_field_the_phone_reads()
    {
        await using var harness = new ApiTestHarness();
        var (client, household) = await harness.NewHouseholdAsync();
        var (person, definition) = await SyntheticHouseholdAsync(client, household);
        await PlanAsync(client, household, person, definition);

        var adherence = await client.GetOk(
            $"/api/households/{household}/reports/adherence?from=2026-10-01&to=2026-10-08&timeZoneId=UTC");

        foreach (var field in new[] { "from", "to", "timeZoneId", "rows", "total", "unknownTimeZoneIds" })
        {
            Assert.True(adherence.TryGetProperty(field, out _), $"adherence report lost {field}");
        }

        AssertEveryFieldPresent(adherence.GetProperty("total"), AdherenceTallyFields);

        var row = adherence.GetProperty("rows").EnumerateArray().First();
        Assert.True(row.TryGetProperty("personId", out _));
        Assert.True(row.TryGetProperty("medicationDefinitionId", out _));
        AssertEveryFieldPresent(row.GetProperty("tally"), AdherenceTallyFields);

        var inventory = await client.GetOk($"/api/households/{household}/reports/inventory");
        foreach (var field in new[] { "asOf", "rows", "lowStockCount", "refillGapCount" })
        {
            Assert.True(inventory.TryGetProperty(field, out _), $"inventory report lost {field}");
        }

        AssertEveryFieldPresent(inventory.GetProperty("rows").EnumerateArray().Single(), InventoryReportRowFields);
    }

    /// <summary>
    /// The phone queues a count offline and retries it with the same key; the retry must
    /// answer with the batch already accepted, not count the shelf a second time. The
    /// export is what the phone hands to the share sheet, under the server's file name.
    /// </summary>
    [PostgreSqlFact]
    public async Task A_replayed_count_is_one_count_and_the_export_is_a_named_json_file()
    {
        await using var harness = new ApiTestHarness();
        var (client, household) = await harness.NewHouseholdAsync();
        var (_, definition) = await SyntheticHouseholdAsync(client, household);

        var count = new
        {
            idempotencyKey = Guid.NewGuid().ToString(),
            lines = new[] { new { medicationDefinitionId = definition, observedNumerator = 18, observedDenominator = 1 } },
            note = "synthetic shelf count",
        };

        var first = await client.PostOk($"/api/households/{household}/inventory/count-sessions", count);
        var second = await client.PostOk($"/api/households/{household}/inventory/count-sessions", count);

        Assert.False(first.GetProperty("replayed").GetBoolean());
        Assert.True(second.GetProperty("replayed").GetBoolean());
        Assert.Equal(first.GetProperty("batchId").GetGuid(), second.GetProperty("batchId").GetGuid());

        var inventory = await client.GetOk($"/api/households/{household}/inventory/{definition}");
        Assert.Equal("18", inventory.GetProperty("total").Quantity());

        var export = await client.GetAsync($"/api/households/{household}/export");
        Assert.Equal(HttpStatusCode.OK, export.StatusCode);
        Assert.Equal("application/json", export.Content.Headers.ContentType?.MediaType);
        Assert.StartsWith("medication-tracker-export-", export.Content.Headers.ContentDisposition?.FileName?.Trim('"') ?? "");
        Assert.EndsWith(".json", export.Content.Headers.ContentDisposition?.FileName?.Trim('"') ?? "");
    }

    /// <summary>
    /// The box and plan decisions the phone queues answer a replay as the decision already
    /// taken: restarting a restarted plan, assigning the same owner, lending to the borrower
    /// who already holds it; and bringing back a box already back or returning a returned
    /// loan are refused with the codes the phone reads as "already done".
    /// </summary>
    [PostgreSqlFact]
    public async Task The_box_and_plan_decisions_the_phone_queues_can_be_replayed()
    {
        await using var harness = new ApiTestHarness();
        var (client, household) = await harness.NewHouseholdAsync();
        var (person, definition) = await SyntheticHouseholdAsync(client, household);
        var plan = await PlanAsync(client, household, person, definition);
        var borrower = await client.PostId($"/api/households/{household}/people", new { name = "Synthetic borrower" });

        // Ending on a day, twice, is one version; restarting on a day, twice, is one version.
        var ended = await client.PostOk($"/api/households/{household}/plans/{plan}/end", new { endsOn = "2026-10-20" });
        var endedAgain = await client.PostOk($"/api/households/{household}/plans/{plan}/end", new { endsOn = "2026-10-20" });
        Assert.Equal(ended.GetProperty("versionId").GetGuid(), endedAgain.GetProperty("versionId").GetGuid());

        var restarted = await client.PostOk($"/api/households/{household}/plans/{plan}/restart", new { startsOn = "2026-11-01" });
        var restartedAgain = await client.PostOk($"/api/households/{household}/plans/{plan}/restart", new { startsOn = "2026-11-01" });
        Assert.Equal(restarted.GetProperty("versionId").GetGuid(), restartedAgain.GetProperty("versionId").GetGuid());

        // A box lost and found: bringing it back twice puts its amount back once.
        var inventory = await client.GetOk($"/api/households/{household}/inventory/{definition}");
        var box = inventory.GetProperty("packages").EnumerateArray().Single().GetProperty("id").GetGuid();
        var boxes = $"/api/households/{household}/inventory/packages/{box}";

        Assert.Equal(HttpStatusCode.NoContent, (await client.PostAsJsonAsync($"{boxes}/retire", new { state = "Lost" })).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await client.PostAsJsonAsync($"{boxes}/reinstate", new { })).StatusCode);

        // The second reinstatement is refused with the code the phone reads as "already
        // back" — the web's rule for a box that was never lost stays as it was.
        var reinstatedAgain = await client.PostAsJsonAsync($"{boxes}/reinstate", new { });
        Assert.Equal(HttpStatusCode.Conflict, reinstatedAgain.StatusCode);
        Assert.Equal("package_not_retired", await reinstatedAgain.RefusalCode());
        var after = await client.GetOk($"/api/households/{household}/inventory/{definition}");
        Assert.Equal("20", after.GetProperty("total").Quantity());

        // The same owner twice, the same borrower twice, the same return twice.
        Assert.Equal(HttpStatusCode.NoContent, (await client.PostAsJsonAsync($"{boxes}/owner", new { personId = person })).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await client.PostAsJsonAsync($"{boxes}/owner", new { personId = person })).StatusCode);

        var lent = await client.PostOk($"{boxes}/loans", new { borrowerPersonId = borrower });
        var lentAgain = await client.PostOk($"{boxes}/loans", new { borrowerPersonId = borrower });
        Assert.Equal(lent.GetProperty("id").GetGuid(), lentAgain.GetProperty("id").GetGuid());
        Assert.True(lentAgain.GetProperty("replayed").GetBoolean());

        var loan = lent.GetProperty("id").GetGuid();
        Assert.Equal(HttpStatusCode.NoContent, (await client.PostAsJsonAsync($"/api/households/{household}/inventory/loans/{loan}/return", new { })).StatusCode);

        // Likewise a second return: refused with the code the phone reads as "already returned".
        var returnedAgain = await client.PostAsJsonAsync($"/api/households/{household}/inventory/loans/{loan}/return", new { });
        Assert.Equal(HttpStatusCode.Conflict, returnedAgain.StatusCode);
        Assert.Equal("already_returned", await returnedAgain.RefusalCode());

        // Lending to somebody else while the loan is out is still a refusal the phone shows.
        await client.PostOk($"{boxes}/loans", new { borrowerPersonId = borrower });
        var other = await client.PostId($"/api/households/{household}/people", new { name = "Synthetic other" });
        var refused = await client.PostAsJsonAsync($"{boxes}/loans", new { borrowerPersonId = other });
        Assert.Equal(HttpStatusCode.Conflict, refused.StatusCode);
        Assert.Equal("already_on_loan", await refused.RefusalCode());
    }

    /// <summary>
    /// The creates the phone queues: a person, a medicine and a plan sent under the phone's
    /// own id and key answer a second send with the first create (the same id,
    /// <c>replayed</c>), a different key on an id already taken is refused rather than
    /// overwritten, and the web, sending neither, is unchanged.
    /// </summary>
    [PostgreSqlFact]
    public async Task The_creates_the_phone_queues_can_be_replayed()
    {
        await using var harness = new ApiTestHarness();
        var (client, household) = await harness.NewHouseholdAsync();
        var people = $"/api/households/{household}/people";
        var definitions = $"/api/households/{household}/medication-definitions";
        var plans = $"/api/households/{household}/plans";

        // A person, twice under the same key: one person, the phone's id, the second
        // answer marked as the replay it is.
        var personId = Guid.CreateVersion7();
        var person = new { id = personId, name = "Synthetic phone person", idempotencyKey = Guid.NewGuid().ToString() };
        var created = await client.PostAsJsonAsync(people, person);
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        var createdBody = await created.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(personId, createdBody.GetProperty("id").GetGuid());
        Assert.False(createdBody.GetProperty("replayed").GetBoolean());

        var replayed = await client.PostAsJsonAsync(people, person);
        Assert.Equal(HttpStatusCode.OK, replayed.StatusCode);
        var replayedBody = await replayed.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(personId, replayedBody.GetProperty("id").GetGuid());
        Assert.True(replayedBody.GetProperty("replayed").GetBoolean());

        // The same id under another key is somebody else's create: refused, never overwritten.
        var clash = await client.PostAsJsonAsync(people, new { id = personId, name = "Synthetic other", idempotencyKey = Guid.NewGuid().ToString() });
        Assert.Equal(HttpStatusCode.Conflict, clash.StatusCode);
        Assert.Equal("id_in_use", await clash.RefusalCode());

        // A medicine: the same rule, and the unit follows the form as the phone expects.
        var medicationId = Guid.CreateVersion7();
        var medication = new
        {
            id = medicationId,
            name = "Synthetic phone syrup",
            form = "OralLiquid",
            strength = "100 mg/5 ml",
            defaultPackageCapacityNumerator = 150,
            defaultPackageCapacityDenominator = 1,
            coverage = "SelfPaid",
            idempotencyKey = Guid.NewGuid().ToString(),
        };
        var medicationCreated = await client.PostAsJsonAsync(definitions, medication);
        Assert.Equal(HttpStatusCode.Created, medicationCreated.StatusCode);
        Assert.Equal(medicationId, (await medicationCreated.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetGuid());

        var medicationReplayed = await client.PostAsJsonAsync(definitions, medication);
        Assert.Equal(HttpStatusCode.OK, medicationReplayed.StatusCode);
        var medicationReplayedBody = await medicationReplayed.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(medicationId, medicationReplayedBody.GetProperty("id").GetGuid());
        Assert.True(medicationReplayedBody.GetProperty("replayed").GetBoolean());

        var medicationClash = await client.PostAsJsonAsync(definitions, new { id = medicationId, name = "Synthetic other", form = "Tablet", idempotencyKey = Guid.NewGuid().ToString() });
        Assert.Equal(HttpStatusCode.Conflict, medicationClash.StatusCode);
        Assert.Equal("id_in_use", await medicationClash.RefusalCode());

        // A plan, as the phone's sheet sends it: the replay names the version too.
        var planId = Guid.CreateVersion7();
        var plan = new
        {
            id = planId,
            personId,
            medicationDefinitionId = medicationId,
            doseNumerator = 1,
            doseDenominator = 2,
            timeZoneId = "Europe/Istanbul",
            kind = "Scheduled",
            pattern = "SelectedWeekdays",
            weekdayMask = 5,
            intervalDays = (int?)null,
            dayOfMonth = (int?)null,
            intervalMonths = (int?)null,
            effectiveFrom = "2026-10-09",
            effectiveTo = (string?)null,
            localTime = "08:30:00",
            dayPeriod = (string?)null,
            mealRelation = "AfterFood",
            idempotencyKey = Guid.NewGuid().ToString(),
        };
        var planCreated = await client.PostAsJsonAsync(plans, plan);
        Assert.Equal(HttpStatusCode.Created, planCreated.StatusCode);
        var planCreatedBody = await planCreated.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(planId, planCreatedBody.GetProperty("id").GetGuid());
        var versionId = planCreatedBody.GetProperty("versionId").GetGuid();
        Assert.False(planCreatedBody.GetProperty("replayed").GetBoolean());

        var planReplayed = await client.PostAsJsonAsync(plans, plan);
        Assert.Equal(HttpStatusCode.OK, planReplayed.StatusCode);
        var planReplayedBody = await planReplayed.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(planId, planReplayedBody.GetProperty("id").GetGuid());
        Assert.Equal(versionId, planReplayedBody.GetProperty("versionId").GetGuid());
        Assert.True(planReplayedBody.GetProperty("replayed").GetBoolean());

        var planClash = await client.PostAsJsonAsync(plans, plan with { idempotencyKey = Guid.NewGuid().ToString() });
        Assert.Equal(HttpStatusCode.Conflict, planClash.StatusCode);
        Assert.Equal("id_in_use", await planClash.RefusalCode());

        // One of each exists, under the phone's ids, as the phone will read them back.
        var workspace = await client.GetOk($"/api/households/{household}/workspace");
        var listedPerson = Assert.Single(workspace.GetProperty("people").EnumerateArray());
        Assert.Equal(personId, listedPerson.GetProperty("id").GetGuid());
        var listedMedication = Assert.Single(workspace.GetProperty("medications").EnumerateArray());
        Assert.Equal(medicationId, listedMedication.GetProperty("id").GetGuid());
        Assert.Equal("Milliliter", listedMedication.GetProperty("unit").GetString());
        Assert.Equal("SelfPaid", listedMedication.GetProperty("coverage").GetString());
        Assert.Equal("150", listedMedication.GetProperty("defaultPackageCapacity").Quantity());
        var listedPlan = Assert.Single(workspace.GetProperty("plans").EnumerateArray());
        Assert.Equal(planId, listedPlan.GetProperty("id").GetGuid());
        Assert.Equal(versionId, listedPlan.GetProperty("versionId").GetGuid());
        Assert.Equal(5, listedPlan.GetProperty("weekdayMask").GetInt32());

        // The web sends neither id nor key, and is answered as before.
        var web = await client.PostAsJsonAsync(people, new { name = "Synthetic web person" });
        Assert.Equal(HttpStatusCode.Created, web.StatusCode);
        Assert.False((await web.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("replayed").GetBoolean());

        // A blank key is a client bug, and named as one rather than treated as "no key".
        var blankKey = await client.PostAsJsonAsync(people, new { name = "Synthetic blank", idempotencyKey = " " });
        Assert.Equal(HttpStatusCode.BadRequest, blankKey.StatusCode);
    }

    /// <summary>
    /// The unit the phone shows on a medicine created offline is the unit the server gives
    /// that form when none is named: one table on each side (<c>defaultUnitFor</c> in the
    /// phone's <c>lib/commands.ts</c>, <c>FormDefaults.DefaultUnitFor</c> here), pinned so
    /// they cannot drift apart unnoticed.
    /// </summary>
    [PostgreSqlFact]
    public async Task The_unit_the_phone_derives_from_a_form_is_the_servers()
    {
        var expected = new Dictionary<string, string>
        {
            ["Tablet"] = "Tablet",
            ["Capsule"] = "Capsule",
            ["OralLiquid"] = "Milliliter",
            ["Drops"] = "Drop",
            ["Sachet"] = "Sachet",
            ["Suppository"] = "Suppository",
            ["Injection"] = "Ampoule",
            ["Cream"] = "Gram",
            ["Ointment"] = "Gram",
            ["Gel"] = "Gram",
            ["Patch"] = "Patch",
            ["InhalerSpray"] = "Puff",
            ["NasalSpray"] = "Puff",
            ["EyeDrops"] = "Drop",
            ["EarDrops"] = "Drop",
            ["Other"] = "Dose",
        };

        await using var harness = new ApiTestHarness();
        var (client, household) = await harness.NewHouseholdAsync();
        var ids = new Dictionary<Guid, string>();

        foreach (var form in expected.Keys)
        {
            var id = await client.PostId(
                $"/api/households/{household}/medication-definitions",
                new { name = $"Synthetic {form}", form, idempotencyKey = Guid.NewGuid().ToString() });
            ids[id] = form;
        }

        var workspace = await client.GetOk($"/api/households/{household}/workspace");
        var units = workspace.GetProperty("medications").EnumerateArray()
            .ToDictionary(row => ids[row.GetProperty("id").GetGuid()], row => row.GetProperty("unit").GetString());

        Assert.Equal(expected.Count, units.Count);
        foreach (var (form, unit) in expected)
        {
            Assert.Equal(unit, units[form]);
        }
    }

    /// <summary>
    /// The workspace lists every version under a plan, oldest first, so the phone can apply
    /// the governing-version rule to the days ahead. After an edit dated in the future the
    /// previous version is still listed, still open, and still what the server's Today gives
    /// the days before the edit to; the top-level fields stay the latest version, as the web
    /// reads them.
    /// </summary>
    [PostgreSqlFact]
    public async Task The_workspace_sends_every_version_so_the_phone_can_apply_the_governing_rule()
    {
        await using var harness = new ApiTestHarness();
        var (client, household) = await harness.NewHouseholdAsync();
        var (person, definition) = await SyntheticHouseholdAsync(client, household);
        var plan = await PlanAsync(client, household, person, definition);

        var farAhead = DateOnly.FromDateTime(DateTime.UtcNow).AddDays(60).ToString("yyyy-MM-dd");
        var edit = await client.PutAsJsonAsync($"/api/households/{household}/plans/{plan}", new
        {
            personId = person,
            medicationDefinitionId = definition,
            doseNumerator = 1,
            doseDenominator = 1,
            timeZoneId = "UTC",
            kind = "Scheduled",
            pattern = "Daily",
            localTime = "20:00:00",
            effectiveFrom = farAhead,
        });
        Assert.Equal(HttpStatusCode.OK, edit.StatusCode);
        var editedVersion = (await edit.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("versionId").GetGuid();

        var workspace = await client.GetOk($"/api/households/{household}/workspace");
        var listed = workspace.GetProperty("plans").EnumerateArray().Single();
        AssertEveryFieldPresent(listed, WorkspacePlanFields);
        Assert.Equal(2, listed.GetProperty("versionNumber").GetInt32());
        Assert.Equal(editedVersion, listed.GetProperty("versionId").GetGuid());

        var versions = listed.GetProperty("versions").EnumerateArray().ToList();
        Assert.Equal(2, versions.Count);
        foreach (var version in versions)
        {
            AssertEveryFieldPresent(version, WorkspacePlanVersionFields);
        }

        // The earlier version stays open: this is the gap the phone now closes itself, by
        // bounding it at the day before the later one starts.
        Assert.Equal(1, versions[0].GetProperty("versionNumber").GetInt32());
        Assert.Equal(JsonValueKind.Null, versions[0].GetProperty("effectiveTo").ValueKind);
        Assert.Equal("08:00:00", versions[0].GetProperty("localTime").GetString());
        Assert.Equal(editedVersion, versions[1].GetProperty("versionId").GetGuid());
        Assert.Equal(farAhead, versions[1].GetProperty("effectiveFrom").GetString());
        Assert.Equal("20:00:00", versions[1].GetProperty("localTime").GetString());

        // Today the server still gives the day to the earlier version — the rule the phone mirrors.
        var today = await client.GetOk($"/api/households/{household}/today");
        var due = today.GetProperty("due").EnumerateArray().Single();
        Assert.Equal(versions[0].GetProperty("versionId").GetGuid(), due.GetProperty("planVersionId").GetGuid());
    }

    /// <summary>
    /// The person and medicine decisions the phone queues answer a replay as the decision
    /// already taken: renaming twice is one name, archiving twice keeps the first archive
    /// date and pauses the plan once, restoring twice is one restore, and the same edit
    /// sent twice is one change in the audit trail. A row the server does not have is a
    /// 404, which the phone reads as <c>not_found</c>.
    /// </summary>
    [PostgreSqlFact]
    public async Task The_archive_and_edit_decisions_the_phone_queues_can_be_replayed()
    {
        await using var harness = new ApiTestHarness();
        var (client, household) = await harness.NewHouseholdAsync();
        var (person, definition) = await SyntheticHouseholdAsync(client, household);
        var plan = await PlanAsync(client, household, person, definition);
        var personPath = $"/api/households/{household}/people/{person}";
        var definitionPath = $"/api/households/{household}/medication-definitions/{definition}";
        await using var db = harness.NewDbContext();

        Task<int> PlanEventsAsync(ChangeKind kind) => db.TreatmentPlanChangeEvents.AsNoTracking()
            .CountAsync(e => e.TreatmentPlanId == plan && e.Kind == kind);
        Task<int> DefinitionEventsAsync(ChangeKind kind) => db.MedicationDefinitionChangeEvents.AsNoTracking()
            .CountAsync(e => e.MedicationDefinitionId == definition && e.Kind == kind);
        async Task<DateTimeOffset?> PersonArchivedAtAsync() =>
            (await db.People.AsNoTracking().SingleAsync(p => p.Id == person)).ArchivedAt;
        async Task<DateTimeOffset?> DefinitionArchivedAtAsync() =>
            (await db.MedicationDefinitions.AsNoTracking().SingleAsync(d => d.Id == definition)).ArchivedAt;

        // A rename, twice: one name, trimmed.
        var rename = new { name = "  Synthetic renamed person  " };
        Assert.Equal(HttpStatusCode.NoContent, (await client.PutAsJsonAsync(personPath, rename)).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await client.PutAsJsonAsync(personPath, rename)).StatusCode);
        var renamed = await client.GetOk($"/api/households/{household}/workspace");
        Assert.Equal(
            "Synthetic renamed person",
            Assert.Single(renamed.GetProperty("people").EnumerateArray()).GetProperty("name").GetString());

        // Archiving a person, twice: the second send neither moves the archive date nor
        // pauses the plan a second time.
        Assert.Equal(HttpStatusCode.NoContent, (await client.DeleteAsync(personPath)).StatusCode);
        var personArchivedAt = await PersonArchivedAtAsync();
        Assert.NotNull(personArchivedAt);
        Assert.Equal(HttpStatusCode.NoContent, (await client.DeleteAsync(personPath)).StatusCode);
        Assert.Equal(personArchivedAt, await PersonArchivedAtAsync());
        Assert.Equal(1, await PlanEventsAsync(ChangeKind.CascadeDeactivated));

        // Restoring them, twice: back once, and still back.
        Assert.Equal(HttpStatusCode.NoContent, (await client.PostAsJsonAsync($"{personPath}/restore", new { })).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await client.PostAsJsonAsync($"{personPath}/restore", new { })).StatusCode);
        var restored = await client.GetOk($"/api/households/{household}/workspace");
        Assert.False(Assert.Single(restored.GetProperty("people").EnumerateArray()).GetProperty("isArchived").GetBoolean());

        // Their plan stayed paused; resuming it is the household's decision, taken here so
        // the medicine's archive below has a running plan to set aside.
        await client.PostOk($"/api/households/{household}/plans/{plan}/paused", new { isPaused = false });

        // The same medicine edit, twice: one change in the trail, not a second whose
        // before and after are the same.
        var edit = new
        {
            name = "Synthetic tablet",
            form = "Tablet",
            unit = "Tablet",
            strength = "500 mg",
            notes = "Synthetic note",
            cautionWarning = "Synthetic pharmacist warning",
        };
        Assert.Equal(HttpStatusCode.NoContent, (await client.PutAsJsonAsync(definitionPath, edit)).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await client.PutAsJsonAsync(definitionPath, edit)).StatusCode);
        Assert.Equal(1, await DefinitionEventsAsync(ChangeKind.Updated));

        // Archiving the medicine, twice: one archive date, one Archived event, and one
        // paused version appended to the plan rather than two.
        var versionsBefore = await db.TreatmentPlanVersions.AsNoTracking()
            .CountAsync(version => version.TreatmentPlanId == plan);
        Assert.Equal(HttpStatusCode.NoContent, (await client.DeleteAsync(definitionPath)).StatusCode);
        var definitionArchivedAt = await DefinitionArchivedAtAsync();
        Assert.NotNull(definitionArchivedAt);
        Assert.Equal(HttpStatusCode.NoContent, (await client.DeleteAsync(definitionPath)).StatusCode);
        Assert.Equal(definitionArchivedAt, await DefinitionArchivedAtAsync());
        Assert.Equal(1, await DefinitionEventsAsync(ChangeKind.Archived));
        Assert.Equal(versionsBefore + 1, await db.TreatmentPlanVersions.AsNoTracking()
            .CountAsync(version => version.TreatmentPlanId == plan));
        Assert.Equal(2, await PlanEventsAsync(ChangeKind.CascadeDeactivated));

        // Restoring the medicine, twice: one Restored event.
        Assert.Equal(HttpStatusCode.NoContent, (await client.PostAsJsonAsync($"{definitionPath}/restore", new { })).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await client.PostAsJsonAsync($"{definitionPath}/restore", new { })).StatusCode);
        Assert.Equal(1, await DefinitionEventsAsync(ChangeKind.Restored));
        var back = await client.GetOk($"/api/households/{household}/workspace");
        Assert.False(Assert.Single(back.GetProperty("medications").EnumerateArray()).GetProperty("isArchived").GetBoolean());

        // A row the server never had — a create refused before the edit went out — is a
        // plain 404 on every one of the six, never a 204 that would hide the loss.
        var unknownPerson = $"/api/households/{household}/people/{Guid.NewGuid()}";
        var unknownDefinition = $"/api/households/{household}/medication-definitions/{Guid.NewGuid()}";
        Assert.Equal(HttpStatusCode.NotFound, (await client.PutAsJsonAsync(unknownPerson, rename)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await client.DeleteAsync(unknownPerson)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await client.PostAsJsonAsync($"{unknownPerson}/restore", new { })).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await client.PutAsJsonAsync(unknownDefinition, edit)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await client.DeleteAsync(unknownDefinition)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await client.PostAsJsonAsync($"{unknownDefinition}/restore", new { })).StatusCode);
    }

    /// <summary>
    /// The phone edits a medicine by sending the whole definition back from its cache of
    /// <c>/workspace</c>, the fields it shows and the ones it does not. Mapped the way the
    /// phone maps it — <c>cautions.x</c> to <c>cautionX</c>, the capacity to its numerator
    /// and denominator — an unedited definition must come back unchanged, so a save that
    /// touched nothing cannot blank a caution or drop a tag.
    /// </summary>
    [PostgreSqlFact]
    public async Task A_medicine_sent_back_whole_from_the_workspace_is_unchanged()
    {
        await using var harness = new ApiTestHarness();
        var (client, household) = await harness.NewHouseholdAsync();

        var definition = await client.PostId($"/api/households/{household}/medication-definitions", new
        {
            name = "Synthetic sachet",
            form = "Sachet",
            unit = "Sachet",
            strength = "500 mg",
            brand = "Synthetic brand",
            manufacturer = "Synthetic manufacturer",
            activeIngredients = new[] { "synthetic ingredient a", "synthetic ingredient b" },

            // Half a sachet: the capacity has to survive as the exact pair.
            defaultPackageCapacityNumerator = 1,
            defaultPackageCapacityDenominator = 2,
            category = "Synthetic category",
            tags = new[] { "synthetic tag a", "synthetic tag b" },
            notes = "Synthetic note",
            cautionDoNotTakeWith = "Synthetic do-not-take-with note",
            cautionFoodsToAvoid = "Synthetic food note",
            cautionThingsToDo = "Synthetic to-do note",
            cautionThingsToAvoid = "Synthetic to-avoid note",
            cautionWarning = "Synthetic pharmacist warning",
            coverage = "SelfPaid",
            doNotTakeWithTags = new[] { "synthetic conflict" },
        });

        var workspace = await client.GetOk($"/api/households/{household}/workspace");
        var row = Assert.Single(workspace.GetProperty("medications").EnumerateArray());
        AssertEveryFieldPresent(row, WorkspaceMedicationFields);

        static string? Text(JsonElement element, string property) => element.GetProperty(property).GetString();
        static string[] List(JsonElement element, string property) =>
            element.GetProperty(property).EnumerateArray().Select(entry => entry.GetString()!).ToArray();

        var cautions = row.GetProperty("cautions");
        var capacity = row.GetProperty("defaultPackageCapacity");

        var body = new
        {
            name = Text(row, "name"),
            form = Text(row, "form"),
            unit = Text(row, "unit"),
            strength = Text(row, "strength"),
            brand = Text(row, "brand"),
            manufacturer = Text(row, "manufacturer"),
            activeIngredients = List(row, "activeIngredients"),
            defaultPackageCapacityNumerator = capacity.GetProperty("numerator").GetInt64(),
            defaultPackageCapacityDenominator = capacity.GetProperty("denominator").GetInt64(),
            category = Text(row, "category"),
            tags = List(row, "tags"),
            notes = Text(row, "notes"),
            cautionDoNotTakeWith = Text(cautions, "doNotTakeWith"),
            cautionFoodsToAvoid = Text(cautions, "foodsToAvoid"),
            cautionThingsToDo = Text(cautions, "thingsToDo"),
            cautionThingsToAvoid = Text(cautions, "thingsToAvoid"),
            cautionWarning = Text(cautions, "warning"),
            coverage = Text(row, "coverage"),
            doNotTakeWithTags = List(row, "doNotTakeWithTags"),
        };

        var put = await client.PutAsJsonAsync(
            $"/api/households/{household}/medication-definitions/{definition}", body);
        Assert.Equal(HttpStatusCode.NoContent, put.StatusCode);

        // Nothing changed, so nothing is recorded as having changed.
        await using var db = harness.NewDbContext();
        Assert.Equal(0, await db.MedicationDefinitionChangeEvents.AsNoTracking()
            .CountAsync(e => e.MedicationDefinitionId == definition && e.Kind == ChangeKind.Updated));

        // And the workspace reads back exactly as it did before the save.
        var after = await client.GetOk($"/api/households/{household}/workspace");
        Assert.Equal(row.GetRawText(), Assert.Single(after.GetProperty("medications").EnumerateArray()).GetRawText());
    }

    /// <summary>Every field the phone caches from a past count (mobile part 11, in <c>snapshot_meta</c>).</summary>
    private static readonly string[] CountSessionFields =
    [
        "id", "revisionNumber", "previousBatchId", "acceptedAt", "accountId", "isRevisable", "lines",
    ];

    private static readonly string[] CountSessionLineFields =
    [
        "id", "medicationDefinitionId", "packageId", "packageLabel", "before", "observed", "adjustment",
    ];

    /// <summary>
    /// The phone queues a count's correction offline and resends it with the same key when
    /// an answer is lost. The resend is the same revision, never a second one — even after
    /// somebody else has revised the phone's revision in the meantime, because the receipt
    /// is read before the stale check. A new correction of a superseded count is refused
    /// as stale, which the phone shows; an unknown count is a 404.
    /// </summary>
    [PostgreSqlFact]
    public async Task A_replayed_count_correction_is_one_revision_and_a_correction_elsewhere_is_refused_as_stale()
    {
        await using var harness = new ApiTestHarness();
        var (client, household) = await harness.NewHouseholdAsync();
        var (_, definition) = await SyntheticHouseholdAsync(client, household);
        var sessionsPath = $"/api/households/{household}/inventory/count-sessions";
        string RevisionsPath(Guid batch) => $"{sessionsPath}/{batch}/revisions";
        await using var db = harness.NewDbContext();

        object Count(string key, long numerator, long denominator = 1) => new
        {
            idempotencyKey = key,
            lines = new[] { new { medicationDefinitionId = definition, observedNumerator = numerator, observedDenominator = denominator } },
            note = (string?)null,
        };

        Task<int> BatchesAsync() => db.InventoryCountBatches.AsNoTracking().CountAsync(b => b.HouseholdId == household);
        Task<int> AdjustmentsAsync() => db.LedgerEntries.AsNoTracking().CountAsync(
            e => e.MedicationDefinitionId == definition && e.EntryType == Domain.Inventory.LedgerEntryType.CountAdjustment);
        async Task<string> TotalAsync() =>
            (await client.GetOk($"/api/households/{household}/inventory/{definition}")).GetProperty("total").Quantity();

        var original = (await client.PostOk(sessionsPath, Count(Guid.NewGuid().ToString(), 18))).GetProperty("batchId").GetGuid();

        // The read the phone caches, field by field.
        var listed = await client.GetOk(sessionsPath);
        var session = Assert.Single(listed.GetProperty("sessions").EnumerateArray());
        AssertEveryFieldPresent(session, CountSessionFields);
        AssertEveryFieldPresent(Assert.Single(session.GetProperty("lines").EnumerateArray()), CountSessionLineFields);
        Assert.True(session.GetProperty("isRevisable").GetBoolean());

        // The phone's correction, sent twice: one revision, the same answer, one ledger entry.
        var phoneKey = Guid.NewGuid().ToString();
        var first = await client.PostOk(RevisionsPath(original), Count(phoneKey, 35, 2));
        var second = await client.PostOk(RevisionsPath(original), Count(phoneKey, 35, 2));
        Assert.False(first.GetProperty("replayed").GetBoolean());
        Assert.Equal(2, first.GetProperty("revisionNumber").GetInt32());
        Assert.True(second.GetProperty("replayed").GetBoolean());
        var revision = first.GetProperty("batchId").GetGuid();
        Assert.Equal(revision, second.GetProperty("batchId").GetGuid());
        Assert.Equal(2, await BatchesAsync());
        Assert.Equal(2, await AdjustmentsAsync());
        Assert.Equal("35/2", await TotalAsync());

        // Somebody else corrects the phone's revision; then the phone's answer is lost once
        // more and it resends. Still its own revision, not a stale refusal.
        var third = await client.PostOk(RevisionsPath(revision), Count(Guid.NewGuid().ToString(), 17));
        Assert.Equal(3, third.GetProperty("revisionNumber").GetInt32());
        var resent = await client.PostOk(RevisionsPath(original), Count(phoneKey, 35, 2));
        Assert.True(resent.GetProperty("replayed").GetBoolean());
        Assert.Equal(revision, resent.GetProperty("batchId").GetGuid());
        Assert.Equal(3, await BatchesAsync());
        Assert.Equal(3, await AdjustmentsAsync());
        Assert.Equal("17", await TotalAsync());

        // A new correction of a count already superseded is refused, and changes nothing.
        var stale = await client.PostAsJsonAsync(RevisionsPath(revision), Count(Guid.NewGuid().ToString(), 5));
        Assert.Equal(HttpStatusCode.Conflict, stale.StatusCode);
        Assert.Equal("stale_revision", await stale.RefusalCode());
        Assert.Equal(3, await BatchesAsync());
        Assert.Equal("17", await TotalAsync());

        // Only the newest link is offered for correcting.
        var chain = (await client.GetOk(sessionsPath)).GetProperty("sessions").EnumerateArray()
            .ToDictionary(row => row.GetProperty("id").GetGuid(), row => row.GetProperty("isRevisable").GetBoolean());
        Assert.False(chain[original]);
        Assert.False(chain[revision]);
        Assert.True(chain[third.GetProperty("batchId").GetGuid()]);

        // A count the household never had is a plain 404.
        var unknown = await client.PostAsJsonAsync(RevisionsPath(Guid.NewGuid()), Count(Guid.NewGuid().ToString(), 5));
        Assert.Equal(HttpStatusCode.NotFound, unknown.StatusCode);

        // A note longer than the ledger's reason holds is refused before anything is written,
        // on a plain count and on the correction route the phone's inventory.revise uses
        // (sent to the newest link, which would otherwise be accepted).
        object LongNote() => new
        {
            idempotencyKey = Guid.NewGuid().ToString(),
            lines = new[] { new { medicationDefinitionId = definition, observedNumerator = 5L, observedDenominator = 1L } },
            note = new string('x', 201),
        };

        var longNote = await client.PostAsJsonAsync(sessionsPath, LongNote());
        Assert.Equal(HttpStatusCode.BadRequest, longNote.StatusCode);
        Assert.Equal("too_long", await longNote.ValidationCode("note"));

        var longRevisionNote = await client.PostAsJsonAsync(RevisionsPath(third.GetProperty("batchId").GetGuid()), LongNote());
        Assert.Equal(HttpStatusCode.BadRequest, longRevisionNote.StatusCode);
        Assert.Equal("too_long", await longRevisionNote.ValidationCode("note"));
        Assert.Equal(3, await BatchesAsync());
        Assert.Equal("17", await TotalAsync());
    }

    /// <summary>
    /// The phone queues a stock-source correction offline and resends it when the answer is
    /// lost. The resend finds its allocation superseded by one that already draws from the
    /// box it asks for, and is answered as the correction already made: the same
    /// allocation, nothing written twice, even after the target box was marked lost since.
    /// The activity feed lists only active allocations, so the phone sees the replacement
    /// instead of the one it corrected. A different source asked for on the superseded
    /// allocation is still refused; so is moving a dose out of a box retired since
    /// (<c>source_retired</c>), and an over-long reason is refused up front rather than
    /// failing the ledger insert. A correction onto the loose stock replays the same way.
    /// </summary>
    [PostgreSqlFact]
    public async Task The_stock_source_correction_the_phone_queues_can_be_replayed()
    {
        await using var harness = new ApiTestHarness();
        var (client, household) = await harness.NewHouseholdAsync();
        var (person, definition) = await SyntheticHouseholdAsync(client, household);
        await using var db = harness.NewDbContext();

        // One dose from Box 1, then a second box arrives: Box 1 holds 19, Box 2 holds 20.
        var dose = await client.PostOk($"/api/households/{household}/administrations", new
        {
            personId = person,
            medicationDefinitionId = definition,
            outcome = "ExtraDose",
            actualQuantityNumerator = 1,
        });
        var administration = dose.GetProperty("administrationEventId").GetGuid();
        var original = Assert.Single(dose.GetProperty("allocations").EnumerateArray()).GetProperty("allocationId").GetGuid();

        await client.PostOk($"/api/households/{household}/inventory/{definition}/stock", new
        {
            fullPackages = 1,
            capacityNumerator = 20,
            capacityDenominator = 1,
            openedPackages = Array.Empty<object>(),
            idempotencyKey = Guid.NewGuid().ToString(),
        });

        async Task<Dictionary<int, (Guid Id, string Remaining)>> BoxesAsync()
        {
            var inventory = await client.GetOk($"/api/households/{household}/inventory/{definition}");
            return inventory.GetProperty("packages").EnumerateArray().ToDictionary(
                box => box.GetProperty("ordinal").GetInt32(),
                box => (box.GetProperty("id").GetGuid(), box.GetProperty("remaining").Quantity()));
        }

        async Task<string> TotalAsync() =>
            (await client.GetOk($"/api/households/{household}/inventory/{definition}")).GetProperty("total").Quantity();

        var boxTwo = (await BoxesAsync())[2].Id;
        Assert.Equal("39", await TotalAsync());

        var correctionPath = $"/api/households/{household}/administrations/{administration}/allocations/{original}/correction";
        var toBoxTwo = new { target = "SpecificPackage", packageId = boxTwo, reason = "synthetic: the other box" };

        // The same correction, twice: the same allocation, the second marked as a replay.
        var first = await client.PostOk(correctionPath, toBoxTwo);
        var second = await client.PostOk(correctionPath, toBoxTwo);
        Assert.False(first.GetProperty("replayed").GetBoolean());
        Assert.True(second.GetProperty("replayed").GetBoolean());
        var replacement = first.GetProperty("allocationId").GetGuid();
        Assert.Equal(replacement, second.GetProperty("allocationId").GetGuid());
        Assert.Equal(2, second.GetProperty("packageLabel").GetInt32());
        Assert.Equal("1", second.GetProperty("quantity").Quantity());

        // Written once: the consume, one reversal, one re-charge, one correction row.
        Assert.Equal(3, await db.LedgerEntries.AsNoTracking().CountAsync(e => e.AdministrationEventId == administration));
        Assert.Equal(1, await db.AllocationCorrections.AsNoTracking().CountAsync(c => c.AdministrationEventId == administration));
        var boxes = await BoxesAsync();
        Assert.Equal("20", boxes[1].Remaining);
        Assert.Equal("19", boxes[2].Remaining);
        Assert.Equal("39", await TotalAsync());

        // The feed lists the replacement, never the superseded allocation.
        var activity = await client.GetOk($"/api/households/{household}/activity");
        var listed = activity.GetProperty("administrations").EnumerateArray()
            .Single(row => row.GetProperty("id").GetGuid() == administration);
        var active = Assert.Single(listed.GetProperty("allocations").EnumerateArray());
        AssertEveryFieldPresent(active, ActivityAllocationFields);
        Assert.Equal(replacement, active.GetProperty("id").GetGuid());
        Assert.Equal(boxTwo, active.GetProperty("packageId").GetGuid());

        // Box 2 is marked lost since; the resend still answers as the correction made.
        Assert.Equal(HttpStatusCode.NoContent, (await client.PostAsJsonAsync(
            $"/api/households/{household}/inventory/packages/{boxTwo}/retire",
            new { state = "Lost", reason = "synthetic reason" })).StatusCode);
        var afterLoss = await client.PostOk(correctionPath, toBoxTwo);
        Assert.True(afterLoss.GetProperty("replayed").GetBoolean());
        Assert.Equal(replacement, afterLoss.GetProperty("allocationId").GetGuid());
        Assert.Equal(1, await db.AllocationCorrections.AsNoTracking().CountAsync(c => c.AdministrationEventId == administration));

        // A different source on the superseded allocation is a conflict to show.
        var elsewhere = await client.PostAsJsonAsync(correctionPath, new { target = "LooseStock", packageId = (Guid?)null });
        Assert.Equal(HttpStatusCode.Conflict, elsewhere.StatusCode);
        Assert.Equal("allocation_not_active", await elsewhere.RefusalCode());

        // The replacement now draws from a lost box. Losing it wrote off what it held, so
        // crediting the dose back to it would count a tablet that is gone: refused, and the
        // phone does not offer it.
        var replacementPath = $"/api/households/{household}/administrations/{administration}/allocations/{replacement}/correction";
        var fromLostBox = await client.PostAsJsonAsync(replacementPath, new
        {
            target = "SpecificPackage",
            packageId = boxes[1].Id,
            reason = (string?)null,
        });
        Assert.Equal(HttpStatusCode.Conflict, fromLostBox.StatusCode);
        Assert.Equal("source_retired", await fromLostBox.RefusalCode());
        Assert.Equal(1, await db.AllocationCorrections.AsNoTracking().CountAsync(c => c.AdministrationEventId == administration));
        Assert.Equal("20", (await BoxesAsync())[1].Remaining);

        // A reason longer than the ledger holds is refused before anything is written.
        var tooLong = await client.PostAsJsonAsync(replacementPath, new
        {
            target = "LooseStock",
            packageId = (Guid?)null,
            reason = new string('x', AdministrationEndpoints.MaximumCorrectionReasonLength + 1),
        });
        Assert.Equal(HttpStatusCode.BadRequest, tooLong.StatusCode);
        Assert.Equal("too_long", await tooLong.ValidationCode("reason"));
        Assert.Equal(1, await db.AllocationCorrections.AsNoTracking().CountAsync(c => c.AdministrationEventId == administration));

        // A correction onto the loose stock, sent twice. A second dose comes out of Box 1
        // (Box 2 is lost, nothing is loose yet); then a whole-medicine count finds five more
        // than recorded, which lands on the loose stock.
        var secondDose = await client.PostOk($"/api/households/{household}/administrations", new
        {
            personId = person,
            medicationDefinitionId = definition,
            outcome = "ExtraDose",
            actualQuantityNumerator = 1,
        });
        var secondAdministration = secondDose.GetProperty("administrationEventId").GetGuid();
        var secondAllocation = Assert.Single(secondDose.GetProperty("allocations").EnumerateArray());
        Assert.Equal(boxes[1].Id, secondAllocation.GetProperty("packageId").GetGuid());
        Assert.Equal("19", await TotalAsync());

        await client.PostOk($"/api/households/{household}/inventory/count-sessions", new
        {
            idempotencyKey = Guid.NewGuid().ToString(),
            lines = new[] { new { medicationDefinitionId = definition, observedNumerator = 24L, observedDenominator = 1L } },
            note = (string?)null,
        });
        Assert.Equal("24", await TotalAsync());

        var toLoosePath = $"/api/households/{household}/administrations/{secondAdministration}" +
                          $"/allocations/{secondAllocation.GetProperty("allocationId").GetGuid()}/correction";
        var toLoose = new { target = "LooseStock", packageId = (Guid?)null, reason = (string?)null };
        var looseFirst = await client.PostOk(toLoosePath, toLoose);
        var looseSecond = await client.PostOk(toLoosePath, toLoose);
        Assert.False(looseFirst.GetProperty("replayed").GetBoolean());
        Assert.True(looseSecond.GetProperty("replayed").GetBoolean());
        Assert.Equal(looseFirst.GetProperty("allocationId").GetGuid(), looseSecond.GetProperty("allocationId").GetGuid());
        Assert.Equal(JsonValueKind.Null, looseSecond.GetProperty("packageId").ValueKind);
        Assert.Equal("1", looseSecond.GetProperty("quantity").Quantity());
        Assert.Equal(1, await db.AllocationCorrections.AsNoTracking().CountAsync(c => c.AdministrationEventId == secondAdministration));
        Assert.Equal("20", (await BoxesAsync())[1].Remaining);
        Assert.Equal("24", await TotalAsync());
    }

    /// <summary>
    /// The plan edit and delete the phone queues answer a replay as the decision already
    /// taken. The phone sends an edit back whole from its cache of <c>/workspace</c>, the
    /// minimum gap and the instructions it does not show included: sent twice, it is one
    /// version and one event, and the hidden details survive. A delete sent twice is one
    /// deletion. A plan the household never had is a 404 on both, which the phone shows.
    /// </summary>
    [PostgreSqlFact]
    public async Task The_plan_edit_and_delete_the_phone_queues_can_be_replayed()
    {
        await using var harness = new ApiTestHarness();
        var (client, household) = await harness.NewHouseholdAsync();
        var (person, definition) = await SyntheticHouseholdAsync(client, household);
        var plan = await PlanAsync(client, household, person, definition);
        var planPath = $"/api/households/{household}/plans/{plan}";
        await using var db = harness.NewDbContext();

        Task<int> EventsAsync(ChangeKind kind) => db.TreatmentPlanChangeEvents.AsNoTracking()
            .CountAsync(e => e.TreatmentPlanId == plan && e.Kind == kind);
        Task<int> VersionsAsync() => db.TreatmentPlanVersions.AsNoTracking()
            .CountAsync(version => version.TreatmentPlanId == plan);

        var workspace = await client.GetOk($"/api/households/{household}/workspace");
        var row = Assert.Single(workspace.GetProperty("plans").EnumerateArray());
        AssertEveryFieldPresent(row, WorkspacePlanFields);

        static string? Text(JsonElement element, string property) => element.GetProperty(property).GetString();
        static int? Number(JsonElement element, string property) =>
            element.GetProperty(property).ValueKind == JsonValueKind.Null ? null : element.GetProperty(property).GetInt32();

        // The phone's body: the shown fields as edited (a whole tablet, from today), the
        // rest exactly as the workspace listed them — and the time as the phone's
        // buildPlan sends it, which is only for a scheduled plan with no part of the day.
        // This plan, made through the API, has both an 08:00 and a morning; the phone's
        // edit keeps the morning and drops the exact time, as the web's does.
        var dayPeriod = Text(row, "dayPeriod");
        var sendsTime = Text(row, "kind") == "Scheduled" && dayPeriod is null;
        Assert.False(sendsTime);
        var body = new
        {
            personId = row.GetProperty("personId").GetGuid(),
            medicationDefinitionId = row.GetProperty("medicationDefinitionId").GetGuid(),
            doseNumerator = 1,
            doseDenominator = 1,
            timeZoneId = Text(row, "timeZoneId"),
            kind = Text(row, "kind"),
            pattern = Text(row, "pattern"),
            weekdayMask = Number(row, "weekdayMask"),
            intervalDays = Number(row, "intervalDays"),
            dayOfMonth = Number(row, "dayOfMonth"),
            intervalMonths = Number(row, "intervalMonths"),
            effectiveFrom = DateOnly.FromDateTime(DateTime.UtcNow).ToString("yyyy-MM-dd"),
            effectiveTo = Text(row, "effectiveTo"),
            localTime = sendsTime ? Text(row, "localTime") : null,
            dayPeriod,
            mealRelation = Text(row, "mealRelation"),
            minimumIntervalMinutes = Number(row, "minimumIntervalMinutes"),
            instructions = Text(row, "instructions"),
        };

        var versionsBefore = await VersionsAsync();

        // The same edit, twice: one version appended, one event, the same answer.
        var first = await client.PutOk(planPath, body);
        var second = await client.PutOk(planPath, body);
        Assert.Equal(first.GetProperty("versionId").GetGuid(), second.GetProperty("versionId").GetGuid());
        Assert.Equal(2, first.GetProperty("versionNumber").GetInt32());
        Assert.Equal(2, second.GetProperty("versionNumber").GetInt32());
        Assert.Equal(versionsBefore + 1, await VersionsAsync());
        Assert.Equal(1, await EventsAsync(ChangeKind.VersionAppended));

        // The details the phone does not show came back whole, so they were not dropped.
        var appended = await db.TreatmentPlanVersions.AsNoTracking()
            .SingleAsync(version => version.Id == first.GetProperty("versionId").GetGuid());
        Assert.Equal(new Domain.Quantities.ExactQuantity(1, 1), appended.Dose);
        Assert.Equal(360, appended.MinimumIntervalMinutes);
        Assert.Equal("Synthetic instruction", appended.Instructions);

        // The time the phone does not send next to a part of the day is dropped, by
        // decision: the new version reminds in the morning, as its part of the day says.
        Assert.Null(appended.LocalTime);
        Assert.Equal(Domain.Scheduling.DayPeriod.Morning, appended.DayPeriod);

        // The delete, twice: one deletion, its date unmoved, and the plan leaves the list.
        Assert.Equal(HttpStatusCode.NoContent, (await client.DeleteAsync(planPath)).StatusCode);
        var deletedAt = (await db.TreatmentPlans.AsNoTracking().SingleAsync(p => p.Id == plan)).DeletedAt;
        Assert.NotNull(deletedAt);
        Assert.Equal(HttpStatusCode.NoContent, (await client.DeleteAsync(planPath)).StatusCode);
        Assert.Equal(deletedAt, (await db.TreatmentPlans.AsNoTracking().SingleAsync(p => p.Id == plan)).DeletedAt);
        Assert.Equal(1, await EventsAsync(ChangeKind.Deleted));
        var after = await client.GetOk($"/api/households/{household}/workspace");
        Assert.Empty(after.GetProperty("plans").EnumerateArray());

        // A deleted plan takes no edit.
        Assert.Equal(HttpStatusCode.NotFound, (await client.PutAsJsonAsync(planPath, body)).StatusCode);

        // A plan the household never had — a create refused before the edit or the delete
        // went out — is a plain 404, never a 204 that would hide the loss.
        var unknown = $"/api/households/{household}/plans/{Guid.NewGuid()}";
        Assert.Equal(HttpStatusCode.NotFound, (await client.PutAsJsonAsync(unknown, body)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await client.DeleteAsync(unknown)).StatusCode);
    }

    /// <summary>
    /// An edit may only point a plan at this household's own person and medicine, as a
    /// create may. Another household's ids are refused, and the plan is untouched. Its own
    /// medicine still edits after being archived.
    /// </summary>
    [PostgreSqlFact]
    public async Task A_plan_edit_cannot_point_at_another_households_person_or_medicine()
    {
        await using var harness = new ApiTestHarness();
        var (client, household) = await harness.NewHouseholdAsync();
        var (person, definition) = await SyntheticHouseholdAsync(client, household);
        var plan = await PlanAsync(client, household, person, definition);
        var planPath = $"/api/households/{household}/plans/{plan}";

        var (otherClient, otherHousehold) = await harness.NewHouseholdAsync();
        var (otherPerson, otherDefinition) = await SyntheticHouseholdAsync(otherClient, otherHousehold);

        object Edit(Guid personId, Guid definitionId, long doseNumerator) => new
        {
            personId,
            medicationDefinitionId = definitionId,
            doseNumerator,
            doseDenominator = 1,
            timeZoneId = "UTC",
            kind = "Scheduled",
            pattern = "Daily",
            localTime = "08:00:00",
            effectiveFrom = DateOnly.FromDateTime(DateTime.UtcNow).ToString("yyyy-MM-dd"),
        };

        var foreignPerson = await client.PutAsJsonAsync(planPath, Edit(otherPerson, definition, 2));
        Assert.Equal(HttpStatusCode.BadRequest, foreignPerson.StatusCode);
        var foreignMedicine = await client.PutAsJsonAsync(planPath, Edit(person, otherDefinition, 2));
        Assert.Equal(HttpStatusCode.BadRequest, foreignMedicine.StatusCode);

        await using var db = harness.NewDbContext();
        var stored = await db.TreatmentPlans.AsNoTracking().SingleAsync(p => p.Id == plan);
        Assert.Equal(person, stored.PersonId);
        Assert.Equal(definition, stored.MedicationDefinitionId);
        Assert.Equal(1, await db.TreatmentPlanVersions.AsNoTracking().CountAsync(v => v.TreatmentPlanId == plan));

        // Archived, the plan's own medicine still takes an edit: no new pointer at anything.
        Assert.Equal(HttpStatusCode.NoContent,
            (await client.DeleteAsync($"/api/households/{household}/medication-definitions/{definition}")).StatusCode);
        var edited = await client.PutAsJsonAsync(planPath, Edit(person, definition, 3));
        Assert.Equal(HttpStatusCode.OK, edited.StatusCode);
    }

    private static void AssertEveryFieldPresent(JsonElement row, string[] fields)
    {
        var missing = fields.Where(field => !row.TryGetProperty(field, out _)).ToArray();

        Assert.True(
            missing.Length == 0,
            $"The mobile client reads {string.Join(", ", missing)}, and the server no longer "
            + "sends it. Either keep the field, or change MobileContractTests deliberately "
            + "after deciding what its loss costs the phone.");
    }

    private static async Task<Guid> PlanAsync(
        HttpClient client,
        Guid household,
        Guid person,
        Guid definition)
    {
        var plan = await client.PostOk($"/api/households/{household}/plans", new
        {
            personId = person,
            medicationDefinitionId = definition,

            // Half a tablet, so the fraction is on the wire rather than implied.
            doseNumerator = 1,
            doseDenominator = 2,
            timeZoneId = "UTC",
            kind = "Scheduled",
            pattern = "Daily",
            localTime = "08:00:00",
            dayPeriod = "Morning",
            mealRelation = "AfterFood",
            minimumIntervalMinutes = 360,
            instructions = "Synthetic instruction",
        });

        return plan.GetProperty("id").GetGuid();
    }

    private static async Task<(Guid PersonId, Guid DefinitionId)> SyntheticHouseholdAsync(
        HttpClient client,
        Guid household)
    {
        var person = await client.PostId(
            $"/api/households/{household}/people", new { name = "Synthetic person" });

        var definition = await client.PostId(
            $"/api/households/{household}/medication-definitions",
            new
            {
                name = "Synthetic tablet",
                form = "Tablet",
                unit = "Tablet",
                notes = "Synthetic note",
                cautionWarning = "Synthetic pharmacist warning",
            });

        await client.PostOk($"/api/households/{household}/inventory/{definition}/stock", new
        {
            fullPackages = 1,
            capacityNumerator = 20,
            capacityDenominator = 1,
            openedPackages = Array.Empty<object>(),
        });

        return (person, definition);
    }
}
