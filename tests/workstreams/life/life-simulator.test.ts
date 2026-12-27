import { describe, expect, it } from 'vitest';
import { OrderEventSchema, OrderSchema } from '../../../packages/contracts/src/index.js';
import type { Actor, DatabaseStore, DomainError } from '../../../packages/core/src/index.js';
import { createMemoryDatabase, type MemoryDatabaseStore } from '../../../packages/db/src/index.js';
import { createOrdersService } from '../../../packages/orders/src/index.js';
import { expectDomainErrorCode } from '../../harness/assertions.js';
import { runBarrierRace } from '../../harness/barriers.js';
import { FakeClock } from '../../harness/clock.js';

const BASE_ISO = '2026-12-26T12:00:00.000Z';

function makeActor(owner: string, channel: Actor['channel'] = 'EXTERNAL'): Actor {
  return {
    owner,
    accountKind: 'EVAL',
    credentialId: `cred-${owner}`,
    channel
  };
}

async function seedOrderFixture(
  db: MemoryDatabaseStore,
  options: {
    owner: string;
    orderId: string;
    placedAt?: string;
    state?: 'PLACED' | 'ACCEPTED' | 'PREPARING' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'CANCELLED';
    seq?: number;
    nextDueAt?: string | null;
    events?: Array<{
      seq: number;
      state: 'PLACED' | 'ACCEPTED' | 'PREPARING' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'CANCELLED';
      occurredAt: string;
      cause: 'PLACE' | 'SIMULATE' | 'CANCEL';
    }>;
  }
): Promise<void> {
  const placedAt = options.placedAt ?? BASE_ISO;
  const state = options.state ?? 'PLACED';
  const seq = options.seq ?? 1;
  const nextDueAt =
    options.nextDueAt !== undefined
      ? options.nextDueAt
      : state === 'DELIVERED' || state === 'CANCELLED'
        ? null
        : new Date(Date.parse(placedAt) + 15_000).toISOString();

  const cartId = `cart-${options.orderId}`;
  const previewId = `prev-${options.orderId}`;
  const existingAccount = await db.accountExistsForTest(options.owner);

  await db.seedFixtureBundleForTest({
    accounts: existingAccount
      ? []
      : [
          {
            id: options.owner,
            kind: 'EVAL',
            issuer: null,
            subject: null,
            state: 'ACTIVE',
            purgeAfter: null,
            createdAt: placedAt,
            updatedAt: placedAt
          }
        ],
    profiles: existingAccount
      ? []
      : [
          {
            owner: options.owner,
            rev: 1,
            onboarded: true,
            diet: 'veg',
            allergens: [],
            city: 'Bengaluru',
            addressLabel: 'Bengaluru (simulated)',
            lat: 12.9716,
            lng: 77.5946,
            locationKind: 'SIMULATED',
            defaultBudgetPaise: 50_000,
            createdAt: placedAt,
            updatedAt: placedAt
          }
        ],
    carts: [
      {
        id: cartId,
        owner: options.owner,
        state: 'PURCHASED',
        rev: 2,
        restaurantId: 'R001',
        constraints: {},
        validationState: 'CURRENT',
        checkedProfileRev: 1,
        createdAt: placedAt,
        updatedAt: placedAt
      }
    ],
    previews: [
      {
        id: previewId,
        owner: options.owner,
        cartId,
        cartRev: 2,
        profileRev: 1,
        restaurantId: 'R001',
        restaurantRev: 1,
        policyRev: 'v1',
        origin: 'EXTERNAL',
        conversationId: null,
        stage: 'CONSUMED',
        issuedAt: placedAt,
        expiresAt: new Date(Date.parse(placedAt) + 5 * 60_000).toISOString(),
        subtotal: 34_300,
        fees: 0,
        total: 34_300,
        etaMinutes: 25,
        snapshot: {},
        challengeDigest: null,
        challengeExpiresAt: null
      }
    ],
    purchases: [
      {
        id: options.orderId,
        owner: options.owner,
        cartId,
        cartRev: 2,
        previewId,
        restaurantId: 'R001',
        restaurantName: 'Udupi Upahar',
        addressSnapshot: {
          label: 'Bengaluru (simulated)',
          lat: 12.9716,
          lng: 77.5946,
          simulated: true
        },
        subtotal: 34_300,
        fees: 0,
        total: 34_300,
        etaMinutes: 25,
        placedAt,
        state,
        seq,
        nextDueAt
      }
    ],
    purchaseLines: [
      {
        purchaseId: options.orderId,
        lineNo: 1,
        sourceDishId: 'D0001',
        name: 'Masala Dosa',
        quantity: 1,
        unitPrice: 34_300,
        lineTotal: 34_300,
        foodFacts: {
          veg_type: 'veg',
          jain_friendly: false,
          allergens: []
        }
      }
    ],
    orderEvents: (
      options.events ?? [
        {
          seq: 1,
          state: 'PLACED',
          occurredAt: placedAt,
          cause: 'PLACE'
        }
      ]
    ).map((ev) => ({
      purchaseId: options.orderId,
      seq: ev.seq,
      state: ev.state,
      occurredAt: ev.occurredAt,
      cause: ev.cause
    }))
  });
}

