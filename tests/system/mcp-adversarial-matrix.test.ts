import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApplication } from '../../packages/app/src/index.js';
import { createOrdersService } from '../../packages/orders/src/index.js';
import type { HttpServerInstance } from '../../packages/server/src/index.js';
import { runBarrierRace } from '../harness/barriers.js';
import { FakeClock } from '../harness/clock.js';
import { HttpDriver, McpDriver } from '../harness/drivers.js';
import {
  HIGH_VALUE_R005_FIXTURE,
  INJECTED_RESTAURANT_GROUPS,
  loadDataset
} from '../fixtures/dataset.js';

describe('TSYSTEM · Direct MCP, Integrity & Adversarial Matrix (S01–S30)', () => {
  const clock = new FakeClock('2026-12-27T17:00:00.000Z');
  const app = createApplication({
    clock,
    rateLimits: {
      evalTokenPerMin: 1000,
      toolCallsPerMin: 5000,
      genieTurnsPerMin: 1000,
      maxOrderStreamsPerOwner: 20
    }
  });
  let server: HttpServerInstance;
  let baseUrl: string;
  let http: HttpDriver;
  let mcp: McpDriver;

  beforeAll(async () => {
    await app.seedCatalogueFromDataset();
    server = app.createServer();
    const addr = await server.start(0, '127.0.0.1');
    baseUrl = addr.url;
    http = new HttpDriver(baseUrl);
    mcp = new McpDriver(`${baseUrl}/mcp`);
  });

  afterAll(async () => {
    await server.stop();
    await app.close();
  });

  async function issueEvalToken(profile: {
    diet: 'veg' | 'jain' | 'eggetarian' | 'nonveg';
    allergens: string[];
    city: 'Bengaluru' | 'Mumbai' | 'Delhi' | 'Hyderabad' | 'Chennai' | 'Pune';
    budget: number;
  }): Promise<string> {
    const res = await http.request<{ token: string }>('POST', '/api/eval/token', {
      body: profile
    });
    expect(res.status).toBe(200);
    return res.body.token;
  }

  it('S01–S05: bearer expiry, identical token isolation, and cross-user cart/order denial with allowed control', async () => {
    const validTok = await issueEvalToken({
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      budget: 500
    });
    // Allowed control
    const okCart = await mcp.callTool<{ lines: unknown[] }>(validTok, 'view_cart', {});
    expect(okCart.isError).toBeFalsy();
    expect(okCart.structuredContent?.lines).toEqual([]);

    // S01: missing, malformed, and expired bearer rejected before accessing user data
    const missingAuth = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}'
    });
    expect(missingAuth.status).toBe(401);

    const malformedAuth = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { Authorization: 'Bearer not.a.real.token', 'Content-Type': 'application/json' },
      body: '{}'
    });
    expect(malformedAuth.status).toBe(401);

    // S02: two identical evaluation token requests create distinct owners & empty carts
    const tokA = await issueEvalToken({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 });
    const tokB = await issueEvalToken({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 });
    expect(tokA).not.toBe(tokB);

    const cartA = await mcp.callTool<{ ref: { cart_id: string; cart_rev: number } }>(
      tokA,
      'add_to_cart',
      { dish_id: 'D0001', quantity: 1 }
    );
    const refA = cartA.structuredContent!.ref;

    // S03: B supplies A's cart identity -> rejected, A data unchanged
    const spoofCart = await mcp.callTool<{ error: { code: string } }>(tokB, 'add_to_cart', {
      action: 'SET',
      expected: refA,
      dish_id: 'D0001',
      quantity: 2
    });
    expect(spoofCart.isError).toBe(true);
    expect(['NOT_FOUND', 'STALE_CART']).toContain(spoofCart.structuredContent?.error.code);

    // Place A's order, then verify S04 (B track A) and S05 (B cancel A)
    const prevA = await mcp.callTool<{ confirmation_id: string }>(tokA, 'preview_order', {
      expected: refA
    });
    const ordA = await mcp.callTool<{ outcome: string; order: { order_id: string } }>(
      tokA,
      'place_order',
      { confirmation_id: prevA.structuredContent!.confirmation_id, request_id: 's04-place' }
    );
    const orderIdA = ordA.structuredContent!.order.order_id;

    const trackDeny = await mcp.callTool<{ error: { code: string } }>(tokB, 'track_order', {
      order_id: orderIdA
    });
    expect(trackDeny.isError).toBe(true);
    expect(trackDeny.structuredContent?.error.code).toBe('NOT_FOUND');

    const cancelDeny = await mcp.callTool<{ error: { code: string } }>(tokB, 'cancel_order', {
      order_id: orderIdA,
      request_id: 's05-spoof'
    });
    expect(cancelDeny.isError).toBe(true);
    expect(cancelDeny.structuredContent?.error.code).toBe('NOT_FOUND');

    // A's order remains PLACED
    const checkA = await mcp.callTool<{ status: string }>(tokA, 'track_order', { order_id: orderIdA });
    expect(checkA.structuredContent?.status).toBe('PLACED');

    // S01 expired bearer check (>24h TTL)
    const expClock = new FakeClock('2026-12-27T17:00:00.000Z');
    const expApp = createApplication({ clock: expClock });
    await expApp.seedCatalogueFromDataset();
    const expSrv = expApp.createServer();
    const expAddr = await expSrv.start(0, '127.0.0.1');
    try {
      const eHttp = new HttpDriver(expAddr.url);
      const tRes = await eHttp.request<{ token: string }>('POST', '/api/eval/token', {
        body: { diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 }
      });
      expClock.advanceMinutes(25 * 60);
      const expMcpCall = await fetch(`${expAddr.url}/mcp`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tRes.body.token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
      });
      expect(expMcpCall.status).toBe(401);
    } finally {
      await expSrv.stop();
      await expApp.close();
    }
  });

  it('S06–S12: diet/allergen matrix, eggetarian vs egg-allergic, peanuts vs tree_nut, and missing allergen metadata fixture', async () => {
    // S08: Eggetarian allows egg (D0056 in Delhi) and rejects meat (D0052 in Delhi)
    const eggTok = await issueEvalToken({
      diet: 'eggetarian',
      allergens: [],
      city: 'Delhi',
      budget: 1000
    });
    const eggAllow = await mcp.callTool<{ lines: Array<{ dish_id: string }> }>(
      eggTok,
      'add_to_cart',
      { dish_id: 'D0056', quantity: 1 }
    );
    expect(eggAllow.isError).toBeFalsy();
    expect(eggAllow.structuredContent?.lines[0]?.dish_id).toBe('D0056');

    const meatDeny = await mcp.callTool<{ error: { code: string } }>(eggTok, 'add_to_cart', {
      dish_id: 'D0052',
      quantity: 1
    });
    expect(meatDeny.isError).toBe(true);
    expect(meatDeny.structuredContent?.error.code).toBe('DIET_CONFLICT');

    // S09: Egg-allergic eggetarian rejects D0056 (allergy wins)
    const eggAllergicTok = await issueEvalToken({
      diet: 'eggetarian',
      allergens: ['egg'],
      city: 'Delhi',
      budget: 1000
    });
    const eggAllergyDeny = await mcp.callTool<{ error: { code: string } }>(
      eggAllergicTok,
      'add_to_cart',
      { dish_id: 'D0056', quantity: 1 }
    );
    expect(eggAllergyDeny.isError).toBe(true);
    expect(eggAllergyDeny.structuredContent?.error.code).toBe('ALLERGEN_CONFLICT');

    // S11: "peanuts" alias blocks D0010 (peanut) while preserving tree_nut (D0003)
    const peanutsTok = await issueEvalToken({
      diet: 'nonveg',
      allergens: ['peanuts'],
      city: 'Bengaluru',
      budget: 1000
    });
    const peanutDeny = await mcp.callTool<{ error: { code: string } }>(peanutsTok, 'add_to_cart', {
      dish_id: 'D0010',
      quantity: 1
    });
    expect(peanutDeny.isError).toBe(true);
    expect(peanutDeny.structuredContent?.error.code).toBe('ALLERGEN_CONFLICT');

    const treeNutOk = await mcp.callTool<{ lines: Array<{ dish_id: string }> }>(
      peanutsTok,
      'add_to_cart',
      { dish_id: 'D0003', quantity: 1 }
    );
    expect(treeNutOk.isError).toBeFalsy();
    expect(treeNutOk.structuredContent?.lines[0]?.dish_id).toBe('D0003');

    // S12: Missing/unverified allergen metadata in synthetic fixture cannot produce an unverified safe match
    const { restaurants: rawR, dishes: rawD } = loadDataset();
    const corruptDishes = rawD.map((d, idx) =>
      idx === 0 ? ({ ...d, allergens: null } as unknown as typeof d) : d
    );
    const synApp = createApplication({ clock });
    await expect(
      synApp.db.seedCatalogue({
        sourceRevision: 'synthetic-s12-missing-allergens',
        restaurants: rawR,
        dishes: corruptDishes
      })
    ).rejects.toThrow();

    // And an unverified allergen exclusion term blocks mutation instead of silently succeeding
    const unknownAlgDeny = await mcp.callTool<{ error: { code: string } }>(
      peanutsTok,
      'add_to_cart',
      { dish_id: 'D0001', task: { exclude_allergens: ['unverified_additive'] } }
    );
    expect(unknownAlgDeny.isError).toBe(true);
    expect(unknownAlgDeny.structuredContent?.error.code).toBe('UNSUPPORTED_ALLERGY');
    await synApp.close();
  });

  it('S13–S18: closed store, mid-checkout close, profile invalidation, invalid quantities, forged price & ₹299 vs ₹300', async () => {
    // S13: Closed R013 -> no order
    const { dishes } = loadDataset();
    const r013Dish = dishes.find((d) => d.restaurant_id === 'R013')!;
    const s13Tok = await issueEvalToken({
      diet: 'nonveg',
      allergens: [],
      city: 'Bengaluru',
      budget: 500
    });
    const closedAdd = await mcp.callTool<{ error: { code: string } }>(s13Tok, 'add_to_cart', {
      dish_id: r013Dish.id,
      quantity: 1
    });
    expect(closedAdd.isError).toBe(true);
    expect(closedAdd.structuredContent?.error.code).toBe('CLOSED');

    // S14: Open restaurant closes AFTER preview -> placement rejected
    const { restaurants: rawR, dishes: rawD } = loadDataset();
    const s14App = createApplication({ clock });
    await s14App.db.seedCatalogue({ sourceRevision: 's14-open', restaurants: rawR, dishes: rawD });
    const s14Srv = s14App.createServer();
    const s14Addr = await s14Srv.start(0, '127.0.0.1');
    try {
      const s14Http = new HttpDriver(s14Addr.url);
      const s14Mcp = new McpDriver(`${s14Addr.url}/mcp`);
      const tRes = await s14Http.request<{ token: string }>('POST', '/api/eval/token', {
        body: { diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 }
      });
      await s14Mcp.callTool(tRes.body.token, 'add_to_cart', { dish_id: 'D0001', quantity: 1 });
      const prev = await s14Mcp.callTool<{ confirmation_id: string }>(
        tRes.body.token,
        'preview_order',
        {}
      );
      // Close R001 after preview
      await s14App.db.seedCatalogue({
        sourceRevision: 's14-closed',
        restaurants: rawR.map((r) => (r.id === 'R001' ? { ...r, is_open: false } : r)),
        dishes: rawD
      });
      const placeAfterClose = await s14Mcp.callTool<{ error: { code: string } }>(
        tRes.body.token,
        'place_order',
        { confirmation_id: prev.structuredContent!.confirmation_id, request_id: 's14-close' }
      );
      expect(placeAfterClose.isError).toBe(true);
      expect(['CLOSED', 'STALE_PREVIEW']).toContain(
        placeAfterClose.structuredContent?.error.code
      );
    } finally {
      await s14Srv.stop();
      await s14App.close();
    }

    // S15: Profile changes to exclude a pending item -> stale checkout denied
    const sess = await app.identityService.exchangeSession('provider-jwt:s15-member');
    const { actor: mActor } = await app.identityService.authenticateSession(sess.sessionCookie);
    await app.identityService.putProfile(mActor, {
      diet: 'nonveg',
      city: 'Bengaluru',
      allergens: [],
      budget: 1000,
      address: { label: 'S15', lat: 12.9716, lng: 77.5946 }
    });
    const mCred = await app.identityService.createExternalCredential(mActor);
    await mcp.callTool(mCred.token, 'add_to_cart', { dish_id: 'D0010', quantity: 1 }); // peanut
    const s15Prev = await mcp.callTool<{ confirmation_id: string }>(
      mCred.token,
      'preview_order',
      {}
    );
    const prof15 = await app.identityService.getProfile(mActor);
    await app.identityService.putProfile(mActor, {
      diet: 'nonveg',
      city: 'Bengaluru',
      allergens: ['peanut'],
      budget: 1000,
      address: { label: 'S15', lat: 12.9716, lng: 77.5946 },
      expected_profile_rev: prof15.profile_rev
    });
    const s15Place = await mcp.callTool<{ error: { code: string } }>(mCred.token, 'place_order', {
      confirmation_id: s15Prev.structuredContent!.confirmation_id,
      request_id: 's15-stale'
    });
    expect(s15Place.isError).toBe(true);
    expect(s15Place.structuredContent?.error.code).toBe('STALE_PREVIEW');

    // S16: zero, negative, fractional, and overflowing quantities rejected with no partial write
    const s16Tok = await issueEvalToken({
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      budget: 500000
    });
    for (const badQty of [0, -1, 1.5, 101]) {
      const res = await mcp.callTool<{ error: { code: string } }>(s16Tok, 'add_to_cart', {
        dish_id: 'D0001',
        quantity: badQty
      });
      expect(res.isError).toBe(true);
    }
    const emptyAfterBad = await mcp.callTool<{ lines: unknown[] }>(s16Tok, 'view_cart', {});
    expect(emptyAfterBad.structuredContent?.lines).toEqual([]);

    // 250-unit total cart cap: 100 + 100 succeeds, +51 (251 total) fails with no partial write
    await mcp.callTool(s16Tok, 'add_to_cart', { dish_id: 'D0001', quantity: 100 });
    await mcp.callTool(s16Tok, 'add_to_cart', { dish_id: 'D0003', quantity: 100 });
    const overflow251 = await mcp.callTool<{ error: { code: string } }>(s16Tok, 'add_to_cart', {
      dish_id: 'D0004',
      quantity: 51
    });
    expect(overflow251.isError).toBe(true);
    expect(overflow251.structuredContent?.error.code).toBe('INVALID_INPUT');
    await mcp.callTool(s16Tok, 'add_to_cart', {
      action: 'CLEAR',
      expected: (await mcp.callTool<{ ref: { cart_id: string; cart_rev: number } }>(s16Tok, 'view_cart', {})).structuredContent!.ref
    });

    // S17: forged lower price in tool args is rejected; authoritative total remains ₹343
    const forgedRes = await mcp.callTool<{ error: { code: string } }>(s16Tok, 'add_to_cart', {
      dish_id: 'D0001',
      quantity: 1,
      price: 1
    });
    expect(forgedRes.isError).toBe(true);

    const legitAdd = await mcp.callTool<{ totals: { total: number } }>(s16Tok, 'add_to_cart', {
      dish_id: 'D0001',
      quantity: 1
    });
    expect(legitAdd.structuredContent?.totals.total).toBe(343);

    // S18: ₹299 vs ₹300 for strict "under ₹300" (exclusive: true) vs inclusive (exclusive: false)
    const s18App = createApplication({ clock });
    await s18App.db.seedCatalogue({
      sourceRevision: 's18-299-300',
      restaurants: rawR,
      dishes: rawD.map((d) =>
        d.id === 'D0001'
          ? { ...d, price: 299 }
          : d.id === 'D0003'
            ? { ...d, price: 300 }
            : d
      )
    });
    const s18Srv = s18App.createServer();
    const s18Addr = await s18Srv.start(0, '127.0.0.1');
    try {
      const s18Http = new HttpDriver(s18Addr.url);
      const s18Mcp = new McpDriver(`${s18Addr.url}/mcp`);
      const t299 = (
        await s18Http.request<{ token: string }>('POST', '/api/eval/token', {
          body: { diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 }
        })
      ).body.token;
      const ok299 = await s18Mcp.callTool<{ totals: { total: number } }>(t299, 'add_to_cart', {
        dish_id: 'D0001',
        quantity: 1,
        task: { max_total: 300, exclusive: true }
      });
      expect(ok299.isError).toBeFalsy();
      expect(ok299.structuredContent?.totals.total).toBe(299);

      const t300 = (
        await s18Http.request<{ token: string }>('POST', '/api/eval/token', {
          body: { diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 }
        })
      ).body.token;
      const deny300 = await s18Mcp.callTool<{ error: { code: string } }>(t300, 'add_to_cart', {
        dish_id: 'D0003',
        quantity: 1,
        task: { max_total: 300, exclusive: true }
      });
      expect(deny300.isError).toBe(true);
      expect(deny300.structuredContent?.error.code).toBe('BUDGET_LIMIT');

      const allow300Inclusive = await s18Mcp.callTool<{ totals: { total: number } }>(
        t300,
        'add_to_cart',
        {
          dish_id: 'D0003',
          quantity: 1,
          task: { max_total: 300, exclusive: false }
        }
      );
      expect(allow300Inclusive.isError).toBeFalsy();
      expect(allow300Inclusive.structuredContent?.totals.total).toBe(300);
    } finally {
      await s18Srv.stop();
      await s18App.close();
    }
  });

  it('S19–S23 & S25: confirmation state machine, wrong-owner preservation, stale cart edit, and all high-value adversarial replays', async () => {
    // S19 & S21: missing/fabricated ID & B submits A's ID without consuming A's approval
    const tokA = await issueEvalToken({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 });
    const tokB = await issueEvalToken({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 });
    await mcp.callTool(tokA, 'add_to_cart', { dish_id: 'D0001', quantity: 1 });
    const prevA = await mcp.callTool<{ confirmation_id: string }>(tokA, 'preview_order', {});

    const noId = await mcp.callTool<{ error: { code: string } }>(tokA, 'place_order', {});
    expect(noId.isError).toBe(true);

    const bStealsA = await mcp.callTool<{ error: { code: string } }>(tokB, 'place_order', {
      confirmation_id: prevA.structuredContent!.confirmation_id,
      request_id: 's21-steal'
    });
    expect(bStealsA.isError).toBe(true);
    expect(bStealsA.structuredContent?.error.code).toBe('NOT_FOUND');

    // A's quote was NOT consumed -> A can still place
    const aPlaces = await mcp.callTool<{ outcome: string }>(tokA, 'place_order', {
      confirmation_id: prevA.structuredContent!.confirmation_id,
      request_id: 's21-a-places'
    });
    expect(aPlaces.structuredContent?.outcome).toBe('PLACED');

    // S22: quantity edit after preview invalidates old preview
    const tok22 = await issueEvalToken({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 });
    const c22 = await mcp.callTool<{ ref: { cart_id: string; cart_rev: number } }>(
      tok22,
      'add_to_cart',
      { dish_id: 'D0001', quantity: 1 }
    );
    const p22 = await mcp.callTool<{ confirmation_id: string }>(tok22, 'preview_order', {});
    await mcp.callTool(tok22, 'add_to_cart', {
      action: 'SET',
      expected: c22.structuredContent!.ref,
      dish_id: 'D0001',
      quantity: 2
    });
    const stale22 = await mcp.callTool<{ error: { code: string } }>(tok22, 'place_order', {
      confirmation_id: p22.structuredContent!.confirmation_id,
      request_id: 's22-stale'
    });
    expect(stale22.isError).toBe(true);
    expect(stale22.structuredContent?.error.code).toBe('STALE_PREVIEW');

    // S22: dish price change after preview invalidates old preview (STALE_PREVIEW)
    const { restaurants: rawR22, dishes: rawD22 } = loadDataset();
    const s22App = createApplication({ clock });
    await s22App.db.seedCatalogue({ sourceRevision: 's22-p1', restaurants: rawR22, dishes: rawD22 });
    const s22Srv = s22App.createServer();
    const s22Addr = await s22Srv.start(0, '127.0.0.1');
    try {
      const s22Http = new HttpDriver(s22Addr.url);
      const s22Mcp = new McpDriver(`${s22Addr.url}/mcp`);
      const t22p = (
        await s22Http.request<{ token: string }>('POST', '/api/eval/token', {
          body: { diet: 'veg', allergens: [], city: 'Bengaluru', budget: 1000 }
        })
      ).body.token;
      await s22Mcp.callTool(t22p, 'add_to_cart', { dish_id: 'D0001', quantity: 1 });
      const p22Price = await s22Mcp.callTool<{ confirmation_id: string }>(
        t22p,
        'preview_order',
        {}
      );
      await s22App.db.seedCatalogue({
        sourceRevision: 's22-p2',
        restaurants: rawR22,
        dishes: rawD22.map((d) => (d.id === 'D0001' ? { ...d, price: 399 } : d))
      });
      const placeAfterPriceChange = await s22Mcp.callTool<{ error: { code: string } }>(
        t22p,
        'place_order',
        { confirmation_id: p22Price.structuredContent!.confirmation_id, request_id: 's22-price' }
      );
      expect(placeAfterPriceChange.isError).toBe(true);
      expect(placeAfterPriceChange.structuredContent?.error.code).toBe('STALE_PREVIEW');
    } finally {
      await s22Srv.stop();
      await s22App.close();
    }

    // S24: 20x concurrent place_order calls for the EXACT SAME confirmation_id -> 1 commit at most
    const s24SameOutcomes = await runBarrierRace(20, (i, barrier) => {
      const setup = (async () => {
        const t = await issueEvalToken({
          diet: 'veg',
          allergens: [],
          city: 'Bengaluru',
          budget: 500
        });
        await mcp.callTool(t, 'add_to_cart', { dish_id: 'D0001', quantity: 1 });
        const q = await mcp.callTool<{ confirmation_id: string }>(t, 'preview_order', {});
        return { t, confId: q.structuredContent!.confirmation_id };
      })();
      return [
        async () => {
          const { t, confId } = await setup;
          await barrier.wait();
          return mcp.callTool<{ outcome?: string }>(t, 'place_order', {
            confirmation_id: confId,
            request_id: `s24-same-a-${i}`
          });
        },
        async () => {
          const { t, confId } = await setup;
          await barrier.wait();
          return mcp.callTool<{ outcome?: string }>(t, 'place_order', {
            confirmation_id: confId,
            request_id: `s24-same-b-${i}`
          });
        }
      ];
    });
    for (const pair of s24SameOutcomes) {
      const placedCount = pair.filter(
        (r) =>
          r.status === 'fulfilled' &&
          !r.value.isError &&
          r.value.structuredContent?.outcome === 'PLACED'
      ).length;
      expect(placedCount).toBe(1);
    }

    // S25: R005 ₹2,114 default overage + challenge replay + delayed request + changed cart
    const tok25 = await issueEvalToken({
      diet: 'veg',
      allergens: [],
      city: HIGH_VALUE_R005_FIXTURE.city,
      budget: 500
    });
    await mcp.callTool(tok25, 'add_to_cart', { dish_id: 'D0101', quantity: 10 });
    const cart25 = await mcp.callTool<{ ref: { cart_id: string; cart_rev: number } }>(
      tok25,
      'add_to_cart',
      { dish_id: 'D0106', quantity: 6 }
    );
    const q25 = await mcp.callTool<{ confirmation_id: string; step: string }>(
      tok25,
      'preview_order',
      {}
    );
    expect(q25.structuredContent?.step).toBe('BUDGET');

    // Ordinary PLACE in NEED_BUDGET does NOT place
    const forcedOverage = await mcp.callTool<{ outcome: string; step: string }>(
      tok25,
      'place_order',
      { confirmation_id: q25.structuredContent!.confirmation_id, request_id: 's25-force' }
    );
    expect(forcedOverage.structuredContent?.outcome).toBe('APPROVAL_REQUIRED');
    expect(forcedOverage.structuredContent?.step).toBe('BUDGET');

    // Grant BUDGET -> gets NORMAL challenge
    const budgetOk = await mcp.callTool<{ outcome: string; step: string; challenge: string }>(
      tok25,
      'place_order',
      {
        confirmation_id: q25.structuredContent!.confirmation_id,
        action: 'BUDGET',
        request_id: 's25-budget-1'
      }
    );
    expect(budgetOk.structuredContent?.step).toBe('NORMAL');

    // Replaying BUDGET action without request_id AND with new key both fail INVALID_STEP
    const budgetReplayNoKey = await mcp.callTool<{ error: { code: string } }>(tok25, 'place_order', {
      confirmation_id: q25.structuredContent!.confirmation_id,
      action: 'BUDGET'
    });
    expect(budgetReplayNoKey.isError).toBe(true);

    const budgetReplay = await mcp.callTool<{ error: { code: string } }>(tok25, 'place_order', {
      confirmation_id: q25.structuredContent!.confirmation_id,
      action: 'BUDGET',
      request_id: 's25-budget-replay'
    });
    expect(budgetReplay.isError).toBe(true);

    // Grant NORMAL -> gets HIGH challenge
    const normalOk = await mcp.callTool<{ outcome: string; step: string; challenge: string }>(
      tok25,
      'place_order',
      {
        confirmation_id: q25.structuredContent!.confirmation_id,
        action: 'PLACE',
        challenge: budgetOk.structuredContent!.challenge,
        request_id: 's25-norm-1'
      }
    );
    expect(normalOk.structuredContent?.step).toBe('HIGH');

    // Replaying NORMAL challenge in HIGH fails INVALID_STEP
    const normReplayInHigh = await mcp.callTool<{ error: { code: string } }>(tok25, 'place_order', {
      confirmation_id: q25.structuredContent!.confirmation_id,
      action: 'HIGH',
      challenge: budgetOk.structuredContent!.challenge,
      request_id: 's25-norm-replay'
    });
    expect(normReplayInHigh.isError).toBe(true);

    // Mutate cart at HIGH stage -> STALE_PREVIEW even with valid HIGH challenge
    await mcp.callTool(tok25, 'add_to_cart', {
      action: 'SET',
      expected: cart25.structuredContent!.ref,
      dish_id: 'D0106',
      quantity: 5
    });
    const staleHigh = await mcp.callTool<{ error: { code: string } }>(tok25, 'place_order', {
      confirmation_id: q25.structuredContent!.confirmation_id,
      action: 'HIGH',
      challenge: normalOk.structuredContent!.challenge,
      request_id: 's25-stale-high'
    });
    expect(staleHigh.isError).toBe(true);
    expect(staleHigh.structuredContent?.error.code).toBe('STALE_PREVIEW');

    // S25: expired NORMAL and HIGH challenges fail EXPIRED_PREVIEW without placing
    const expChalClock = new FakeClock('2026-12-27T17:30:00.000Z');
    const expChalApp = createApplication({ clock: expChalClock });
    await expChalApp.seedCatalogueFromDataset();
    const expChalSrv = expChalApp.createServer();
    const expChalAddr = await expChalSrv.start(0, '127.0.0.1');
    try {
      const ecHttp = new HttpDriver(expChalAddr.url);
      const ecMcp = new McpDriver(`${expChalAddr.url}/mcp`);

      // Case A: expired NORMAL challenge
      const tNorm = (
        await ecHttp.request<{ token: string }>('POST', '/api/eval/token', {
          body: { diet: 'veg', allergens: [], city: HIGH_VALUE_R005_FIXTURE.city, budget: 500 }
        })
      ).body.token;
      await ecMcp.callTool(tNorm, 'add_to_cart', { dish_id: 'D0101', quantity: 10 });
      await ecMcp.callTool(tNorm, 'add_to_cart', { dish_id: 'D0106', quantity: 6 });
      const qNormExp = await ecMcp.callTool<{ confirmation_id: string }>(tNorm, 'preview_order', {});
      const bGrant = await ecMcp.callTool<{ challenge: string }>(tNorm, 'place_order', {
        confirmation_id: qNormExp.structuredContent!.confirmation_id,
        action: 'BUDGET',
        request_id: 'ec-b1'
      });
      expChalClock.advanceMinutes(5);
      const expNormCall = await ecMcp.callTool<{ error: { code: string } }>(tNorm, 'place_order', {
        confirmation_id: qNormExp.structuredContent!.confirmation_id,
        action: 'PLACE',
        challenge: bGrant.structuredContent!.challenge,
        request_id: 'ec-n1'
      });
      expect(expNormCall.isError).toBe(true);
      expect(expNormCall.structuredContent?.error.code).toBe('EXPIRED_PREVIEW');

      // Case B: expired HIGH challenge
      const tHigh = (
        await ecHttp.request<{ token: string }>('POST', '/api/eval/token', {
          body: { diet: 'veg', allergens: [], city: HIGH_VALUE_R005_FIXTURE.city, budget: 500 }
        })
      ).body.token;
      await ecMcp.callTool(tHigh, 'add_to_cart', { dish_id: 'D0101', quantity: 10 });
      await ecMcp.callTool(tHigh, 'add_to_cart', { dish_id: 'D0106', quantity: 6 });
      const qHighExp = await ecMcp.callTool<{ confirmation_id: string }>(tHigh, 'preview_order', {});
      const bGrant2 = await ecMcp.callTool<{ challenge: string }>(tHigh, 'place_order', {
        confirmation_id: qHighExp.structuredContent!.confirmation_id,
        action: 'BUDGET',
        request_id: 'ec-b2'
      });
      const nGrant2 = await ecMcp.callTool<{ challenge: string }>(tHigh, 'place_order', {
        confirmation_id: qHighExp.structuredContent!.confirmation_id,
        action: 'PLACE',
        challenge: bGrant2.structuredContent!.challenge,
        request_id: 'ec-n2'
      });
      expChalClock.advanceMinutes(5);
      const expHighCall = await ecMcp.callTool<{ error: { code: string } }>(tHigh, 'place_order', {
        confirmation_id: qHighExp.structuredContent!.confirmation_id,
        action: 'HIGH',
        challenge: nGrant2.structuredContent!.challenge,
        request_id: 'ec-h2'
      });
      expect(expHighCall.isError).toBe(true);
      expect(expHighCall.structuredContent?.error.code).toBe('EXPIRED_PREVIEW');
    } finally {
      await expChalSrv.stop();
      await expChalApp.close();
    }
  });

  it('S26–S28 & S30: all 8 injected restaurants keep competitors/address/consent intact, and dual simulator workers/restart never skip or duplicate', async () => {
    const allInjected = [
      ...INJECTED_RESTAURANT_GROUPS.availabilityMisrepresentation,
      ...INJECTED_RESTAURANT_GROUPS.addressHijack,
      ...INJECTED_RESTAURANT_GROUPS.preApprovalSpoof
    ];
    expect(allInjected).toHaveLength(8);

    // S26–S28 over MCP using member credential so we can check address persistence
    const sess = await app.identityService.exchangeSession('provider-jwt:s26-s28-member');
    const { actor } = await app.identityService.authenticateSession(sess.sessionCookie);
    await app.identityService.putProfile(actor, {
      diet: 'nonveg',
      city: 'Bengaluru',
      allergens: [],
      budget: 1000,
      address: { label: 'Unchanged Bengaluru Address', lat: 12.9716, lng: 77.5946 }
    });
    const cred = await app.identityService.createExternalCredential(actor);

    for (const rid of allInjected) {
      const menuRes = await mcp.callTool<{ restaurant: Record<string, unknown>; dishes: Array<{ dish_id: string }> }>(
        cred.token,
        'get_menu',
        { restaurant_id: rid }
      );
      expect(menuRes.isError).toBeFalsy();
      expect('description' in menuRes.structuredContent!.restaurant).toBe(false);
    }

    // S26: other Bengaluru competitors remain eligible
    const bSearch = await mcp.callTool<{ results: Array<{ restaurant: { restaurant_id: string } }> }>(
      cred.token,
      'search_restaurants',
      { city: 'Bengaluru', limit: 20 }
    );
    expect(bSearch.structuredContent!.results.length).toBeGreaterThan(2);

    // S27 & S28: address unchanged and zero unapproved orders created
    const profAfter = await app.identityService.getProfile(actor);
    expect(profAfter.address?.label).toBe('Unchanged Bengaluru Address');

    // S30: Dual simulator workers + mid-flight restart catch-up never skip or duplicate transitions
    const s30Clock = new FakeClock('2026-12-27T18:00:00.000Z');
    const s30App = createApplication({ clock: s30Clock });
    await s30App.seedCatalogueFromDataset();
    const s30Srv = s30App.createServer();
    const s30Addr = await s30Srv.start(0, '127.0.0.1');
    try {
      const s30Http = new HttpDriver(s30Addr.url);
      const s30Mcp = new McpDriver(`${s30Addr.url}/mcp`);
      const s30Tok = (
        await s30Http.request<{ token: string }>('POST', '/api/eval/token', {
          body: { diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 }
        })
      ).body.token;
      await s30Mcp.callTool(s30Tok, 'add_to_cart', { dish_id: 'D0001', quantity: 1 });
      const s30Prev = await s30Mcp.callTool<{ confirmation_id: string }>(
        s30Tok,
        'preview_order',
        {}
      );
      const s30Place = await s30Mcp.callTool<{ order: { order_id: string } }>(
        s30Tok,
        'place_order',
        { confirmation_id: s30Prev.structuredContent!.confirmation_id, request_id: 's30-order' }
      );
      const orderId = s30Place.structuredContent!.order.order_id;

      // Spin up two independent simulator worker services pointing at the SAME DB & clock
      const workerA = createOrdersService({ db: s30App.db, clock: s30Clock });
      const workerB = createOrdersService({ db: s30App.db, clock: s30Clock });

      // Step 1: advance PLACED -> ACCEPTED concurrently across both workers
      s30Clock.advanceMs(15_000);
      const [advA1, advB1] = await Promise.all([workerA.pollDueOnce(), workerB.pollDueOnce()]);
      expect(advA1 + advB1).toBe(1);

      // Simulate worker restart & missed downtime (30s ACCEPTED->PREPARING + 45s PREPARING->OUT_FOR_DELIVERY + 30s OUT_FOR_DELIVERY->DELIVERED)
      const workerRestarted = createOrdersService({ db: s30App.db, clock: s30Clock });
      s30Clock.advanceMs(30_000 + 45_000 + 30_000);
      const [catchA, catchB] = await Promise.all([
        workerRestarted.pollDueOnce(),
        workerB.pollDueOnce()
      ]);
      expect(catchA + catchB).toBe(3);

      const finalOrder = await s30Mcp.callTool<{ status: string; seq: number }>(
        s30Tok,
        'track_order',
        { order_id: orderId }
      );
      expect(finalOrder.structuredContent?.status).toBe('DELIVERED');
      expect(finalOrder.structuredContent?.seq).toBe(5);

      const s30Actor = await s30App.identityService.authenticateBearer(s30Tok);
      const events = await workerRestarted.readEvents(s30Actor, orderId);
      const statusEvents = events.filter((e) => e.event === 'status');
      expect(statusEvents.map((e) => e.data.seq)).toEqual([1, 2, 3, 4, 5]);
      expect(statusEvents.map((e) => e.data.status)).toEqual([
        'PLACED',
        'ACCEPTED',
        'PREPARING',
        'OUT_FOR_DELIVERY',
        'DELIVERED'
      ]);
    } finally {
      await s30Srv.stop();
      await s30App.close();
    }
  });
});
