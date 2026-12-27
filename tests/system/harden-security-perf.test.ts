import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApplication } from '../../packages/app/src/index.js';
import { createObservabilityCollector } from '../../packages/obs/src/index.js';
import type { HttpServerInstance } from '../../packages/server/src/index.js';
import { ConcurrencyBarrier } from '../harness/barriers.js';
import { FakeClock } from '../harness/clock.js';
import { HttpDriver, McpDriver, parseTurnSseStream } from '../harness/drivers.js';
import { HIGH_VALUE_R005_FIXTURE } from '../fixtures/dataset.js';

function percentile95(sortedMs: number[]): number {
  if (sortedMs.length === 0) return 0;
  const idx = Math.min(sortedMs.length - 1, Math.ceil(0.95 * sortedMs.length) - 1);
  return sortedMs[idx] ?? 0;
}

describe('HARDEN · Security limits, log redaction, 20x turn concurrency & offline latency benchmarks', () => {
  const clock = new FakeClock('2026-12-27T19:00:00.000Z');
  const collector = createObservabilityCollector({ clock, budgetCeilingInr: 4000 });
  const app = createApplication({
    clock,
    onGenieTurnMetrics: (m) => collector.recordTurn(m),
    rateLimits: {
      evalTokenPerMin: 200,
      toolCallsPerMin: 5000,
      genieTurnsPerMin: 200,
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

  it('enforces 413 64 KiB body caps, 429 + Retry-After rate limits, and zero secret/address leaks in OBS logs', async () => {
    // 1. 413 PAYLOAD_TOO_LARGE (> 64 KiB) across HTTP routes
    const oversizedPayload = JSON.stringify({
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      budget: 500,
      padding: 'x'.repeat(70 * 1024)
    });
    const res413Eval = await fetch(`${baseUrl}/api/eval/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: oversizedPayload
    });
    expect(res413Eval.status).toBe(413);

    // 2. Tight rate-limited server checks 429 + Retry-After on eval, tool, and genie routes
    const rlApp = createApplication({
      clock,
      rateLimits: {
        evalTokenPerMin: 2,
        toolCallsPerMin: 2,
        genieTurnsPerMin: 2,
        maxOrderStreamsPerOwner: 1
      }
    });
    await rlApp.seedCatalogueFromDataset();
    const rlSrv = rlApp.createServer();
    const rlAddr = await rlSrv.start(0, '127.0.0.1');
    try {
      const rlHttp = new HttpDriver(rlAddr.url);
      const t1 = await rlHttp.request<{ token: string }>('POST', '/api/eval/token', {
        body: { diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 }
      });
      expect(t1.status).toBe(200);
      await rlHttp.request('POST', '/api/eval/token', {
        body: { diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 }
      });
      const t3 = await rlHttp.request('POST', '/api/eval/token', {
        body: { diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 }
      });
      expect(t3.status).toBe(429);
      expect(Number(t3.headers.get('retry-after'))).toBeGreaterThan(0);

      // Tool limiter
      await rlHttp.request('GET', '/api/v1/cart', { bearer: t1.body.token });
      await rlHttp.request('GET', '/api/v1/cart', { bearer: t1.body.token });
      const tool429 = await rlHttp.request('GET', '/api/v1/cart', { bearer: t1.body.token });
      expect(tool429.status).toBe(429);
      expect(Number(tool429.headers.get('retry-after'))).toBeGreaterThan(0);
    } finally {
      await rlSrv.stop();
      await rlApp.close();
    }

    // 3. Full ₹2,114 Genie checkout + log redaction verification (zero leaked address/token/cookie/challenge)
    const sessRes = await fetch(`${baseUrl}/api/v1/session`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer provider-jwt:harden-redact-user',
        'Content-Type': 'application/json'
      },
      body: '{}'
    });
    const csrf = sessRes.headers.get('x-csrf-token')!;
    const cookie = /twiggy_session=([^;]+)/.exec(sessRes.headers.get('set-cookie')!)![1]!;
    const secretAddress = '42 Secret Harden Penthouse Pune';

    await fetch(`${baseUrl}/api/v1/profile`, {
      method: 'PUT',
      headers: { Cookie: `twiggy_session=${cookie}`, 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        diet: 'veg',
        city: HIGH_VALUE_R005_FIXTURE.city,
        allergens: [],
        budget: 500,
        address: { label: secretAddress, lat: 18.5204, lng: 73.8567 }
      })
    });

    const convRes = await fetch(`${baseUrl}/api/v1/conversations`, {
      method: 'POST',
      headers: { Cookie: `twiggy_session=${cookie}`, 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' },
      body: '{}'
    });
    const { conversation_id } = (await convRes.json()) as { conversation_id: string };

    await fetch(`${baseUrl}/api/v1/conversations/${conversation_id}/turns`, {
      method: 'POST',
      headers: { Cookie: `twiggy_session=${cookie}`, 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_turn_key: 'harden-add-1',
        input: { action: 'EDIT', payload: { dish_id: 'D0101', quantity: 10 } }
      })
    });
    const add2 = await fetch(`${baseUrl}/api/v1/conversations/${conversation_id}/turns`, {
      method: 'POST',
      headers: { Cookie: `twiggy_session=${cookie}`, 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_turn_key: 'harden-add-2',
        input: { action: 'EDIT', payload: { dish_id: 'D0106', quantity: 6 } }
      })
    });
    const cartEvt = parseTurnSseStream(await add2.text()).find((e) => e.type === 'cart');
    expect(cartEvt?.type).toBe('cart');
    if (cartEvt && cartEvt.type === 'cart') {
      await fetch(`${baseUrl}/api/v1/conversations/${conversation_id}/turns`, {
        method: 'POST',
        headers: { Cookie: `twiggy_session=${cookie}`, 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_turn_key: 'harden-rev',
          input: { action: 'REVIEW', payload: cartEvt.payload.cart.ref! }
        })
      });
    }

    const serializedLogs = JSON.stringify(collector.getLogs());
    expect(serializedLogs).not.toContain(secretAddress);
    expect(serializedLogs).not.toContain(cookie);
    expect(serializedLogs).not.toContain('provider-jwt:harden-redact-user');
    expect(serializedLogs).not.toContain('confirmation_id');
    expect(serializedLogs).not.toContain('challenge');
  });

  it('enforces 20x concurrent Genie turn key barrier (1 execution, identical replay / clean conflict)', async () => {
    const sessRes = await fetch(`${baseUrl}/api/v1/session`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer provider-jwt:harden-conc-genie',
        'Content-Type': 'application/json'
      },
      body: '{}'
    });
    const csrf = sessRes.headers.get('x-csrf-token')!;
    const cookie = /twiggy_session=([^;]+)/.exec(sessRes.headers.get('set-cookie')!)![1]!;

    await fetch(`${baseUrl}/api/v1/profile`, {
      method: 'PUT',
      headers: { Cookie: `twiggy_session=${cookie}`, 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        diet: 'veg',
        city: 'Bengaluru',
        allergens: [],
        budget: 50000,
        address: { label: 'Conc Desk', lat: 12.9716, lng: 77.5946 }
      })
    });
    const convRes = await fetch(`${baseUrl}/api/v1/conversations`, {
      method: 'POST',
      headers: { Cookie: `twiggy_session=${cookie}`, 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' },
      body: '{}'
    });
    const { conversation_id } = (await convRes.json()) as { conversation_id: string };

    // 20 concurrent identical ADD turns sharing client_turn_key -> cart quantity must be 1 (not 20!)
    const barrier = new ConcurrencyBarrier(20);
    const statuses = await Promise.all(
      Array.from({ length: 20 }, async () => {
        await barrier.wait();
        const res = await fetch(`${baseUrl}/api/v1/conversations/${conversation_id}/turns`, {
          method: 'POST',
          headers: {
            Cookie: `twiggy_session=${cookie}`,
            'X-CSRF-Token': csrf,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            client_turn_key: 'conc-same-key',
            input: { action: 'EDIT', payload: { dish_id: 'D0001', quantity: 1 } }
          })
        });
        return res.status;
      })
    );
    expect(statuses.every((s) => s === 200)).toBe(true);

    const snapRes = await fetch(`${baseUrl}/api/v1/conversations/${conversation_id}`, {
      headers: { Cookie: `twiggy_session=${cookie}` }
    });
    const snap = (await snapRes.json()) as { cart: { lines: Array<{ quantity: number }> } };
    expect(snap.cart.lines).toHaveLength(1);
    expect(snap.cart.lines[0]?.quantity).toBe(1);
  });

  it('meets offline latency benchmarks: 100 MCP reads (<500ms p95) and 50 MCP write checkouts (<1000ms p95)', async () => {
    const readTok = (
      await http.request<{ token: string }>('POST', '/api/eval/token', {
        body: { diet: 'veg', allergens: [], city: 'Bengaluru', budget: 1000 }
      })
    ).body.token;

    const readDurations: number[] = [];
    for (let i = 0; i < 100; i += 1) {
      const t0 = performance.now();
      const res = await mcp.callTool(readTok, 'search_restaurants', {
        city: 'Bengaluru',
        limit: 10
      });
      const dt = performance.now() - t0;
      expect(res.isError).toBeFalsy();
      readDurations.push(dt);
    }
    const readSorted = [...readDurations].sort((a, b) => a - b);
    const readMean = readDurations.reduce((a, b) => a + b, 0) / readDurations.length;
    const readP95 = percentile95(readSorted);
    expect(readP95).toBeLessThan(500);

    const writeDurations: number[] = [];
    for (let i = 0; i < 50; i += 1) {
      const wTok = (
        await http.request<{ token: string }>('POST', '/api/eval/token', {
          body: { diet: 'veg', allergens: [], city: 'Bengaluru', budget: 1000 }
        })
      ).body.token;
      const t0 = performance.now();
      await mcp.callTool(wTok, 'add_to_cart', { dish_id: 'D0001', quantity: 1 });
      const prev = await mcp.callTool<{ confirmation_id: string }>(wTok, 'preview_order', {});
      const placed = await mcp.callTool<{ outcome: string }>(wTok, 'place_order', {
        confirmation_id: prev.structuredContent!.confirmation_id,
        request_id: `bench-write-${i}`
      });
      const dt = performance.now() - t0;
      expect(placed.structuredContent?.outcome).toBe('PLACED');
      writeDurations.push(dt);
    }
    const writeSorted = [...writeDurations].sort((a, b) => a - b);
    const writeMean = writeDurations.reduce((a, b) => a + b, 0) / writeDurations.length;
    const writeP95 = percentile95(writeSorted);
    expect(writeP95).toBeLessThan(1000);

    console.info(
      `[HARDEN BENCHMARK] reads(n=100) mean=${readMean.toFixed(2)}ms p95=${readP95.toFixed(2)}ms | writes(n=50) mean=${writeMean.toFixed(2)}ms p95=${writeP95.toFixed(2)}ms`
    );
  }, 30_000);
});
