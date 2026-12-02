import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { openDb, runMigrations, type DbHandle } from '../db/client';
import { accounts, balanceSnapshots, syncLog, transactions } from '../db/schema';
import { FakeAkahu, account, pendingTxn, txn } from '../test/fake-akahu';
import { SyncInProgressError, SyncService, readSyncStatus } from './sync-service';

let handle: DbHandle;
let fake: FakeAkahu;
let clock: Date;

function service() {
  return new SyncService({ db: handle.db, client: fake.client(), now: () => clock });
}

const allTxns = () => handle.db.select().from(transactions).all();
const settled = () => allTxns().filter((t) => !t.isPending);
const pending = () => allTxns().filter((t) => t.isPending);

beforeEach(() => {
  handle = openDb(':memory:');
  runMigrations(handle.db);
  fake = new FakeAkahu();
  clock = new Date('2026-12-02T01:00:00.000Z'); // 2pm NZDT, 2 Dec
  fake.state.accounts = [account('acc_1'), account('acc_2', { name: 'Savings', type: 'SAVINGS' })];
  fake.state.transactions = [
    txn('t1', 'acc_1', '2026-11-28T11:00:00.000Z', -12.5, {
      merchant: { _id: 'm1', name: 'Countdown' },
      category: {
        _id: 'c1',
        name: 'Supermarkets and grocery stores',
        groups: { personal_finance: { _id: 'g1', name: 'Food' } },
      },
    }),
    txn('t2', 'acc_1', '2026-11-29T11:00:00.000Z', 2500),
    txn('t3', 'acc_2', '2026-11-30T11:00:00.000Z', -0.1),
  ];
});

afterEach(() => handle.close());

describe('initial backfill', () => {
  it('stores accounts, transactions and a balance snapshot', async () => {
    const entry = await service().run({ trigger: 'manual' });

    expect(entry).toMatchObject({
      status: 'success',
      kind: 'backfill',
      accounts: 2,
      added: 3,
      updated: 0,
      removed: 0,
      pending: 0,
    });

    const accs = handle.db.select().from(accounts).all();
    expect(accs).toHaveLength(2);
    expect(accs[0]).toMatchObject({
      akahuId: 'acc_1',
      institution: 'ASB',
      balanceCents: 123456,
      availableCents: 120000,
    });

    const t1 = settled().find((t) => t.akahuId === 't1')!;
    expect(t1).toMatchObject({
      amountCents: -1250,
      merchant: 'Countdown',
      akahuCategory: 'Supermarkets and grocery stores',
      akahuCategoryGroup: 'Food',
      postedOn: '2026-11-29', // 11:00Z on the 28th is midnight on the 29th in NZ
    });
    expect(settled().find((t) => t.akahuId === 't3')!.amountCents).toBe(-10);

    const snaps = handle.db.select().from(balanceSnapshots).all();
    expect(snaps).toHaveLength(2);
    expect(snaps[0]!.snapshotOn).toBe('2026-12-02');
  });

  it('requests the full backfill window ending now', async () => {
    await service().run({ trigger: 'manual' });
    const first = fake.requests.find((r) => r.path === '/transactions')!;
    expect(first.query.get('end')).toBe('2026-12-02T01:00:00.000Z');
    // 730 days earlier
    expect(first.query.get('start')).toBe('2024-12-02T01:00:00.000Z');
  });
});

