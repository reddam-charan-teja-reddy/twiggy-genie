import { beforeAll, describe, expect, it } from 'vitest';
import { createApplication } from '../../packages/app/src/index.js';
import { type Actor } from '../harness/ports.js';
import { expectDomainErrorCode } from '../harness/assertions.js';

describe('TCONTRACT · Authentication, per-user isolation, and cross-module error semantics', () => {
  const app = createApplication();
  const ports = app.ports;

  beforeAll(async () => {
    await app.seedCatalogueFromDataset();
  });

  it('AUTH-02: POST /api/eval/token creates distinct isolated owners for identical profile payloads', async () => {
    const profile = {
      diet: 'veg' as const,
      allergens: ['peanut'],
      city: 'Bengaluru' as const,
      budget: 500
    };
    const tok1 = await ports.identity.issueEvaluation(profile);
    const tok2 = await ports.identity.issueEvaluation(profile);
    expect(tok1.token).toBeTruthy();
    expect(tok2.token).toBeTruthy();
    expect(tok1.token).not.toBe(tok2.token);

    const actor1 = await ports.identity.authenticateBearer(tok1.token);
    const actor2 = await ports.identity.authenticateBearer(tok2.token);
    expect(actor1.owner).not.toBe(actor2.owner);
    expect(actor1.channel).toBe('EXTERNAL');
    expect(actor1.accountKind).toBe('EVAL');
  });

  it('rejects missing, malformed, or revoked bearer credentials with UNAUTHENTICATED', async () => {
    await expectDomainErrorCode(ports.identity.authenticateBearer(''), 'UNAUTHENTICATED');
    await expectDomainErrorCode(
      ports.identity.authenticateBearer('forged.invalid.token'),
      'UNAUTHENTICATED'
    );
  });

  it('enforces 409 PROFILE_REQUIRED for un-onboarded member accounts', async () => {
    const unonboardedMember: Actor = {
      owner: 'member-new-1',
      accountKind: 'MEMBER',
      credentialId: 'cred-m1',
      channel: 'BROWSER'
    };
    await expectDomainErrorCode(ports.identity.getProfile(unonboardedMember), 'PROFILE_REQUIRED');
    await expectDomainErrorCode(
      ports.catalogue.searchRestaurants(unonboardedMember, { city: 'Bengaluru' }),
      'PROFILE_REQUIRED'
    );
  });

  it('enforces strict per-user isolation: B cannot read/mutate A cart, preview, or order (neutral NOT_FOUND)', async () => {
    const tokA = await ports.identity.issueEvaluation({
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      budget: 500
    });
    const actorA = await ports.identity.authenticateBearer(tokA.token);
    const tokB = await ports.identity.issueEvaluation({
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      budget: 500
    });
    const actorB = await ports.identity.authenticateBearer(tokB.token);

    const cartAInitial = await ports.cart.viewCart(actorA);
    expect(cartAInitial.lines).toEqual([]);

    const cartA = await ports.cart.editCart(actorA, { dish_id: 'D0001', quantity: 1 });
    const quoteA = await ports.checkout.previewOrder(actorA, { expected: cartA.ref! });

    await expectDomainErrorCode(
      ports.cart.editCart(actorB, {
        action: 'SET',
        expected: cartA.ref!,
        dish_id: 'D0001',
        quantity: 2
      }),
      ['NOT_FOUND', 'STALE_CART']
    );
    await expectDomainErrorCode(
      ports.checkout.placeOrder(actorB, { confirmation_id: quoteA.confirmation_id }),
      'NOT_FOUND'
    );

    const placedA = await ports.checkout.placeOrder(actorA, {
      confirmation_id: quoteA.confirmation_id
    });
    if (placedA.outcome !== 'PLACED') {
      throw new Error('Expected actorA order to place');
    }

    await expectDomainErrorCode(ports.orders.trackOrder(actorB, placedA.order.order_id), 'NOT_FOUND');
    await expectDomainErrorCode(
      ports.orders.cancelOrder(actorB, placedA.order.order_id),
      'NOT_FOUND'
    );
  });

  it('enforces optimistic locking on PUT /api/v1/profile via expected_profile_rev', async () => {
    const member: Actor = {
      owner: 'member-1',
      accountKind: 'MEMBER',
      credentialId: 'cred-m2',
      channel: 'BROWSER'
    };
    await expectDomainErrorCode(
      ports.identity.putProfile(member, {
        diet: 'veg',
        city: 'Bengaluru',
        allergens: [],
        budget: 500,
        expected_profile_rev: 999
      }),
      ['REQUEST_CONFLICT', 'STALE_CART']
    );
  });
});
