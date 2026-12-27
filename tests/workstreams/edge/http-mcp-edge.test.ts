import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createMemoryDatabase, type MemoryDatabaseStore } from '../../../packages/db/src/index.js';
import { createIdentityService, type IdentityService } from '../../../packages/identity/src/index.js';
import { createCatalogueService } from '../../../packages/catalogue/src/index.js';
import { createHttpServer, type HttpServerInstance } from '../../../packages/server/src/index.js';
import {
  CryptoIdGenerator,
  DomainError,
  loadConfig,
  sha256Hex,
  StructuredLogger,
  type Actor,
  type CartPort,
  type CheckoutPort,
  type GenieControllerPort,
  type OrdersPort,
  type SystemPorts
} from '../../../packages/core/src/index.js';
import {
  ErrorSchema,
  MCP_TOOL_NAMES,
  type Cart,
  type Decision,
  type Order,
  type OrderEvent,
  type Quote,
  type TurnEvent
} from '../../harness/contracts.js';
import { FakeClock } from '../../harness/clock.js';
import { loadDataset } from '../../fixtures/dataset.js';
import { McpDriver, parseOrderSseStream, parseTurnSseStream } from '../../harness/drivers.js';

interface RecordedCalls {
  editCart: Array<{ actor: Actor; headerIdempotencyKey?: string }>;
  placeOrder: Array<{
    actor: Actor;
    context?: {
      conversationId?: string;
      turnId?: string;
      questionId?: string;
      headerIdempotencyKey?: string;
    };
  }>;
  cancelOrder: Array<{ actor: Actor; orderId: string; requestId?: string }>;
}

function makeSampleCart(): Cart {
  return {
    ref: { cart_id: 'C_EDGE_1', cart_rev: 2 },
    restaurant: {
      restaurant_id: 'R001',
      name: 'Dosa Corner',
      city: 'Bengaluru',
      cuisine: 'South Indian',
      rating: 4.3,
      is_open: true,
      open_hours: '10:00-23:00'
    },
    lines: [
      {
        dish_id: 'D0001',
        name: 'Masala Dosa',
        veg_type: 'veg',
        jain_friendly: false,
        allergens: [],
        quantity: 1,
        unit_price: 343,
        line_total: 343
      }
    ],
    totals: { subtotal: 343, fees: 0, total: 343, currency: 'INR' },
    task: {},
    eta_minutes: 25,
    review_required: false,
    violations: []
  };
}

function makeSampleOrder(
  orderId: string,
  status: Order['status'] = 'PLACED',
  seq = 1
): Order {
  const cart = makeSampleCart();
  return {
    order_id: orderId,
    restaurant_id: 'R001',
    restaurant_name: 'Dosa Corner',
    lines: cart.lines,
    totals: cart.totals,
    address: { label: 'Simulated Bengaluru centre', lat: 12.97, lng: 77.59, simulated: true },
    eta_minutes: 25,
    placed_at: '2026-12-26T12:00:00.000Z',
    status,
    seq
  };
}