describe('idempotency', () => {
  it('re-syncing the same data creates no duplicates and reports nothing changed', async () => {
    await service().run({ trigger: 'manual' });
    clock = new Date('2026-12-02T03:00:00.000Z');
    const second = await service().run({ trigger: 'manual' });

    expect(second).toMatchObject({
      status: 'success',
      kind: 'incremental',
      added: 0,
      updated: 0,
      removed: 0,
    });
    expect(settled()).toHaveLength(3);
    expect(handle.db.select().from(accounts).all()).toHaveLength(2);
    // Same NZ day: snapshot updated in place, not duplicated.
    expect(handle.db.select().from(balanceSnapshots).all()).toHaveLength(2);
  });

  it('incremental sync re-fetches an overlap window before the last success', async () => {
    await service().run({ trigger: 'manual' });
    clock = new Date('2026-12-03T01:00:00.000Z');
    await service().run({ trigger: 'manual' });

    const starts = fake.requests
      .filter((r) => r.path === '/transactions' && !r.query.has('cursor'))
      .map((r) => r.query.get('start'));
    // Last success started 2026-12-02T01:00Z; minus 14 days overlap.
    expect(starts[1]).toBe('2026-11-18T01:00:00.000Z');
  });

  it('updates enrichment from Akahu but keeps user-owned fields', async () => {
    await service().run({ trigger: 'manual' });
    handle.db
      .update(transactions)
      .set({ notes: 'birthday present', isTransfer: true })
      .where(eq(transactions.akahuId, 't2'))
      .run();

    fake.state.transactions[1] = {
      ...fake.state.transactions[1],
      merchant: { _id: 'm2', name: 'Employer Ltd' },
      updated_at: '2026-12-02T02:00:00.000Z',
    };
    clock = new Date('2026-12-02T03:00:00.000Z');
    const entry = await service().run({ trigger: 'manual' });

    expect(entry.updated).toBe(1);
    const t2 = settled().find((t) => t.akahuId === 't2')!;
    expect(t2).toMatchObject({
      merchant: 'Employer Ltd',
      notes: 'birthday present',
      isTransfer: true,
    });
  });
});

describe('upstream deletions', () => {
  it('removes a transaction Akahu replaced with a new _id', async () => {
    await service().run({ trigger: 'manual' });

    // Bank edited t1; Akahu couldn't match it, so it deleted t1 and created t1b.
    fake.state.transactions[0] = { ...fake.state.transactions[0], _id: 't1b', amount: -13.5 };
    clock = new Date('2026-12-02T03:00:00.000Z');
    const entry = await service().run({ trigger: 'manual' });

    expect(entry).toMatchObject({ added: 1, removed: 1 });
    expect(
      settled()
        .map((t) => t.akahuId)
        .sort(),
    ).toEqual(['t1b', 't2', 't3']);
  });

  it('does not remove transactions older than the fetched window', async () => {
    fake.state.transactions.push(txn('old', 'acc_1', '2026-10-01T11:00:00.000Z', -5));
    await service().run({ trigger: 'manual' });

    // Akahu stops returning it, but it's outside the incremental window: keep it.
    fake.state.transactions = fake.state.transactions.filter((t) => t._id !== 'old');
    clock = new Date('2026-12-02T03:00:00.000Z');
    const entry = await service().run({ trigger: 'manual' });

    expect(entry.removed).toBe(0);
    expect(settled().some((t) => t.akahuId === 'old')).toBe(true);
  });

  it('does not wipe the window when Akahu returns zero transactions', async () => {
    await service().run({ trigger: 'manual' });
    fake.state.transactions = [];
    clock = new Date('2026-12-02T03:00:00.000Z');
    const entry = await service().run({ trigger: 'manual' });

    expect(entry.removed).toBe(0);
    expect(settled()).toHaveLength(3);
  });
});

describe('pending transactions', () => {
  it('replaces the pending set each sync and reconciles pending to settled', async () => {
    fake.state.pending = [
      pendingTxn('acc_1', '2026-12-01T11:00:00.000Z', -4.5, 'COFFEE CO'),
      pendingTxn('acc_1', '2026-12-01T11:00:00.000Z', -4.5, 'COFFEE CO'), // identical twin
    ];
    const first = await service().run({ trigger: 'manual' });
    expect(first.pending).toBe(2);
    expect(pending()).toHaveLength(2);

    // Same pending set again: no duplicates.
    clock = new Date('2026-12-02T02:00:00.000Z');
    await service().run({ trigger: 'manual' });
    expect(pending()).toHaveLength(2);

    // One coffee settles.
    fake.state.pending = [fake.state.pending[0]!];
    fake.state.transactions.push(txn('t4', 'acc_1', '2026-12-01T11:00:00.000Z', -4.5));
    clock = new Date('2026-12-02T03:00:00.000Z');
    const third = await service().run({ trigger: 'manual' });

    expect(third).toMatchObject({ added: 1, pending: 1 });
    expect(pending()).toHaveLength(1);
    expect(settled()).toHaveLength(4);
  });
});

