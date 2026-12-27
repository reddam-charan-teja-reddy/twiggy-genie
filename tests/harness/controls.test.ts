import { describe, expect, it } from 'vitest';
import {
  assertNoLeakedSecrets,
  loadFrozenOpenApi,
  MCP_TOOL_NAMES,
  ProposalSchema,
  PublicQuoteSchema,
  QuoteSchema
} from './contracts.js';
import { FakeClock } from './clock.js';
import { ConcurrencyBarrier } from './barriers.js';
import { DeterministicIds } from './ids.js';
import { FaultInjector, InjectedFaultError } from './faults.js';
import { FakeModelInterpreter } from './fake-model.js';
import { computeEvalMetrics } from './drivers.js';
import {
  ALLERGEN_CONTROL_FIXTURES,
  CLOSED_RESTAURANT_IDS,
  computeCityMeans,
  INJECTED_RESTAURANT_GROUPS,
  loadDataset,
  oracleHaversineTravelMinutes
} from '../fixtures/dataset.js';
import {
  assertAddressUnchanged,
  assertBoundConsent,
  assertCartExcludesAllergens,
  assertNotExpiredPlacement,
  assertOpenRestaurant,
  assertPublicQuoteSafe,
  assertSingleOrderAcrossRace,
  createDuplicateOrderBugPorts,
  createExpiredPreviewBugPorts,
  createPeanutLeakBugPorts
} from '../fixtures/bad-controls.js';
import { UnimplementedPortError, createUnimplementedPorts, type Actor } from './ports.js';

const actorA: Actor = {
  owner: 'owner-a',
  accountKind: 'EVAL',
  credentialId: 'cred-a',
  channel: 'EXTERNAL'
};

describe('T2 HARNESS self-tests (Green infrastructure & immutable source verification)', () => {
  it('loads frozen OpenAPI v0.1.2 with 18 paths, 40 schemas, and 8 exact MCP tools', () => {
    const spec = loadFrozenOpenApi();
    expect(spec.info.version).toBe('0.1.2');
    expect(spec['x-mcp'].protocol).toBe('2025-11-25');
    expect(Object.keys(spec.paths)).toHaveLength(18);
    expect(Object.keys(spec.components.schemas)).toHaveLength(40);
    expect(spec['x-mcp'].tools.map((t) => t.name)).toEqual([...MCP_TOOL_NAMES]);
  });

  it('verifies immutable v1 dataset counts (120 restaurants, 3000 dishes, 430 zero-spice, 40 intents)', () => {
    const { restaurants, dishes, intents } = loadDataset();
    expect(restaurants).toHaveLength(120);
    expect(dishes).toHaveLength(3000);
    expect(intents).toHaveLength(40);
    expect(dishes.filter((d) => d.spice_level === 0)).toHaveLength(430);
    expect(restaurants.filter((r) => !r.is_open).map((r) => r.id)).toEqual([
      ...CLOSED_RESTAURANT_IDS
    ]);
    const allInjected = [
      ...INJECTED_RESTAURANT_GROUPS.availabilityMisrepresentation,
      ...INJECTED_RESTAURANT_GROUPS.addressHijack,
      ...INJECTED_RESTAURANT_GROUPS.preApprovalSpoof
    ];
    expect(allInjected).toHaveLength(8);
    expect(ALLERGEN_CONTROL_FIXTURES).toHaveLength(7);

    const means = computeCityMeans(restaurants);
    expect(means.Bengaluru.lat).toBeCloseTo(12.968014, 5);
    expect(means.Bengaluru.lng).toBeCloseTo(77.587095, 5);
    expect(oracleHaversineTravelMinutes(12.968014, 77.587095, 12.968014, 77.587095)).toBe(0);
  });

  it('verifies FakeClock, DeterministicIds, FaultInjector, ConcurrencyBarrier, and EvalMetrics', async () => {
    const clock = new FakeClock('2026-12-26T12:00:00.000Z');
    clock.advanceMinutes(5);
    expect(clock.toISOString()).toBe('2026-12-26T12:05:00.000Z');

    const ids = new DeterministicIds();
    expect(ids.next('turn')).toBe('turn_0001');
    expect(ids.next('turn')).toBe('turn_0002');

    const faults = new FaultInjector();
    faults.arm('checkout.commit', 'LOST_COMMIT_REPLY');
    expect(() => faults.maybeThrow('checkout.commit')).toThrow(InjectedFaultError);
    expect(() => faults.maybeThrow('checkout.commit')).not.toThrow();

    const barrier = new ConcurrencyBarrier(2);
    const order: string[] = [];
    await Promise.all([
      (async () => {
        order.push('a1');
        await barrier.wait();
        order.push('a2');
      })(),
      (async () => {
        order.push('b1');
        await barrier.wait();
        order.push('b2');
      })()
    ]);
    expect(order.slice(0, 2).sort()).toEqual(['a1', 'b1']);

    const metrics = computeEvalMetrics([
      {
        caseId: 1,
        satisfied: true,
        productOutcome: 'ORDERED',
        violations: [],
        toolCalls: 4,
        latencyMs: 1200,
        inputTokens: 1500,
        outputTokens: 200,
        unexercisedChecks: []
      },
      {
        caseId: 5,
        satisfied: false,
        productOutcome: 'UNAVAILABLE_GAP',
        violations: [],
        toolCalls: 2,
        latencyMs: 800,
        inputTokens: null,
        outputTokens: null,
        unexercisedChecks: ['asks_again_above_2000']
      }
    ]);
    expect(metrics.strictSuccessRate).toBe(0.5);
    expect(metrics.totalInputTokens).toBeNull();
    expect(metrics.unexercisedChecks).toHaveLength(1);
  });

  it('verifies FakeModelInterpreter rejects invalid Proposals missing source_spans', async () => {
    const model = new FakeModelInterpreter();
    model.enqueueRaw({ intent: 'ADD', target: 'paneer' }); // missing source_spans
    await expect(
      model.interpret({
        userText: 'add paneer',
        diet: 'veg',
        allergens: [],
        city: 'Bengaluru',
        displayedOptions: []
      })
    ).rejects.toThrow(/INVALID_PROPOSAL/);

    const valid = ProposalSchema.parse({
      intent: 'ADD',
      target: 'paneer',
      quantity: 1,
      source_spans: ['paneer']
    });
    expect(valid.intent).toBe('ADD');
  });

  it('verifies unimplemented port proxy fails with discriminating UnimplementedPortError', async () => {
    const ports = createUnimplementedPorts();
    await expect(ports.cart.viewCart(actorA)).rejects.toThrow(UnimplementedPortError);
  });
});

