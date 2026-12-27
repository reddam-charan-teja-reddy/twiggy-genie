import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApplication } from '../../packages/app/src/index.js';
import type { HttpServerInstance } from '../../packages/server/src/index.js';
import { FakeClock } from '../harness/clock.js';
import { MCP_TOOL_NAMES } from '../harness/contracts.js';
import { HttpDriver, McpDriver } from '../harness/drivers.js';

describe('EXTRAS · Scope Exclusion Parity (PREFREEZE.md: BONUS-01 only, BONUS-02..04 & MEM-01 excluded)', () => {
  const clock = new FakeClock('2026-12-27T14:00:00.000Z');
  const app = createApplication({ clock });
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

  it('keeps MCP tool surface strictly at the 8 frozen tools (no voice, weather/time, or group-cart endpoints)', async () => {
    const http = new HttpDriver(baseUrl);
    const tokRes = await http.request<{ token: string }>('POST', '/api/eval/token', {
      body: { diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 }
    });
    expect(tokRes.status).toBe(200);

    const mcp = new McpDriver(`${baseUrl}/mcp`);
    await mcp.initialize(tokRes.body.token, '2025-11-25');
    await mcp.notifyInitialized(tokRes.body.token, '2025-11-25');
    const list = await mcp.listTools(tokRes.body.token, '2025-11-25');
    expect(list.tools.map((t) => t.name)).toEqual([...MCP_TOOL_NAMES]);

    // Deferred routes return 404
    const voiceRes = await fetch(`${baseUrl}/api/v1/voice`);
    const groupRes = await fetch(`${baseUrl}/api/v1/group-carts`);
    expect(voiceRes.status).toBe(404);
    expect(groupRes.status).toBe(404);
  });

  it('MEM-01 excluded: task constraints in conversation A do not leak into a new conversation or isolated eval user', async () => {
    const sess = await app.identityService.exchangeSession('provider-jwt:mem-01-check');
    const { actor } = await app.identityService.authenticateSession(sess.sessionCookie);
    await app.identityService.putProfile(actor, {
      diet: 'nonveg',
      city: 'Bengaluru',
      allergens: [],
      budget: 500,
      address: { label: 'Office', lat: 12.9716, lng: 77.5946 }
    });

    // Conversation A imposes task-level peanut + Jain restriction
    const convA = await app.ports.genie.createConversation(actor);
    await app.ports.genie.submitTurn(actor, convA.conversation_id, {
      client_turn_key: 'mem-a-1',
      input: { text: 'Jain khana, moongfali nahi' }
    });

    // Conversation B starts clean (no cross-order/cross-conversation inferred memory)
    const convB = await app.ports.genie.createConversation(actor);
    const addD0010 = await app.ports.genie.submitTurn(actor, convB.conversation_id, {
      client_turn_key: 'mem-b-1',
      input: { text: 'add D0010' }
    });
    expect(addD0010.some((e) => e.type === 'cart')).toBe(true);
    const cartB = await app.ports.cart.viewCart(actor);
    expect(cartB.lines.some((l) => l.dish_id === 'D0010')).toBe(true);
  });
});
