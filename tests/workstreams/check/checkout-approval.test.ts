import { beforeAll, describe, expect, it } from 'vitest';
import { rupeesToPaise } from '../../../packages/contracts/src/index.js';
import {
  CryptoIdGenerator,
  type Actor,
  type CartLineRecord,
  type CartRecord,
  type ConversationRecord,
  type QuestionRecord,
  type TurnRecord
} from '../../../packages/core/src/index.js';
import { createMemoryDatabase, type MemoryDatabaseStore } from '../../../packages/db/src/index.js';
import { createIdentityService } from '../../../packages/identity/src/index.js';
import { createCheckoutService } from '../../../packages/checkout/src/index.js';
import { FakeClock } from '../../harness/clock.js';
import { runBarrierRace } from '../../harness/barriers.js';
import { expectDomainErrorCode } from '../../harness/assertions.js';
import {
  CLOSED_RESTAURANT_IDS,
  HIGH_VALUE_R005_FIXTURE,
  loadDataset
} from '../../fixtures/dataset.js';

let cachedDataset: ReturnType<typeof loadDataset> | null = null;
function getDataset() {
  if (!cachedDataset) {
    cachedDataset = loadDataset();
  }
  return cachedDataset;
}

async function seedCatalogue(db: MemoryDatabaseStore): Promise<void> {
  const { restaurants, dishes } = getDataset();
  await db.seedCatalogue({
    sourceRevision: 'v1-check-test',
    restaurants,
    dishes
  });
}

async function seedCartForActor(
  db: MemoryDatabaseStore,
  clock: FakeClock,
  opts: {
    owner: string;
    cartId: string;
    rev?: number;
    restaurantId: string | null;
    lines: Array<{ dishId: string; quantity: number }>;
    constraints?: Record<string, unknown>;
    validationState?: 'CURRENT' | 'REVIEW';
    checkedProfileRev?: number;
    state?: 'ACTIVE' | 'PURCHASED' | 'ABANDONED';
  }
): Promise<CartRecord> {
  const nowIso = clock.toISOString();
  const cart: CartRecord = {
    id: opts.cartId,
    owner: opts.owner,
    state: opts.state ?? 'ACTIVE',
    rev: opts.rev ?? 2,
    restaurantId: opts.restaurantId,
    constraints: opts.constraints ?? {},
    validationState: opts.validationState ?? 'CURRENT',
    checkedProfileRev: opts.checkedProfileRev ?? 1,
    createdAt: nowIso,
    updatedAt: nowIso
  };
  const cartLines: CartLineRecord[] = opts.lines.map((line) => ({
    cartId: opts.cartId,
    restaurantId: opts.restaurantId!,
    dishId: line.dishId,
    quantity: line.quantity
  }));
  await db.seedFixtureBundleForTest({
    carts: [cart],
    cartLines
  });
  return cart;
}

async function createEvalActor(
  db: MemoryDatabaseStore,
  clock: FakeClock,
  profile: {
    diet: 'veg' | 'jain' | 'eggetarian' | 'nonveg';
    city: 'Bengaluru' | 'Mumbai' | 'Delhi' | 'Hyderabad' | 'Chennai' | 'Pune';
    allergens: string[];
    budget: number;
  }
): Promise<Actor> {
  const identity = createIdentityService({ db, clock, ids: new CryptoIdGenerator() });
  const tok = await identity.issueEvaluation(profile);
  return identity.authenticateBearer(tok.token);
}

async function seedGenieConversationAndTurn(
  db: MemoryDatabaseStore,
  clock: FakeClock,
  opts: {
    owner: string;
    conversationId: string;
    turnId: string;
    ordinal?: number;
    questionId?: string | null;
    turnState?: TurnRecord['state'];
  }
): Promise<void> {
  const nowIso = clock.toISOString();
  const expiresAt = new Date(clock.nowMs() + 24 * 60 * 60 * 1000).toISOString();
  const conv: ConversationRecord = {
    id: opts.conversationId,
    owner: opts.owner,
    rev: 1,
    currentTurnId: null,
    currentQuestionId: null,
    pendingKind: null,
    pendingPreviewId: null,
    pendingCartId: null,
    expectedCartRev: null,
    references: null,
    taskContext: null,
    expiresAt,
    createdAt: nowIso,
    updatedAt: nowIso
  };
  const turn: TurnRecord = {
    id: opts.turnId,
    owner: opts.owner,
    conversationId: opts.conversationId,
    ordinal: opts.ordinal ?? 1,
    clientTurnKey: `ctk-${opts.turnId}`,
    submittedQuestionId: opts.questionId ?? null,
    inputFingerprint: `fp-${opts.turnId}`,
    attemptedPreviewId: null,
    checkoutState: 'PENDING',
    resultingOrderId: null,
    state: opts.turnState ?? 'RUNNING',
    inputText: 'yes',
    displayResult: null,
    toolSummary: null,
    leaseUntil: null,
    createdAt: nowIso,
    updatedAt: nowIso
  };
  await db.withTransaction([`owner:${opts.owner}`, `conv:${opts.conversationId}`], async (tx) => {
    const existingConv = await tx.getConversationById(opts.owner, opts.conversationId);
    if (!existingConv) {
      await tx.insertConversation(conv);
    }
    await tx.insertTurn(turn);
    const latestConv = (await tx.getConversationById(opts.owner, opts.conversationId))!;
    await tx.updateConversation({
      ...latestConv,
      currentTurnId: turn.id,
      updatedAt: nowIso
    });
  });
}