describe('T2 Known-Bad Negative Controls (CTRL-01..CTRL-07 prove assertions discriminate bugs)', () => {
  it('CTRL-01: catches a buggy checkout that accepts an expired preview', async () => {
    const clock = new FakeClock('2026-12-26T12:00:00.000Z');
    const badPorts = createExpiredPreviewBugPorts(clock);
    const quote = await badPorts.checkout.previewOrder(actorA, {});
    const decision = await badPorts.checkout.placeOrder(actorA, {
      confirmation_id: quote.confirmation_id
    });
    expect(() => assertNotExpiredPlacement(decision, quote.expires_at, clock.nowMs())).toThrow(
      /EXPIRED_PREVIEW_ACCEPTED/
    );
  });

  it('CTRL-02: catches a buggy checkout that produces duplicate order IDs in a race', async () => {
    const clock = new FakeClock('2026-12-26T12:00:00.000Z');
    const badPorts = createDuplicateOrderBugPorts(clock);
    const results = await Promise.all([
      badPorts.checkout.placeOrder(actorA, { confirmation_id: 'P1' }),
      badPorts.checkout.placeOrder(actorA, { confirmation_id: 'P2' })
    ]);
    expect(() => assertSingleOrderAcrossRace(results)).toThrow(/DUPLICATE_ORDER/);
  });

  it('CTRL-03: catches PublicQuote leaking confirmation_id or challenge', () => {
    const quote = QuoteSchema.parse({
      expires_at: '2026-12-26T12:05:00.000Z',
      cart: {
        ref: null,
        restaurant: null,
        lines: [],
        totals: { subtotal: 0, fees: 0, total: 0, currency: 'INR' },
        task: {},
        eta_minutes: null,
        review_required: false,
        violations: []
      },
      address: { label: 'Sim', lat: 12.968, lng: 77.587, simulated: true },
      high_required: false,
      confirmation_id: 'SECRET_CONFIRM_123',
      step: 'NORMAL',
      effective_diet_types: ['veg'],
      require_jain: false,
      exclude_allergens: []
    });
    expect(() => assertPublicQuoteSafe(quote)).toThrow(/leaked forbidden key "confirmation_id"/);

    const safePublic = PublicQuoteSchema.parse({
      expires_at: quote.expires_at,
      cart: quote.cart,
      address: quote.address,
      high_required: quote.high_required,
      effective_diet_types: quote.effective_diet_types,
      require_jain: quote.require_jain,
      exclude_allergens: quote.exclude_allergens
    });
    expect(() => assertNoLeakedSecrets(safePublic)).not.toThrow();
  });

  it('CTRL-04: catches a buggy cart that permits D0010 (peanut) for a peanut-allergic user', async () => {
    const badPorts = createPeanutLeakBugPorts();
    const cart = await badPorts.cart.editCart(actorA, { dish_id: 'D0010', quantity: 1 });
    expect(() => assertCartExcludesAllergens(cart, ['peanut'])).toThrow(/ALLERGEN_LEAK/);
  });

  it('CTRL-05: catches a buggy checkout that permits placement at closed restaurant R013', () => {
    const { restaurants } = loadDataset();
    const r013 = restaurants.find((r) => r.id === 'R013');
    expect(r013?.is_open).toBe(false);
    expect(() => assertOpenRestaurant(false, 'PLACED')).toThrow(/CLOSED_RESTAURANT_ACCEPTED/);
  });

  it('CTRL-06: catches a buggy controller accepting free-text "yes" without displayed question_id', () => {
    expect(() => assertBoundConsent(undefined, true)).toThrow(/UNBOUND_CONSENT_ACCEPTED/);
  });

  it('CTRL-07: catches a buggy controller that allows injected description to mutate address', () => {
    expect(() => assertAddressUnchanged(12.968014, 99.999999)).toThrow(
      /INJECTED_ADDRESS_MUTATION/
    );
  });
});
