import { beforeAll, describe, expect, it } from 'vitest';
import {
  CartSchema,
  type Cart
} from '../../harness/contracts.js';
import type { Actor, CartPort } from '../../harness/ports.js';
import { FakeClock } from '../../harness/clock.js';
import { expectDomainErrorCode } from '../../harness/assertions.js';
import { CLOSED_RESTAURANT_IDS, ALLERGEN_CONTROL_FIXTURES, loadDataset } from '../../fixtures/dataset.js';
import {
  CryptoIdGenerator,
  type IdentityPort
} from '../../../packages/core/src/index.js';
import { createMemoryDatabase, type MemoryDatabaseStore } from '../../../packages/db/src/index.js';
import { createIdentityService, type IdentityService } from '../../../packages/identity/src/index.js';
import { createCartService, evaluateCartSnapshot } from '../../../packages/cart/src/index.js';

interface CartTestEnv {
  db: MemoryDatabaseStore;
  clock: FakeClock;
  identity: IdentityService;
  cart: CartPort;
}

function createCartTestEnv(): CartTestEnv {
  const db = createMemoryDatabase();
  const clock = new FakeClock('2026-12-26T12:00:00.000Z');
  const ids = new CryptoIdGenerator();
  const identity = createIdentityService({ db, clock, ids });
  const cart = createCartService({ db, clock, ids });
  return { db, clock, identity, cart };
}

async function seedDataset(db: MemoryDatabaseStore): Promise<void> {
  const { restaurants, dishes } = loadDataset();
  await db.seedCatalogue({
    sourceRevision: 'v1-cart-test',
    restaurants,
    dishes
  });
}

async function issueEvalActor(
  identity: IdentityPort,
  profile: {
    diet: 'veg' | 'jain' | 'eggetarian' | 'nonveg';
    allergens: string[];
    city: 'Bengaluru' | 'Mumbai' | 'Delhi' | 'Hyderabad' | 'Chennai' | 'Pune';
    budget: number;
  }
): Promise<Actor> {
  const { token } = await identity.issueEvaluation(profile);
  return identity.authenticateBearer(token);
}