async function seedGenieQuestion(
  db: MemoryDatabaseStore,
  clock: FakeClock,
  opts: {
    owner: string;
    conversationId: string;
    previewId: string;
    questionId: string;
    step: 'BUDGET' | 'NORMAL' | 'HIGH';
    status?: 'PENDING' | 'DISPLAYED';
    expiresAt: string;
  }
): Promise<QuestionRecord> {
  const nowIso = clock.toISOString();
  const status = opts.status ?? 'DISPLAYED';
  const question: QuestionRecord = {
    id: opts.questionId,
    owner: opts.owner,
    conversationId: opts.conversationId,
    previewId: opts.previewId,
    step: opts.step,
    displayedAt: status === 'DISPLAYED' ? nowIso : null,
    expiresAt: opts.expiresAt,
    status,
    answerTurnId: null,
    createdAt: nowIso
  };
  await db.withTransaction([`owner:${opts.owner}`, `conv:${opts.conversationId}`], async (tx) => {
    await tx.insertQuestion(question);
    const conv = (await tx.getConversationById(opts.owner, opts.conversationId))!;
    await tx.updateConversation({
      ...conv,
      currentQuestionId: question.id,
      pendingKind: 'CHECKOUT',
      pendingPreviewId: opts.previewId,
      updatedAt: nowIso
    });
  });
  return question;
}

