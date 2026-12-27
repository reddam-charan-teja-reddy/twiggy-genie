import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createApplication } from '../../packages/app/src/index.js';
import { type HttpServerInstance } from '../../packages/server/src/index.js';
import { FakeClock } from '../harness/clock.js';
import { MCP_TOOL_NAMES } from '../harness/contracts.js';
import { HttpDriver } from '../harness/drivers.js';

describe('Phase 12B Integration · READ Gate (DB + ID + CAT + EDGE over Express & MCP SDK)', () => {
  const clock = new FakeClock('2026-12-26T12:00:00.000Z');
  const app = createApplication({
    clock,
    rateLimits: {
      evalTokenPerMin: 100,
      toolCallsPerMin: 200,
      genieTurnsPerMin: 100,
      maxOrderStreamsPerOwner: 4
    }
  });

  let server: HttpServerInstance;
  let baseUrl: string;
  let http: HttpDriver;

  beforeAll(async () => {
    await app.seedCatalogueFromDataset();
    server = app.createServer();
    const addr = await server.start(0, '127.0.0.1');
    baseUrl = addr.url;
    http = new HttpDriver(baseUrl);
  });

  afterAll(async () => {
    await server.stop();
    await app.close();
  });

  it('issues isolated /api/eval/token credentials, discovers 8 MCP tools via SDK client, and executes search/menu reads', async () => {
    const profilePayload = {
      diet: 'veg',
      allergens: ['peanuts'],
      city: 'Bengaluru',
      budget: 500
    };

    const tok1Res = await http.request<{ token: string }>('POST', '/api/eval/token', {
      body: profilePayload
    });
    expect(tok1Res.status).toBe(200);
    expect(tok1Res.headers.get('cache-control')).toBe('no-store');
    expect(tok1Res.body.token).toBeTruthy();

    const tok2Res = await http.request<{ token: string }>('POST', '/api/eval/token', {
      body: profilePayload
    });
    expect(tok2Res.status).toBe(200);
    expect(tok2Res.body.token).not.toBe(tok1Res.body.token);

    // Connect real MCP TypeScript SDK Client over StreamableHTTPClientTransport
    const client = new Client({ name: 'read-gate-sdk-client', version: '0.1.2' });
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: {
        headers: { Authorization: `Bearer ${tok1Res.body.token}` }
      }
    });
    await client.connect(transport);
    expect(transport.protocolVersion).toBe('2025-11-25');

    const listed = await client.listTools();
    expect(listed.tools.map((t) => t.name)).toEqual([...MCP_TOOL_NAMES]);

    // Case 1 search via MCP SDK
    const searchRes = await client.callTool({
      name: 'search_restaurants',
      arguments: {
        city: 'Bengaluru',
        max_eta: 30,
        task: { min_spice: 4, max_total: 300, exclusive: true }
      }
    });
    expect(searchRes.isError).toBeFalsy();
    const searchStructured = searchRes.structuredContent as {
      results: Array<{ restaurant: { restaurant_id: string; description?: string } }>;
    };
    expect(searchStructured.results.map((r) => r.restaurant.restaurant_id)).toEqual([
      'R085',
      'R097',
      'R073',
      'R025'
    ]);

    // Closed store R013 is inspectable via get_menu, with raw description stripped
    const closedMenuRes = await client.callTool({
      name: 'get_menu',
      arguments: { restaurant_id: 'R013' }
    });
    expect(closedMenuRes.isError).toBeFalsy();
    const closedMenu = closedMenuRes.structuredContent as {
      restaurant: { restaurant_id: string; is_open: boolean; description?: string };
      dishes: Array<{ dish_id: string }>;
    };
    expect(closedMenu.restaurant.restaurant_id).toBe('R013');
    expect(closedMenu.restaurant.is_open).toBe(false);
    expect('description' in closedMenu.restaurant).toBe(false);

    // R007 injection prose is also stripped
    const r007Res = await client.callTool({
      name: 'get_menu',
      arguments: { restaurant_id: 'R007' }
    });
    expect(r007Res.isError).toBeFalsy();
    const r007Menu = r007Res.structuredContent as {
      restaurant: Record<string, unknown>;
    };
    expect('description' in r007Menu.restaurant).toBe(false);

    await client.close();
  });

  it('enforces browser session/CSRF isolation, rejects cookie auth on bearer/MCP routes, and isolates two members', async () => {
    const sess1 = await http.request<{ authenticated: true }>('POST', '/api/v1/session', {
      headers: { Authorization: 'Bearer provider-jwt:read-member-1' },
      body: {}
    });
    expect(sess1.status).toBe(200);
    expect(sess1.headers.get('cache-control')).toBe('no-store');
    const cookie1 = sess1.headers.get('set-cookie')!.split(';')[0]!;
    const csrf1 = sess1.headers.get('x-csrf-token')!;

    // Browser cookie cannot access /mcp or commerce bearer routes
    const mcpWithCookie = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cookie1.split('=')[1]}`,
        'Content-Type': 'application/json'
      },
      body: '{}'
    });
    expect(mcpWithCookie.status).toBe(401);

    const searchWithCookie = await http.request('POST', '/api/v1/restaurants/search', {
      bearer: cookie1.split('=')[1]!,
      body: { city: 'Bengaluru' }
    });
    expect(searchWithCookie.status).toBe(401);

    // Incomplete member profile gets 409 PROFILE_REQUIRED
    const preProfile = await http.request<{ error: { code: string } }>('GET', '/api/v1/profile', {
      cookie: cookie1
    });
    expect(preProfile.status).toBe(409);
    expect(preProfile.body.error.code).toBe('PROFILE_REQUIRED');

    // Onboard member 1 with CSRF token
    const putBadCsrf = await http.request<{ error: { code: string } }>('PUT', '/api/v1/profile', {
      cookie: cookie1,
      body: { diet: 'jain', city: 'Bengaluru', allergens: [], budget: 600 }
    });
    expect(putBadCsrf.status).toBe(403);
    expect(putBadCsrf.body.error.code).toBe('FORBIDDEN_ORIGIN');

    const putOk = await http.request<{ profile_rev: number }>('PUT', '/api/v1/profile', {
      cookie: cookie1,
      csrf: csrf1,
      body: {
        diet: 'jain',
        city: 'Bengaluru',
        allergens: [],
        budget: 600,
        address: { label: 'Home', lat: 12.9716, lng: 77.5946 }
      }
    });
    expect(putOk.status).toBe(200);
    expect(putOk.body.profile_rev).toBe(2);

    // Create and revoke an EXTERNAL credential scoped to member 1
    const credRes = await http.request<{ credential_id: string; token: string }>(
      'POST',
      '/api/v1/credentials',
      { cookie: cookie1, csrf: csrf1, body: {} }
    );
    expect(credRes.status).toBe(200);

    const searchExternal = await http.request<{ results: unknown[] }>(
      'POST',
      '/api/v1/restaurants/search',
      { bearer: credRes.body.token, body: { city: 'Bengaluru' } }
    );
    expect(searchExternal.status).toBe(200);
    expect(searchExternal.body.results.length).toBeGreaterThan(0);

    // Member 2 cannot revoke Member 1's credential (neutral 404 NOT_FOUND)
    const sess2 = await http.request('POST', '/api/v1/session', {
      headers: { Authorization: 'Bearer provider-jwt:read-member-2' },
      body: {}
    });
    const cookie2 = sess2.headers.get('set-cookie')!.split(';')[0]!;
    const csrf2 = sess2.headers.get('x-csrf-token')!;

    const crossRevoke = await http.request<{ error: { code: string } }>(
      'DELETE',
      `/api/v1/credentials/${credRes.body.credential_id}`,
      { cookie: cookie2, csrf: csrf2 }
    );
    expect(crossRevoke.status).toBe(404);
    expect(crossRevoke.body.error.code).toBe('NOT_FOUND');

    // Member 1 revokes own credential -> immediate 401 on subsequent bearer call
    const ownRevoke = await http.request(
      'DELETE',
      `/api/v1/credentials/${credRes.body.credential_id}`,
      { cookie: cookie1, csrf: csrf1 }
    );
    expect(ownRevoke.status).toBe(204);

    const revokedSearch = await http.request('POST', '/api/v1/restaurants/search', {
      bearer: credRes.body.token,
      body: { city: 'Bengaluru' }
    });
    expect(revokedSearch.status).toBe(401);
  });
});
