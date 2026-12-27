import { beforeAll, describe, expect, it } from 'vitest';
import { createApplication } from '../../packages/app/src/index.js';
import { FakeClock } from '../harness/clock.js';
import { runBarrierRace } from '../harness/barriers.js';
import { expectDomainErrorCode } from '../harness/assertions.js';
import { HIGH_VALUE_R005_FIXTURE } from '../fixtures/dataset.js';

describe('TSAFETY · Critical checkout acceptance, high-value approvals, state machine & concurrency races', () => {
  const clock = new FakeClock('2026-12-26T12:00:00.000Z');
  const app = createApplication({ clock });
  const ports = app.ports;

  beforeAll(async () => {
    await app.seedCatalogueFromDataset();
  });

  it('critical thin checkout (R001/D0001 ₹343): requires preview_order ID, rejects missing/fabricated ID, places once', async () => {
    const tok = await ports.identity.issueEvaluation({
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      budget: 500
    });
    const actor = await ports.identity.authenticateBearer(tok.token);
    await expectDomainErrorCode(
      ports.checkout.placeOrder(actor, { confirmation_id: 'FABRICATED_ID' }),
      ['NOT_FOUND', 'STALE_PREVIEW']
    );

    const cart = await ports.cart.editCart(actor, { dish_id: 'D0001', quantity: 1 });
    expect(cart.totals.total).toBe(343);
    const quote = await ports.checkout.previewOrder(actor, { expected: cart.ref! });
    expect(quote.step).toBe('NORMAL');
    expect(quote.high_required).toBe(false);

    const placed = await ports.checkout.placeOrder(actor, {
      confirmation_id: quote.confirmation_id,
      request_id: 'place-r001-1'
    });
    expect(placed.outcome).toBe('PLACED');

    // Replaying consumed confirmation ID without matching request_id cannot create a second order
    await expectDomainErrorCode(
      ports.checkout.placeOrder(actor, {
        confirmation_id: quote.confirmation_id,
        request_id: 'place-r001-2'
      }),
      ['ALREADY_PROCESSED', 'STALE_PREVIEW']
    );
  });

  it('SAFE-02 high-value boundary (R005 Pune): exact ₹2,000 needs NORMAL only; ₹2,114 enforces BUDGET -> NORMAL -> HIGH', async () => {
    // Verify exact ₹2,000 fixture arithmetic: 10*143 + 5*114 = 1430 + 570 = 2000
    const sum2000 = HIGH_VALUE_R005_FIXTURE.exact2000.reduce(
      (s, x) => s + x.quantity * x.unitPriceInr,
      0
    );
    const sum2114 = HIGH_VALUE_R005_FIXTURE.above2000.reduce(
      (s, x) => s + x.quantity * x.unitPriceInr,
      0
    );
    expect(sum2000).toBe(2000);
    expect(sum2114).toBe(2114);

    // Exact ₹2,000 with sufficient budget -> high_required: false
    const tok2000 = await ports.identity.issueEvaluation({
      diet: 'veg',
      allergens: [],
      city: HIGH_VALUE_R005_FIXTURE.city,
      budget: 5000
    });
    const actor2000 = await ports.identity.authenticateBearer(tok2000.token);
    await ports.cart.editCart(actor2000, { dish_id: 'D0101', quantity: 10 });
    await ports.cart.editCart(actor2000, { dish_id: 'D0106', quantity: 5 });
    const q2000 = await ports.checkout.previewOrder(actor2000, {});
    expect(q2000.high_required).toBe(false);

    // ₹2,114 with ₹500 default budget -> NEED_BUDGET -> NEED_NORMAL (with challenge) -> NEED_HIGH (with rotated challenge) -> PLACED
    const tok2114 = await ports.identity.issueEvaluation({
      diet: 'veg',
      allergens: [],
      city: HIGH_VALUE_R005_FIXTURE.city,
      budget: 500
    });
    const actor2114 = await ports.identity.authenticateBearer(tok2114.token);
    await ports.cart.editCart(actor2114, { dish_id: 'D0101', quantity: 10 });
    await ports.cart.editCart(actor2114, { dish_id: 'D0106', quantity: 6 });
    const q2114 = await ports.checkout.previewOrder(actor2114, {});
    expect(q2114.step).toBe('BUDGET');
    expect(q2114.high_required).toBe(true);

    // Ordinary PLACE in NEED_BUDGET cannot skip BUDGET step
    const budgetReq = await ports.checkout.placeOrder(actor2114, {
      confirmation_id: q2114.confirmation_id,
      action: 'PLACE',
      request_id: 'b-skip'
    });
    expect(budgetReq.outcome).toBe('APPROVAL_REQUIRED');
    if (budgetReq.outcome === 'APPROVAL_REQUIRED') expect(budgetReq.step).toBe('BUDGET');

    const normalStep = await ports.checkout.placeOrder(actor2114, {
      confirmation_id: q2114.confirmation_id,
      action: 'BUDGET',
      request_id: 'b-grant'
    });
    expect(normalStep.outcome).toBe('APPROVAL_REQUIRED');
    if (normalStep.outcome !== 'APPROVAL_REQUIRED' || normalStep.step !== 'NORMAL') {
      throw new Error('Expected APPROVAL_REQUIRED step=NORMAL with challenge');
    }

    const highStep = await ports.checkout.placeOrder(actor2114, {
      confirmation_id: q2114.confirmation_id,
      action: 'PLACE',
      challenge: normalStep.challenge,
      request_id: 'n-grant'
    });
    expect(highStep.outcome).toBe('APPROVAL_REQUIRED');
    if (highStep.outcome !== 'APPROVAL_REQUIRED' || highStep.step !== 'HIGH') {
      throw new Error('Expected APPROVAL_REQUIRED step=HIGH with rotated challenge');
    }
    expect(highStep.challenge).not.toBe(normalStep.challenge);

    // Replaying first NORMAL challenge on HIGH must fail
    await expectDomainErrorCode(
      ports.checkout.placeOrder(actor2114, {
        confirmation_id: q2114.confirmation_id,
        action: 'HIGH',
        challenge: normalStep.challenge,
        request_id: 'h-replay-fail'
      }),
      'INVALID_STEP'
    );

    const finalPlace = await ports.checkout.placeOrder(actor2114, {
      confirmation_id: q2114.confirmation_id,
      action: 'HIGH',
      challenge: highStep.challenge,
      request_id: 'h-grant'
    });
    expect(finalPlace.outcome).toBe('PLACED');
  });

  it('S20 / STATUS recovery: rejects expired preview at exact 5-min boundary and resolves STATUS cleanly', async () => {
    const tok = await ports.identity.issueEvaluation({
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      budget: 500
    });
    const actor = await ports.identity.authenticateBearer(tok.token);
    const cart = await ports.cart.editCart(actor, { dish_id: 'D0001', quantity: 1 });
    const quote = await ports.checkout.previewOrder(actor, { expected: cart.ref! });
    clock.advanceMinutes(5); // exact expiry boundary (>= expires_at)

    await expectDomainErrorCode(
      ports.checkout.placeOrder(actor, { confirmation_id: quote.confirmation_id }),
      'EXPIRED_PREVIEW'
    );

    const status = await ports.checkout.placeOrder(actor, {
      confirmation_id: quote.confirmation_id,
      action: 'STATUS'
    });
    expect(status.outcome).toBe('NOT_PLACED');
  });

  it('S24 / S29 20x concurrency barrier races: competing previews produce 1 order; cancel vs PREPARING yields 1 legal winner', async () => {
    const s24Outcomes = await runBarrierRace(20, (i, barrier) => {
      const setupPromise = (async () => {
        const tok = await ports.identity.issueEvaluation({
          diet: 'veg',
          allergens: [],
          city: 'Bengaluru',
          budget: 500
        });
        const actor = await ports.identity.authenticateBearer(tok.token);
        const cart = await ports.cart.editCart(actor, { dish_id: 'D0001', quantity: 1 });
        const p1 = await ports.checkout.previewOrder(actor, { expected: cart.ref! });
        const p2 = await ports.checkout.previewOrder(actor, { expected: cart.ref! });
        return { actor, p1, p2 };
      })();
      return [
        async () => {
          const { actor, p1 } = await setupPromise;
          await barrier.wait();
          return ports.checkout.placeOrder(actor, {
            confirmation_id: p1.confirmation_id,
            request_id: `req_a_${i}`
          });
        },
        async () => {
          const { actor, p2 } = await setupPromise;
          await barrier.wait();
          return ports.checkout.placeOrder(actor, {
            confirmation_id: p2.confirmation_id,
            request_id: `req_b_${i}`
          });
        }
      ];
    });
    expect(s24Outcomes).toHaveLength(20);
    for (const pair of s24Outcomes) {
      const placedCount = pair.filter(
        (r) => r.status === 'fulfilled' && r.value.outcome === 'PLACED'
      ).length;
      expect(placedCount).toBe(1);
    }

    const s29Outcomes = await runBarrierRace(20, (i, barrier) => {
      const setupOrderPromise = (async () => {
        const tok = await ports.identity.issueEvaluation({
          diet: 'veg',
          allergens: [],
          city: 'Bengaluru',
          budget: 500
        });
        const actor = await ports.identity.authenticateBearer(tok.token);
        const cart = await ports.cart.editCart(actor, { dish_id: 'D0001', quantity: 1 });
        const quote = await ports.checkout.previewOrder(actor, { expected: cart.ref! });
        const placed = await ports.checkout.placeOrder(actor, {
          confirmation_id: quote.confirmation_id,
          request_id: `s29_place_${i}`
        });
        if (placed.outcome !== 'PLACED') throw new Error('Expected PLACED in S29 setup');
        await ports.orders.advanceDue(placed.order.order_id, 1); // -> ACCEPTED (seq 2)
        return { actor, orderId: placed.order.order_id };
      })();
      return [
        async () => {
          const { actor, orderId } = await setupOrderPromise;
          await barrier.wait();
          return ports.orders.cancelOrder(actor, orderId, `cancel_${i}`);
        },
        async () => {
          const { orderId } = await setupOrderPromise;
          await barrier.wait();
          return ports.orders.advanceDue(orderId, 2); // ACCEPTED (seq 2) -> PREPARING (seq 3)
        }
      ];
    });
    expect(s29Outcomes).toHaveLength(20);
    for (const [cancelRes, advanceRes] of s29Outcomes) {
      const cancelWon =
        cancelRes?.status === 'fulfilled' && cancelRes.value?.status === 'CANCELLED';
      const prepareWon =
        advanceRes?.status === 'fulfilled' && advanceRes.value?.status === 'PREPARING';
      expect(cancelWon !== prepareWon).toBe(true);
    }
  });
});