describe('TLIFE · Order lifecycle, simulator transitions, cancellation & SSE event feed', () => {
  it('trackOrder returns OrderSchema-compliant order and neutral NOT_FOUND for wrong owner or unknown ID', async () => {
    const db = createMemoryDatabase();
    const clock = new FakeClock(BASE_ISO);
    const orders = createOrdersService({ db, clock });

    const ownerA = makeActor('life-owner-a');
    const ownerB = makeActor('life-owner-b');
    await seedOrderFixture(db, { owner: ownerA.owner, orderId: 'ORD_TRACK_1' });

    const order = await orders.trackOrder(ownerA, 'ORD_TRACK_1');
    const parsed = OrderSchema.parse(order);
    expect(parsed.order_id).toBe('ORD_TRACK_1');
    expect(parsed.restaurant_id).toBe('R001');
    expect(parsed.restaurant_name).toBe('Udupi Upahar');
    expect(parsed.totals).toEqual({
      subtotal: 343,
      fees: 0,
      total: 343,
      currency: 'INR'
    });
    expect(parsed.lines).toHaveLength(1);
    expect(parsed.lines[0]?.dish_id).toBe('D0001');
    expect(parsed.status).toBe('PLACED');
    expect(parsed.seq).toBe(1);

    let wrongOwnerMsg = '';
    let unknownMsg = '';
    try {
      await orders.trackOrder(ownerB, 'ORD_TRACK_1');
    } catch (err) {
      expect((err as DomainError).code).toBe('NOT_FOUND');
      wrongOwnerMsg = (err as Error).message;
    }
    try {
      await orders.trackOrder(ownerA, 'ORD_DOES_NOT_EXIST');
    } catch (err) {
      expect((err as DomainError).code).toBe('NOT_FOUND');
      unknownMsg = (err as Error).message;
    }
    expect(wrongOwnerMsg).toBeTruthy();
    expect(wrongOwnerMsg).toBe(unknownMsg);
  });

  it('advanceDue transitions PLACED(1)->ACCEPTED(2)->PREPARING(3)->OUT_FOR_DELIVERY(4)->DELIVERED(5) relative to previous nextDueAt and returns null on mismatch or terminal state', async () => {
    const db = createMemoryDatabase();
    const clock = new FakeClock(BASE_ISO);
    const orders = createOrdersService({ db, clock });

    const actor = makeActor('life-adv-user');
    await seedOrderFixture(db, { owner: actor.owner, orderId: 'ORD_ADV_1' });

    // 1 -> 2 (ACCEPTED): nextDueAt = T0 + 15s + 30s = T0 + 45s
    clock.advanceSeconds(15);
    const accepted = await orders.advanceDue('ORD_ADV_1', 1);
    expect(accepted?.status).toBe('ACCEPTED');
    expect(accepted?.seq).toBe(2);
    const p2 = await db.read((tx) => tx.getPurchaseByIdInternal('ORD_ADV_1'));
    expect(p2?.nextDueAt).toBe(new Date(Date.parse(BASE_ISO) + 45_000).toISOString());

    // Mismatched expectedSeq returns null
    expect(await orders.advanceDue('ORD_ADV_1', 1)).toBeNull();
    expect(await orders.advanceDue('ORD_ADV_1', 99)).toBeNull();
    expect(await orders.advanceDue('ORD_UNKNOWN', 1)).toBeNull();

    // 2 -> 3 (PREPARING): nextDueAt = T0 + 45s + 45s = T0 + 90s
    clock.advanceSeconds(30);
    const preparing = await orders.advanceDue('ORD_ADV_1', 2);
    expect(preparing?.status).toBe('PREPARING');
    expect(preparing?.seq).toBe(3);
    const p3 = await db.read((tx) => tx.getPurchaseByIdInternal('ORD_ADV_1'));
    expect(p3?.nextDueAt).toBe(new Date(Date.parse(BASE_ISO) + 90_000).toISOString());

    // 3 -> 4 (OUT_FOR_DELIVERY): nextDueAt = T0 + 90s + 30s = T0 + 120s
    clock.advanceSeconds(45);
    const out = await orders.advanceDue('ORD_ADV_1', 3);
    expect(out?.status).toBe('OUT_FOR_DELIVERY');
    expect(out?.seq).toBe(4);
    const p4 = await db.read((tx) => tx.getPurchaseByIdInternal('ORD_ADV_1'));
    expect(p4?.nextDueAt).toBe(new Date(Date.parse(BASE_ISO) + 120_000).toISOString());

    // 4 -> 5 (DELIVERED): nextDueAt = null
    clock.advanceSeconds(30);
    const delivered = await orders.advanceDue('ORD_ADV_1', 4);
    expect(delivered?.status).toBe('DELIVERED');
    expect(delivered?.seq).toBe(5);
    const p5 = await db.read((tx) => tx.getPurchaseByIdInternal('ORD_ADV_1'));
    expect(p5?.nextDueAt).toBeNull();

    // Already terminal returns null
    expect(await orders.advanceDue('ORD_ADV_1', 5)).toBeNull();

    // OrderEvent rows appended atomically with cause: 'SIMULATE'
    const events = await db.read((tx) => tx.listOrderEvents('ORD_ADV_1'));
    expect(events.map((e) => ({ seq: e.seq, state: e.state, cause: e.cause }))).toEqual([
      { seq: 1, state: 'PLACED', cause: 'PLACE' },
      { seq: 2, state: 'ACCEPTED', cause: 'SIMULATE' },
      { seq: 3, state: 'PREPARING', cause: 'SIMULATE' },
      { seq: 4, state: 'OUT_FOR_DELIVERY', cause: 'SIMULATE' },
      { seq: 5, state: 'DELIVERED', cause: 'SIMULATE' }
    ]);
  });

  it('cancelOrder succeeds in PLACED & ACCEPTED, rejects PREPARING/OUT_FOR_DELIVERY/DELIVERED, is idempotent on already CANCELLED & requestId, and detects REQUEST_CONFLICT', async () => {
    const db = createMemoryDatabase();
    const clock = new FakeClock(BASE_ISO);
    const orders = createOrdersService({ db, clock });
    const actor = makeActor('life-cancel-user');
    const otherActor = makeActor('life-other-user');

    await seedOrderFixture(db, { owner: actor.owner, orderId: 'ORD_C_PLACED' });
    await seedOrderFixture(db, { owner: actor.owner, orderId: 'ORD_C_ACCEPTED' });
    await seedOrderFixture(db, { owner: actor.owner, orderId: 'ORD_C_PREP' });
    await seedOrderFixture(db, { owner: actor.owner, orderId: 'ORD_C_OUT' });
    await seedOrderFixture(db, { owner: actor.owner, orderId: 'ORD_C_DELIV' });

    // Cancel in PLACED
    clock.advanceSeconds(5);
    const cancelledPlaced = await orders.cancelOrder(actor, 'ORD_C_PLACED', 'req-placed-1');
    expect(OrderSchema.parse(cancelledPlaced).status).toBe('CANCELLED');
    expect(cancelledPlaced.seq).toBe(2);
    const pPlaced = await db.read((tx) => tx.getPurchaseByIdInternal('ORD_C_PLACED'));
    expect(pPlaced?.nextDueAt).toBeNull();
    const evPlaced = await db.read((tx) => tx.listOrderEvents('ORD_C_PLACED'));
    expect(evPlaced.map((e) => ({ seq: e.seq, state: e.state, cause: e.cause }))).toEqual([
      { seq: 1, state: 'PLACED', cause: 'PLACE' },
      { seq: 2, state: 'CANCELLED', cause: 'CANCEL' }
    ]);

    // Already CANCELLED without requestId or with new requestId returns existing cancelled order without duplicate event
    const alreadyCancelled = await orders.cancelOrder(actor, 'ORD_C_PLACED', 'req-placed-2');
    expect(alreadyCancelled.status).toBe('CANCELLED');
    expect(alreadyCancelled.seq).toBe(2);
    expect(await db.read((tx) => tx.listOrderEvents('ORD_C_PLACED'))).toHaveLength(2);

    // Same requestId replays exact result
    const replayed = await orders.cancelOrder(actor, 'ORD_C_PLACED', 'req-placed-1');
    expect(replayed).toEqual(cancelledPlaced);

    // Same requestId with different orderId -> REQUEST_CONFLICT
    await expectDomainErrorCode(
      orders.cancelOrder(actor, 'ORD_C_ACCEPTED', 'req-placed-1'),
      'REQUEST_CONFLICT'
    );

    // Wrong owner -> neutral NOT_FOUND
    await expectDomainErrorCode(
      orders.cancelOrder(otherActor, 'ORD_C_ACCEPTED', 'req-wrong-owner'),
      'NOT_FOUND'
    );

    // Cancel in ACCEPTED
    await orders.advanceDue('ORD_C_ACCEPTED', 1); // -> ACCEPTED (seq 2)
    const cancelledAccepted = await orders.cancelOrder(actor, 'ORD_C_ACCEPTED', 'req-acc-1');
    expect(cancelledAccepted.status).toBe('CANCELLED');
    expect(cancelledAccepted.seq).toBe(3);
    const evAcc = await db.read((tx) => tx.listOrderEvents('ORD_C_ACCEPTED'));
    expect(evAcc[2]).toMatchObject({ seq: 3, state: 'CANCELLED', cause: 'CANCEL' });
    // advanceDue after CANCELLED returns null
    expect(await orders.advanceDue('ORD_C_ACCEPTED', 3)).toBeNull();

    // Reject at PREPARING, OUT_FOR_DELIVERY, DELIVERED
    await orders.advanceDue('ORD_C_PREP', 1);
    await orders.advanceDue('ORD_C_PREP', 2); // PREPARING
    await expectDomainErrorCode(
      orders.cancelOrder(actor, 'ORD_C_PREP', 'req-prep-fail'),
      'CANCEL_WINDOW_CLOSED'
    );

    await orders.advanceDue('ORD_C_OUT', 1);
    await orders.advanceDue('ORD_C_OUT', 2);
    await orders.advanceDue('ORD_C_OUT', 3); // OUT_FOR_DELIVERY
    await expectDomainErrorCode(
      orders.cancelOrder(actor, 'ORD_C_OUT', 'req-out-fail'),
      'CANCEL_WINDOW_CLOSED'
    );

    await orders.advanceDue('ORD_C_DELIV', 1);
    await orders.advanceDue('ORD_C_DELIV', 2);
    await orders.advanceDue('ORD_C_DELIV', 3);
    await orders.advanceDue('ORD_C_DELIV', 4); // DELIVERED
    await expectDomainErrorCode(
      orders.cancelOrder(actor, 'ORD_C_DELIV', 'req-deliv-fail'),
      'CANCEL_WINDOW_CLOSED'
    );
  });

  it('readEvents returns snapshot+status when afterSeq is undefined, incremental status for afterSeq>=1, snapshot refresh on gap/<0, and NOT_FOUND for wrong owner', async () => {
    const db = createMemoryDatabase();
    const clock = new FakeClock(BASE_ISO);
    const orders = createOrdersService({ db, clock });
    const owner = makeActor('life-events-owner');
    const intruder = makeActor('life-events-intruder');

    await seedOrderFixture(db, { owner: owner.owner, orderId: 'ORD_EV_1' });
    clock.advanceSeconds(15);
    await orders.advanceDue('ORD_EV_1', 1); // ACCEPTED (2)
    clock.advanceSeconds(30);
    await orders.advanceDue('ORD_EV_1', 2); // PREPARING (3)

    // Initial connect: afterSeq === undefined -> snapshot + status events
    const initial = await orders.readEvents(owner, 'ORD_EV_1');
    for (const ev of initial) {
      OrderEventSchema.parse(ev);
    }
    expect(initial[0]?.event).toBe('snapshot');
    if (initial[0]?.event === 'snapshot') {
      expect(initial[0].data.status).toBe('PREPARING');
      expect(initial[0].data.seq).toBe(3);
    }
    const initialStatuses = initial.slice(1);
    expect(initialStatuses).toHaveLength(3);
    expect(initialStatuses.map((e) => (e.event === 'status' ? [e.data.seq, e.data.status] : []))).toEqual([
      [1, 'PLACED'],
      [2, 'ACCEPTED'],
      [3, 'PREPARING']
    ]);

    // Incremental resume: afterSeq = 1 -> seq 2 and 3 only
    const incremental = await orders.readEvents(owner, 'ORD_EV_1', 1);
    expect(incremental.every((e) => e.event === 'status')).toBe(true);
    expect(incremental.map((e) => (e.event === 'status' ? e.data.seq : -1))).toEqual([2, 3]);

    // Up to date: afterSeq = 3 -> empty
    expect(await orders.readEvents(owner, 'ORD_EV_1', 3)).toEqual([]);

    // Gap (afterSeq > currentSeq) -> snapshot refresh
    const gapRefresh = await orders.readEvents(owner, 'ORD_EV_1', 99);
    expect(gapRefresh).toHaveLength(1);
    expect(gapRefresh[0]?.event).toBe('snapshot');
    if (gapRefresh[0]?.event === 'snapshot') {
      expect(gapRefresh[0].data.seq).toBe(3);
    }

    // Negative cursor (< 0) -> snapshot refresh
    const negRefresh = await orders.readEvents(owner, 'ORD_EV_1', -1);
    expect(negRefresh).toHaveLength(1);
    expect(negRefresh[0]?.event).toBe('snapshot');

    // Wrong owner -> NOT_FOUND
    await expectDomainErrorCode(orders.readEvents(intruder, 'ORD_EV_1'), 'NOT_FOUND');

    // Zero or NaN cursor -> snapshot refresh
    const zeroRefresh = await orders.readEvents(owner, 'ORD_EV_1', 0);
    expect(zeroRefresh).toHaveLength(1);
    expect(zeroRefresh[0]?.event).toBe('snapshot');
  });

  it('respects custom simulator delays, bounded pollDueOnce passes, and rejects cross-channel requestId replay', async () => {
    const db = createMemoryDatabase();
    const clock = new FakeClock(BASE_ISO);
    const orders = createOrdersService({
      db,
      clock,
      config: {
        delaysMs: { PLACED: 1000, ACCEPTED: 2000, PREPARING: 3000, OUT_FOR_DELIVERY: 4000 },
        defaultMaxPassesPerPoll: 1
      }
    });
    const extActor = makeActor('life-cfg-user', 'EXTERNAL');
    const genieActor = makeActor('life-cfg-user', 'GENIE');

    await seedOrderFixture(db, {
      owner: extActor.owner,
      orderId: 'ORD_CFG_1',
      nextDueAt: new Date(Date.parse(BASE_ISO) + 1000).toISOString()
    });
    await seedOrderFixture(db, {
      owner: extActor.owner,
      orderId: 'ORD_CFG_2',
      nextDueAt: new Date(Date.parse(BASE_ISO) + 1000).toISOString()
    });

    // Jump +10s with maxPasses=1 and limit=1 -> advances exactly 1 order by 1 stage (bounded)
    clock.advanceSeconds(10);
    expect(await orders.pollDueOnce(1)).toBe(1);
    const ord1 = await orders.trackOrder(extActor, 'ORD_CFG_1');
    expect(ord1.status).toBe('ACCEPTED');
    const p1 = await db.read((tx) => tx.getPurchaseByIdInternal('ORD_CFG_1'));
    expect(p1?.nextDueAt).toBe(new Date(Date.parse(BASE_ISO) + 3000).toISOString());

    // Cancel ORD_CFG_2 on EXTERNAL, then reject same requestId on GENIE
    await orders.cancelOrder(extActor, 'ORD_CFG_2', 'cross-chan-key');
    await expectDomainErrorCode(
      orders.cancelOrder(genieActor, 'ORD_CFG_2', 'cross-chan-key'),
      'FORBIDDEN_ORIGIN'
    );
  });

  it('simulator poller catches up overdue orders in bounded passes across FakeClock jumps and stops cleanly', async () => {
    const db = createMemoryDatabase();
    const clock = new FakeClock(BASE_ISO);
    const orders = createOrdersService({ db, clock });
    const actor = makeActor('life-poller-user');

    await seedOrderFixture(db, { owner: actor.owner, orderId: 'ORD_POLL_1' });
    await seedOrderFixture(db, { owner: actor.owner, orderId: 'ORD_POLL_2' });

    // Before due time (T0): nothing advances
    expect(await orders.pollDueOnce()).toBe(0);

    // Jump +60s -> T0+15s (ACCEPTED) and T0+45s (PREPARING) are due; T0+90s is not yet due
    clock.advanceSeconds(60);
    const firstCatchUp = await orders.pollDueOnce();
    expect(firstCatchUp).toBe(4); // 2 orders * 2 stages
    expect((await orders.trackOrder(actor, 'ORD_POLL_1')).status).toBe('PREPARING');
    expect((await orders.trackOrder(actor, 'ORD_POLL_2')).status).toBe('PREPARING');

    // Jump +60s (total +120s) -> OUT_FOR_DELIVERY (T0+90s) and DELIVERED (T0+120s) are due
    clock.advanceSeconds(60);
    const secondCatchUp = await orders.pollDueOnce();
    expect(secondCatchUp).toBe(4);
    expect((await orders.trackOrder(actor, 'ORD_POLL_1')).status).toBe('DELIVERED');
    expect((await orders.trackOrder(actor, 'ORD_POLL_2')).status).toBe('DELIVERED');

    // Further poll does nothing
    expect(await orders.pollDueOnce()).toBe(0);

    // Background interval poller starts, ticks, and stops cleanly
    await seedOrderFixture(db, {
      owner: actor.owner,
      orderId: 'ORD_POLL_BG',
      placedAt: clock.toISOString()
    });
    clock.advanceSeconds(15); // ORD_POLL_BG is now due for ACCEPTED
    const stopPoller = orders.startSimulatorPoller(10);
    await new Promise((resolve) => setTimeout(resolve, 40));
    stopPoller();
    stopPoller(); // idempotent stop
    expect((await orders.trackOrder(actor, 'ORD_POLL_BG')).status).toBe('ACCEPTED');

    // After stop(), advancing clock does not transition ORD_POLL_BG further
    clock.advanceSeconds(120);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect((await orders.trackOrder(actor, 'ORD_POLL_BG')).status).toBe('ACCEPTED');
  });

  it('enforces LLD §5 lock discipline: read for track/readEvents, owner+purchase for cancel, purchase-only for advanceDue', async () => {
    const baseDb = createMemoryDatabase();
    const clock = new FakeClock(BASE_ISO);
    const lockCalls: Array<{ op: string; keys: string[] }> = [];

    const trackedDb: DatabaseStore = {
      read(fn) {
        lockCalls.push({ op: 'read', keys: [] });
        return baseDb.read(fn);
      },
      withTransaction(lockKeys, fn) {
        lockCalls.push({ op: 'tx', keys: [...lockKeys] });
        return baseDb.withTransaction(lockKeys, fn);
      },
      seedCatalogue(input) {
        return baseDb.seedCatalogue(input);
      },
      close() {
        return baseDb.close();
      }
    };

    const actor = makeActor('life-lock-owner');
    await seedOrderFixture(baseDb, { owner: actor.owner, orderId: 'ORD_LOCK_1' });
    const orders = createOrdersService({ db: trackedDb, clock });

    lockCalls.length = 0;
    await orders.trackOrder(actor, 'ORD_LOCK_1');
    await orders.readEvents(actor, 'ORD_LOCK_1');
    await orders.advanceDue('ORD_LOCK_1', 1);
    await orders.cancelOrder(actor, 'ORD_LOCK_1', 'lock-cancel-1');

    expect(lockCalls).toEqual([
      { op: 'read', keys: [] },
      { op: 'read', keys: [] },
      { op: 'tx', keys: ['purchase:ORD_LOCK_1'] },
      { op: 'tx', keys: ['owner:life-lock-owner', 'purchase:ORD_LOCK_1'] }
    ]);
  });

  it('S29 20x concurrency barrier race: cancelOrder vs advanceDue(orderId, 2) yields exactly 1 legal winner', async () => {
    const db = createMemoryDatabase();
    const clock = new FakeClock(BASE_ISO);
    const orders = createOrdersService({ db, clock });

    const outcomes = await runBarrierRace(20, (i, barrier) => {
      const owner = `s29-life-${i}`;
      const orderId = `ORD_S29_${i}`;
      const actor = makeActor(owner);
      const setupPromise = (async () => {
        await seedOrderFixture(db, { owner, orderId });
        await orders.advanceDue(orderId, 1); // -> ACCEPTED (seq 2)
      })();

      return [
        async () => {
          await setupPromise;
          await barrier.wait();
          return orders.cancelOrder(actor, orderId, `s29_cancel_${i}`);
        },
        async () => {
          await setupPromise;
          await barrier.wait();
          return orders.advanceDue(orderId, 2); // ACCEPTED (2) -> PREPARING (3)
        }
      ];
    });

    expect(outcomes).toHaveLength(20);
    for (let i = 0; i < outcomes.length; i += 1) {
      const pair = outcomes[i]!;
      const cancelRes = pair[0]!;
      const advanceRes = pair[1]!;

      const cancelWon =
        cancelRes.status === 'fulfilled' && cancelRes.value?.status === 'CANCELLED';
      const prepareWon =
        advanceRes.status === 'fulfilled' && advanceRes.value?.status === 'PREPARING';
      expect(cancelWon !== prepareWon).toBe(true);

      if (cancelWon) {
        expect(advanceRes.status).toBe('fulfilled');
        if (advanceRes.status === 'fulfilled') {
          expect(advanceRes.value).toBeNull();
        }
      } else {
        expect(cancelRes.status).toBe('rejected');
        if (cancelRes.status === 'rejected') {
          expect((cancelRes.reason as DomainError).code).toBe('CANCEL_WINDOW_CLOSED');
        }
      }

      const events = await db.read((tx) => tx.listOrderEvents(`ORD_S29_${i}`));
      expect(events).toHaveLength(3);
      expect(events[2]?.seq).toBe(3);
      expect(events[2]?.state).toBe(cancelWon ? 'CANCELLED' : 'PREPARING');
    }
  });
});
