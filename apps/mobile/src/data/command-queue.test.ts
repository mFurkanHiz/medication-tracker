import type { SQLiteDatabase } from 'expo-sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { applyLocalEffect, applyQueuedEffects } from './command-queue';
import { openTestDatabase, type RawDatabase } from './node-sqlite.testing';

/**
 * The queued commands' local effects against a real SQLite database (Node's own), at the
 * real schema. The rule these pin: an effect is re-applied after every refresh, so it must
 * land on the same numbers however often it runs, and a stock-source correction must move
 * the amount once and never change the medicine's total. All data is synthetic.
 */

let raw: RawDatabase;
let db: SQLiteDatabase;

/** What a refresh writes for the synthetic medicine: two boxes and one dose from Box 1. */
function writeSnapshot(state: { box1: number; box2: number; box2State?: string; total?: number; allocation?: string; allocationBox?: string }) {
  raw.exec('DELETE FROM medications; DELETE FROM packages; DELETE FROM activity_allocations;');
  raw.prepare(
    `INSERT INTO medications (id, name, unit, total_numerator, total_denominator, package_count) VALUES ('m1', 'Synthetic tablet', 'Tablet', ?, 1, 2)`,
  ).run(state.total ?? state.box1 + state.box2);
  const box = raw.prepare(
    `INSERT INTO packages (id, medication_id, ordinal, state, remaining_numerator, remaining_denominator, capacity_numerator, capacity_denominator)
     VALUES (?, 'm1', ?, ?, ?, 1, 20, 1)`,
  );
  box.run('b1', 1, 'Opened', state.box1);
  box.run('b2', 2, state.box2State ?? 'Sealed', state.box2);
  raw.prepare(
    `INSERT INTO activity_allocations (id, administration_event_id, package_id, package_label, quantity_numerator, quantity_denominator)
     VALUES (?, 'e1', ?, ?, 1, 1)`,
  ).run(state.allocation ?? 'a1', state.allocationBox ?? 'b1', state.allocationBox === 'b2' ? 2 : 1);
}

const boxes = () =>
  Object.fromEntries(
    (raw.prepare('SELECT id, state, remaining_numerator AS n, remaining_denominator AS d FROM packages ORDER BY id').all() as {
      id: string; state: string; n: number; d: number;
    }[]).map((row) => [row.id, `${row.state} ${row.n}/${row.d}`]),
  );
const total = () => (raw.prepare("SELECT total_numerator AS n FROM medications WHERE id = 'm1'").get() as { n: number }).n;
const allocations = () =>
  raw.prepare('SELECT id, package_id AS packageId, package_label AS label FROM activity_allocations ORDER BY id').all();

const toBox2 = {
  kind: 'allocation.correct',
  targetId: 'a1',
  payload: JSON.stringify({ target: 'SpecificPackage', packageId: 'b2', reason: null, administrationId: 'e1', packageLabel: 2 }),
};

beforeEach(async () => {
  ({ raw, db } = await openTestDatabase());
});