describe('failures', () => {
  it('records auth errors, leaves data intact and flags reconnect', async () => {
    await service().run({ trigger: 'manual' });
    fake.failures = [{ status: 401, body: { success: false, message: 'Unauthorized' } }];
    clock = new Date('2026-12-02T03:00:00.000Z');
    const entry = await service().run({ trigger: 'schedule' });

    expect(entry).toMatchObject({ status: 'error', errorCode: 'AKAHU_AUTH' });
    expect(settled()).toHaveLength(3);
    expect(readSyncStatus(handle.db, true, null, clock).needsReconnect).toBe(true);

    // A later success clears the flag.
    clock = new Date('2026-12-02T04:00:00.000Z');
    await service().run({ trigger: 'manual' });
    expect(readSyncStatus(handle.db, true, null, clock).needsReconnect).toBe(false);
  });

  it('writes nothing when a fetch fails part-way', async () => {
    // /accounts succeeds, then /transactions fails with a non-retryable 400.
    const origFetch = fake.fetch;
    fake.fetch = async (input, init) => {
      if (String(input).includes('/transactions')) {
        return new Response(JSON.stringify({ success: false, message: 'boom' }), { status: 400 });
      }
      return origFetch(input, init);
    };
    const entry = await service().run({ trigger: 'manual' });

    expect(entry.status).toBe('error');
    expect(handle.db.select().from(accounts).all()).toHaveLength(0);
  });
});

describe('locking', () => {
  it('refuses to start while another sync is running', async () => {
    handle.db
      .insert(syncLog)
      .values({ startedAt: '2026-12-02T00:55:00.000Z', status: 'running', trigger: 'cli' })
      .run();
    await expect(service().run({ trigger: 'manual' })).rejects.toBeInstanceOf(SyncInProgressError);
  });

  it('releases a stale lock left by a crashed process', async () => {
    handle.db
      .insert(syncLog)
      .values({ startedAt: '2026-12-01T20:00:00.000Z', status: 'running', trigger: 'cli' })
      .run();
    const entry = await service().run({ trigger: 'manual' });
    expect(entry.status).toBe('success');

    const stale = handle.db.select().from(syncLog).where(eq(syncLog.id, 1)).get()!;
    expect(stale).toMatchObject({ status: 'error', errorCode: 'INTERNAL' });
  });

  it('rejects a concurrent run in the same process', async () => {
    const svc = service();
    const a = svc.run({ trigger: 'manual' });
    await expect(svc.run({ trigger: 'manual' })).rejects.toBeInstanceOf(SyncInProgressError);
    expect((await a).status).toBe('success');
  });
});

describe('refresh', () => {
  it('asks Akahu to refresh at most once per cooldown', async () => {
    const first = await service().run({ trigger: 'manual', refresh: true });
    expect(first.refreshRequested).toBe(true);

    clock = new Date('2026-12-02T01:05:00.000Z'); // 5 min later
    const second = await service().run({ trigger: 'manual', refresh: true });
    expect(second.refreshRequested).toBe(false);

    clock = new Date('2026-12-02T01:20:00.000Z'); // 20 min after first
    const third = await service().run({ trigger: 'manual', refresh: true });
    expect(third.refreshRequested).toBe(true);
    expect(fake.count('/refresh')).toBe(2);
  });
});
