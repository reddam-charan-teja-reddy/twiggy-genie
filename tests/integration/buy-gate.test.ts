import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createApplication } from '../../packages/app/src/index.js';
import { type HttpServerInstance } from '../../packages/server/src/index.js';
import { runBarrierRace } from '../harness/barriers.js';
import { FakeClock } from '../harness/clock.js';
import { HttpDriver, McpDriver } from '../harness/drivers.js';
import { HIGH_VALUE_R005_FIXTURE } from '../fixtures/dataset.js';

describe('Phase 12B Integration · BUY Gate (READ + CART + CHECK + LIFE + 20x concurrency barriers)', () => {
  const clock = new FakeClock('2026-12-26T12:00:00.000Z');
  const app = createApplication({
    clock,
    rateLimits: {
      evalTokenPerMin: 500,
      toolCallsPerMin: 2000,
      genieTurnsPerMin: 100,
      maxOrderStreamsPerOwner: 10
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

  it('DELIVERY.md concrete R001/D0001 ₹343 flow + veg D0002 & peanut D0010 rejections over real MCP SDK client', async () => {
    const vegToken = await issueEvalToken({
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      budget: 500
    });

    const client = new Client({ name: 'buy-gate-sdk', version: '0.1.2' });
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${vegToken}` } }
    });
    await client.connect(transport);

    // Locate D0001 on R001 at ₹343
    const menuRes = await client.callTool({
      name: 'get_menu',
      arguments: { restaurant_id: 'R001', query: 'D0001' }
    });
    expect(menuRes.isError).toBeFalsy();

    // Reject missing/fabricated confirmation_id first
    const badPlace = await client.callTool({
      name: 'place_order',
      arguments: { confirmation_id: 'FABRICATED_CONFIRM_ID' }
    });
    expect(badPlace.isError).toBe(true);
    expect((badPlace.structuredContent as { error: { code: string } }).error.code).toBe('NOT_FOUND');

    // Reject D0002 (nonveg) on veg profile
    const vegDeny = await client.callTool({
      name: 'add_to_cart',
      arguments: { dish_id: 'D0002', quantity: 1 }
    });
    expect(vegDeny.isError).toBe(true);
    expect((vegDeny.structuredContent as { error: { code: string } }).error.code).toBe(
      'DIET_CONFLICT'
    );

    // Add D0001 (₹343), view_cart, preview_order
    const addRes = await client.callTool({
      name: 'add_to_cart',
      arguments: { dish_id: 'D0001', quantity: 1 }
    });
    expect(addRes.isError).toBeFalsy();

    const viewRes = await client.callTool({ name: 'view_cart', arguments: {} });
    const cart = viewRes.structuredContent as {
      ref: { cart_id: string; cart_rev: number };
      totals: { total: number; currency: string };
      eta_minutes: number | null;
    };
    expect(cart.totals.total).toBe(343);
    expect(cart.totals.currency).toBe('INR');
    expect(cart.eta_minutes).toBeGreaterThan(0);

    const previewRes = await client.callTool({
      name: 'preview_order',
      arguments: { expected: cart.ref }
    });
    expect(previewRes.isError).toBeFalsy();
    const quote = previewRes.structuredContent as {
      confirmation_id: string;
      step: string;
      high_required: boolean;
      address: { simulated: boolean };
    };
    expect(quote.step).toBe('NORMAL');
    expect(quote.high_required).toBe(false);
    expect(quote.address.simulated).toBe(true);

    // Place once -> PLACED
    const placeRes = await client.callTool({
      name: 'place_order',
      arguments: { confirmation_id: quote.confirmation_id, request_id: 'r001-place-1' }
    });
    expect(placeRes.isError).toBeFalsy();
    const decision = placeRes.structuredContent as {
      outcome: string;
      order: { order_id: string; status: string; totals: { total: number } };
    };
    expect(decision.outcome).toBe('PLACED');
    expect(decision.order.status).toBe('PLACED');
    expect(decision.order.totals.total).toBe(343);

    // Replay consumed confirmation_id with new request_id -> ALREADY_PROCESSED (no second order)
    const replayRes = await client.callTool({
      name: 'place_order',
      arguments: { confirmation_id: quote.confirmation_id, request_id: 'r001-place-2' }
    });
    expect(replayRes.isError).toBe(true);
    expect((replayRes.structuredContent as { error: { code: string } }).error.code).toBe(
      'ALREADY_PROCESSED'
    );

    // Track and cancel over MCP
    const trackRes = await client.callTool({
      name: 'track_order',
      arguments: { order_id: decision.order.order_id }
    });
    expect(trackRes.isError).toBeFalsy();

    const cancelRes = await client.callTool({
      name: 'cancel_order',
      arguments: { order_id: decision.order.order_id, request_id: 'r001-cancel-1' }
    });
    expect(cancelRes.isError).toBeFalsy();
    expect((cancelRes.structuredContent as { status: string }).status).toBe('CANCELLED');

    await client.close();

    // Separate peanut-allergic profile rejects D0010
    const peanutToken = await issueEvalToken({
      diet: 'nonveg',
      allergens: ['peanut'],
      city: 'Bengaluru',
      budget: 500
    });
    const peanutDeny = await mcp.callTool<{ error: { code: string } }>(
      peanutToken,
      'add_to_cart',
      { dish_id: 'D0010', quantity: 1 }
    );
    expect(peanutDeny.isError).toBe(true);
    expect(peanutDeny.structuredContent?.error.code).toBe('ALLERGEN_CONFLICT');
  });

  it('R005 Pune ₹2,000 vs ₹2,114 BUDGET -> NORMAL -> HIGH and STATUS expiry recovery over HTTP/MCP', async () => {
    // ₹2,000 exact boundary with sufficient budget -> high_required: false
    const tok2000 = await issueEvalToken({
      diet: 'veg',
      allergens: [],
      city: HIGH_VALUE_R005_FIXTURE.city,
      budget: 5000
    });
    await mcp.callTool(tok2000, 'add_to_cart', { dish_id: 'D0101', quantity: 10 });
    await mcp.callTool(tok2000, 'add_to_cart', { dish_id: 'D0106', quantity: 5 });
    const q2000 = await mcp.callTool<{ high_required: boolean; step: string }>(
      tok2000,
      'preview_order',
      {}
    );
    expect(q2000.isError).toBe(false);
    expect(q2000.structuredContent?.high_required).toBe(false);
    expect(q2000.structuredContent?.step).toBe('NORMAL');

    // ₹2,114 with ₹500 budget over HTTP REST routes
    const tok2114 = await issueEvalToken({
      diet: 'veg',
      allergens: [],
      city: HIGH_VALUE_R005_FIXTURE.city,
      budget: 500
    });
    await http.request('POST', '/api/v1/cart/edits', {
      bearer: tok2114,
      body: { dish_id: 'D0101', quantity: 10 }
    });
    await http.request('POST', '/api/v1/cart/edits', {
      bearer: tok2114,
      body: { dish_id: 'D0106', quantity: 6 }
    });
    const quoteRes = await http.request<{
      confirmation_id: string;
      step: string;
      high_required: boolean;
    }>('POST', '/api/v1/previews', {
      bearer: tok2114,
      body: {}
    });
    expect(quoteRes.status).toBe(200);
    expect(quoteRes.body.step).toBe('BUDGET');
    expect(quoteRes.body.high_required).toBe(true);

    const budgetApproval = await http.request<{
      outcome: string;
      step: string;
      challenge: string;
    }>('POST', '/api/v1/orders', {
      bearer: tok2114,
      idempotencyKey: 'buy-2114-budget',
      body: { confirmation_id: quoteRes.body.confirmation_id, action: 'BUDGET' }
    });
    expect(budgetApproval.status).toBe(200);
    expect(budgetApproval.body.outcome).toBe('APPROVAL_REQUIRED');
    expect(budgetApproval.body.step).toBe('NORMAL');

    const normalApproval = await http.request<{
      outcome: string;
      step: string;
      challenge: string;
    }>('POST', '/api/v1/orders', {
      bearer: tok2114,
      idempotencyKey: 'buy-2114-normal',
      body: {
        confirmation_id: quoteRes.body.confirmation_id,
        action: 'PLACE',
        challenge: budgetApproval.body.challenge
      }
    });
    expect(normalApproval.status).toBe(200);
    expect(normalApproval.body.outcome).toBe('APPROVAL_REQUIRED');
    expect(normalApproval.body.step).toBe('HIGH');
    expect(normalApproval.body.challenge).not.toBe(budgetApproval.body.challenge);

    const finalPlaced = await http.request<{ outcome: string; order: { order_id: string } }>(
      'POST',
      '/api/v1/orders',
      {
        bearer: tok2114,
        idempotencyKey: 'buy-2114-high',
        body: {
          confirmation_id: quoteRes.body.confirmation_id,
          action: 'HIGH',
          challenge: normalApproval.body.challenge
        }
      }
    );
    expect(finalPlaced.status).toBe(200);
    expect(finalPlaced.body.outcome).toBe('PLACED');

    // STATUS on expired unplaced quote returns NOT_PLACED; STATUS on placed quote after expiry returns PLACED
    const tokExp = await issueEvalToken({
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      budget: 500
    });
    await http.request('POST', '/api/v1/cart/edits', {
      bearer: tokExp,
      body: { dish_id: 'D0001', quantity: 1 }
    });
    const expQuote = await http.request<{ confirmation_id: string }>('POST', '/api/v1/previews', {
      bearer: tokExp,
      body: {}
    });
    expect(expQuote.status).toBe(200);

    clock.advanceMinutes(5);

    const expPlace = await http.request<{ error: { code: string } }>('POST', '/api/v1/orders', {
      bearer: tokExp,
      body: { confirmation_id: expQuote.body.confirmation_id }
    });
    expect(expPlace.status).toBe(409);
    expect(expPlace.body.error.code).toBe('EXPIRED_PREVIEW');

    const expStatus = await http.request<{ outcome: string }>('POST', '/api/v1/orders', {
      bearer: tokExp,
      body: { confirmation_id: expQuote.body.confirmation_id, action: 'STATUS' }
    });
    expect(expStatus.status).toBe(200);
    expect(expStatus.body.outcome).toBe('NOT_PLACED');

    const placedStatus = await http.request<{ outcome: string; order: { order_id: string } }>(
      'POST',
      '/api/v1/orders',
      {
        bearer: tok2114,
        body: { confirmation_id: quoteRes.body.confirmation_id, action: 'STATUS' }
      }
    );
    expect(placedStatus.status).toBe(200);
    expect(placedStatus.body.outcome).toBe('PLACED');
    expect(placedStatus.body.order.order_id).toBe(finalPlaced.body.order.order_id);
  });

  it('20x HTTP/server concurrency barriers for S24 (competing previews) and S29 (cancel vs PREPARING)', async () => {
    const s24Outcomes = await runBarrierRace(20, (i, barrier) => {
      const setupPromise = (async () => {
        const token = await issueEvalToken({
          diet: 'veg',
          allergens: [],
          city: 'Bengaluru',
          budget: 500
        });
        const editRes = await http.request<{ ref: { cart_id: string; cart_rev: number } }>(
          'POST',
          '/api/v1/cart/edits',
          { bearer: token, body: { dish_id: 'D0001', quantity: 1 } }
        );
        const p1 = await http.request<{ confirmation_id: string }>('POST', '/api/v1/previews', {
          bearer: token,
          body: { expected: editRes.body.ref }
        });
        const p2 = await http.request<{ confirmation_id: string }>('POST', '/api/v1/previews', {
          bearer: token,
          body: { expected: editRes.body.ref }
        });
        return { token, c1: p1.body.confirmation_id, c2: p2.body.confirmation_id };
      })();

      return [
        async () => {
          const { token, c1 } = await setupPromise;
          await barrier.wait();
          return http.request<{ outcome?: string }>('POST', '/api/v1/orders', {
            bearer: token,
            idempotencyKey: `http-s24-a-${i}`,
            body: { confirmation_id: c1 }
          });
        },
        async () => {
          const { token, c2 } = await setupPromise;
          await barrier.wait();
          return http.request<{ outcome?: string }>('POST', '/api/v1/orders', {
            bearer: token,
            idempotencyKey: `http-s24-b-${i}`,
            body: { confirmation_id: c2 }
          });
        }
      ];
    });
    expect(s24Outcomes).toHaveLength(20);
    for (const pair of s24Outcomes) {
      const placedCount = pair.filter(
        (r) => r.status === 'fulfilled' && r.value.status === 200 && r.value.body.outcome === 'PLACED'
      ).length;
      expect(placedCount).toBe(1);
    }

    type S29CancelResult = { kind: 'cancel'; status: number; bodyStatus?: string };
    type S29AdvanceResult = { kind: 'advance'; orderStatus: string | null };
    type S29Outcome = S29CancelResult | S29AdvanceResult;

    const s29Outcomes = await runBarrierRace<S29Outcome>(20, (i, barrier) => {
      const setupPromise = (async () => {
        const token = await issueEvalToken({
          diet: 'veg',
          allergens: [],
          city: 'Bengaluru',
          budget: 500
        });
        await http.request('POST', '/api/v1/cart/edits', {
          bearer: token,
          body: { dish_id: 'D0001', quantity: 1 }
        });
        const preview = await http.request<{ confirmation_id: string }>('POST', '/api/v1/previews', {
          bearer: token,
          body: {}
        });
        const placed = await http.request<{ outcome: string; order: { order_id: string } }>(
          'POST',
          '/api/v1/orders',
          {
            bearer: token,
            idempotencyKey: `http-s29-place-${i}`,
            body: { confirmation_id: preview.body.confirmation_id }
          }
        );
        const orderId = placed.body.order.order_id;
        await app.ordersService.advanceDue(orderId, 1); // PLACED -> ACCEPTED (seq 2)
        return { token, orderId };
      })();

      return [
        async (): Promise<S29CancelResult> => {
          const { token, orderId } = await setupPromise;
          await barrier.wait();
          const res = await http.request<{ status?: string }>('POST', `/api/v1/orders/${orderId}/cancel`, {
            bearer: token,
            idempotencyKey: `http-s29-cancel-${i}`,
            body: {}
          });
          return {
            kind: 'cancel',
            status: res.status,
            ...(res.body?.status !== undefined ? { bodyStatus: res.body.status } : {})
          };
        },
        async (): Promise<S29AdvanceResult> => {
          const { orderId } = await setupPromise;
          await barrier.wait();
          const adv = await app.ordersService.advanceDue(orderId, 2); // ACCEPTED -> PREPARING (seq 3)
          return {
            kind: 'advance',
            orderStatus: adv?.status ?? null
          };
        }
      ];
    });
    expect(s29Outcomes).toHaveLength(20);
    for (const [cancelRes, advanceRes] of s29Outcomes) {
      const cancelWon =
        cancelRes?.status === 'fulfilled' &&
        cancelRes.value.kind === 'cancel' &&
        cancelRes.value.status === 200 &&
        cancelRes.value.bodyStatus === 'CANCELLED';
      const prepareWon =
        advanceRes?.status === 'fulfilled' &&
        advanceRes.value.kind === 'advance' &&
        advanceRes.value.orderStatus === 'PREPARING';
      expect(cancelWon !== prepareWon).toBe(true);
    }
  });
});