describe('a queued stock-source correction', () => {
  it('moves the amount from one box to the other once, the total unchanged, and opens a sealed target', async () => {
    writeSnapshot({ box1: 19, box2: 20 });

    await applyLocalEffect(db, toBox2);
    expect(boxes()).toEqual({ b1: 'Opened 20/1', b2: 'Opened 19/1' });
    expect(total()).toBe(39);
    expect(allocations()).toEqual([{ id: 'pending:a1', packageId: 'b2', label: 2 }]);

    // Applied again with nothing refreshed in between: nothing moves twice.
    await applyLocalEffect(db, toBox2);
    expect(boxes()).toEqual({ b1: 'Opened 20/1', b2: 'Opened 19/1' });
    expect(total()).toBe(39);
  });

  it('is applied again over a refresh the server has not caught up with, and never over one it has', async () => {
    raw.prepare(
      `INSERT INTO commands (idempotency_key, kind, target_id, medication_id, payload, created_at) VALUES ('k1', ?, ?, 'm1', ?, '2026-12-23T10:00:00Z')`,
    ).run(toBox2.kind, toBox2.targetId, toBox2.payload);

    // The server has not heard yet: the refresh lists the old allocation, and the move is made.
    writeSnapshot({ box1: 19, box2: 20 });
    await applyQueuedEffects(db);
    expect(boxes()).toEqual({ b1: 'Opened 20/1', b2: 'Opened 19/1' });

    // The answer was lost but the server made the correction: the refresh lists the
    // replacement instead, already on Box 2, and the effect finds nothing to move.
    writeSnapshot({ box1: 20, box2: 19, box2State: 'Opened', allocation: 'a2', allocationBox: 'b2' });
    await applyQueuedEffects(db);
    expect(boxes()).toEqual({ b1: 'Opened 20/1', b2: 'Opened 19/1' });
    expect(total()).toBe(39);
    expect(allocations()).toEqual([{ id: 'a2', packageId: 'b2', label: 2 }]);
  });

  it('moves to the loose stock only when the loose stock is there to take it', async () => {
    const toLoose = {
      kind: 'allocation.correct',
      targetId: 'a1',
      payload: JSON.stringify({ target: 'LooseStock', packageId: null, reason: null, administrationId: 'e1', packageLabel: null }),
    };

    // 19 + 20 in boxes and a total of 39: nothing loose, so nothing may be charged to it.
    writeSnapshot({ box1: 19, box2: 20 });
    await applyLocalEffect(db, toLoose);
    expect(boxes()).toEqual({ b1: 'Opened 19/1', b2: 'Sealed 20/1' });
    expect(allocations()).toEqual([{ id: 'a1', packageId: 'b1', label: 1 }]);

    // Two loose: Box 1 gets its tablet back and the loose stock pays, the total unchanged.
    writeSnapshot({ box1: 19, box2: 20, total: 41 });
    await applyLocalEffect(db, toLoose);
    expect(boxes()).toEqual({ b1: 'Opened 20/1', b2: 'Sealed 20/1' });
    expect(total()).toBe(41);
    expect(allocations()).toEqual([{ id: 'pending:a1', packageId: null, label: null }]);
  });

  it('leaves to the server a target that is out of use or too small, and never goes below zero', async () => {
    writeSnapshot({ box1: 19, box2: 0, box2State: 'Opened', total: 19 });
    await applyLocalEffect(db, toBox2);
    expect(boxes()).toEqual({ b1: 'Opened 19/1', b2: 'Opened 0/1' });

    writeSnapshot({ box1: 19, box2: 20, box2State: 'Lost', total: 19 });
    await applyLocalEffect(db, toBox2);
    expect(boxes()).toEqual({ b1: 'Opened 19/1', b2: 'Lost 20/1' });
    expect(allocations()).toEqual([{ id: 'a1', packageId: 'b1', label: 1 }]);
  });
});

describe('a queued count correction', () => {
  it('sets each counted row as a count does, the same however often it is applied', async () => {
    writeSnapshot({ box1: 19, box2: 20 });
    const revise = {
      kind: 'inventory.revise',
      targetId: 'batch-1',
      payload: JSON.stringify({
        idempotencyKey: 'k2',
        lines: [{ medicationDefinitionId: 'm1', packageId: 'b1', observedNumerator: 35, observedDenominator: 2 }],
        note: null,
      }),
    };

    await applyLocalEffect(db, revise);
    await applyLocalEffect(db, revise);
    expect(boxes()).toEqual({ b1: 'Opened 35/2', b2: 'Sealed 20/1' });
    expect(raw.prepare("SELECT total_numerator AS n, total_denominator AS d FROM medications WHERE id = 'm1'").get()).toEqual({
      n: 75,
      d: 2,
    });
  });
});
