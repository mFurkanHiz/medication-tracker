import type { SQLiteDatabase } from 'expo-sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiConfig } from '../lib/api';
import { openTestDatabase } from './node-sqlite.testing';
import { drainOutbox, enqueueCommand } from './outbox';

let keys = 0;
vi.mock('expo-crypto', () => ({ randomUUID: () => `key-${++keys}` }));

/**
 * What the queue really sends for the two commands of mobile part 11: the exact URL and
 * body, through the real queue and the real API client, with only `fetch` replaced. A
 * body that lost the dose's id would build a route with `undefined` in it, and every send
 * would come back as a misleading "not found". All data is synthetic.
 */

const config: ApiConfig = { apiUrl: 'https://api.test', accessToken: 'synthetic' };
let db: SQLiteDatabase;
let sent: { url: string; method: string; body: unknown }[];

beforeEach(async () => {
  ({ db } = await openTestDatabase());
  sent = [];
  vi.stubGlobal('fetch', async (url: string, init: { method: string; body?: string }) => {
    sent.push({ url, method: init.method, body: init.body === undefined ? undefined : JSON.parse(init.body) });
    return new Response(JSON.stringify({ replayed: false }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const queued = async () => (await db.getAllAsync<{ kind: string }>('SELECT kind FROM commands')).map((row) => row.kind);

describe('sending a stock-source correction', () => {
  it("posts to the allocation's correction route with only the server's body", async () => {
    await enqueueCommand(
      db,
      {
        kind: 'allocation.correct',
        targetId: 'a1',
        medicationId: 'm1',
        body: { target: 'SpecificPackage', packageId: 'b2', reason: 'synthetic reason', administrationId: 'e1', packageLabel: 2 },
      },
      '2026-12-23T10:00:00Z',
    );

    expect(await drainOutbox(db, config, 'h1', '2026-12-23T10:01:00Z')).toEqual({ delivered: 1, rejected: 0, stoppedOffline: false });
    expect(sent).toEqual([
      {
        url: 'https://api.test/api/households/h1/administrations/e1/allocations/a1/correction',
        method: 'POST',
        body: { target: 'SpecificPackage', packageId: 'b2', reason: 'synthetic reason' },
      },
    ]);
    expect(await queued()).toEqual([]);
  });
});

describe('sending a count correction', () => {
  it("posts to the revised count's revisions route, keyed in the body", async () => {
    const key = await enqueueCommand(
      db,
      {
        kind: 'inventory.revise',
        targetId: 'batch-1',
        medicationId: null,
        body: { lines: [{ medicationDefinitionId: 'm1', observedNumerator: 12, observedDenominator: 1 }], note: null },
      },
      '2026-12-23T10:00:00Z',
    );

    await drainOutbox(db, config, 'h1', '2026-12-23T10:01:00Z');
    expect(sent).toEqual([
      {
        url: 'https://api.test/api/households/h1/inventory/count-sessions/batch-1/revisions',
        method: 'POST',
        body: {
          lines: [{ medicationDefinitionId: 'm1', observedNumerator: 12, observedDenominator: 1 }],
          note: null,
          idempotencyKey: key,
        },
      },
    ]);
    expect(await queued()).toEqual([]);
  });
});
