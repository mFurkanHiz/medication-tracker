import type { SQLiteDatabase } from 'expo-sqlite';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api, type ActivityResponse, type ApiConfig, type ApiQuantity, type WorkspacePackage, type WorkspaceResponse } from '../lib/api';
import { canCorrectSource, correctableAllocations } from '../lib/commands';
import { enqueueCommand } from './outbox';
import { openTestDatabase } from './node-sqlite.testing';
import { readCorrectionTargets, readHistory, refreshSnapshot } from './snapshot';

let keys = 0;
vi.mock('expo-crypto', () => ({ randomUUID: () => `key-${++keys}` }));

/**
 * The pipeline that decides whether History offers "Correct the stock source", from the
 * server's answers to what the sheet may name: the refresh writing each dose's active
 * allocations, History reading them back per dose, and a queued correction holding the
 * offer back. Run through the real refresh against a real SQLite database (Node's own) at
 * the real schema, with only the HTTP calls replaced. All data is synthetic.
 */

const config: ApiConfig = { apiUrl: 'https://api.test', accessToken: 'synthetic' };
const q = (numerator: number, denominator = 1): ApiQuantity => ({ numerator, denominator, display: `${numerator}/${denominator}` });

function box(id: string, ordinal: number, state: WorkspacePackage['state'], remaining: number, holderPersonId: string | null = null) {
  const view: WorkspacePackage = {
    id,
    ordinal,
    label: ordinal === 2 ? 'Synthetic spare' : null,
    state,
    isEmpty: remaining === 0,
    nominalCapacity: q(20),
    remaining: q(remaining),
    unit: 'Tablet',
    ownerPersonId: null,
    holderPersonId,
    isPinned: false,
  };
  return { view, activeLoanId: holderPersonId === null ? null : `loan-${id}` };
}

/**
 * Box 1 lost since the first dose, Box 2 open, Box 3 sealed and lent to the other person,
 * Box 4 open in the dose-taker's own hands. `total` is the medicine's total.
 */
function workspace(total: number): WorkspaceResponse {
  return {
    householdId: 'h1',
    people: [
      { id: 'p1', name: 'Synthetic person', isArchived: false },
      { id: 'p2', name: 'Synthetic borrower', isArchived: false },
    ],
    medications: [
      {
        id: 'm1',
        name: 'Synthetic tablet',
        strength: null,
        unit: 'Tablet',
        isArchived: false,
        total: q(total),
        packageCount: 4,
        loose: q(0),
        packages: [box('b1', 1, 'Lost', 0), box('b2', 2, 'Opened', 20), box('b3', 3, 'Sealed', 20, 'p2'), box('b4', 4, 'Opened', 5, 'p1')],
      },
    ],
    plans: [],
  } as unknown as WorkspaceResponse;
}

function dose(id: string, allocations: NonNullable<ActivityResponse['administrations'][number]['allocations']>) {
  return {
    id,
    personId: 'p1',
    medicationDefinitionId: 'm1',
    outcome: 'Taken',
    stockSource: 'TrackedInventory',
    actualQuantity: q(1),
    scheduledFor: null,
    occurredAt: `2026-12-2${id === 'e1' ? '1' : '2'}T08:00:00Z`,
    recordedAt: `2026-12-2${id === 'e1' ? '1' : '2'}T08:00:00Z`,
    latenessMinutes: null,
    allocations,
  };
}

const activity: ActivityResponse = {
  inventory: [],
  administrations: [
    // Drawn from Box 1 before it was marked lost.
    dose('e1', [{ id: 'a1', packageId: 'b1', packageLabel: 1, quantity: q(1) }]),
    // A split dose: half from Box 2, half from the loose stock.
    dose('e2', [
      { id: 'a3', packageId: null, packageLabel: null, quantity: q(1, 2) },
      { id: 'a2', packageId: 'b2', packageLabel: 2, quantity: q(1, 2) },
    ]),
  ],
  allocationCorrections: [],
};

let db: SQLiteDatabase;

async function refresh(total = 45) {
  vi.spyOn(api, 'workspace').mockResolvedValue(workspace(total));
  vi.spyOn(api, 'today').mockResolvedValue({ date: '2026-12-23', due: [] });
  vi.spyOn(api, 'activity').mockResolvedValue(activity);
  vi.spyOn(api, 'countSessions').mockResolvedValue({ sessions: [] });
  await refreshSnapshot(db, config, 'h1', '2026-12-23', '2026-12-23T10:00:00Z');
}

