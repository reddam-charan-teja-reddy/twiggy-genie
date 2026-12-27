import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createApplication } from '../../packages/app/src/index.js';
import type { HttpServerInstance } from '../../packages/server/src/index.js';
import { FakeClock } from '../harness/clock.js';
import { MCP_TOOL_NAMES } from '../harness/contracts.js';
import { parseOrderSseStream, parseTurnSseStream } from '../harness/drivers.js';

describe('Phase 12D Integration · JOIN Gate (TRACK + CHAT + LIVE-01 SSE + real MCP SDK + cross-owner isolation)', () => {
  const clock = new FakeClock('2026-12-27T15:00:00.000Z');
  const app = createApplication({
    clock,
    rateLimits: {
      evalTokenPerMin: 500,
      toolCallsPerMin: 2000,
      genieTurnsPerMin: 500,
      maxOrderStreamsPerOwner: 10,
      ssePollIntervalMs: 20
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

  async function signInAndOnboard(subject: string, city: 'Bengaluru' | 'Pune' = 'Bengaluru') {
    const sessRes = await fetch(`${baseUrl}/api/v1/session`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer provider-jwt:${subject}`,
        'Content-Type': 'application/json'
      },
      body: '{}'
    });
    expect(sessRes.status).toBe(200);
    const csrf = sessRes.headers.get('x-csrf-token')!;
    const setCookie = sessRes.headers.get('set-cookie')!;
    const cookie = /twiggy_session=([^;]+)/.exec(setCookie)![1]!;

    const coords = city === 'Bengaluru' ? { lat: 12.9716, lng: 77.5946 } : { lat: 18.5204, lng: 73.8567 };
    const profRes = await fetch(`${baseUrl}/api/v1/profile`, {
      method: 'PUT',
      headers: {
        Cookie: `twiggy_session=${cookie}`,
        'X-CSRF-Token': csrf,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        diet: 'veg',
        city,
        allergens: [],
        budget: 500,
        address: { label: `${city} Home`, ...coords }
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

    return { cookie, csrf, conversationId: conversation_id };
  }

  async function postTurnSse(cookie: string, csrf: string, conversationId: string, body: unknown) {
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
    return parseTurnSseStream(await res.text());
  }

  async function placeDosaOrderViaGenie(
    cookie: string,
    csrf: string,
    conversationId: string,
    keyPrefix: string
  ): Promise<string> {
    const addEvents = await postTurnSse(cookie, csrf, conversationId, {
      client_turn_key: `${keyPrefix}-add`,
      input: { action: 'EDIT', payload: { dish_id: 'D0001', quantity: 1 } }
    });
    const cartEvt = addEvents.find((e) => e.type === 'cart');
    expect(cartEvt?.type).toBe('cart');
    if (!cartEvt || cartEvt.type !== 'cart') throw new Error('Expected cart event');

    const revEvents = await postTurnSse(cookie, csrf, conversationId, {
      client_turn_key: `${keyPrefix}-rev`,
      input: { action: 'REVIEW', payload: cartEvt.payload.cart.ref! }
    });
    const qEvt = revEvents.find((e) => e.type === 'question');
    expect(qEvt?.type).toBe('question');
    if (!qEvt || qEvt.type !== 'question') throw new Error('Expected question event');

    const ackRes = await fetch(
      `${baseUrl}/api/v1/conversations/${conversationId}/questions/${qEvt.payload.question_id}/displayed`,
      {
        method: 'POST',
        headers: {
          Cookie: `twiggy_session=${cookie}`,
          'X-CSRF-Token': csrf,
          'Content-Type': 'application/json'
        },
        body: '{}'
      }
    );
    expect(ackRes.status).toBe(200);

    const ansEvents = await postTurnSse(cookie, csrf, conversationId, {
      client_turn_key: `${keyPrefix}-ans`,
      question_id: qEvt.payload.question_id,
      input: { action: 'ANSWER', payload: { yes: true } }
    });
    const ordEvt = ansEvents.find((e) => e.type === 'order');
    expect(ordEvt?.type).toBe('order');
    if (!ordEvt || ordEvt.type !== 'order') throw new Error('Expected order event');
    return ordEvt.payload.order.order_id;
  }

  async function readNextOrderSseEvent(
    reader: ReadableStreamDefaultReader<Uint8Array>,
    decoder: TextDecoder,
    bufferRef: { text: string },
    targetSeq: number
  ) {
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      const parsed = parseOrderSseStream(bufferRef.text);
      const match = parsed.find((e) => e.event.data.seq === targetSeq);
      if (match) return match.event;
      const chunk = await Promise.race([
        reader.read(),
        new Promise<ReadableStreamReadResult<Uint8Array>>((_, rej) =>
          setTimeout(() => rej(new Error(`Timed out waiting for SSE seq ${targetSeq}`)), 1000)
        )
      ]);
      if (chunk.done) break;
      bufferRef.text += decoder.decode(chunk.value, { stream: true });
    }
    const parsed = parseOrderSseStream(bufferRef.text);
    const match = parsed.find((e) => e.event.data.seq === targetSeq);
    if (!match) {
      throw new Error(`Missing SSE event seq ${targetSeq}; got: ${bufferRef.text}`);
    }
    return match.event;
  }

  it('LIVE-01 pushes Genie order lifecycle over open SSE, supports Last-Event-ID resume, and cuts off on mid-stream revocation', async () => {
    const userA = await signInAndOnboard('join-sse-user-a');
    const orderId = await placeDosaOrderViaGenie(userA.cookie, userA.csrf, userA.conversationId, 'join1');

    // Open live SSE stream with session cookie
    const sseRes = await fetch(`${baseUrl}/api/v1/orders/${orderId}/events`, {
      headers: { Cookie: `twiggy_session=${userA.cookie}` }
    });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get('content-type')).toContain('text/event-stream');

    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    const buf = { text: '' };

    const e1 = await readNextOrderSseEvent(reader, decoder, buf, 1);
    expect(e1.event).toBe('snapshot');
    expect(e1.data.status).toBe('PLACED');

    // Advance through ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED on open SSE stream
    const steps: Array<{ advanceMs: number; seq: number; status: string }> = [
      { advanceMs: 15_000, seq: 2, status: 'ACCEPTED' },
      { advanceMs: 30_000, seq: 3, status: 'PREPARING' },
      { advanceMs: 45_000, seq: 4, status: 'OUT_FOR_DELIVERY' },
      { advanceMs: 30_000, seq: 5, status: 'DELIVERED' }
    ];

    for (const step of steps) {
      clock.advanceMs(step.advanceMs);
      const advanced = await app.ordersService.pollDueOnce();
      expect(advanced).toBe(1);
      const evt = await readNextOrderSseEvent(reader, decoder, buf, step.seq);
      expect(evt.event).toBe('status');
      expect(evt.data.status).toBe(step.status);
    }

    // Stream must close cleanly after DELIVERED
    const tail = await Promise.race([
      reader.read(),
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error('Stream did not close at DELIVERED')), 1000))
    ]);
    expect(tail.done).toBe(true);

    // Last-Event-ID reconnect skips seq 1 & 2 and replays 3..5
    const resumeRes = await fetch(`${baseUrl}/api/v1/orders/${orderId}/events`, {
      headers: {
        Cookie: `twiggy_session=${userA.cookie}`,
        'Last-Event-ID': '2'
      }
    });
    expect(resumeRes.status).toBe(200);
    const resumed = parseOrderSseStream(await resumeRes.text());
    expect(resumed.map((r) => r.event.data.seq)).toEqual([3, 4, 5]);
    expect(resumed.map((r) => r.event.data.status)).toEqual([
      'PREPARING',
      'OUT_FOR_DELIVERY',
      'DELIVERED'
    ]);

    // Second Genie order -> open SSE -> revoke session mid-stream -> stream closes without ACCEPTED
    const order2Id = await placeDosaOrderViaGenie(userA.cookie, userA.csrf, userA.conversationId, 'join2');
    const sse2Promise = fetch(`${baseUrl}/api/v1/orders/${order2Id}/events`, {
      headers: { Cookie: `twiggy_session=${userA.cookie}` }
    });
    await new Promise((r) => setTimeout(r, 15));

    const delRes = await fetch(`${baseUrl}/api/v1/session`, {
      method: 'DELETE',
      headers: { Cookie: `twiggy_session=${userA.cookie}`, 'X-CSRF-Token': userA.csrf }
    });
    expect(delRes.status).toBe(204);

    clock.advanceMs(15_000);
    await app.ordersService.pollDueOnce();

    const sse2Res = await sse2Promise;
    expect(sse2Res.status).toBe(200);
    const sse2Body = await Promise.race([
      sse2Res.text(),
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error('SSE2 stayed open after revocation')), 1000))
    ]);
    const sse2Events = parseOrderSseStream(sse2Body);
    expect(sse2Events.map((e) => e.event.data.status)).toEqual(['PLACED']);
  });

  it('enforces cross-owner SSE/conversation isolation and runs real external MCP SDK alongside browser Genie session', async () => {
    const userA = await signInAndOnboard('join-iso-user-a');
    const userB = await signInAndOnboard('join-iso-user-b');

    const orderA = await placeDosaOrderViaGenie(userA.cookie, userA.csrf, userA.conversationId, 'iso-a');

    // Issue EXTERNAL credentials for A and B
    const credARes = await fetch(`${baseUrl}/api/v1/credentials`, {
      method: 'POST',
      headers: { Cookie: `twiggy_session=${userA.cookie}`, 'X-CSRF-Token': userA.csrf, 'Content-Type': 'application/json' },
      body: '{}'
    });
    expect(credARes.status).toBe(200);
    const credA = (await credARes.json()) as { token: string };

    const credBRes = await fetch(`${baseUrl}/api/v1/credentials`, {
      method: 'POST',
      headers: { Cookie: `twiggy_session=${userB.cookie}`, 'X-CSRF-Token': userB.csrf, 'Content-Type': 'application/json' },
      body: '{}'
    });
    expect(credBRes.status).toBe(200);
    const credB = (await credBRes.json()) as { token: string };

    // Cross-owner SSE & conversation isolation (404 NOT_FOUND on cookie & bearer)
    const crossSseCookie = await fetch(`${baseUrl}/api/v1/orders/${orderA}/events`, {
      headers: { Cookie: `twiggy_session=${userB.cookie}` }
    });
    expect(crossSseCookie.status).toBe(404);

    const crossSseBearer = await fetch(`${baseUrl}/api/v1/orders/${orderA}/events`, {
      headers: { Authorization: `Bearer ${credB.token}` }
    });
    expect(crossSseBearer.status).toBe(404);

    const crossConv = await fetch(`${baseUrl}/api/v1/conversations/${userA.conversationId}`, {
      headers: { Cookie: `twiggy_session=${userB.cookie}` }
    });
    expect(crossConv.status).toBe(404);

    // Start a new GENIE preview for A (without answering) to verify GENIE vs EXTERNAL isolation
    const addA2 = await postTurnSse(userA.cookie, userA.csrf, userA.conversationId, {
      client_turn_key: 'iso-a-add2',
      input: { action: 'EDIT', payload: { dish_id: 'D0001', quantity: 1 } }
    });
    const cartEvt = addA2.find((e) => e.type === 'cart');
    expect(cartEvt?.type).toBe('cart');
    if (!cartEvt || cartEvt.type !== 'cart') return;

    await postTurnSse(userA.cookie, userA.csrf, userA.conversationId, {
      client_turn_key: 'iso-a-rev2',
      input: { action: 'REVIEW', payload: cartEvt.payload.cart.ref! }
    });

    // Real @modelcontextprotocol/client using User A's EXTERNAL bearer alongside Genie session
    const clientA = new Client({ name: 'join-external-a', version: '0.1.2' });
    const transportA = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${credA.token}` } }
    });
    await clientA.connect(transportA);
    expect(transportA.protocolVersion).toBe('2025-11-25');

    const listed = await clientA.listTools();
    expect(listed.tools.map((t) => t.name)).toEqual([...MCP_TOOL_NAMES]);

    const trackedA = await clientA.callTool({ name: 'track_order', arguments: { order_id: orderA } });
    expect(trackedA.isError).toBeFalsy();
    expect((trackedA.structuredContent as { order_id: string }).order_id).toBe(orderA);

    // EXTERNAL caller cannot spoof Twiggy-* headers on /mcp
    const spoofRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${credA.token}`,
        'Twiggy-Conversation': userA.conversationId,
        'Content-Type': 'application/json'
      },
      body: '{}'
    });
    expect(spoofRes.status).toBe(403);

    // EXTERNAL caller cannot spend User A's GENIE-origin preview (channel mismatch -> FORBIDDEN_ORIGIN)
    const accountA = await app.identityService.authenticateBearer(credA.token);
    const convRow = await app.db.read((tx) => tx.getConversationById(accountA.owner, userA.conversationId));
    expect(convRow?.pendingPreviewId).toBeTruthy();

    const hijackPlace = await clientA.callTool({
      name: 'place_order',
      arguments: { confirmation_id: convRow!.pendingPreviewId! }
    });
    expect(hijackPlace.isError).toBe(true);
    expect((hijackPlace.structuredContent as { error: { code: string } }).error.code).toBe('FORBIDDEN_ORIGIN');
    await clientA.close();

    // Concurrent external eval client (POST /api/eval/token) completes full MCP checkout independently
    const evalTokRes = await fetch(`${baseUrl}/api/eval/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 })
    });
    expect(evalTokRes.status).toBe(200);
    const { token: evalToken } = (await evalTokRes.json()) as { token: string };

    const evalClient = new Client({ name: 'join-eval-mcp', version: '0.1.2' });
    const evalTransport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${evalToken}` } }
    });
    await evalClient.connect(evalTransport);
    await evalClient.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0001', quantity: 1 } });
    const evalPrev = await evalClient.callTool({ name: 'preview_order', arguments: {} });
    const confId = (evalPrev.structuredContent as { confirmation_id: string }).confirmation_id;
    const evalPlaced = await evalClient.callTool({
      name: 'place_order',
      arguments: { confirmation_id: confId, request_id: 'join-eval-place-1' }
    });
    expect(evalPlaced.isError).toBeFalsy();
    const evalOrderId = (evalPlaced.structuredContent as { order: { order_id: string } }).order.order_id;
    expect(evalOrderId).not.toBe(orderA);
    await evalClient.close();
  });
});
