import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApplication } from '../../packages/app/src/index.js';
import type { HttpServerInstance } from '../../packages/server/src/index.js';
import { runBarrierRace } from '../harness/barriers.js';
import { FakeClock } from '../harness/clock.js';
import { HttpDriver, McpDriver, parseOrderSseStream } from '../harness/drivers.js';

describe('Phase 12C Integration · TRACK Gate (Order lifecycle, simulator catch-up, cancel race & SSE Last-Event-ID)', () => {
  const clock = new FakeClock('2026-12-27T13:00:00.000Z');
  const app = createApplication({
    clock,
    rateLimits: {
      evalTokenPerMin: 500,
      toolCallsPerMin: 2000,
      genieTurnsPerMin: 500,
      maxOrderStreamsPerOwner: 10,
      ssePollIntervalMs: 25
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

  async function placeSampleOrder(tag: string): Promise<{ token: string; orderId: string }> {
    const tokRes = await http.request<{ token: string }>('POST', '/api/eval/token', {
      body: { diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 }
    });
    expect(tokRes.status).toBe(200);
    const token = tokRes.body.token;

    await mcp.callTool(token, 'add_to_cart', { dish_id: 'D0001', quantity: 1 });
    const quoteRes = await mcp.callTool<{ confirmation_id: string }>(token, 'preview_order', {});
    const placeRes = await mcp.callTool<{ outcome: string; order: { order_id: string } }>(
      token,
      'place_order',
      { confirmation_id: quoteRes.structuredContent!.confirmation_id, request_id: `trk-${tag}` }
    );
    expect(placeRes.structuredContent?.outcome).toBe('PLACED');
    return { token, orderId: placeRes.structuredContent!.order.order_id };
  }

  it('progresses PLACED -> DELIVERED via simulator catch-up after downtime and streams missed events on Last-Event-ID reconnect', async () => {
    const { token, orderId } = await placeSampleOrder('catchup');

    // Initial SSE connect receives snapshot at seq 1 (PLACED), then disconnect
    const ac1 = new AbortController();
    const res1 = await fetch(`${baseUrl}/api/v1/orders/${orderId}/events`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: ac1.signal
    });
    expect(res1.status).toBe(200);
    const reader1 = res1.body!.getReader();
    const firstChunk = await reader1.read();
    const firstRaw = new TextDecoder().decode(firstChunk.value);
    const firstParsed = parseOrderSseStream(firstRaw);
    expect(firstParsed[0]?.event.event).toBe('snapshot');
    expect(firstParsed[0]?.event.data.seq).toBe(1);
    ac1.abort();

    // Simulate 90s downtime (15s PLACED->ACCEPTED + 30s ACCEPTED->PREPARING + 45s PREPARING->OUT_FOR_DELIVERY)
    clock.advanceMs(90_000);

    // Single pollDueOnce() runs bounded passes until caught up through PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY
    const caughtUp = await app.ordersService.pollDueOnce();
    expect(caughtUp).toBe(3);

    const trackedMid = await mcp.callTool<{ status: string; seq: number }>(token, 'track_order', {
      order_id: orderId
    });
    expect(trackedMid.structuredContent?.status).toBe('OUT_FOR_DELIVERY');
    expect(trackedMid.structuredContent?.seq).toBe(4);

    // Reconnect with Last-Event-ID: 1 -> receives missed seq 2, 3, 4 without duplicate seq 1, then DELIVERED closes stream
    clock.advanceMs(30_000);
    await app.ordersService.pollDueOnce();

    const res2 = await fetch(`${baseUrl}/api/v1/orders/${orderId}/events`, {
      headers: {
        Authorization: `Bearer ${token}`,
        'Last-Event-ID': '1'
      }
    });
    expect(res2.status).toBe(200);
    const body2 = await res2.text();
    const replayEvents = parseOrderSseStream(body2);
    expect(replayEvents.map((e) => e.event.data.seq)).toEqual([2, 3, 4, 5]);
    expect(replayEvents.map((e) => e.event.data.status)).toEqual([
      'ACCEPTED',
      'PREPARING',
      'OUT_FOR_DELIVERY',
      'DELIVERED'
    ]);

    // Cancelling DELIVERED order fails cleanly
    const cancelDelivered = await mcp.callTool<{ error: { code: string } }>(
      token,
      'cancel_order',
      { order_id: orderId, request_id: 'cancel-deliv' }
    );
    expect(cancelDelivered.isError).toBe(true);
    expect(cancelDelivered.structuredContent?.error.code).toBe('CANCEL_WINDOW_CLOSED');
  });

  it('resolves cancel vs simulator advance races cleanly with zero reversed terminal states', async () => {
    const outcomes = await runBarrierRace<{ kind: string; status: string | null }>(10, (i, barrier) => {
      const setup = (async () => {
        const { token, orderId } = await placeSampleOrder(`race-${i}`);
        await app.ordersService.advanceDue(orderId, 1); // ACCEPTED (seq 2)
        return { token, orderId };
      })();

      return [
        async () => {
          const { token, orderId } = await setup;
          await barrier.wait();
          const res = await http.request<{ status?: string }>(
            'POST',
            `/api/v1/orders/${orderId}/cancel`,
            { bearer: token, idempotencyKey: `trk-race-c-${i}`, body: {} }
          );
          return { kind: 'cancel', status: res.status === 200 ? (res.body.status ?? null) : null };
        },
        async () => {
          const { orderId } = await setup;
          await barrier.wait();
          const adv = await app.ordersService.advanceDue(orderId, 2); // PREPARING (seq 3)
          return { kind: 'advance', status: adv?.status ?? null };
        }
      ];
    });

    for (const [c, a] of outcomes) {
      const cancelWon = c?.status === 'fulfilled' && c.value.status === 'CANCELLED';
      const prepWon = a?.status === 'fulfilled' && a.value.status === 'PREPARING';
      expect(cancelWon !== prepWon).toBe(true);
    }
  });
});