async function historyDose(administrationId: string) {
  const row = (await readHistory(db)).administrations.find((candidate) => candidate.administrationId === administrationId);
  if (!row) {
    throw new Error(`no history row for ${administrationId}`);
  }
  return row;
}

beforeEach(async () => {
  ({ db } = await openTestDatabase());
});

describe('History and the stock-source correction', () => {
  it("lists each dose's allocations under the server's id, and offers no correction of a lost box's", async () => {
    await refresh();

    const fromLost = await historyDose('e1');
    expect(fromLost.id).toBe('administration:e1');
    expect(fromLost.allocations).toEqual([
      { id: 'a1', packageId: 'b1', packageLabel: 1, quantity: { numerator: 1, denominator: 1 }, sourceInUse: false },
    ]);
    expect(fromLost.correctionPending).toBe(false);
    expect(canCorrectSource(fromLost)).toBe(false);

    // Grouped per dose, boxes first by ordinal, the loose stock last; both may be moved.
    const split = await historyDose('e2');
    expect(split.allocations.map((allocation) => [allocation.id, allocation.sourceInUse])).toEqual([
      ['a2', true],
      ['a3', true],
    ]);
    expect(correctableAllocations(split.allocations)).toHaveLength(2);
    expect(canCorrectSource(split)).toBe(true);
  });

  it('holds the offer back while a correction of the dose is queued, even one whose effect moved nothing', async () => {
    await refresh();

    // Queued while Box 1 was still in use, then the refresh says it was lost: the local
    // effect moves nothing and the allocation keeps its server id. Only the queued
    // command now stops a second correction, which the server would refuse.
    await enqueueCommand(
      db,
      {
        kind: 'allocation.correct',
        targetId: 'a1',
        medicationId: 'm1',
        body: { target: 'SpecificPackage', packageId: 'b2', reason: null, administrationId: 'e1', packageLabel: 2 },
      },
      '2026-12-23T10:01:00Z',
    );
    const waiting = await historyDose('e1');
    expect(waiting.allocations.map((allocation) => allocation.id)).toEqual(['a1']);
    expect(waiting.correctionPending).toBe(true);
    expect(canCorrectSource({ ...waiting, allocations: waiting.allocations.map((a) => ({ ...a, sourceInUse: true })) })).toBe(false);

    // A correction from a box in use moves the amount at once and waits as a pending row.
    await enqueueCommand(
      db,
      {
        kind: 'allocation.correct',
        targetId: 'a2',
        medicationId: 'm1',
        body: { target: 'SpecificPackage', packageId: 'b4', reason: null, administrationId: 'e2', packageLabel: 4 },
      },
      '2026-12-23T10:02:00Z',
    );
    const moved = await historyDose('e2');
    expect(moved.allocations.map((allocation) => allocation.id)).toEqual(['pending:a2', 'a3']);
    expect(moved.correctionPending).toBe(true);
    expect(canCorrectSource(moved)).toBe(false);

    // Still held back after the next refresh, which re-applies the queue on top.
    await refresh();
    expect((await historyDose('e1')).correctionPending).toBe(true);
    expect((await historyDose('e2')).correctionPending).toBe(true);
    expect((await historyDose('e2')).allocations.map((allocation) => allocation.id)).toEqual(['pending:a2', 'a3']);
  });
});

describe('readCorrectionTargets', () => {
  it("offers boxes in use that are not in someone else's hands, by ordinal, and the loose stock", async () => {
    // 20 + 20 + 5 in boxes in use and a total of 47: two loose.
    await refresh(47);

    expect(await readCorrectionTargets(db, 'm1', 'p1')).toEqual({
      boxes: [
        { id: 'b2', ordinal: 2, remaining: { numerator: 20, denominator: 1 } },
        { id: 'b4', ordinal: 4, remaining: { numerator: 5, denominator: 1 } },
      ],
      loose: { numerator: 2, denominator: 1 },
    });

    // Nobody's dose may come out of a box someone holds.
    expect((await readCorrectionTargets(db, 'm1', null)).boxes.map((target) => target.id)).toEqual(['b2']);
  });

  it('never offers a negative loose stock when the boxes hold more than the total', async () => {
    await refresh(44);
    expect((await readCorrectionTargets(db, 'm1', 'p1')).loose).toEqual({ numerator: 0, denominator: 1 });
  });
});