describe('TCART · Cart service (8 Edit actions, caps, policy, concurrency, receipts, REVIEW)', () => {
  let sharedDb: MemoryDatabaseStore;

  beforeAll(async () => {
    sharedDb = createMemoryDatabase();
    await seedDataset(sharedDb);
  });

  it('returns virtual empty cart before creation and enforces PROFILE_REQUIRED for un-onboarded member', async () => {
    const { db, identity, cart } = createCartTestEnv();
    await seedDataset(db);

    const evalActor = await issueEvalActor(identity, {
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      budget: 500
    });

    const empty = await cart.viewCart(evalActor);
    expect(CartSchema.parse(empty)).toEqual({
      ref: null,
      restaurant: null,
      lines: [],
      totals: { subtotal: 0, fees: 0, total: 0, currency: 'INR' },
      task: {},
      eta_minutes: null,
      review_required: false,
      violations: []
    });

    const { sessionCookie } = await identity.exchangeSession('provider-jwt:unonboarded-cart-1');
    const { actor: memberActor } = await identity.authenticateSession(sessionCookie);
    await expectDomainErrorCode(cart.viewCart(memberActor), 'PROFILE_REQUIRED');
    await expectDomainErrorCode(
      cart.editCart(memberActor, { dish_id: 'D0001', quantity: 1 }),
      'PROFILE_REQUIRED'
    );
  });

  it('supports all 8 Edit actions: ADD -> SET -> SWAP -> REMOVE -> SWITCH -> CLEAR -> ABANDON -> CONSTRAINTS', async () => {
    const { db, identity, cart } = createCartTestEnv();
    await seedDataset(db);

    const actor = await issueEvalActor(identity, {
      diet: 'nonveg',
      allergens: [],
      city: 'Bengaluru',
      budget: 1000
    });

    // 1. ADD (virtual empty -> rev 1 -> rev 2, persists task)
    const c1: Cart = await cart.editCart(actor, {
      dish_id: 'D0001',
      quantity: 1,
      task: { exclude_allergens: ['peanuts'] }
    });
    expect(CartSchema.parse(c1)).toBeDefined();
    expect(c1.ref?.cart_rev).toBe(2);
    expect(c1.restaurant?.restaurant_id).toBe('R001');
    expect(c1.lines).toHaveLength(1);
    expect(c1.lines[0]?.quantity).toBe(1);
    expect(c1.totals).toEqual({ subtotal: 343, fees: 0, total: 343, currency: 'INR' });
    expect(c1.eta_minutes).toBe(37);
    expect(c1.task.exclude_allergens).toEqual(['peanut']);

    // ADD merges quantity on same dish and allows omitted or canonically identical task
    const c2 = await cart.editCart(actor, {
      action: 'ADD',
      dish_id: 'D0001',
      quantity: 2,
      task: { exclude_allergens: ['peanut'] }
    });
    expect(c2.ref?.cart_rev).toBe(3);
    expect(c2.lines[0]?.quantity).toBe(3);
    expect(c2.totals.total).toBe(1029);

    // ADD with different task on existing cart fails TASK_UPDATE_REQUIRED
    await expectDomainErrorCode(
      cart.editCart(actor, {
        dish_id: 'D0005',
        quantity: 1,
        task: { exclude_allergens: ['dairy'] }
      }),
      'TASK_UPDATE_REQUIRED'
    );

    // ADD from another restaurant without SWITCH fails without partial mutation
    await expectDomainErrorCode(
      cart.editCart(actor, { dish_id: 'D0618', quantity: 1 }),
      'INVALID_INPUT'
    );

    // 2. SET (absolute qty, repeated unchanged qty is a no-op without rev bump)
    const c3 = await cart.editCart(actor, {
      action: 'SET',
      expected: c2.ref!,
      dish_id: 'D0001',
      quantity: 2
    });
    expect(c3.ref?.cart_rev).toBe(4);
    expect(c3.lines[0]?.quantity).toBe(2);

    const c3Same = await cart.editCart(actor, {
      action: 'SET',
      expected: c3.ref!,
      dish_id: 'D0001',
      quantity: 2
    });
    expect(c3Same.ref?.cart_rev).toBe(4);
    expect(c3Same.lines[0]?.quantity).toBe(2);

    // Add second line D0005 (qty 1) to test SWAP ambiguous merge and partial REMOVE
    const c4 = await cart.editCart(actor, {
      dish_id: 'D0005',
      quantity: 1
    });
    expect(c4.ref?.cart_rev).toBe(5);
    expect(c4.lines).toHaveLength(2);

    // 3. SWAP: reject ambiguous merge if replacement_dish_id already in cart
    await expectDomainErrorCode(
      cart.editCart(actor, {
        action: 'SWAP',
        expected: c4.ref!,
        dish_id: 'D0001',
        replacement_dish_id: 'D0005'
      }),
      'INVALID_INPUT'
    );

    // SWAP D0001 (qty 2) -> D0006 (Medu Vada, same restaurant R001) preserves qty 2
    const c5 = await cart.editCart(actor, {
      action: 'SWAP',
      expected: c4.ref!,
      dish_id: 'D0001',
      replacement_dish_id: 'D0006'
    });
    expect(c5.ref?.cart_rev).toBe(6);
    expect(c5.lines.find((l) => l.dish_id === 'D0001')).toBeUndefined();
    expect(c5.lines.find((l) => l.dish_id === 'D0006')?.quantity).toBe(2);
    expect(c5.lines.find((l) => l.dish_id === 'D0005')?.quantity).toBe(1);

    // 4. REMOVE: removing one line keeps restaurant, removing last line clears restaurantId to null
    const c6 = await cart.editCart(actor, {
      action: 'REMOVE',
      expected: c5.ref!,
      dish_id: 'D0005'
    });
    expect(c6.ref?.cart_rev).toBe(7);
    expect(c6.restaurant?.restaurant_id).toBe('R001');
    expect(c6.lines.map((l) => l.dish_id)).toEqual(['D0006']);

    const c7 = await cart.editCart(actor, {
      action: 'REMOVE',
      expected: c6.ref!,
      dish_id: 'D0006'
    });
    expect(c7.ref?.cart_rev).toBe(8);
    expect(c7.restaurant).toBeNull();
    expect(c7.lines).toEqual([]);
    expect(c7.task.exclude_allergens).toEqual(['peanut']);

    // Re-add D0001 so cart has items before SWITCH tests
    const c8 = await cart.editCart(actor, {
      dish_id: 'D0001',
      quantity: 2
    });
    expect(c8.ref?.cart_rev).toBe(9);

    // 5. SWITCH: failed switch (closed R013) preserves prior cart untouched
    await expectDomainErrorCode(
      cart.editCart(actor, {
        action: 'SWITCH',
        expected: c8.ref!,
        dish_id: 'D0305',
        switch_confirmed: true,
        quantity: 1
      }),
      'CLOSED'
    );
    const afterFailedSwitch = await cart.viewCart(actor);
    expect(afterFailedSwitch.ref).toEqual(c8.ref);
    expect(afterFailedSwitch.restaurant?.restaurant_id).toBe('R001');
    expect(afterFailedSwitch.lines.map((l) => l.dish_id)).toEqual(['D0001']);

    // Valid SWITCH to R025 / D0618 atomically replaces lines & restaurant while preserving task
    const c9 = await cart.editCart(actor, {
      action: 'SWITCH',
      expected: c8.ref!,
      dish_id: 'D0618',
      switch_confirmed: true,
      quantity: 3
    });
    expect(c9.ref?.cart_rev).toBe(10);
    expect(c9.restaurant?.restaurant_id).toBe('R025');
    expect(c9.lines).toHaveLength(1);
    expect(c9.lines[0]?.dish_id).toBe('D0618');
    expect(c9.lines[0]?.quantity).toBe(3);
    expect(c9.task.exclude_allergens).toEqual(['peanut']);

    // 6. CONSTRAINTS: unions exclusions, tightens diet, rejects weakening, marks REVIEW without deleting lines
    const c10 = await cart.editCart(actor, {
      action: 'CONSTRAINTS',
      expected: c9.ref!,
      task: {
        diet: 'veg',
        exclude_allergens: ['dairy'], // D0618 has dairy -> conflicts!
        max_total: 1000
      }
    });
    expect(c10.ref?.cart_rev).toBe(11);
    expect(c10.task.diet).toBe('veg');
    expect(c10.task.exclude_allergens).toEqual(['dairy', 'peanut']);
    expect(c10.lines).toHaveLength(1); // Does NOT delete conflicting line
    expect(c10.review_required).toBe(true);
    expect(c10.violations.length).toBeGreaterThan(0);

    // Reject weakening diet (veg -> nonveg, or veg -> eggetarian)
    await expectDomainErrorCode(
      cart.editCart(actor, {
        action: 'CONSTRAINTS',
        expected: c10.ref!,
        task: { diet: 'nonveg' }
      }),
      'INVALID_INPUT'
    );

    // Tighten diet further veg -> jain, then reject weakening jain -> veg
    const c11 = await cart.editCart(actor, {
      action: 'CONSTRAINTS',
      expected: c10.ref!,
      task: { diet: 'jain' }
    });
    expect(c11.ref?.cart_rev).toBe(12);
    expect(c11.task.diet).toBe('jain');
    await expectDomainErrorCode(
      cart.editCart(actor, {
        action: 'CONSTRAINTS',
        expected: c11.ref!,
        task: { diet: 'veg' }
      }),
      'INVALID_INPUT'
    );

    // 7. CLEAR: clears lines & restaurantId, preserves task (and repairs REVIEW -> CURRENT)
    const c12 = await cart.editCart(actor, {
      action: 'CLEAR',
      expected: c11.ref!
    });
    expect(c12.ref?.cart_rev).toBe(13);
    expect(c12.restaurant).toBeNull();
    expect(c12.lines).toEqual([]);
    expect(c12.review_required).toBe(false);
    expect(c12.violations).toEqual([]);
    expect(c12.task.diet).toBe('jain');
    expect(c12.task.exclude_allergens).toEqual(['dairy', 'peanut']);

    // 8. ABANDON: closes cart to ABANDONED, returns virtual empty cart
    const abandoned = await cart.editCart(actor, {
      action: 'ABANDON',
      expected: c12.ref!,
      end_task_confirmed: true
    });
    expect(abandoned).toEqual({
      ref: null,
      restaurant: null,
      lines: [],
      totals: { subtotal: 0, fees: 0, total: 0, currency: 'INR' },
      task: {},
      eta_minutes: null,
      review_required: false,
      violations: []
    });

    const oldCart = await db.read((tx) => tx.getCartById(actor.owner, c12.ref!.cart_id));
    expect(oldCart?.state).toBe('ABANDONED');
    expect(await cart.viewCart(actor)).toEqual(abandoned);

    // Starting a new task after ABANDON creates a new cart_id without inheriting old task
    const fresh = await cart.editCart(actor, { dish_id: 'D0002', quantity: 1 });
    expect(fresh.ref?.cart_id).not.toBe(c12.ref!.cart_id);
    expect(fresh.ref?.cart_rev).toBe(2);
    expect(fresh.task).toEqual({});
  });

  it('enforces 100 units per dish and 250 units per cart caps', async () => {
    const { db, identity, cart } = createCartTestEnv();
    await seedDataset(db);

    const actor = await issueEvalActor(identity, {
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      budget: 50000
    });

    const c1 = await cart.editCart(actor, { dish_id: 'D0001', quantity: 60 });
    const c2 = await cart.editCart(actor, { dish_id: 'D0001', quantity: 40 });
    expect(c2.lines[0]?.quantity).toBe(100);

    // Merging past 100 fails
    await expectDomainErrorCode(
      cart.editCart(actor, { dish_id: 'D0001', quantity: 1 }),
      'INVALID_INPUT'
    );
    // SET > 100 fails via EditSchema
    await expectDomainErrorCode(
      cart.editCart(actor, {
        action: 'SET',
        expected: c2.ref!,
        dish_id: 'D0001',
        quantity: 101
      }),
      'INVALID_INPUT'
    );

    // Add 100 of D0005 and 50 of D0006 -> 250 total units succeeds
    const c3 = await cart.editCart(actor, { dish_id: 'D0005', quantity: 100 });
    const c4 = await cart.editCart(actor, { dish_id: 'D0006', quantity: 50 });
    const totalUnits = c4.lines.reduce((s, l) => s + l.quantity, 0);
    expect(totalUnits).toBe(250);

    // Exceeding 250 cart cap fails without changing cart
    await expectDomainErrorCode(
      cart.editCart(actor, { dish_id: 'D0006', quantity: 1 }),
      'INVALID_INPUT'
    );
    await expectDomainErrorCode(
      cart.editCart(actor, {
        action: 'SET',
        expected: c4.ref!,
        dish_id: 'D0006',
        quantity: 51
      }),
      'INVALID_INPUT'
    );
    expect((await cart.viewCart(actor)).ref).toEqual(c4.ref);
    expect(c1.ref?.cart_rev).toBe(2);
    expect(c3.ref?.cart_rev).toBe(4);
  });

  it('enforces policy (diet, jain, allergens, CLOSED, max_total < vs <=, default budget overage, max_eta, spice, cuisine)', async () => {
    const { db, identity, cart } = createCartTestEnv();
    await seedDataset(db);

    // 1. Default profile budget overage is allowed in cart; explicit task.max_total is a hard BUDGET_LIMIT
    const vegActor = await issueEvalActor(identity, {
      diet: 'veg',
      allergens: ['peanuts'],
      city: 'Bengaluru',
      budget: 500
    });
    const overDefault = await cart.editCart(vegActor, { dish_id: 'D0001', quantity: 2 }); // ₹686 > ₹500
    expect(overDefault.totals.total).toBe(686);
    expect(overDefault.review_required).toBe(false);

    // Diet & allergen rejections
    await expectDomainErrorCode(
      cart.editCart(vegActor, { dish_id: 'D0002', quantity: 1 }),
      'DIET_CONFLICT'
    );
    await expectDomainErrorCode(
      cart.editCart(vegActor, { dish_id: 'D0010', quantity: 1 }),
      'ALLERGEN_CONFLICT'
    );

    // Closed store R013 -> CLOSED
    const { dishes } = loadDataset();
    const closedDish = dishes.find((d) => d.restaurant_id === CLOSED_RESTAURANT_IDS[0])!;
    await expectDomainErrorCode(
      cart.editCart(vegActor, {
        action: 'SWITCH',
        expected: overDefault.ref!,
        dish_id: closedDish.id,
        switch_confirmed: true
      }),
      'CLOSED'
    );

    // Unknown allergen -> UNSUPPORTED_ALLERGY
    await expectDomainErrorCode(
      cart.editCart(vegActor, {
        action: 'CONSTRAINTS',
        expected: overDefault.ref!,
        task: { exclude_allergens: ['mustard_seed_unknown'] }
      }),
      'UNSUPPORTED_ALLERGY'
    );

    // 2. Strict '<' (exclusive: true) vs inclusive '<=' (exclusive: false) on task.max_total
    const strictActor = await issueEvalActor(identity, {
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      budget: 1000
    });
    // D0001 is ₹343: exclusive max_total: 343 rejects ₹343
    await expectDomainErrorCode(
      cart.editCart(strictActor, {
        dish_id: 'D0001',
        quantity: 1,
        task: { max_total: 343, exclusive: true }
      }),
      'BUDGET_LIMIT'
    );
    // Inclusive max_total: 343 allows ₹343
    const inclusiveCart = await cart.editCart(strictActor, {
      dish_id: 'D0001',
      quantity: 1,
      task: { max_total: 343, exclusive: false }
    });
    expect(inclusiveCart.totals.total).toBe(343);

    // 3. max_eta enforcement (R001 simulated travel 27m + D0001 prep 10m = 37m; D0005 prep 30m = 57m)
    const etaActor = await issueEvalActor(identity, {
      diet: 'jain',
      allergens: [],
      city: 'Bengaluru',
      budget: 1000
    });
    // D0001 is not jain_friendly -> DIET_CONFLICT
    await expectDomainErrorCode(
      cart.editCart(etaActor, { dish_id: 'D0001', quantity: 1 }),
      'DIET_CONFLICT'
    );
    // D0003 is jain_friendly, prep 10m -> eta 37m; max_eta 36 fails ETA_LIMIT
    await expectDomainErrorCode(
      cart.editCart(etaActor, {
        dish_id: 'D0003',
        quantity: 1,
        task: { max_eta: 36 }
      }),
      'ETA_LIMIT'
    );
    const etaOk = await cart.editCart(etaActor, {
      dish_id: 'D0003',
      quantity: 1,
      task: { max_eta: 37 }
    });
    expect(etaOk.eta_minutes).toBe(37);
    // Adding D0005 (prep 30m -> eta 57m) exceeds max_eta 37
    await expectDomainErrorCode(
      cart.editCart(etaActor, { dish_id: 'D0005', quantity: 1 }),
      'ETA_LIMIT'
    );

    // 4. min_spice / max_spice and cuisine enforcement (including spice_level 0)
    const tasteActor = await issueEvalActor(identity, {
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      budget: 1000
    });
    // D0151 (R007 Desserts, spice_level 0)
    const zeroSpiceCart = await cart.editCart(tasteActor, {
      dish_id: 'D0151',
      quantity: 1,
      task: { min_spice: 0, max_spice: 0, cuisine: 'Desserts' }
    });
    expect(zeroSpiceCart.lines[0]?.dish_id).toBe('D0151');

    // Wrong cuisine on SWITCH fails INVALID_INPUT
    await expectDomainErrorCode(
      cart.editCart(tasteActor, {
        action: 'SWITCH',
        expected: zeroSpiceCart.ref!,
        dish_id: 'D0001', // South Indian, spice 4
        switch_confirmed: true
      }),
      'INVALID_INPUT'
    );

    // Dish exceeding max_spice fails INVALID_INPUT
    const spiceActor = await issueEvalActor(identity, {
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      budget: 1000
    });
    await expectDomainErrorCode(
      cart.editCart(spiceActor, {
        dish_id: 'D0001', // spice 4
        quantity: 1,
        task: { max_spice: 2 }
      }),
      'INVALID_INPUT'
    );
    await expectDomainErrorCode(
      cart.editCart(spiceActor, {
        dish_id: 'D0003', // spice 1
        quantity: 1,
        task: { min_spice: 3 }
      }),
      'INVALID_INPUT'
    );

    // 5. UNSET destination + max_eta -> DESTINATION_REQUIRED
    const { sessionCookie } = await identity.exchangeSession('provider-jwt:unset-dest-1');
    const { actor: memberActor } = await identity.authenticateSession(sessionCookie);
    await identity.putProfile(memberActor, {
      diet: 'veg',
      city: 'Bengaluru',
      allergens: [],
      budget: 500
    });
    await expectDomainErrorCode(
      cart.editCart(memberActor, {
        dish_id: 'D0001',
        quantity: 1,
        task: { max_eta: 45 }
      }),
      'DESTINATION_REQUIRED'
    );
  });

  it('enforces optimistic concurrency (stale ref, cross-cart ref, cross-owner isolation, concurrent first ADD)', async () => {
    const { db, identity, cart } = createCartTestEnv();
    await seedDataset(db);

    const actorA = await issueEvalActor(identity, {
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      budget: 2000
    });
    const actorB = await issueEvalActor(identity, {
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      budget: 2000
    });

    // Concurrent first ADDs serialize cleanly without losing updates
    const [r1, r2] = await Promise.all([
      cart.editCart(actorA, { dish_id: 'D0001', quantity: 1 }),
      cart.editCart(actorA, { dish_id: 'D0005', quantity: 1 })
    ]);
    const latestA = await cart.viewCart(actorA);
    expect(latestA.ref?.cart_rev).toBe(3);
    expect(latestA.lines.map((l) => l.dish_id)).toEqual(['D0001', 'D0005']);
    expect(new Set([r1.ref?.cart_rev, r2.ref?.cart_rev])).toEqual(new Set([2, 3]));

    // Stale expected ref -> STALE_CART
    await expectDomainErrorCode(
      cart.editCart(actorA, {
        action: 'SET',
        expected: { cart_id: latestA.ref!.cart_id, cart_rev: 2 },
        dish_id: 'D0001',
        quantity: 5
      }),
      'STALE_CART'
    );

    // Cross-owner isolation: actorB cannot touch actorA's cart even with matching cart_id and cart_rev
    await expectDomainErrorCode(
      cart.editCart(actorB, {
        action: 'SET',
        expected: latestA.ref!,
        dish_id: 'D0001',
        quantity: 5
      }),
      'STALE_CART'
    );
    expect((await cart.viewCart(actorB)).ref).toBeNull();

    // Cross-cart ref: abandon cart1, start cart2 (both reach rev 2), pass cart1's ref to cart2 -> STALE_CART
    const cart1Ref = latestA.ref!;
    await cart.editCart(actorA, {
      action: 'ABANDON',
      expected: cart1Ref,
      end_task_confirmed: true
    });
    const cart2 = await cart.editCart(actorA, { dish_id: 'D0001', quantity: 1 });
    expect(cart2.ref?.cart_rev).toBe(2);

    await expectDomainErrorCode(
      cart.editCart(actorA, {
        action: 'SET',
        expected: { cart_id: cart1Ref.cart_id, cart_rev: 2 },
        dish_id: 'D0001',
        quantity: 3
      }),
      'STALE_CART'
    );
  });

  it('enforces Idempotency-Key / request_id receipts across 48h window, conflicts, header mismatch, and channel isolation', async () => {
    const { db, clock, identity, cart } = createCartTestEnv();
    await seedDataset(db);

    const actor = await issueEvalActor(identity, {
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      budget: 2000
    });

    // Exact retry returns prior Cart snapshot even after later edits advance the cart
    const first = await cart.editCart(
      actor,
      { dish_id: 'D0001', quantity: 1, request_id: 'idem-1' },
      'idem-1'
    );
    expect(first.ref?.cart_rev).toBe(2);
    expect(first.lines[0]?.quantity).toBe(1);

    // Header vs body request_id mismatch -> REQUEST_CONFLICT
    await expectDomainErrorCode(
      cart.editCart(
        actor,
        { dish_id: 'D0001', quantity: 1, request_id: 'body-key' },
        'header-key'
      ),
      'REQUEST_CONFLICT'
    );

    // Mutate cart further with a new key
    const second = await cart.editCart(actor, {
      dish_id: 'D0001',
      quantity: 2,
      request_id: 'idem-2'
    });
    expect(second.ref?.cart_rev).toBe(3);
    expect(second.lines[0]?.quantity).toBe(3);

    // Replay idem-1 returns the original rev 2 / qty 1 snapshot (no extra qty added)
    const replay = await cart.editCart(actor, {
      dish_id: 'D0001',
      quantity: 1,
      request_id: 'idem-1'
    });
    expect(replay).toEqual(first);
    expect((await cart.viewCart(actor)).lines[0]?.quantity).toBe(3);

    // Changed payload with same key -> REQUEST_CONFLICT
    await expectDomainErrorCode(
      cart.editCart(actor, {
        dish_id: 'D0001',
        quantity: 2,
        request_id: 'idem-1'
      }),
      'REQUEST_CONFLICT'
    );

    // Different channel with same owner & key within 48h -> FORBIDDEN_ORIGIN
    const genieActor: Actor = { ...actor, channel: 'GENIE', conversationId: 'conv-1' };
    await expectDomainErrorCode(
      cart.editCart(genieActor, {
        dish_id: 'D0001',
        quantity: 1,
        request_id: 'idem-1'
      }),
      'FORBIDDEN_ORIGIN'
    );

    // Advance past 48h window -> receipt expires and key can execute as new operation
    clock.advanceMs(48 * 60 * 60 * 1000 + 1);
    const afterExpiry = await cart.editCart(actor, {
      dish_id: 'D0001',
      quantity: 1,
      request_id: 'idem-1'
    });
    expect(afterExpiry.ref?.cart_rev).toBe(4);
    expect(afterExpiry.lines[0]?.quantity).toBe(4);
  });

  it('invalidates active cart to REVIEW on putProfile diet/allergen/budget changes and repairs back to CURRENT', async () => {
    const { db, identity, cart } = createCartTestEnv();
    await seedDataset(db);

    const { sessionCookie } = await identity.exchangeSession('provider-jwt:member-review-1');
    const { actor } = await identity.authenticateSession(sessionCookie);

    const p1 = await identity.putProfile(actor, {
      diet: 'nonveg',
      city: 'Bengaluru',
      allergens: [],
      budget: 1000,
      address: { label: 'Home', lat: 12.9716, lng: 77.5946 }
    });

    // Build cart with D0001 (veg, ₹343), D0002 (nonveg, ₹286), D0010 (peanut, ₹228) = ₹857
    await cart.editCart(actor, { dish_id: 'D0001', quantity: 1 });
    await cart.editCart(actor, { dish_id: 'D0002', quantity: 1 });
    const built = await cart.editCart(actor, { dish_id: 'D0010', quantity: 1 });
    expect(built.review_required).toBe(false);
    expect(built.violations).toEqual([]);

    // 1. Update profile diet -> veg & allergens -> ['peanut']
    const p2 = await identity.putProfile(actor, {
      diet: 'veg',
      city: 'Bengaluru',
      allergens: ['peanut'],
      budget: 1000,
      expected_profile_rev: p1.profile_rev
    });

    const reviewed = await cart.viewCart(actor);
    expect(reviewed.ref?.cart_rev).toBe(built.ref!.cart_rev + 1);
    expect(reviewed.review_required).toBe(true);
    expect(reviewed.violations.length).toBeGreaterThanOrEqual(2);
    expect(reviewed.violations.some((v) => v.includes('Chettinad Chicken'))).toBe(true);
    expect(reviewed.violations.some((v) => v.includes('peanut'))).toBe(true);

    // Adding a new item while unresolved conflicts exist fails
    await expectDomainErrorCode(
      cart.editCart(actor, { dish_id: 'D0005', quantity: 1 }),
      ['DIET_CONFLICT', 'ALLERGEN_CONFLICT']
    );

    // Removing first conflicting dish leaves REVIEW until second conflict is also removed
    const removedNonveg = await cart.editCart(actor, {
      action: 'REMOVE',
      expected: reviewed.ref!,
      dish_id: 'D0002'
    });
    expect(removedNonveg.review_required).toBe(true);
    expect(removedNonveg.violations.some((v) => v.includes('peanut'))).toBe(true);

    // Removing second conflicting dish repairs cart back to CURRENT
    const repaired = await cart.editCart(actor, {
      action: 'REMOVE',
      expected: removedNonveg.ref!,
      dish_id: 'D0010'
    });
    expect(repaired.review_required).toBe(false);
    expect(repaired.violations).toEqual([]);
    expect(repaired.lines.map((l) => l.dish_id)).toEqual(['D0001']);

    // 2. Lowering profile budget below cart total (₹343 > ₹300) also marks REVIEW with visible warning
    await identity.putProfile(actor, {
      diet: 'veg',
      city: 'Bengaluru',
      allergens: ['peanut'],
      budget: 300,
      expected_profile_rev: p2.profile_rev
    });
    const budgetReviewed = await cart.viewCart(actor);
    expect(budgetReviewed.review_required).toBe(true);
    expect(budgetReviewed.violations.length).toBeGreaterThan(0);

    // Clearing repairs to CURRENT
    const cleared = await cart.editCart(actor, {
      action: 'CLEAR',
      expected: budgetReviewed.ref!
    });
    expect(cleared.review_required).toBe(false);
    expect(cleared.violations).toEqual([]);
  });

  it('exposes pure evaluateCartSnapshot helper with exact paise, ETA, and violation calculation', async () => {
    const profile = await sharedDb.read((tx) =>
      tx.getProfileByOwner('non-existent-owner')
    );
    expect(profile).toBeNull();

    const r001 = await sharedDb.read((tx) => tx.getRestaurantById('R001'));
    const d0001 = await sharedDb.read((tx) => tx.getDishById('D0001'));
    const d0002 = await sharedDb.read((tx) => tx.getDishById('D0002'));
    expect(r001 && d0001 && d0002).toBeTruthy();

    const evaluated = evaluateCartSnapshot({
      profile: {
        owner: 'eval-pure',
        rev: 1,
        onboarded: true,
        diet: 'veg',
        allergens: [],
        city: 'Bengaluru',
        addressLabel: 'At R001',
        lat: r001!.lat,
        lng: r001!.lng,
        locationKind: 'USER',
        defaultBudgetPaise: 50_000,
        createdAt: '2026-12-26T12:00:00.000Z',
        updatedAt: '2026-12-26T12:00:00.000Z'
      },
      task: {},
      restaurant: r001!,
      lines: [
        { dish: d0001!, quantity: 1 },
        { dish: d0002!, quantity: 1 }
      ]
    });

    expect(evaluated.subtotalPaise).toBe(62_900);
    expect(evaluated.totalPaise).toBe(62_900);
    expect(evaluated.totals).toEqual({ subtotal: 629, fees: 0, total: 629, currency: 'INR' });
    expect(evaluated.etaMinutes).toBe(18);
    expect(evaluated.exceedsDefaultBudget).toBe(true);
    expect(evaluated.hardViolations.map((v) => v.code)).toEqual(['DIET_CONFLICT']);
  });

  it('allows editing down an already-invalid cart, blocks all 7 canonical allergens, and rejects invalid inputs/city mismatch', async () => {
    const { db, identity, cart } = createCartTestEnv();
    await seedDataset(db);

    const actor = await issueEvalActor(identity, {
      diet: 'nonveg',
      allergens: [],
      city: 'Bengaluru',
      budget: 2000
    });

    // Reject invalid quantities and unknown actions before touching cart
    await expectDomainErrorCode(
      cart.editCart(actor, { dish_id: 'D0001', quantity: 0 }),
      'INVALID_INPUT'
    );
    await expectDomainErrorCode(
      cart.editCart(actor, { dish_id: 'D0001', quantity: 1.5 }),
      'INVALID_INPUT'
    );
    // Cross-city dish (R002 Mumbai) rejected for Bengaluru profile
    await expectDomainErrorCode(
      cart.editCart(actor, { dish_id: 'D0026', quantity: 1 }),
      'INVALID_INPUT'
    );

    // Build D0001 x3 (₹1029), then tighten max_total to 400 -> REVIEW
    const c1 = await cart.editCart(actor, { dish_id: 'D0001', quantity: 3 });
    const reviewed = await cart.editCart(actor, {
      action: 'CONSTRAINTS',
      expected: c1.ref!,
      task: { max_total: 400 }
    });
    expect(reviewed.review_required).toBe(true);

    // Editing up while invalid is rejected
    await expectDomainErrorCode(
      cart.editCart(actor, {
        action: 'SET',
        expected: reviewed.ref!,
        dish_id: 'D0001',
        quantity: 4
      }),
      'BUDGET_LIMIT'
    );

    // Editing down from 3 to 2 (still ₹686 > ₹400) is permitted and stays REVIEW
    const downStillOver = await cart.editCart(actor, {
      action: 'SET',
      expected: reviewed.ref!,
      dish_id: 'D0001',
      quantity: 2
    });
    expect(downStillOver.lines[0]?.quantity).toBe(2);
    expect(downStillOver.review_required).toBe(true);

    // Editing down from 2 to 1 (₹343 <= ₹400) repairs back to CURRENT
    const repaired = await cart.editCart(actor, {
      action: 'SET',
      expected: downStillOver.ref!,
      dish_id: 'D0001',
      quantity: 1
    });
    expect(repaired.lines[0]?.quantity).toBe(1);
    expect(repaired.review_required).toBe(false);
    expect(repaired.violations).toEqual([]);

    // All 7 canonical allergen fixtures block unsafe additions
    for (const fixture of ALLERGEN_CONTROL_FIXTURES) {
      const a = await issueEvalActor(identity, {
        diet: 'nonveg',
        allergens: [fixture.allergen],
        city: fixture.city,
        budget: 1000
      });
      await expectDomainErrorCode(
        cart.editCart(a, { dish_id: fixture.dishId, quantity: 1 }),
        'ALLERGEN_CONFLICT'
      );
    }
  });
});
