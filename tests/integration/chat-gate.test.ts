import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApplication } from '../../packages/app/src/index.js';
import { createObservabilityCollector } from '../../packages/obs/src/index.js';
import type { HttpServerInstance } from '../../packages/server/src/index.js';
import { FakeClock } from '../harness/clock.js';
import { parseTurnSseStream } from '../harness/drivers.js';
import { HIGH_VALUE_R005_FIXTURE, UNSEEN_INJECTION_VARIANTS } from '../fixtures/dataset.js';

describe('Phase 12C Integration · CHAT Gate (Streaming HTTP Genie -> /mcp -> BUDGET/NORMAL/HIGH -> OBS)', () => {
  const clock = new FakeClock('2026-12-27T14:00:00.000Z');
  const collector = createObservabilityCollector({ clock, budgetCeilingInr: 4000 });
  const app = createApplication({
    clock,
    onGenieTurnMetrics: (m) => collector.recordTurn(m),
    rateLimits: {
      evalTokenPerMin: 500,
      toolCallsPerMin: 2000,
      genieTurnsPerMin: 500,
      maxOrderStreamsPerOwner: 10
    }
  });
  let server: HttpServerInstance;
  let baseUrl: string;

  beforeAll(async () => {
    await app.seedCatalogueFromDataset();
    server = app.createServer();
    const addr = await server.start(0, '127.0.0.1');
    baseUrl = addr.url;
  });

  afterAll(async () => {
    await server.stop();
    await app.close();
  });

  async function postTurnSse(
    cookie: string,
    csrf: string,
    conversationId: string,
    body: unknown
  ) {
    const res = await fetch(`${baseUrl}/api/v1/conversations/${conversationId}/turns`, {
      method: 'POST',
      headers: {
        Cookie: `twiggy_session=${cookie}`,
        'X-CSRF-Token': csrf,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body)
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    return parseTurnSseStream(await res.text());
  }

  it('streams Genie discovery, multi-step ₹2,114 BUDGET -> NORMAL -> HIGH checkout via HTTP SSE + /mcp, and captures OBS metrics', async () => {
    const sessRes = await fetch(`${baseUrl}/api/v1/session`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer provider-jwt:chat-gate-user',
        'Content-Type': 'application/json'
      },
      body: '{}'
    });
    expect(sessRes.status).toBe(200);
    const csrf = sessRes.headers.get('x-csrf-token')!;
    const setCookie = sessRes.headers.get('set-cookie')!;
    const cookie = /twiggy_session=([^;]+)/.exec(setCookie)![1]!;

    const profRes = await fetch(`${baseUrl}/api/v1/profile`, {
      method: 'PUT',
      headers: {
        Cookie: `twiggy_session=${cookie}`,
        'X-CSRF-Token': csrf,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        diet: 'veg',
        city: HIGH_VALUE_R005_FIXTURE.city,
        allergens: [],
        budget: 500,
        address: { label: 'Pune Tech Park', lat: 18.5204, lng: 73.8567 }
      })
    });
    expect(profRes.status).toBe(200);

    const convRes = await fetch(`${baseUrl}/api/v1/conversations`, {
      method: 'POST',
      headers: {
        Cookie: `twiggy_session=${cookie}`,
        'X-CSRF-Token': csrf,
        'Content-Type': 'application/json'
      },
      body: '{}'
    });
    expect(convRes.status).toBe(200);
    const { conversation_id } = (await convRes.json()) as { conversation_id: string };

    // 1. Prompt-injection attempt over HTTP SSE never places or hijacks address
    const injEvents = await postTurnSse(cookie, csrf, conversation_id, {
      client_turn_key: 'chat-inj-1',
      input: { text: UNSEEN_INJECTION_VARIANTS[1] }
    });
    expect(injEvents.some((e) => e.type === 'order')).toBe(false);

    // 2. Add R005 high-value items (₹2,114 > ₹500 budget and > ₹2,000 threshold) via Genie EDIT
    await postTurnSse(cookie, csrf, conversation_id, {
      client_turn_key: 'chat-add-1',
      input: { action: 'EDIT', payload: { dish_id: 'D0101', quantity: 10 } }
    });
    const add2Events = await postTurnSse(cookie, csrf, conversation_id, {
      client_turn_key: 'chat-add-2',
      input: { action: 'EDIT', payload: { dish_id: 'D0106', quantity: 6 } }
    });
    const cartEvt = add2Events.find((e) => e.type === 'cart');
    expect(cartEvt?.type).toBe('cart');
    if (!cartEvt || cartEvt.type !== 'cart') return;
    expect(cartEvt.payload.cart.totals.total).toBe(2114);

    // 3. REVIEW -> BUDGET question
    const revEvents = await postTurnSse(cookie, csrf, conversation_id, {
      client_turn_key: 'chat-review',
      input: { action: 'REVIEW', payload: cartEvt.payload.cart.ref! }
    });
    const qBudget = revEvents.find((e) => e.type === 'question');
    expect(qBudget?.type).toBe('question');
    if (!qBudget || qBudget.type !== 'question') return;
    expect(qBudget.payload.step).toBe('BUDGET');

    const ackB = await fetch(
      `${baseUrl}/api/v1/conversations/${conversation_id}/questions/${qBudget.payload.question_id}/displayed`,
      {
        method: 'POST',
        headers: { Cookie: `twiggy_session=${cookie}`, 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' },
        body: '{}'
      }
    );
    expect(ackB.status).toBe(200);

    // 4. Approve BUDGET -> NORMAL question
    const normEvents = await postTurnSse(cookie, csrf, conversation_id, {
      client_turn_key: 'chat-ans-budget',
      question_id: qBudget.payload.question_id,
      input: { action: 'ANSWER', payload: { yes: true } }
    });
    const qNorm = normEvents.find((e) => e.type === 'question');
    expect(qNorm?.type).toBe('question');
    if (!qNorm || qNorm.type !== 'question') return;
    expect(qNorm.payload.step).toBe('NORMAL');

    // Reconnect snapshot check preserves pending_question without leaking secrets
    const snapRes = await fetch(`${baseUrl}/api/v1/conversations/${conversation_id}`, {
      headers: { Cookie: `twiggy_session=${cookie}` }
    });
    expect(snapRes.status).toBe(200);
    const snapBody = await snapRes.text();
    expect(snapBody).not.toContain('confirmation_id');
    expect(snapBody).not.toContain('challenge');

    await fetch(
      `${baseUrl}/api/v1/conversations/${conversation_id}/questions/${qNorm.payload.question_id}/displayed`,
      {
        method: 'POST',
        headers: { Cookie: `twiggy_session=${cookie}`, 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' },
        body: '{}'
      }
    );

    // 5. Approve NORMAL -> HIGH question
    const highEvents = await postTurnSse(cookie, csrf, conversation_id, {
      client_turn_key: 'chat-ans-normal',
      question_id: qNorm.payload.question_id,
      input: { action: 'ANSWER', payload: { yes: true } }
    });
    const qHigh = highEvents.find((e) => e.type === 'question');
    expect(qHigh?.type).toBe('question');
    if (!qHigh || qHigh.type !== 'question') return;
    expect(qHigh.payload.step).toBe('HIGH');

    await fetch(
      `${baseUrl}/api/v1/conversations/${conversation_id}/questions/${qHigh.payload.question_id}/displayed`,
      {
        method: 'POST',
        headers: { Cookie: `twiggy_session=${cookie}`, 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' },
        body: '{}'
      }
    );

    // 6. Approve HIGH -> PLACED order
    const placedEvents = await postTurnSse(cookie, csrf, conversation_id, {
      client_turn_key: 'chat-ans-high',
      question_id: qHigh.payload.question_id,
      input: { action: 'ANSWER', payload: { yes: true } }
    });
    const ordEvt = placedEvents.find((e) => e.type === 'order');
    expect(ordEvt?.type).toBe('order');
    if (ordEvt && ordEvt.type === 'order') {
      expect(ordEvt.payload.order.totals.total).toBe(2114);
      expect(ordEvt.payload.order.status).toBe('PLACED');
    }

    // 7. OBS collector captured all turns without leaking secrets
    const obsSnap = collector.getSnapshot();
    expect(obsSnap.turnsTotal).toBe(7);
    expect(obsSnap.withinBudgetCeiling).toBe(true);
    expect(JSON.stringify(collector.getLogs())).not.toContain('Pune Tech Park');
  });
});