describe('TEDGE · Express 5 + MCP Streamable HTTP + SSE edge adapter', () => {
  let db: MemoryDatabaseStore;
  let clock: FakeClock;
  let ids: CryptoIdGenerator;
  let identityService: IdentityService;
  let server: HttpServerInstance;
  let baseUrl: string;
  let recorded: RecordedCalls;
  let currentOrder: Order;
  let orderEventsHistory: OrderEvent[];
  let failEditWithAllergen = false;
  let releaseIncrementalGate: (() => void) | null = null;

  beforeEach(async () => {
    releaseIncrementalGate = null;
    db = createMemoryDatabase();
    const dataset = loadDataset();
    await db.seedCatalogue({
      sourceRevision: 'v1-canonical',
      restaurants: dataset.restaurants,
      dishes: dataset.dishes
    });

    clock = new FakeClock('2026-12-26T12:00:00.000Z');
    ids = new CryptoIdGenerator();
    const logger = new StructuredLogger(undefined, clock);
    const config = loadConfig({
      NODE_ENV: 'test',
      HOST: '127.0.0.1',
      PORT: '0',
      PUBLIC_ORIGIN: 'http://127.0.0.1:3000',
      MCP_ORIGIN: 'http://127.0.0.1:3000'
    });

    identityService = createIdentityService({ db, clock, ids });
    const catalogueService = createCatalogueService({ db });

    recorded = {
      editCart: [],
      placeOrder: [],
      cancelOrder: []
    };
    failEditWithAllergen = false;
    currentOrder = makeSampleOrder('ORD_EDGE_1', 'PLACED', 1);
    orderEventsHistory = [
      {
        event: 'status',
        data: {
          order_id: 'ORD_EDGE_1',
          status: 'PLACED',
          seq: 1,
          occurred_at: '2026-12-26T12:00:00.000Z'
        }
      }
    ];

    const cartStub: CartPort = {
      async viewCart() {
        return makeSampleCart();
      },
      async editCart(actor, _edit, headerIdempotencyKey) {
        const entry: { actor: Actor; headerIdempotencyKey?: string } = { actor };
        if (headerIdempotencyKey !== undefined) {
          entry.headerIdempotencyKey = headerIdempotencyKey;
        }
        recorded.editCart.push(entry);
        if (failEditWithAllergen) {
          throw new DomainError('ALLERGEN_CONFLICT', 'Dish lists peanut');
        }
        return makeSampleCart();
      }
    };

    const checkoutStub: CheckoutPort = {
      async previewOrder(): Promise<Quote> {
        return {
          expires_at: '2026-12-26T12:05:00.000Z',
          cart: makeSampleCart(),
          address: { label: 'Simulated Bengaluru centre', lat: 12.97, lng: 77.59, simulated: true },
          high_required: false,
          confirmation_id: 'CONF_EDGE_1',
          step: 'NORMAL',
          effective_diet_types: ['veg'],
          require_jain: false,
          exclude_allergens: []
        };
      },
      async placeOrder(actor, _input, context): Promise<Decision> {
        const entry: RecordedCalls['placeOrder'][number] = { actor };
        if (context !== undefined) {
          entry.context = context;
        }
        recorded.placeOrder.push(entry);
        return {
          outcome: 'PLACED',
          order: currentOrder
        };
      }
    };

    const ordersStub: OrdersPort = {
      async trackOrder(_actor, orderId) {
        if (orderId !== currentOrder.order_id) {
          throw new DomainError('NOT_FOUND', 'Order not found');
        }
        return currentOrder;
      },
      async cancelOrder(actor, orderId, requestId) {
        const entry: { actor: Actor; orderId: string; requestId?: string } = {
          actor,
          orderId
        };
        if (requestId !== undefined) {
          entry.requestId = requestId;
        }
        recorded.cancelOrder.push(entry);
        if (orderId !== currentOrder.order_id) {
          throw new DomainError('NOT_FOUND', 'Order not found');
        }
        currentOrder = makeSampleOrder(orderId, 'CANCELLED', currentOrder.seq + 1);
        return currentOrder;
      },
      async advanceDue() {
        return null;
      },
      async readEvents(_actor, orderId, afterSeq) {
        if (orderId !== currentOrder.order_id) {
          throw new DomainError('NOT_FOUND', 'Order not found');
        }
        if (afterSeq === undefined) {
          return [{ event: 'snapshot', data: currentOrder }];
        }
        return orderEventsHistory.filter(
          (evt) => evt.event === 'status' && evt.data.seq > afterSeq
        );
      }
    };

    const genieStub: GenieControllerPort = {
      async createConversation() {
        return { conversation_id: 'conv_edge_1' };
      },
      async getConversation() {
        return {
          conversation_id: 'conv_edge_1',
          cart: makeSampleCart()
        };
      },
      async acknowledgeDisplayed() {
        return { displayed: true };
      },
      async submitTurn(_actor, _convId, turn, onEvent): Promise<TurnEvent[]> {
        if (turn.client_turn_key === 'incremental_stream_key') {
          const ev1: TurnEvent = {
            turn_id: 'turn_inc',
            seq: 1,
            type: 'tool_start',
            payload: { name: 'search_restaurants' }
          };
          (onEvent as ((e: TurnEvent) => void) | undefined)?.(ev1);
          await new Promise<void>((resolve) => {
            releaseIncrementalGate = resolve;
          });
          const ev2: TurnEvent = {
            turn_id: 'turn_inc',
            seq: 2,
            type: 'done',
            payload: { status: 'complete' }
          };
          (onEvent as ((e: TurnEvent) => void) | undefined)?.(ev2);
          return [ev1, ev2];
        }
        return [
          { turn_id: 'turn_1', seq: 1, type: 'text_delta', payload: { text: 'Added dosa.' } },
          { turn_id: 'turn_1', seq: 2, type: 'done', payload: { status: 'complete' } }
        ];
      }
    };

    const ports: SystemPorts = {
      identity: identityService,
      catalogue: catalogueService,
      cart: cartStub,
      checkout: checkoutStub,
      orders: ordersStub,
      genie: genieStub
    };

    server = createHttpServer({
      config,
      clock,
      ids,
      logger,
      identityService,
      ports,
      rateLimits: {
        evalTokenPerMin: 3,
        toolCallsPerMin: 120,
        genieTurnsPerMin: 12,
        maxOrderStreamsPerOwner: 2,
        ssePollIntervalMs: 25
      }
    });
    const started = await server.start();
    baseUrl = started.url;
  });

  afterEach(async () => {
    await server.stop();
    await db.close();
  });

  async function issueEvalBearer(): Promise<string> {
    const res = await fetch(`${baseUrl}/api/eval/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        diet: 'veg',
        allergens: ['peanut'],
        city: 'Bengaluru',
        budget: 500
      })
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { token: string };
    return body.token;
  }

  async function issueGenieBearer(conversationId: string): Promise<string> {
    const rawToken = ids.randomToken(32);
    const owner = ids.nextId('genie_eval');
    const nowIso = clock.toISOString();
    const expiresAt = new Date(clock.nowMs() + 15 * 60_000).toISOString();
    await db.withTransaction([`owner:${owner}`], async (tx) => {
      await tx.insertAccount({
        id: owner,
        kind: 'EVAL',
        issuer: null,
        subject: null,
        state: 'ACTIVE',
        purgeAfter: null,
        createdAt: nowIso,
        updatedAt: nowIso
      });
      await tx.upsertProfile({
        owner,
        rev: 1,
        onboarded: true,
        diet: 'veg',
        allergens: [],
        city: 'Bengaluru',
        addressLabel: 'Simulated Bengaluru centre',
        lat: 12.97,
        lng: 77.59,
        locationKind: 'SIMULATED',
        defaultBudgetPaise: 50000,
        createdAt: nowIso,
        updatedAt: nowIso
      });
      await tx.insertConversation({
        id: conversationId,
        owner,
        rev: 1,
        currentTurnId: null,
        currentQuestionId: null,
        pendingKind: null,
        pendingPreviewId: null,
        pendingCartId: null,
        expectedCartRev: null,
        references: null,
        taskContext: null,
        expiresAt,
        createdAt: nowIso,
        updatedAt: nowIso
      });
      await tx.insertCredential({
        id: ids.nextId('cred'),
        owner,
        digest: sha256Hex(rawToken),
        audience: 'twiggy',
        clientKind: 'GENIE',
        parentSessionId: null,
        evalConversationId: conversationId,
        csrfToken: null,
        expiresAt,
        revokedAt: null,
        createdAt: nowIso
      });
    });
    return rawToken;
  }

  function extractCookiePair(res: Response): { header: string; value: string; rawSetCookie: string } {
    const setCookie = res.headers.get('set-cookie');
    expect(setCookie).toBeTruthy();
    const firstPart = setCookie!.split(';')[0]!;
    const eqIdx = firstPart.indexOf('=');
    return {
      header: firstPart,
      value: firstPart.slice(eqIdx + 1),
      rawSetCookie: setCookie!
    };
  }

  it('serves GET /healthz with 200', async () => {
    const res = await fetch(`${baseUrl}/healthz`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; mode: string; timestamp: string };
    expect(body.ok).toBe(true);
    expect(body.mode).toBe('offline');
    expect(body.timestamp).toBe('2026-12-26T12:00:00.000Z');
  });

  it('handles POST /api/eval/token with Cache-Control: no-store, 422 on invalid profile, and 429 + Retry-After on rate limit', async () => {
    const res1 = await fetch(`${baseUrl}/api/eval/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        diet: 'veg',
        allergens: ['peanut'],
        city: 'Bengaluru',
        budget: 500
      })
    });
    expect(res1.status).toBe(200);
    expect(res1.headers.get('cache-control')).toBe('no-store');
    const json1 = (await res1.json()) as { token: string };
    expect(Object.keys(json1)).toEqual(['token']);
    expect(json1.token.length).toBeGreaterThan(10);

    // Invalid profile -> 422 ErrorEnvelope
    const badProfileRes = await fetch(`${baseUrl}/api/eval/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        diet: 'vegan',
        allergens: [],
        city: 'Bengaluru',
        budget: 500
      })
    });
    expect(badProfileRes.status).toBe(422);
    ErrorSchema.parse(await badProfileRes.json());

    // 3rd request hits limit (evalTokenPerMin = 3), 4th returns 429 + Retry-After
    const res3 = await fetch(`${baseUrl}/api/eval/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        diet: 'veg',
        allergens: [],
        city: 'Bengaluru',
        budget: 500
      })
    });
    expect(res3.status).toBe(200);

    const limitedRes = await fetch(`${baseUrl}/api/eval/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        diet: 'veg',
        allergens: [],
        city: 'Bengaluru',
        budget: 500
      })
    });
    expect(limitedRes.status).toBe(429);
    const retryAfter = Number(limitedRes.headers.get('retry-after'));
    expect(Number.isInteger(retryAfter) && retryAfter >= 1).toBe(true);
    const limitedJson = ErrorSchema.parse(await limitedRes.json());
    expect(limitedJson.error.code).toBe('RATE_LIMITED');

    // Window resets after advancing clock 61s
    clock.advanceSeconds(61);
    const afterWindowRes = await fetch(`${baseUrl}/api/eval/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        diet: 'veg',
        allergens: [],
        city: 'Bengaluru',
        budget: 500
      })
    });
    expect(afterWindowRes.status).toBe(200);
  });

  it('enforces session lifecycle, HttpOnly cookie, X-CSRF-Token on cookie writes, Origin rejection, and rejects cookies on bearer/MCP routes', async () => {
    // Exchange provider token for session
    const createSessRes = await fetch(`${baseUrl}/api/v1/session`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer provider-jwt:edge-member-1',
        'Content-Type': 'application/json'
      },
      body: '{}'
    });
    expect(createSessRes.status).toBe(200);
    expect(createSessRes.headers.get('cache-control')).toBe('no-store');
    expect(await createSessRes.json()).toEqual({ authenticated: true });

    const cookie = extractCookiePair(createSessRes);
    expect(cookie.rawSetCookie.toLowerCase()).toContain('httponly');
    const csrf1 = createSessRes.headers.get('x-csrf-token');
    expect(csrf1).toBeTruthy();

    // GET /api/v1/session refreshes CSRF and returns no-store
    const getSessRes = await fetch(`${baseUrl}/api/v1/session`, {
      headers: { Cookie: cookie.header }
    });
    expect(getSessRes.status).toBe(200);
    expect(getSessRes.headers.get('cache-control')).toBe('no-store');
    expect(await getSessRes.json()).toEqual({ authenticated: true });
    expect(getSessRes.headers.get('x-csrf-token')).toBe(csrf1);

    // Untrusted Origin -> 403 FORBIDDEN_ORIGIN
    const badOriginProfile = await fetch(`${baseUrl}/api/v1/profile`, {
      method: 'PUT',
      headers: {
        Origin: 'https://evil.example',
        Cookie: cookie.header,
        'X-CSRF-Token': csrf1!,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ diet: 'veg', city: 'Bengaluru', allergens: [], budget: 500 })
    });
    expect(badOriginProfile.status).toBe(403);
    expect(ErrorSchema.parse(await badOriginProfile.json()).error.code).toBe('FORBIDDEN_ORIGIN');

    // Cookie write without X-CSRF-Token -> 403 FORBIDDEN_ORIGIN
    const noCsrfProfile = await fetch(`${baseUrl}/api/v1/profile`, {
      method: 'PUT',
      headers: {
        Cookie: cookie.header,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ diet: 'veg', city: 'Bengaluru', allergens: [], budget: 500 })
    });
    expect(noCsrfProfile.status).toBe(403);
    expect(ErrorSchema.parse(await noCsrfProfile.json()).error.code).toBe('FORBIDDEN_ORIGIN');

    // Valid PUT /api/v1/profile
    const okProfile = await fetch(`${baseUrl}/api/v1/profile`, {
      method: 'PUT',
      headers: {
        Cookie: cookie.header,
        'X-CSRF-Token': csrf1!,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ diet: 'veg', city: 'Bengaluru', allergens: [], budget: 500 })
    });
    expect(okProfile.status).toBe(200);
    const profileJson = (await okProfile.json()) as { profile_rev: number };
    expect(profileJson.profile_rev).toBe(2);

    // Browser cookie rejected on bearer & MCP routes (401 UNAUTHENTICATED)
    const cookieOnBearerCart = await fetch(`${baseUrl}/api/v1/cart`, {
      headers: { Cookie: cookie.header }
    });
    expect(cookieOnBearerCart.status).toBe(401);
    expect(ErrorSchema.parse(await cookieOnBearerCart.json()).error.code).toBe('UNAUTHENTICATED');

    const cookieAsBearerCart = await fetch(`${baseUrl}/api/v1/cart`, {
      headers: { Authorization: `Bearer ${cookie.value}` }
    });
    expect(cookieAsBearerCart.status).toBe(401);
    expect(ErrorSchema.parse(await cookieAsBearerCart.json()).error.code).toBe('UNAUTHENTICATED');

    const cookieAsBearerMcp = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cookie.value}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream'
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
    });
    expect(cookieAsBearerMcp.status).toBe(401);
    expect(ErrorSchema.parse(await cookieAsBearerMcp.json()).error.code).toBe('UNAUTHENTICATED');

    // POST /api/v1/credentials CSRF check + creation
    const noCsrfCred = await fetch(`${baseUrl}/api/v1/credentials`, {
      method: 'POST',
      headers: { Cookie: cookie.header, 'Content-Type': 'application/json' },
      body: '{}'
    });
    expect(noCsrfCred.status).toBe(403);

    const credRes = await fetch(`${baseUrl}/api/v1/credentials`, {
      method: 'POST',
      headers: {
        Cookie: cookie.header,
        'X-CSRF-Token': csrf1!,
        'Content-Type': 'application/json'
      },
      body: '{}'
    });
    expect(credRes.status).toBe(200);
    const credJson = (await credRes.json()) as {
      credential_id: string;
      token: string;
      expires_at: string;
    };
    expect(credJson.credential_id).toBeTruthy();
    expect(credJson.token).toBeTruthy();

    // Created EXTERNAL bearer works on commerce route
    const extCartRes = await fetch(`${baseUrl}/api/v1/cart`, {
      headers: { Authorization: `Bearer ${credJson.token}` }
    });
    expect(extCartRes.status).toBe(200);

    // DELETE /api/v1/credentials/:id CSRF check + revocation
    const noCsrfDelCred = await fetch(`${baseUrl}/api/v1/credentials/${credJson.credential_id}`, {
      method: 'DELETE',
      headers: { Cookie: cookie.header }
    });
    expect(noCsrfDelCred.status).toBe(403);

    const delCredRes = await fetch(`${baseUrl}/api/v1/credentials/${credJson.credential_id}`, {
      method: 'DELETE',
      headers: { Cookie: cookie.header, 'X-CSRF-Token': csrf1! }
    });
    expect(delCredRes.status).toBe(204);

    const revokedCartRes = await fetch(`${baseUrl}/api/v1/cart`, {
      headers: { Authorization: `Bearer ${credJson.token}` }
    });
    expect(revokedCartRes.status).toBe(401);

    // DELETE /api/v1/session CSRF check + revocation
    const noCsrfDelSess = await fetch(`${baseUrl}/api/v1/session`, {
      method: 'DELETE',
      headers: { Cookie: cookie.header }
    });
    expect(noCsrfDelSess.status).toBe(403);

    const delSessRes = await fetch(`${baseUrl}/api/v1/session`, {
      method: 'DELETE',
      headers: { Cookie: cookie.header, 'X-CSRF-Token': csrf1! }
    });
    expect(delSessRes.status).toBe(204);

    const afterRevokeSess = await fetch(`${baseUrl}/api/v1/session`, {
      headers: { Cookie: cookie.header }
    });
    expect(afterRevokeSess.status).toBe(401);
  });

  it('routes all commerce HTTP endpoints, enforces Idempotency-Key & Twiggy-* header isolation, and enforces 64 KiB body limit', async () => {
    const extToken = await issueEvalBearer();
    const genieToken = await issueGenieBearer('conv_edge_genie');

    // Search & Menu (real CatalogueService)
    const searchRes = await fetch(`${baseUrl}/api/v1/restaurants/search`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${extToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ city: 'Bengaluru', limit: 3 })
    });
    expect(searchRes.status).toBe(200);
    const searchJson = (await searchRes.json()) as { results: unknown[] };
    expect(searchJson.results.length).toBe(3);

    const menuRes = await fetch(`${baseUrl}/api/v1/restaurants/R001/menu`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${extToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ limit: 5 })
    });
    expect(menuRes.status).toBe(200);
    const menuJson = (await menuRes.json()) as { restaurant: { restaurant_id: string }; dishes: unknown[] };
    expect(menuJson.restaurant.restaurant_id).toBe('R001');
    expect(menuJson.dishes.length).toBeGreaterThan(0);

    // Cart read & edit + Idempotency-Key checks
    const viewRes = await fetch(`${baseUrl}/api/v1/cart`, {
      headers: { Authorization: `Bearer ${extToken}` }
    });
    expect(viewRes.status).toBe(200);

    const editOk = await fetch(`${baseUrl}/api/v1/cart/edits`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${extToken}`,
        'Idempotency-Key': 'idem-edit-1',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ dish_id: 'D0001', quantity: 1 })
    });
    expect(editOk.status).toBe(200);
    expect(recorded.editCart.at(-1)?.headerIdempotencyKey).toBe('idem-edit-1');

    const tooLongIdem = await fetch(`${baseUrl}/api/v1/cart/edits`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${extToken}`,
        'Idempotency-Key': 'k'.repeat(129),
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ dish_id: 'D0001', quantity: 1 })
    });
    expect(tooLongIdem.status).toBe(400);
    expect(ErrorSchema.parse(await tooLongIdem.json()).error.code).toBe('INVALID_INPUT');

    const conflictIdem = await fetch(`${baseUrl}/api/v1/cart/edits`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${extToken}`,
        'Idempotency-Key': 'key-a',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ dish_id: 'D0001', quantity: 1, request_id: 'key-b' })
    });
    expect(conflictIdem.status).toBe(409);
    expect(ErrorSchema.parse(await conflictIdem.json()).error.code).toBe('REQUEST_CONFLICT');

    // Preview, Place, Track, Cancel
    const prevRes = await fetch(`${baseUrl}/api/v1/previews`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${extToken}`,
        'Content-Type': 'application/json'
      },
      body: '{}'
    });
    expect(prevRes.status).toBe(200);
    const prevJson = (await prevRes.json()) as { confirmation_id: string };
    expect(prevJson.confirmation_id).toBe('CONF_EDGE_1');

    // EXTERNAL caller sending Twiggy-* headers -> 403 FORBIDDEN_ORIGIN
    const extWithTwiggy = await fetch(`${baseUrl}/api/v1/orders`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${extToken}`,
        'Twiggy-Conversation': 'conv_spoof',
        'Twiggy-Turn': 'turn_spoof',
        'Twiggy-Question': 'q_spoof',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ confirmation_id: 'CONF_EDGE_1' })
    });
    expect(extWithTwiggy.status).toBe(403);
    expect(ErrorSchema.parse(await extWithTwiggy.json()).error.code).toBe('FORBIDDEN_ORIGIN');

    // GENIE caller sending mismatched Twiggy-Conversation -> 403 FORBIDDEN_ORIGIN
    const genieMismatch = await fetch(`${baseUrl}/api/v1/orders`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${genieToken}`,
        'Twiggy-Conversation': 'conv_wrong',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ confirmation_id: 'CONF_EDGE_1' })
    });
    expect(genieMismatch.status).toBe(403);
    expect(ErrorSchema.parse(await genieMismatch.json()).error.code).toBe('FORBIDDEN_ORIGIN');

    // Orders Idempotency-Key validation (>128 chars -> INVALID_INPUT, mismatch -> REQUEST_CONFLICT)
    const orderTooLongIdem = await fetch(`${baseUrl}/api/v1/orders`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${extToken}`,
        'Idempotency-Key': 'o'.repeat(129),
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ confirmation_id: 'CONF_EDGE_1' })
    });
    expect(orderTooLongIdem.status).toBe(400);
    expect(ErrorSchema.parse(await orderTooLongIdem.json()).error.code).toBe('INVALID_INPUT');

    const orderConflictIdem = await fetch(`${baseUrl}/api/v1/orders`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${extToken}`,
        'Idempotency-Key': 'order-key-1',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ confirmation_id: 'CONF_EDGE_1', request_id: 'order-key-2' })
    });
    expect(orderConflictIdem.status).toBe(409);
    expect(ErrorSchema.parse(await orderConflictIdem.json()).error.code).toBe('REQUEST_CONFLICT');

    // GENIE caller sending bound Twiggy-* headers -> 200 and forwarded
    const geniePlace = await fetch(`${baseUrl}/api/v1/orders`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${genieToken}`,
        'Idempotency-Key': 'idem-place-1',
        'Twiggy-Conversation': 'conv_edge_genie',
        'Twiggy-Turn': 'turn_42',
        'Twiggy-Question': 'q_7',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ confirmation_id: 'CONF_EDGE_1' })
    });
    expect(geniePlace.status).toBe(200);
    expect(recorded.placeOrder.at(-1)?.context).toEqual({
      conversationId: 'conv_edge_genie',
      turnId: 'turn_42',
      questionId: 'q_7',
      headerIdempotencyKey: 'idem-place-1'
    });

    // Track & Cancel
    const trackRes = await fetch(`${baseUrl}/api/v1/orders/ORD_EDGE_1`, {
      headers: { Authorization: `Bearer ${extToken}` }
    });
    expect(trackRes.status).toBe(200);
    expect(((await trackRes.json()) as Order).order_id).toBe('ORD_EDGE_1');

    const cancelConflict = await fetch(`${baseUrl}/api/v1/orders/ORD_EDGE_1/cancel`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${extToken}`,
        'Idempotency-Key': 'c1',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ request_id: 'c2' })
    });
    expect(cancelConflict.status).toBe(409);
    expect(ErrorSchema.parse(await cancelConflict.json()).error.code).toBe('REQUEST_CONFLICT');

    const cancelOk = await fetch(`${baseUrl}/api/v1/orders/ORD_EDGE_1/cancel`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${extToken}`,
        'Idempotency-Key': 'c-ok',
        'Content-Type': 'application/json'
      },
      body: '{}'
    });
    expect(cancelOk.status).toBe(200);
    expect(recorded.cancelOrder.at(-1)?.requestId).toBe('c-ok');
    expect(((await cancelOk.json()) as Order).status).toBe('CANCELLED');

    // 64 KiB body limit -> 413 PAYLOAD_TOO_LARGE
    const hugeBody = JSON.stringify({ query: 'a'.repeat(70_000) });
    const tooLargeRes = await fetch(`${baseUrl}/api/v1/restaurants/search`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${extToken}`,
        'Content-Type': 'application/json'
      },
      body: hugeBody
    });
    expect(tooLargeRes.status).toBe(413);
    expect(ErrorSchema.parse(await tooLargeRes.json()).error.code).toBe('PAYLOAD_TOO_LARGE');

    // Malformed JSON -> 400 INVALID_INPUT
    const badJsonRes = await fetch(`${baseUrl}/api/v1/restaurants/search`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${extToken}`,
        'Content-Type': 'application/json'
      },
      body: '{"bad": '
    });
    expect(badJsonRes.status).toBe(400);
    expect(ErrorSchema.parse(await badJsonRes.json()).error.code).toBe('INVALID_INPUT');
  });

  it('serves /mcp Streamable HTTP (2025-11-25 & 2025-06-18), 8 tools, structuredContent + isError, auth/Origin/Twiggy-* checks, and 405 on GET', async () => {
    const extToken = await issueEvalBearer();
    const genieToken = await issueGenieBearer('conv_mcp_1');
    const mcpUrl = `${baseUrl}/mcp`;

    // 401 on missing auth
    const noAuth = await fetch(mcpUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}'
    });
    expect(noAuth.status).toBe(401);
    expect(ErrorSchema.parse(await noAuth.json()).error.code).toBe('UNAUTHENTICATED');

    // 403 on bad Origin
    const badOrigin = await fetch(mcpUrl, {
      method: 'POST',
      headers: {
        Origin: 'https://evil.example',
        Authorization: `Bearer ${extToken}`,
        'Content-Type': 'application/json'
      },
      body: '{}'
    });
    expect(badOrigin.status).toBe(403);
    expect(ErrorSchema.parse(await badOrigin.json()).error.code).toBe('FORBIDDEN_ORIGIN');

    // 403 on EXTERNAL with Twiggy-* headers
    const extTwiggyMcp = await fetch(mcpUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${extToken}`,
        'Twiggy-Conversation': 'conv_spoof',
        'Content-Type': 'application/json'
      },
      body: '{}'
    });
    expect(extTwiggyMcp.status).toBe(403);
    expect(ErrorSchema.parse(await extTwiggyMcp.json()).error.code).toBe('FORBIDDEN_ORIGIN');

    // 405 on GET /mcp
    const getMcp = await fetch(mcpUrl, {
      method: 'GET',
      headers: { Authorization: `Bearer ${extToken}` }
    });
    expect(getMcp.status).toBe(405);
    expect(getMcp.headers.get('allow')).toContain('POST');

    // Real @modelcontextprotocol/client StreamableHTTPClientTransport negotiation (2025-11-25)
    const client = new Client({ name: 'edge-test-client', version: '0.1.2' });
    const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
      requestInit: {
        headers: { Authorization: `Bearer ${extToken}` }
      }
    });
    await client.connect(transport);
    expect(transport.protocolVersion).toBe('2025-11-25');

    const listed = await client.listTools();
    expect(listed.tools.map((t) => t.name)).toEqual([...MCP_TOOL_NAMES]);
    for (const tool of listed.tools) {
      expect(tool.inputSchema.type).toBe('object');
      expect(tool.outputSchema?.type).toBe('object');
    }

    // Real catalogue query via MCP
    const searchRes = await client.callTool({
      name: 'search_restaurants',
      arguments: { city: 'Bengaluru', limit: 2 }
    });
    expect(searchRes.isError).toBeFalsy();
    const searchSc = searchRes.structuredContent as { results: unknown[] };
    expect(searchSc.results.length).toBe(2);

    // Domain error -> isError: true + ErrorEnvelope structuredContent
    failEditWithAllergen = true;
    const errCall = await client.callTool({
      name: 'add_to_cart',
      arguments: { dish_id: 'D0010', quantity: 1 }
    });
    expect(errCall.isError).toBe(true);
    const errSc = ErrorSchema.parse(errCall.structuredContent);
    expect(errSc.error.code).toBe('ALLERGEN_CONFLICT');
    await client.close();

    // GENIE caller forwards Twiggy-* headers through MCP place_order
    const genieMcp = new McpDriver(mcpUrl);
    const genieCall = await genieMcp.callTool(
      genieToken,
      'place_order',
      { confirmation_id: 'CONF_EDGE_1' },
      {
        extraHeaders: {
          'Twiggy-Conversation': 'conv_mcp_1',
          'Twiggy-Turn': 'turn_mcp_9',
          'Twiggy-Question': 'q_mcp_3'
        }
      }
    );
    expect(genieCall.status).toBe(200);
    expect(genieCall.isError).toBe(false);
    expect(recorded.placeOrder.at(-1)?.context).toEqual({
      conversationId: 'conv_mcp_1',
      turnId: 'turn_mcp_9',
      questionId: 'q_mcp_3'
    });

    // 2025-06-18 negotiation via Streamable HTTP
    const compatDriver = new McpDriver(mcpUrl);
    const initCompat = await compatDriver.initialize(extToken, '2025-06-18');
    expect(initCompat.status).toBe(200);
    expect(['2025-06-18', '2025-11-25']).toContain(initCompat.negotiatedVersion);
    const notifStatus = await compatDriver.notifyInitialized(extToken, '2025-06-18');
    expect(notifStatus).toBe(202);
    const compatTools = await compatDriver.listTools(extToken, '2025-06-18');
    expect(compatTools.status).toBe(200);
    expect(compatTools.tools.map((t) => t.name)).toEqual([...MCP_TOOL_NAMES]);
  });

  it('streams GET /api/v1/orders/:id/events SSE with bearer or cookie auth, Last-Event-ID resume, and clean close on terminal state', async () => {
    const extToken = await issueEvalBearer();

    // Unauthenticated rejected
    const unauthSse = await fetch(`${baseUrl}/api/v1/orders/ORD_EDGE_1/events`);
    expect(unauthSse.status).toBe(401);

    // Schedule progression PLACED (seq 1) -> ACCEPTED (seq 2) -> DELIVERED (seq 3)
    setTimeout(() => {
      currentOrder = makeSampleOrder('ORD_EDGE_1', 'ACCEPTED', 2);
      orderEventsHistory.push({
        event: 'status',
        data: {
          order_id: 'ORD_EDGE_1',
          status: 'ACCEPTED',
          seq: 2,
          occurred_at: '2026-12-26T12:00:15.000Z'
        }
      });
    }, 30);

    setTimeout(() => {
      currentOrder = makeSampleOrder('ORD_EDGE_1', 'DELIVERED', 3);
      orderEventsHistory.push({
        event: 'status',
        data: {
          order_id: 'ORD_EDGE_1',
          status: 'DELIVERED',
          seq: 3,
          occurred_at: '2026-12-26T12:01:00.000Z'
        }
      });
    }, 70);

    const sseRes = await fetch(`${baseUrl}/api/v1/orders/ORD_EDGE_1/events`, {
      headers: { Authorization: `Bearer ${extToken}` }
    });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get('content-type')).toContain('text/event-stream');

    const rawStream = await sseRes.text();
    const parsed = parseOrderSseStream(rawStream);
    expect(parsed[0]?.event.event).toBe('snapshot');
    expect(parsed[0]?.id).toBe('1');
    expect(parsed.some((e) => e.event.event === 'status' && e.event.data.status === 'ACCEPTED')).toBe(
      true
    );
    const last = parsed.at(-1)!;
    expect(last.event.event).toBe('status');
    expect(last.event.data.status).toBe('DELIVERED');
    expect(last.id).toBe('3');

    // Cookie auth + Last-Event-ID resume after seq 1 (deduplicates seq 1)
    const sessRes = await fetch(`${baseUrl}/api/v1/session`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer provider-jwt:sse-cookie-user',
        'Content-Type': 'application/json'
      },
      body: '{}'
    });
    const cookie = extractCookiePair(sessRes);

    const resumeRes = await fetch(`${baseUrl}/api/v1/orders/ORD_EDGE_1/events`, {
      headers: {
        Cookie: cookie.header,
        'Last-Event-ID': '1'
      }
    });
    expect(resumeRes.status).toBe(200);
    expect(resumeRes.headers.get('content-type')).toContain('text/event-stream');
    const resumedParsed = parseOrderSseStream(await resumeRes.text());
    expect(resumedParsed.map((e) => e.id)).toEqual(['2', '3']);
    expect(resumedParsed.every((e) => e.event.event === 'status')).toBe(true);

    // Terminal state emits snapshot and closes cleanly immediately
    const terminalRes = await fetch(`${baseUrl}/api/v1/orders/ORD_EDGE_1/events`, {
      headers: { Authorization: `Bearer ${extToken}` }
    });
    expect(terminalRes.status).toBe(200);
    const terminalParsed = parseOrderSseStream(await terminalRes.text());
    expect(terminalParsed.length).toBe(1);
    expect(terminalParsed[0]?.event.event).toBe('snapshot');
    expect(terminalParsed[0]?.event.data).toMatchObject({ status: 'DELIVERED', seq: 3 });

    // Concurrent SSE stream limit (maxOrderStreamsPerOwner = 2) -> 3rd returns 429 + Retry-After
    currentOrder = makeSampleOrder('ORD_EDGE_1', 'PLACED', 1);
    const ac1 = new AbortController();
    const ac2 = new AbortController();
    const stream1 = await fetch(`${baseUrl}/api/v1/orders/ORD_EDGE_1/events`, {
      headers: { Authorization: `Bearer ${extToken}` },
      signal: ac1.signal
    });
    const stream2 = await fetch(`${baseUrl}/api/v1/orders/ORD_EDGE_1/events`, {
      headers: { Authorization: `Bearer ${extToken}` },
      signal: ac2.signal
    });
    expect(stream1.status).toBe(200);
    expect(stream2.status).toBe(200);

    const stream3 = await fetch(`${baseUrl}/api/v1/orders/ORD_EDGE_1/events`, {
      headers: { Authorization: `Bearer ${extToken}` }
    });
    expect(stream3.status).toBe(429);
    expect(Number(stream3.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
    expect(ErrorSchema.parse(await stream3.json()).error.code).toBe('RATE_LIMITED');

    ac1.abort();
    ac2.abort();
  });

  it('closes active GET /api/v1/orders/:id/events SSE stream on mid-stream session/bearer revocation or expiry without emitting subsequent events', async () => {
    // 1. Session cookie revoked mid-stream
    const sessRes = await fetch(`${baseUrl}/api/v1/session`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer provider-jwt:sse-revoke-session-user',
        'Content-Type': 'application/json'
      },
      body: '{}'
    });
    expect(sessRes.status).toBe(200);
    const cookie = extractCookiePair(sessRes);
    const csrf = sessRes.headers.get('x-csrf-token')!;

    currentOrder = makeSampleOrder('ORD_EDGE_1', 'PLACED', 1);
    orderEventsHistory = [
      {
        event: 'status',
        data: {
          order_id: 'ORD_EDGE_1',
          status: 'PLACED',
          seq: 1,
          occurred_at: '2026-12-26T12:00:00.000Z'
        }
      }
    ];

    const ssePromise = fetch(`${baseUrl}/api/v1/orders/ORD_EDGE_1/events`, {
      headers: { Cookie: cookie.header }
    });

    // Wait briefly so initial snapshot flushes, then revoke session and advance order state
    await new Promise((r) => setTimeout(r, 15));
    const delSess = await fetch(`${baseUrl}/api/v1/session`, {
      method: 'DELETE',
      headers: { Cookie: cookie.header, 'X-CSRF-Token': csrf }
    });
    expect(delSess.status).toBe(204);

    currentOrder = makeSampleOrder('ORD_EDGE_1', 'ACCEPTED', 2);
    orderEventsHistory.push({
      event: 'status',
      data: {
        order_id: 'ORD_EDGE_1',
        status: 'ACCEPTED',
        seq: 2,
        occurred_at: '2026-12-26T12:00:15.000Z'
      }
    });

    const sseRes = await ssePromise;
    expect(sseRes.status).toBe(200);
    const body = await Promise.race([
      sseRes.text(),
      new Promise<never>((_, rej) =>
        setTimeout(() => rej(new Error('Session SSE stream stayed open after revocation')), 1000)
      )
    ]);
    const events = parseOrderSseStream(body);
    expect(events.map((e) => e.event.data.status)).toEqual(['PLACED']);

    // 2. Bearer credential expired mid-stream
    const extToken = await issueEvalBearer();
    currentOrder = makeSampleOrder('ORD_EDGE_1', 'PLACED', 1);
    orderEventsHistory = [
      {
        event: 'status',
        data: {
          order_id: 'ORD_EDGE_1',
          status: 'PLACED',
          seq: 1,
          occurred_at: '2026-12-26T12:00:00.000Z'
        }
      }
    ];

    const bearerSsePromise = fetch(`${baseUrl}/api/v1/orders/ORD_EDGE_1/events`, {
      headers: { Authorization: `Bearer ${extToken}` }
    });

    await new Promise((r) => setTimeout(r, 15));
    // Advance clock past 24h eval credential TTL and push ACCEPTED event
    clock.advanceMs(25 * 60 * 60 * 1000);
    currentOrder = makeSampleOrder('ORD_EDGE_1', 'ACCEPTED', 2);
    orderEventsHistory.push({
      event: 'status',
      data: {
        order_id: 'ORD_EDGE_1',
        status: 'ACCEPTED',
        seq: 2,
        occurred_at: '2026-12-27T13:00:15.000Z'
      }
    });

    const bearerSseRes = await bearerSsePromise;
    expect(bearerSseRes.status).toBe(200);
    const bearerBody = await Promise.race([
      bearerSseRes.text(),
      new Promise<never>((_, rej) =>
        setTimeout(() => rej(new Error('Bearer SSE stream stayed open after expiry')), 1000)
      )
    ]);
    const bearerEvents = parseOrderSseStream(bearerBody);
    expect(bearerEvents.map((e) => e.event.data.status)).toEqual(['PLACED']);
  });

  it('streams POST /api/v1/conversations/:id/turns SSE and enforces cookie + CSRF on Genie routes', async () => {
    const sessRes = await fetch(`${baseUrl}/api/v1/session`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer provider-jwt:genie-http-user',
        'Content-Type': 'application/json'
      },
      body: '{}'
    });
    const cookie = extractCookiePair(sessRes);
    const csrf = sessRes.headers.get('x-csrf-token')!;

    const convRes = await fetch(`${baseUrl}/api/v1/conversations`, {
      method: 'POST',
      headers: { Cookie: cookie.header, 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' },
      body: '{}'
    });
    expect(convRes.status).toBe(200);
    expect(await convRes.json()).toEqual({ conversation_id: 'conv_edge_1' });

    const getConvRes = await fetch(`${baseUrl}/api/v1/conversations/conv_edge_1`, {
      headers: { Cookie: cookie.header }
    });
    expect(getConvRes.status).toBe(200);
    expect((await getConvRes.json()) as { conversation_id: string }).toMatchObject({
      conversation_id: 'conv_edge_1'
    });

    const noCsrfDisplayed = await fetch(
      `${baseUrl}/api/v1/conversations/conv_edge_1/questions/q_1/displayed`,
      {
        method: 'POST',
        headers: { Cookie: cookie.header, 'Content-Type': 'application/json' },
        body: '{}'
      }
    );
    expect(noCsrfDisplayed.status).toBe(403);

    const okDisplayed = await fetch(
      `${baseUrl}/api/v1/conversations/conv_edge_1/questions/q_1/displayed`,
      {
        method: 'POST',
        headers: {
          Cookie: cookie.header,
          'X-CSRF-Token': csrf,
          'Content-Type': 'application/json'
        },
        body: '{}'
      }
    );
    expect(okDisplayed.status).toBe(200);
    expect(await okDisplayed.json()).toEqual({ displayed: true });

    const turnRes = await fetch(`${baseUrl}/api/v1/conversations/conv_edge_1/turns`, {
      method: 'POST',
      headers: { Cookie: cookie.header, 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_turn_key: 'turn_key_1',
        input: { text: 'Find masala dosa' }
      })
    });
    expect(turnRes.status).toBe(200);
    expect(turnRes.headers.get('content-type')).toContain('text/event-stream');
    const turnEvents = parseTurnSseStream(await turnRes.text());
    expect(turnEvents.map((e) => e.type)).toEqual(['text_delta', 'done']);

    // Verify true incremental SSE streaming (tool_start arrives BEFORE submitTurn resolves)
    try {
      const incRes = await Promise.race([
        fetch(`${baseUrl}/api/v1/conversations/conv_edge_1/turns`, {
          method: 'POST',
          headers: { Cookie: cookie.header, 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            client_turn_key: 'incremental_stream_key',
            input: { text: 'Search dosa' }
          })
        }),
        new Promise<never>((_, rej) =>
          setTimeout(() => rej(new Error('Incremental SSE headers did not flush before turn completion')), 500)
        )
      ]);
      expect(incRes.status).toBe(200);
      const reader = incRes.body!.getReader();
      const firstChunk = await Promise.race([
        reader.read(),
        new Promise<never>((_, rej) =>
          setTimeout(() => rej(new Error('First SSE event did not stream incrementally')), 500)
        )
      ]);
      const firstText = new TextDecoder().decode(firstChunk.value);
      expect(firstText).toContain('"type":"tool_start"');

      // Release gate so done frame arrives and stream closes cleanly
      releaseIncrementalGate?.();
      const tailChunk = await reader.read();
      const tailText = tailChunk.value ? new TextDecoder().decode(tailChunk.value) : '';
      const allIncEvents = parseTurnSseStream(firstText + tailText);
      expect(allIncEvents.map((e) => e.type)).toEqual(['tool_start', 'done']);
    } finally {
      releaseIncrementalGate?.();
    }
  });

  it('exposes GET /api/v1/auth/config safely and issues isolated browser sessions via POST /api/v1/session/demo', async () => {
    const cfgRes = await fetch(`${baseUrl}/api/v1/auth/config`);
    expect(cfgRes.status).toBe(200);
    const cfgBody = (await cfgRes.json()) as {
      mode: string;
      supabaseUrl: string | null;
      supabaseAnonKey: string | null;
      demoLoginEnabled: boolean;
    };
    expect(cfgBody.mode).toBe('local');
    expect(cfgBody.supabaseUrl).toBeNull();
    expect(cfgBody.supabaseAnonKey).toBeNull();
    expect(cfgBody.demoLoginEnabled).toBe(true);

    const evilOriginRes = await fetch(`${baseUrl}/api/v1/session/demo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example.com' },
      body: JSON.stringify({})
    });
    expect(evilOriginRes.status).toBe(403);

    const demo1 = await fetch(`${baseUrl}/api/v1/session/demo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
    expect(demo1.status).toBe(200);
    expect(demo1.headers.get('cache-control')).toBe('no-store');
    const cookie1 = demo1.headers.get('set-cookie');
    const csrf1 = demo1.headers.get('x-csrf-token');
    expect(cookie1).toContain('HttpOnly');
    expect(csrf1).toBeTruthy();

    const profRes = await fetch(`${baseUrl}/api/v1/profile`, {
      headers: { Cookie: cookie1!.split(';')[0]! }
    });
    expect(profRes.status).toBe(409);
    const profBody = (await profRes.json()) as { error: { code: string } };
    expect(profBody.error.code).toBe('PROFILE_REQUIRED');
  });
});
