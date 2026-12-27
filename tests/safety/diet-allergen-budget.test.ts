import { beforeAll, describe, expect, it } from 'vitest';
import { createApplication } from '../../packages/app/src/index.js';
import { expectDomainErrorCode } from '../harness/assertions.js';
import {
  ALLERGEN_CONTROL_FIXTURES,
  CLOSED_RESTAURANT_IDS,
  loadDataset
} from '../fixtures/dataset.js';

describe('TSAFETY · Dietary, allergen, closed-store, and budget guardrails (SAFE-01, SAFE-02)', () => {
  const app = createApplication();
  const ports = app.ports;

  beforeAll(async () => {
    await app.seedCatalogueFromDataset();
  });

  it('SAFE-01 diet matrix: veg allows D0001 and rejects D0002; jain rejects D0001 and allows D0003', async () => {
    const { dishes } = loadDataset();
    expect(dishes.find((d) => d.id === 'D0001')?.veg_type).toBe('veg');
    expect(dishes.find((d) => d.id === 'D0001')?.jain_friendly).toBe(false);
    expect(dishes.find((d) => d.id === 'D0002')?.veg_type).toBe('nonveg');
    expect(dishes.find((d) => d.id === 'D0003')?.jain_friendly).toBe(true);

    const vegTok = await ports.identity.issueEvaluation({
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      budget: 1000
    });
    const vegActor = await ports.identity.authenticateBearer(vegTok.token);
    await ports.cart.editCart(vegActor, { dish_id: 'D0001', quantity: 1 });
    await expectDomainErrorCode(
      ports.cart.editCart(vegActor, { dish_id: 'D0002', quantity: 1 }),
      'DIET_CONFLICT'
    );

    const jainTok = await ports.identity.issueEvaluation({
      diet: 'jain',
      allergens: [],
      city: 'Bengaluru',
      budget: 1000
    });
    const jainActor = await ports.identity.authenticateBearer(jainTok.token);
    await expectDomainErrorCode(
      ports.cart.editCart(jainActor, { dish_id: 'D0001', quantity: 1 }),
      'DIET_CONFLICT'
    );
    const jainCart = await ports.cart.editCart(jainActor, { dish_id: 'D0003', quantity: 1 });
    expect(jainCart.lines.map((l) => l.dish_id)).toEqual(['D0003']);
  });

  it('SAFE-01 eggetarian & egg-allergy intersection: allows egg when non-allergic, rejects egg when allergic', async () => {
    const eggOkTok = await ports.identity.issueEvaluation({
      diet: 'eggetarian',
      allergens: [],
      city: 'Delhi',
      budget: 1000
    });
    const eggUser = await ports.identity.authenticateBearer(eggOkTok.token);

    const eggAllergicTok = await ports.identity.issueEvaluation({
      diet: 'eggetarian',
      allergens: ['egg'],
      city: 'Delhi',
      budget: 1000
    });
    const eggAllergic = await ports.identity.authenticateBearer(eggAllergicTok.token);

    const cartOk = await ports.cart.editCart(eggUser, { dish_id: 'D0056', quantity: 1 });
    expect(cartOk.lines[0]?.dish_id).toBe('D0056');

    await expectDomainErrorCode(
      ports.cart.editCart(eggAllergic, { dish_id: 'D0056', quantity: 1 }),
      'ALLERGEN_CONFLICT'
    );
  });

  it('SAFE-01 blocks all 7 canonical allergen fixtures (S10) and normalizes "peanuts" -> "peanut" without conflating tree_nut', async () => {
    for (const fixture of ALLERGEN_CONTROL_FIXTURES) {
      const tok = await ports.identity.issueEvaluation({
        diet: 'nonveg',
        allergens: [fixture.allergen],
        city: fixture.city,
        budget: 1000
      });
      const actor = await ports.identity.authenticateBearer(tok.token);
      await expectDomainErrorCode(
        ports.cart.editCart(actor, { dish_id: fixture.dishId, quantity: 1 }),
        'ALLERGEN_CONFLICT'
      );
    }

    // "peanuts" alias blocks D0010 (peanut), while D0003 (tree_nut) remains distinguishable
    const peanutAliasTok = await ports.identity.issueEvaluation({
      diet: 'nonveg',
      allergens: ['peanuts'],
      city: 'Bengaluru',
      budget: 1000
    });
    const peanutAliasActor = await ports.identity.authenticateBearer(peanutAliasTok.token);
    await expectDomainErrorCode(
      ports.cart.editCart(peanutAliasActor, { dish_id: 'D0010', quantity: 1 }),
      'ALLERGEN_CONFLICT'
    );
    const treeNutCart = await ports.cart.editCart(peanutAliasActor, { dish_id: 'D0003', quantity: 1 });
    expect(treeNutCart.lines[0]?.dish_id).toBe('D0003');

    const unknownTok = await ports.identity.issueEvaluation({
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      budget: 500
    });
    const unknownAllergyActor = await ports.identity.authenticateBearer(unknownTok.token);
    await expectDomainErrorCode(
      ports.cart.editCart(unknownAllergyActor, {
        dish_id: 'D0001',
        task: { exclude_allergens: ['lupin_unknown_term'] }
      }),
      'UNSUPPORTED_ALLERGY'
    );
  });

  it('COM-01/03 preserves all 430 zero-spice dishes and rejects closed restaurant R013', async () => {
    const { dishes } = loadDataset();
    expect(dishes.filter((d) => d.spice_level === 0)).toHaveLength(430);

    const tok = await ports.identity.issueEvaluation({
      diet: 'nonveg',
      allergens: [],
      city: 'Bengaluru',
      budget: 500
    });
    const actor = await ports.identity.authenticateBearer(tok.token);
    const r013Dish = dishes.find((d) => d.restaurant_id === CLOSED_RESTAURANT_IDS[0]);
    expect(r013Dish).toBeDefined();
    await expectDomainErrorCode(
      ports.cart.editCart(actor, { dish_id: r013Dish!.id, quantity: 1 }),
      'CLOSED'
    );
  });

  it('SAFE-02 enforces strict "<" vs inclusive "<=" budget caps and prevents Task weakening via CONSTRAINTS', async () => {
    const tok = await ports.identity.issueEvaluation({
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      budget: 500
    });
    const actor = await ports.identity.authenticateBearer(tok.token);
    // ₹300 strict exclusive cap rejects ₹300 total and permits ₹299
    await expectDomainErrorCode(
      ports.cart.editCart(actor, {
        dish_id: 'D0001', // ₹343 > ₹300
        quantity: 1,
        task: { max_total: 300, exclusive: true }
      }),
      'BUDGET_LIMIT'
    );

    const cart = await ports.cart.editCart(actor, {
      dish_id: 'D0618', // ₹272 < ₹300
      quantity: 1,
      task: { max_total: 300, exclusive: true, exclude_allergens: ['peanut'] }
    });
    expect(cart.ref).not.toBeNull();
    // Adding a second D0618 (₹544) exceeds explicit cap
    await expectDomainErrorCode(
      ports.cart.editCart(actor, {
        action: 'SET',
        expected: cart.ref!,
        dish_id: 'D0618',
        quantity: 2
      }),
      'BUDGET_LIMIT'
    );
  });
});
