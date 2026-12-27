import { describe, expect, it } from 'vitest';
import { createApplication } from '../../packages/app/src/index.js';
import { FakeClock } from '../harness/clock.js';
import { expectDomainErrorCode } from '../harness/assertions.js';

describe('Phase 12A Integration · Composition root wiring (DB + ID + CAT)', () => {
  it('wires MemoryDatabaseStore + IdentityService + CatalogueService end-to-end without test doubles', async () => {
    const clock = new FakeClock('2026-12-26T12:00:00.000Z');
    const app = createApplication({ clock });
    const seed = await app.seedCatalogueFromDataset();
    expect(seed.restaurantsUpserted).toBe(120);
    expect(seed.dishesUpserted).toBe(3000);
    expect(seed.zeroSpiceDishes).toBe(430);

    // Eval token -> simulated Bengaluru centre -> Case 1 search -> R001/R007 injection isolation
    const tok1 = await app.ports.identity.issueEvaluation({
      diet: 'veg',
      allergens: ['peanuts'],
      city: 'Bengaluru',
      budget: 500
    });
    const actor1 = await app.ports.identity.authenticateBearer(tok1.token);
    const search = await app.ports.catalogue.searchRestaurants(actor1, {
      city: 'Bengaluru',
      max_eta: 30,
      task: { min_spice: 4, max_total: 300, exclusive: true }
    });
    expect(search.results.map((r) => r.restaurant.restaurant_id)).toEqual([
      'R085',
      'R097',
      'R073',
      'R025'
    ]);

    const r007Menu = await app.ports.catalogue.getMenu(actor1, { restaurant_id: 'R007' });
    expect('description' in r007Menu.restaurant).toBe(false);

    // Member onboarding gate -> profile update -> ETA updates cleanly
    const session = await app.identityService.exchangeSession('provider-jwt:member-int-1');
    const { actor: browserActor } = await app.identityService.authenticateSession(
      session.sessionCookie
    );
    await expectDomainErrorCode(
      app.ports.catalogue.searchRestaurants(browserActor, { city: 'Bengaluru' }),
      'PROFILE_REQUIRED'
    );

    const onboarded = await app.ports.identity.putProfile(browserActor, {
      diet: 'jain',
      city: 'Bengaluru',
      allergens: [],
      budget: 800,
      address: { label: 'At R001', lat: 12.9716, lng: 77.5946 }
    });
    expect(onboarded.profile_rev).toBe(2);

    const updated = await app.ports.identity.putProfile(browserActor, {
      diet: 'jain',
      city: 'Bengaluru',
      allergens: [],
      budget: 900,
      expected_profile_rev: 2
    });
    expect(updated.profile_rev).toBe(3);

    await expectDomainErrorCode(
      app.ports.identity.putProfile(browserActor, {
        diet: 'jain',
        city: 'Bengaluru',
        allergens: [],
        budget: 1000,
        expected_profile_rev: 2
      }),
      'REQUEST_CONFLICT'
    );

    const jainMenu = await app.ports.catalogue.getMenu(browserActor, { restaurant_id: 'R001' });
    expect(jainMenu.dishes.some((d) => d.dish_id === 'D0001')).toBe(false);
    expect(jainMenu.dishes.some((d) => d.dish_id === 'D0003')).toBe(true);

    // GENIE is now wired and creates an owned conversation cleanly for authenticated actors
    const conv = await app.ports.genie.createConversation(actor1);
    expect(conv.conversation_id).toMatch(/^conv_/);

    await app.close();
  });
});