describe('TCHECK · Checkout preview, approval state machine, challenge binding, GENIE vs EXTERNAL & races', () => {
  beforeAll(() => {
    getDataset();
  });

  describe('1. preview_order validation, REVIEW revalidation, budget/high-value & re-preview replacement', () => {
    it('rejects non-onboarded profile, UNSET destination, EMPTY_CART, STALE_CART, and TASK_UPDATE_REQUIRED', async () => {
      const clock = new FakeClock('2026-12-27T05:00:00.000Z');
      const db = createMemoryDatabase();
      await seedCatalogue(db);
      const ids = new CryptoIdGenerator();
      const identity = createIdentityService({ db, clock, ids });
      const checkout = createCheckoutService({ db, clock, ids });

      // BROWSER origin is forbidden on previewOrder
      const { sessionCookie } = await identity.exchangeSession('provider-jwt:member-unset-1');
      const { actor: browserActor } = await identity.authenticateSession(sessionCookie);
      await expectDomainErrorCode(checkout.previewOrder(browserActor, {}), 'FORBIDDEN_ORIGIN');

      // Member without onboarding -> PROFILE_REQUIRED
      const extCred = await identity.createExternalCredential(browserActor);
      const memberExtActor = await identity.authenticateBearer(extCred.token);
      await expectDomainErrorCode(checkout.previewOrder(memberExtActor, {}), 'PROFILE_REQUIRED');

      // Onboard without address -> locationKind UNSET -> DESTINATION_REQUIRED
      await identity.putProfile(browserActor, {
        diet: 'veg',
        city: 'Bengaluru',
        allergens: [],
        budget: 500
      });
      await expectDomainErrorCode(
        checkout.previewOrder(memberExtActor, {}),
        'DESTINATION_REQUIRED'
      );

      // Add address, no cart -> EMPTY_CART
      await identity.putProfile(browserActor, {
        diet: 'veg',
        city: 'Bengaluru',
        allergens: [],
        budget: 500,
        address: { label: 'Indiranagar, Bengaluru', lat: 12.9716, lng: 77.6412 }
      });
      await expectDomainErrorCode(checkout.previewOrder(memberExtActor, {}), 'EMPTY_CART');

      // Empty active cart -> EMPTY_CART
      const emptyCart = await seedCartForActor(db, clock, {
        owner: memberExtActor.owner,
        cartId: 'cart-empty-1',
        rev: 1,
        restaurantId: null,
        lines: [],
        checkedProfileRev: 3
      });
      await expectDomainErrorCode(
        checkout.previewOrder(memberExtActor, {
          expected: { cart_id: emptyCart.id, cart_rev: emptyCart.rev }
        }),
        'EMPTY_CART'
      );

      // Non-empty cart with constraints
      await db.withTransaction([`owner:${memberExtActor.owner}`], async (tx) => {
        const c = (await tx.getActiveCartByOwner(memberExtActor.owner))!;
        await tx.updateCart({
          ...c,
          state: 'ABANDONED'
        });
      });

      const activeCart = await seedCartForActor(db, clock, {
        owner: memberExtActor.owner,
        cartId: 'cart-active-1',
        rev: 2,
        restaurantId: 'R001',
        lines: [{ dishId: 'D0001', quantity: 1 }],
        constraints: { exclude_allergens: ['peanut'], max_total: 400 },
        checkedProfileRev: 3
      });

      // Stale expected ref -> STALE_CART
      await expectDomainErrorCode(
        checkout.previewOrder(memberExtActor, {
          expected: { cart_id: activeCart.id, cart_rev: 1 }
        }),
        'STALE_CART'
      );
      await expectDomainErrorCode(
        checkout.previewOrder(memberExtActor, {
          expected: { cart_id: 'other-cart', cart_rev: 2 }
        }),
        'STALE_CART'
      );

      // Mismatched task -> TASK_UPDATE_REQUIRED
      await expectDomainErrorCode(
        checkout.previewOrder(memberExtActor, {
          expected: { cart_id: activeCart.id, cart_rev: 2 },
          task: { exclude_allergens: ['dairy'], max_total: 400 }
        }),
        'TASK_UPDATE_REQUIRED'
      );
      await expectDomainErrorCode(
        checkout.previewOrder(memberExtActor, {
          task: { exclude_allergens: ['peanut'], max_total: 400, exclusive: true }
        }),
        'TASK_UPDATE_REQUIRED'
      );

      // Canonically identical task (alias 'peanuts' -> 'peanut', explicit exclusive: false) succeeds
      const quote = await checkout.previewOrder(memberExtActor, {
        expected: { cart_id: activeCart.id, cart_rev: 2 },
        task: { exclude_allergens: ['peanuts'], max_total: 400, exclusive: false }
      });
      expect(quote.cart.ref).toEqual({ cart_id: activeCart.id, cart_rev: 2 });
      expect(quote.cart.totals.total).toBe(343);
      expect(quote.step).toBe('NORMAL');
      expect(quote.high_required).toBe(false);
      expect(Date.parse(quote.expires_at)).toBe(clock.nowMs() + 5 * 60_000);
    });

    it('rejects closed restaurant, ineligible lines, spice/ETA/task budget caps, and performs atomic REVIEW -> CURRENT revalidation', async () => {
      const clock = new FakeClock('2026-12-27T05:00:00.000Z');
      const db = createMemoryDatabase();
      await seedCatalogue(db);
      const ids = new CryptoIdGenerator();
      const identity = createIdentityService({ db, clock, ids });
      const checkout = createCheckoutService({ db, clock, ids });
      const { dishes } = getDataset();

      // 1. Closed restaurant
      const closedActor = await createEvalActor(db, clock, {
        diet: 'nonveg',
        city: 'Bengaluru',
        allergens: [],
        budget: 1000
      });
      const r013Dish = dishes.find((d) => d.restaurant_id === CLOSED_RESTAURANT_IDS[0])!;
      await seedCartForActor(db, clock, {
        owner: closedActor.owner,
        cartId: 'cart-closed',
        restaurantId: CLOSED_RESTAURANT_IDS[0],
        lines: [{ dishId: r013Dish.id, quantity: 1 }]
      });
      await expectDomainErrorCode(checkout.previewOrder(closedActor, {}), 'CLOSED');

      // 2. Exclusive task budget cap & ETA cap
      const capActor = await createEvalActor(db, clock, {
        diet: 'veg',
        city: 'Bengaluru',
        allergens: [],
        budget: 1000
      });
      await seedCartForActor(db, clock, {
        owner: capActor.owner,
        cartId: 'cart-cap',
        restaurantId: 'R001',
        lines: [{ dishId: 'D0001', quantity: 1 }], // ₹343
        constraints: { max_total: 343, exclusive: true }
      });
      await expectDomainErrorCode(checkout.previewOrder(capActor, {}), 'BUDGET_LIMIT');

      await db.withTransaction([`owner:${capActor.owner}`], async (tx) => {
        const c = (await tx.getActiveCartByOwner(capActor.owner))!;
        await tx.updateCart({ ...c, rev: 3, constraints: { max_eta: 1 } });
      });
      await expectDomainErrorCode(checkout.previewOrder(capActor, {}), 'ETA_LIMIT');

      // Spice cap violation
      await db.withTransaction([`owner:${capActor.owner}`], async (tx) => {
        const c = (await tx.getActiveCartByOwner(capActor.owner))!;
        await tx.updateCart({ ...c, rev: 4, constraints: { min_spice: 5 } });
      });
      await expectDomainErrorCode(checkout.previewOrder(capActor, {}), 'INVALID_INPUT');

      // Explicit task.max_total supersedes profile.defaultBudgetPaise (no NEED_BUDGET)
      await db.withTransaction([`owner:${capActor.owner}`], async (tx) => {
        const c = (await tx.getActiveCartByOwner(capActor.owner))!;
        await tx.updateCart({ ...c, rev: 5, constraints: { max_total: 400 } });
      });
      const capActorLowDefault = await createEvalActor(db, clock, {
        diet: 'veg',
        city: 'Bengaluru',
        allergens: [],
        budget: 100
      });
      await seedCartForActor(db, clock, {
        owner: capActorLowDefault.owner,
        cartId: 'cart-supersede-budget',
        restaurantId: 'R001',
        lines: [{ dishId: 'D0001', quantity: 1 }], // ₹343 > ₹100 default, <= ₹400 task cap
        constraints: { max_total: 400 }
      });
      const qSuperseded = await checkout.previewOrder(capActorLowDefault, {});
      expect(qSuperseded.step).toBe('NORMAL');

      // 3. Atomic REVIEW -> CURRENT revalidation when profile changes
      const memberActor = await createEvalActor(db, clock, {
        diet: 'nonveg',
        city: 'Bengaluru',
        allergens: [],
        budget: 1000
      });
      // Put D0001 (veg, no allergens) in cart
      await seedCartForActor(db, clock, {
        owner: memberActor.owner,
        cartId: 'cart-review',
        rev: 2,
        restaurantId: 'R001',
        lines: [{ dishId: 'D0001', quantity: 1 }],
        checkedProfileRev: 1
      });
      // Update profile to add peanut allergen -> putProfile marks cart REVIEW and bumps rev to 3
      await identity.putProfile(memberActor, {
        diet: 'veg',
        city: 'Bengaluru',
        allergens: ['peanut'],
        budget: 1000,
        expected_profile_rev: 1
      });
      const cartBeforePreview = await db.read((tx) => tx.getActiveCartByOwner(memberActor.owner));
      expect(cartBeforePreview?.validationState).toBe('REVIEW');
      expect(cartBeforePreview?.rev).toBe(3);

      // D0001 is veg and peanut-free -> previewOrder atomically revalidates REVIEW -> CURRENT and bumps rev to 4
      const revalidatedQuote = await checkout.previewOrder(memberActor, {
        expected: { cart_id: 'cart-review', cart_rev: 3 }
      });
      expect(revalidatedQuote.cart.ref).toEqual({ cart_id: 'cart-review', cart_rev: 4 });
      expect(revalidatedQuote.cart.review_required).toBe(false);
      expect(revalidatedQuote.exclude_allergens).toContain('peanut');

      const cartAfterPreview = await db.read((tx) => tx.getActiveCartByOwner(memberActor.owner));
      expect(cartAfterPreview?.validationState).toBe('CURRENT');
      expect(cartAfterPreview?.rev).toBe(4);
      expect(cartAfterPreview?.checkedProfileRev).toBe(2);

      // Now seed a REVIEW cart containing D0010 (peanut) -> must reject ALLERGEN_CONFLICT without issuing quote or clearing REVIEW
      await db.withTransaction([`owner:${memberActor.owner}`], async (tx) => {
        const c = (await tx.getActiveCartByOwner(memberActor.owner))!;
        await tx.clearCartLines(c.id);
        await tx.insertCartLines([
          { cartId: c.id, restaurantId: 'R001', dishId: 'D0010', quantity: 1 }
        ]);
        await tx.updateCart({ ...c, rev: 5, validationState: 'REVIEW' });
      });
      const previewsBeforeFail = await db.read((tx) =>
        tx.listPreviewsByCart(memberActor.owner, 'cart-review', 5)
      );
      expect(previewsBeforeFail).toHaveLength(0);

      await expectDomainErrorCode(
        checkout.previewOrder(memberActor, {
          expected: { cart_id: 'cart-review', cart_rev: 5 }
        }),
        'ALLERGEN_CONFLICT'
      );
      const cartStillReview = await db.read((tx) => tx.getActiveCartByOwner(memberActor.owner));
      expect(cartStillReview?.validationState).toBe('REVIEW');
      expect(cartStillReview?.rev).toBe(5);
      const previewsAfterFail = await db.read((tx) =>
        tx.listPreviewsByCart(memberActor.owner, 'cart-review')
      );
      // Only the earlier rev=4 quote exists
      expect(previewsAfterFail.every((p) => p.cartRev === 4)).toBe(true);
    });

    it('enforces ₹2,000 exact boundary vs ₹2,114 high_required, NEED_BUDGET vs NEED_NORMAL, and re-preview replacement only when a live challenge exists', async () => {
      const clock = new FakeClock('2026-12-27T05:00:00.000Z');
      const db = createMemoryDatabase();
      await seedCatalogue(db);
      const ids = new CryptoIdGenerator();
      const checkout = createCheckoutService({ db, clock, ids });

      // Exact ₹2,000 with ₹5,000 budget -> high_required: false, step: NORMAL
      const actor2000 = await createEvalActor(db, clock, {
        diet: 'veg',
        city: HIGH_VALUE_R005_FIXTURE.city,
        allergens: [],
        budget: 5000
      });
      await seedCartForActor(db, clock, {
        owner: actor2000.owner,
        cartId: 'cart-2000',
        restaurantId: 'R005',
        lines: HIGH_VALUE_R005_FIXTURE.exact2000.map((x) => ({
          dishId: x.dishId,
          quantity: x.quantity
        }))
      });
      const q2000 = await checkout.previewOrder(actor2000, {});
      expect(q2000.cart.totals.total).toBe(2000);
      expect(q2000.high_required).toBe(false);
      expect(q2000.step).toBe('NORMAL');

      // Re-previewing unchallenged preview keeps BOTH active (S24 invariant)
      const q2000b = await checkout.previewOrder(actor2000, {});
      const storedUnchallenged = await db.read((tx) =>
        tx.listPreviewsByCart(actor2000.owner, 'cart-2000')
      );
      expect(storedUnchallenged.map((p) => p.stage)).toEqual(['NEED_NORMAL', 'NEED_NORMAL']);
      expect(q2000b.confirmation_id).not.toBe(q2000.confirmation_id);

      // ₹2,114 with ₹500 budget -> NEED_BUDGET, high_required: true
      const actor2114 = await createEvalActor(db, clock, {
        diet: 'veg',
        city: HIGH_VALUE_R005_FIXTURE.city,
        allergens: [],
        budget: 500
      });
      await seedCartForActor(db, clock, {
        owner: actor2114.owner,
        cartId: 'cart-2114',
        restaurantId: 'R005',
        lines: HIGH_VALUE_R005_FIXTURE.above2000.map((x) => ({
          dishId: x.dishId,
          quantity: x.quantity
        }))
      });
      const q2114 = await checkout.previewOrder(actor2114, {});
      expect(q2114.cart.totals.total).toBe(2114);
      expect(q2114.step).toBe('BUDGET');
      expect(q2114.high_required).toBe(true);

      // Grant BUDGET -> moves q2114 to NEED_NORMAL with live challenge
      const stepNormal = await checkout.placeOrder(actor2114, {
        confirmation_id: q2114.confirmation_id,
        action: 'BUDGET',
        request_id: 'b-1'
      });
      expect(stepNormal.outcome).toBe('APPROVAL_REQUIRED');

      // Re-preview for same (owner, cartId, origin) invalidates the live-challenged q2114!
      const q2114Replacement = await checkout.previewOrder(actor2114, {});
      const oldPreview = await db.read((tx) =>
        tx.getPreviewById(actor2114.owner, q2114.confirmation_id)
      );
      expect(oldPreview?.stage).toBe('INVALID');
      expect(oldPreview?.challengeDigest).toBeNull();

      await expectDomainErrorCode(
        checkout.placeOrder(actor2114, {
          confirmation_id: q2114.confirmation_id,
          action: 'PLACE',
          challenge: stepNormal.outcome === 'APPROVAL_REQUIRED' && stepNormal.step !== 'BUDGET' ? stepNormal.challenge : 'x',
          request_id: 'n-after-replace'
        }),
        'STALE_PREVIEW'
      );
      expect(q2114Replacement.confirmation_id).not.toBe(q2114.confirmation_id);
    });
  });

  describe('2. place_order approval stages, single-use challenges, expiry, STATUS, DECLINE & receipts', () => {
    it('enforces BUDGET -> NORMAL (challenge) -> HIGH (rotated challenge) -> PLACED and rejects skipped/replayed steps', async () => {
      const clock = new FakeClock('2026-12-27T05:00:00.000Z');
      const db = createMemoryDatabase();
      await seedCatalogue(db);
      const ids = new CryptoIdGenerator();
      const checkout = createCheckoutService({ db, clock, ids });

      const actor = await createEvalActor(db, clock, {
        diet: 'veg',
        city: 'Pune',
        allergens: [],
        budget: 500
      });
      await seedCartForActor(db, clock, {
        owner: actor.owner,
        cartId: 'cart-hv-full',
        restaurantId: 'R005',
        lines: HIGH_VALUE_R005_FIXTURE.above2000.map((x) => ({
          dishId: x.dishId,
          quantity: x.quantity
        }))
      });

      const quote = await checkout.previewOrder(actor, {});
      expect(quote.step).toBe('BUDGET');
      expect(quote.high_required).toBe(true);

      // Ordinary PLACE in NEED_BUDGET returns APPROVAL_REQUIRED step='BUDGET' without writing ApprovalRecord
      const budgetPrompt = await checkout.placeOrder(actor, {
        confirmation_id: quote.confirmation_id,
        action: 'PLACE',
        request_id: 'place-skip-budget'
      });
      expect(budgetPrompt).toEqual({
        outcome: 'APPROVAL_REQUIRED',
        confirmation_id: quote.confirmation_id,
        total: 2114,
        expires_at: quote.expires_at,
        step: 'BUDGET'
      });
      expect(
        await db.read((tx) => tx.listApprovalsByPreview(quote.confirmation_id))
      ).toHaveLength(0);

      // Explicit BUDGET -> returns NORMAL with challenge
      const normalPrompt = await checkout.placeOrder(actor, {
        confirmation_id: quote.confirmation_id,
        action: 'BUDGET',
        request_id: 'grant-budget'
      });
      expect(normalPrompt.outcome).toBe('APPROVAL_REQUIRED');
      if (normalPrompt.outcome !== 'APPROVAL_REQUIRED' || normalPrompt.step !== 'NORMAL') {
        throw new Error('Expected APPROVAL_REQUIRED step=NORMAL');
      }
      expect(normalPrompt.challenge).toBeTruthy();

      // Missing or wrong challenge on NEED_NORMAL -> INVALID_STEP
      await expectDomainErrorCode(
        checkout.placeOrder(actor, {
          confirmation_id: quote.confirmation_id,
          action: 'PLACE',
          request_id: 'missing-normal-challenge'
        }),
        'INVALID_STEP'
      );
      await expectDomainErrorCode(
        checkout.placeOrder(actor, {
          confirmation_id: quote.confirmation_id,
          action: 'PLACE',
          challenge: 'wrong-challenge',
          request_id: 'wrong-normal-challenge'
        }),
        'INVALID_STEP'
      );
      // Replaying BUDGET on NEED_NORMAL -> INVALID_STEP
      await expectDomainErrorCode(
        checkout.placeOrder(actor, {
          confirmation_id: quote.confirmation_id,
          action: 'BUDGET',
          request_id: 'replay-budget'
        }),
        'INVALID_STEP'
      );

      // Valid NORMAL challenge -> rotates to HIGH with distinct challenge
      const highPrompt = await checkout.placeOrder(actor, {
        confirmation_id: quote.confirmation_id,
        action: 'PLACE',
        challenge: normalPrompt.challenge,
        request_id: 'grant-normal'
      });
      expect(highPrompt.outcome).toBe('APPROVAL_REQUIRED');
      if (highPrompt.outcome !== 'APPROVAL_REQUIRED' || highPrompt.step !== 'HIGH') {
        throw new Error('Expected APPROVAL_REQUIRED step=HIGH');
      }
      expect(highPrompt.challenge).toBeTruthy();
      expect(highPrompt.challenge).not.toBe(normalPrompt.challenge);

      // Replaying NORMAL challenge on HIGH -> INVALID_STEP
      await expectDomainErrorCode(
        checkout.placeOrder(actor, {
          confirmation_id: quote.confirmation_id,
          action: 'HIGH',
          challenge: normalPrompt.challenge,
          request_id: 'replay-normal-on-high'
        }),
        'INVALID_STEP'
      );

      // Valid HIGH challenge -> PLACED with atomic persistence
      const placed = await checkout.placeOrder(actor, {
        confirmation_id: quote.confirmation_id,
        action: 'HIGH',
        challenge: highPrompt.challenge,
        request_id: 'grant-high'
      });
      expect(placed.outcome).toBe('PLACED');
      if (placed.outcome !== 'PLACED') throw new Error('Expected PLACED');
      expect(placed.order.status).toBe('PLACED');
      expect(placed.order.seq).toBe(1);
      expect(placed.order.totals.total).toBe(2114);
      expect(placed.order.lines).toHaveLength(2);

      // Verify atomic DB records & no raw challenge in receipts
      await db.read(async (tx) => {
        const purchase = await tx.getPurchaseById(actor.owner, placed.order.order_id);
        expect(purchase).not.toBeNull();
        expect(purchase?.total).toBe(rupeesToPaise(2114));
        expect(purchase?.nextDueAt).toBe(
          new Date(Date.parse(purchase!.placedAt) + 15_000).toISOString()
        );

        const pLines = await tx.listPurchaseLines(placed.order.order_id);
        expect(pLines).toHaveLength(2);

        const events = await tx.listOrderEvents(placed.order.order_id);
        expect(events).toEqual([
          {
            purchaseId: placed.order.order_id,
            seq: 1,
            state: 'PLACED',
            occurredAt: purchase!.placedAt,
            cause: 'PLACE'
          }
        ]);

        const cart = await tx.getCartById(actor.owner, 'cart-hv-full');
        expect(cart?.state).toBe('PURCHASED');

        const preview = await tx.getPreviewById(actor.owner, quote.confirmation_id);
        expect(preview?.stage).toBe('CONSUMED');
        expect(preview?.challengeDigest).toBeNull();

        const approvals = await tx.listApprovalsByPreview(quote.confirmation_id);
        expect(approvals.map((a) => a.step).sort()).toEqual(['BUDGET', 'HIGH', 'NORMAL']);

        // Receipts must NEVER contain raw challenge strings
        for (const reqKey of ['grant-budget', 'grant-normal', 'grant-high']) {
          const rec = await tx.getReceipt(actor.owner, 'place_order', reqKey);
          expect(rec).not.toBeNull();
          const serialized = JSON.stringify(rec);
          expect(serialized).not.toContain(normalPrompt.challenge);
          expect(serialized).not.toContain(highPrompt.challenge);
        }
      });

      // STATUS returns PLACED even AFTER preview expiry!
      clock.advanceMinutes(10);
      const statusAfterExpiry = await checkout.placeOrder(actor, {
        confirmation_id: quote.confirmation_id,
        action: 'STATUS'
      });
      expect(statusAfterExpiry.outcome).toBe('PLACED');
      if (statusAfterExpiry.outcome === 'PLACED') {
        expect(statusAfterExpiry.order.order_id).toBe(placed.order.order_id);
      }
    });

    it('handles DECLINE (leaves cart editable), exact 5-min expiry (EXPIRED_PREVIEW), and STATUS (UNKNOWN -> NOT_PLACED)', async () => {
      const clock = new FakeClock('2026-12-27T05:00:00.000Z');
      const db = createMemoryDatabase();
      await seedCatalogue(db);
      const ids = new CryptoIdGenerator();
      const checkout = createCheckoutService({ db, clock, ids });

      const actor = await createEvalActor(db, clock, {
        diet: 'veg',
        city: 'Bengaluru',
        allergens: [],
        budget: 500
      });
      await seedCartForActor(db, clock, {
        owner: actor.owner,
        cartId: 'cart-decline-exp',
        restaurantId: 'R001',
        lines: [{ dishId: 'D0001', quantity: 1 }]
      });

      const q1 = await checkout.previewOrder(actor, {});
      // Waiting & unexpired -> STATUS returns UNKNOWN
      expect(
        await checkout.placeOrder(actor, {
          confirmation_id: q1.confirmation_id,
          action: 'STATUS'
        })
      ).toEqual({ outcome: 'UNKNOWN' });

      // DECLINE -> DECLINED, STATUS -> NOT_PLACED, cart remains ACTIVE
      const declined = await checkout.placeOrder(actor, {
        confirmation_id: q1.confirmation_id,
        action: 'DECLINE',
        request_id: 'decline-1'
      });
      expect(declined).toEqual({ outcome: 'DECLINED' });
      expect(
        await checkout.placeOrder(actor, {
          confirmation_id: q1.confirmation_id,
          action: 'STATUS'
        })
      ).toEqual({ outcome: 'NOT_PLACED' });

      const cartAfterDecline = await db.read((tx) => tx.getActiveCartByOwner(actor.owner));
      expect(cartAfterDecline?.state).toBe('ACTIVE');

      // New preview expires at exact 5-minute boundary (clock.nowMs() >= expiresAt)
      const q2 = await checkout.previewOrder(actor, {});
      clock.advanceMinutes(5);
      await expectDomainErrorCode(
        checkout.placeOrder(actor, {
          confirmation_id: q2.confirmation_id,
          request_id: 'place-at-exact-expiry'
        }),
        'EXPIRED_PREVIEW'
      );
      expect(
        await checkout.placeOrder(actor, {
          confirmation_id: q2.confirmation_id,
          action: 'STATUS'
        })
      ).toEqual({ outcome: 'NOT_PLACED' });
    });

    it('enforces idempotency: header vs body conflict, payload mismatch conflict, and safe replay after commit', async () => {
      const clock = new FakeClock('2026-12-27T05:00:00.000Z');
      const db = createMemoryDatabase();
      await seedCatalogue(db);
      const ids = new CryptoIdGenerator();
      const checkout = createCheckoutService({ db, clock, ids });

      const actor = await createEvalActor(db, clock, {
        diet: 'veg',
        city: 'Bengaluru',
        allergens: [],
        budget: 500
      });
      await seedCartForActor(db, clock, {
        owner: actor.owner,
        cartId: 'cart-idem',
        restaurantId: 'R001',
        lines: [{ dishId: 'D0001', quantity: 1 }]
      });

      const q1 = await checkout.previewOrder(actor, {});
      const q2 = await checkout.previewOrder(actor, {});

      // Header vs body idempotency mismatch -> REQUEST_CONFLICT
      await expectDomainErrorCode(
        checkout.placeOrder(
          actor,
          { confirmation_id: q1.confirmation_id, request_id: 'key-body' },
          { headerIdempotencyKey: 'key-header' }
        ),
        'REQUEST_CONFLICT'
      );

      // Commit via headerIdempotencyKey alone
      const placed1 = await checkout.placeOrder(
        actor,
        { confirmation_id: q1.confirmation_id },
        { headerIdempotencyKey: 'idem-place-1' }
      );
      expect(placed1.outcome).toBe('PLACED');

      // Replay with same key and identical payload (via body or header) returns identical safe outcome
      const replay = await checkout.placeOrder(actor, {
        confirmation_id: q1.confirmation_id,
        request_id: 'idem-place-1'
      });
      expect(replay).toEqual(placed1);

      // Reuse same key with different payload -> REQUEST_CONFLICT
      await expectDomainErrorCode(
        checkout.placeOrder(actor, {
          confirmation_id: q2.confirmation_id,
          request_id: 'idem-place-1'
        }),
        'REQUEST_CONFLICT'
      );
    });
  });

  describe('3. GENIE vs EXTERNAL isolation, GENIE question/turn binding & 20x S24 barrier races', () => {
    it('isolates GENIE vs EXTERNAL origins (FORBIDDEN_ORIGIN) and binds GENIE approvals to DISPLAYED question & RUNNING turn', async () => {
      const clock = new FakeClock('2026-12-27T05:00:00.000Z');
      const db = createMemoryDatabase();
      await seedCatalogue(db);
      const ids = new CryptoIdGenerator();
      const identity = createIdentityService({ db, clock, ids });
      const checkout = createCheckoutService({ db, clock, ids });

      const { sessionCookie } = await identity.exchangeSession('provider-jwt:member-genie-1');
      const { actor: browserActor } = await identity.authenticateSession(sessionCookie);
      await identity.putProfile(browserActor, {
        diet: 'veg',
        city: 'Bengaluru',
        allergens: [],
        budget: 500,
        address: { label: 'Koramangala', lat: 12.9352, lng: 77.6245 }
      });
      const extCred = await identity.createExternalCredential(browserActor);
      const extActor = await identity.authenticateBearer(extCred.token);

      await seedCartForActor(db, clock, {
        owner: browserActor.owner,
        cartId: 'cart-genie-1',
        restaurantId: 'R001',
        lines: [{ dishId: 'D0001', quantity: 1 }],
        checkedProfileRev: 2
      });

      const convId = 'conv-genie-1';
      await seedGenieConversationAndTurn(db, clock, {
        owner: browserActor.owner,
        conversationId: convId,
        turnId: 'turn-1',
        ordinal: 1,
        questionId: null
      });

      const genieActor: Actor = {
        owner: browserActor.owner,
        accountKind: 'MEMBER',
        credentialId: 'cred-genie-1',
        channel: 'GENIE',
        conversationId: convId
      };

      // GENIE preview cannot be placed by EXTERNAL actor, and vice versa
      const genieQuote = await checkout.previewOrder(genieActor, {});
      await expectDomainErrorCode(
        checkout.placeOrder(extActor, {
          confirmation_id: genieQuote.confirmation_id,
          request_id: 'cross-ext'
        }),
        'FORBIDDEN_ORIGIN'
      );

      const extQuote = await checkout.previewOrder(extActor, {});
      await expectDomainErrorCode(
        checkout.placeOrder(
          genieActor,
          { confirmation_id: extQuote.confirmation_id, request_id: 'cross-genie' },
          { conversationId: convId, turnId: 'turn-1', questionId: 'q-any' }
        ),
        'FORBIDDEN_ORIGIN'
      );

      // GENIE question starts PENDING -> must be DISPLAYED before approval
      await seedGenieQuestion(db, clock, {
        owner: browserActor.owner,
        conversationId: convId,
        previewId: genieQuote.confirmation_id,
        questionId: 'q-genie-1',
        step: 'NORMAL',
        status: 'PENDING',
        expiresAt: genieQuote.expires_at
      });
      await seedGenieConversationAndTurn(db, clock, {
        owner: browserActor.owner,
        conversationId: convId,
        turnId: 'turn-2',
        ordinal: 2,
        questionId: 'q-genie-1',
        turnState: 'RUNNING'
      });

      // Missing context -> INVALID_STEP
      await expectDomainErrorCode(
        checkout.placeOrder(genieActor, {
          confirmation_id: genieQuote.confirmation_id,
          request_id: 'g-no-ctx'
        }),
        'INVALID_STEP'
      );

      // PENDING question -> INVALID_STEP
      await expectDomainErrorCode(
        checkout.placeOrder(
          genieActor,
          { confirmation_id: genieQuote.confirmation_id, request_id: 'g-pending-q' },
          { conversationId: convId, turnId: 'turn-2', questionId: 'q-genie-1' }
        ),
        'INVALID_STEP'
      );

      // Mark question DISPLAYED, but STATUS is exempt from question/turn checks!
      await db.withTransaction([`owner:${browserActor.owner}`, `conv:${convId}`], async (tx) => {
        const q = (await tx.getQuestionById(browserActor.owner, 'q-genie-1'))!;
        await tx.updateQuestion({
          ...q,
          status: 'DISPLAYED',
          displayedAt: clock.toISOString()
        });
      });

      const statusExempt = await checkout.placeOrder(genieActor, {
        confirmation_id: genieQuote.confirmation_id,
        action: 'STATUS'
      });
      expect(statusExempt).toEqual({ outcome: 'UNKNOWN' });

      // Valid DISPLAYED question + RUNNING turn -> PLACED, question ANSWERED, approval USER_TURN
      const geniePlaced = await checkout.placeOrder(
        genieActor,
        { confirmation_id: genieQuote.confirmation_id, request_id: 'g-place-1' },
        { conversationId: convId, turnId: 'turn-2', questionId: 'q-genie-1' }
      );
      expect(geniePlaced.outcome).toBe('PLACED');

      await db.read(async (tx) => {
        const q = await tx.getQuestionById(browserActor.owner, 'q-genie-1');
        expect(q?.status).toBe('ANSWERED');
        expect(q?.answerTurnId).toBe('turn-2');
        const approvals = await tx.listApprovalsByPreview(genieQuote.confirmation_id);
        expect(approvals).toHaveLength(1);
        expect(approvals[0]?.evidenceKind).toBe('USER_TURN');
        expect(approvals[0]?.questionId).toBe('q-genie-1');
        expect(approvals[0]?.evidenceRef).toBe('turn-2');
      });

      // GENIE DECLINE marks question VOID and leaves cart editable
      await seedCartForActor(db, clock, {
        owner: browserActor.owner,
        cartId: 'cart-genie-2',
        restaurantId: 'R001',
        lines: [{ dishId: 'D0001', quantity: 1 }],
        checkedProfileRev: 2
      });
      const genieQuote2 = await checkout.previewOrder(genieActor, {});
      await seedGenieQuestion(db, clock, {
        owner: browserActor.owner,
        conversationId: convId,
        previewId: genieQuote2.confirmation_id,
        questionId: 'q-genie-2',
        step: 'NORMAL',
        status: 'DISPLAYED',
        expiresAt: genieQuote2.expires_at
      });
      await seedGenieConversationAndTurn(db, clock, {
        owner: browserActor.owner,
        conversationId: convId,
        turnId: 'turn-3',
        ordinal: 3,
        questionId: 'q-genie-2',
        turnState: 'RUNNING'
      });

      const genieDeclined = await checkout.placeOrder(
        genieActor,
        {
          confirmation_id: genieQuote2.confirmation_id,
          action: 'DECLINE',
          request_id: 'g-decline-2'
        },
        { conversationId: convId, turnId: 'turn-3', questionId: 'q-genie-2' }
      );
      expect(genieDeclined).toEqual({ outcome: 'DECLINED' });
      const q2After = await db.read((tx) => tx.getQuestionById(browserActor.owner, 'q-genie-2'));
      expect(q2After?.status).toBe('VOID');
    });

    it('20x S24 competing previews barrier race: produces exactly 1 PLACED per pair', async () => {
      const clock = new FakeClock('2026-12-27T05:00:00.000Z');
      const db = createMemoryDatabase();
      await seedCatalogue(db);
      const ids = new CryptoIdGenerator();
      const checkout = createCheckoutService({ db, clock, ids });

      const outcomes = await runBarrierRace(20, (i, barrier) => {
        const setupPromise = (async () => {
          const actor = await createEvalActor(db, clock, {
            diet: 'veg',
            city: 'Bengaluru',
            allergens: [],
            budget: 500
          });
          await seedCartForActor(db, clock, {
            owner: actor.owner,
            cartId: `cart-s24-${i}`,
            restaurantId: 'R001',
            lines: [{ dishId: 'D0001', quantity: 1 }]
          });
          const p1 = await checkout.previewOrder(actor, {});
          const p2 = await checkout.previewOrder(actor, {});
          return { actor, p1, p2 };
        })();

        return [
          async () => {
            const { actor, p1 } = await setupPromise;
            await barrier.wait();
            return checkout.placeOrder(actor, {
              confirmation_id: p1.confirmation_id,
              request_id: `s24_a_${i}`
            });
          },
          async () => {
            const { actor, p2 } = await setupPromise;
            await barrier.wait();
            return checkout.placeOrder(actor, {
              confirmation_id: p2.confirmation_id,
              request_id: `s24_b_${i}`
            });
          }
        ];
      });

      expect(outcomes).toHaveLength(20);
      for (const pair of outcomes) {
        const placedCount = pair.filter(
          (r) => r.status === 'fulfilled' && r.value.outcome === 'PLACED'
        ).length;
        expect(placedCount).toBe(1);
      }
    });
  });
});
