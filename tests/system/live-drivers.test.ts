import { describe, expect, it } from 'vitest';
import pg from 'pg';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { GoogleModelInterpreter } from '../../packages/genie/src/index.js';
import { HttpDriver, McpDriver, getLiveBlockedReasons } from '../harness/drivers.js';
import { MCP_TOOL_NAMES } from '../harness/contracts.js';

describe('TSYSTEM · Executable Live Integration Drivers (Blocked-Environment Visibility)', () => {
  it('LIVE-DB: connects to TEST_DATABASE_URL (PostgreSQL 17) when provisioned', async () => {
    const dbUrl = process.env.TEST_DATABASE_URL;
    if (!dbUrl) {
      expect(getLiveBlockedReasons().postgres).toContain('TEST_DATABASE_URL unset');
      throw new Error('BLOCKED_EXTERNAL_PREREQUISITE: TEST_DATABASE_URL unset (Postgres 17 daemon absent)');
    }
    const pool = new pg.Pool({ connectionString: dbUrl, max: 2 });
    try {
      const res = await pool.query<{ num: string }>("SELECT current_setting('server_version_num') AS num");
      const major = Math.floor(Number(res.rows[0]?.num ?? 0) / 10000);
      expect(major).toBe(17);
    } finally {
      await pool.end();
    }
  });

  it('LIVE-MCP: executes /api/eval/token and /mcp 2025-11-25 discovery against TWIGGY_LIVE_URL', async () => {
    const baseUrl = process.env.TWIGGY_LIVE_URL;
    if (!baseUrl) {
      expect(getLiveBlockedReasons().mcpRemote).toContain('TWIGGY_LIVE_URL unset');
      throw new Error('BLOCKED_EXTERNAL_PREREQUISITE: TWIGGY_LIVE_URL unset (no deployed/running server)');
    }
    const origin = new URL(baseUrl);
    if (origin.origin !== baseUrl || (origin.protocol !== 'https:' && origin.hostname !== '127.0.0.1')) {
      throw new Error('Use an HTTPS origin or the explicit loopback rehearsal');
    }
    const http = new HttpDriver(baseUrl);
    const tokRes = await http.request<{ token: string }>('POST', '/api/eval/token', {
      body: { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 }
    });
    expect(tokRes.status).toBe(200);
    expect(tokRes.headers.get('cache-control')).toContain('no-store');

    const mcp = new McpDriver(`${baseUrl}/mcp`);
    const init = await mcp.initialize(tokRes.body.token, '2025-11-25');
    expect(init.status).toBe(200);
    await mcp.notifyInitialized(tokRes.body.token);
    const list = await mcp.listTools(tokRes.body.token);
    expect(list.tools.map((t) => t.name)).toEqual([...MCP_TOOL_NAMES]);

    const client = new Client({ name: 'twiggy-release-check', version: '0.1.2' });
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL('/mcp', origin), {
        requestInit: { headers: { Authorization: `Bearer ${tokRes.body.token}` } }
      }));
      const added = await client.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0001', quantity: 1 } });
      expect(added.isError).toBeFalsy();
      const preview = await client.callTool({ name: 'preview_order', arguments: {} });
      expect(preview.isError).toBeFalsy();
      const quote = preview.structuredContent as {
        cart: { totals: { total: number } }; step: string; confirmation_id: string;
      };
      expect(quote.step).toBe('NORMAL');
      expect(quote.cart.totals.total).toBe(343);
      expect((await client.callTool({ name: 'place_order', arguments: {} })).isError).toBe(true);
      // Scripted external-client approval for this simulated test profile only.
      const placed = await client.callTool({
        name: 'place_order', arguments: { confirmation_id: quote.confirmation_id, request_id: 'release-343' }
      });
      expect(placed.isError).toBeFalsy();
      expect(Boolean((placed.structuredContent as { order?: { order_id?: string } }).order?.order_id)).toBe(true);
    } finally {
      await client.close();
    }
  }, 45_000);

  it('LIVE-GEMINI: requires a grounded response and provider usage for gemini-3.1-flash-lite', async () => {
    if (!process.env.GEMINI_API_KEY) {
      expect(getLiveBlockedReasons().gemini).toContain('GEMINI_API_KEY unset');
      throw new Error('BLOCKED_EXTERNAL_PREREQUISITE: GEMINI_API_KEY unset (owner deferred live credentials)');
    }
    const model = new GoogleModelInterpreter({ apiKey: process.env.GEMINI_API_KEY });
    // Call the adapter directly. The controller deliberately falls back on provider errors.
    const out = await model.interpret({
      userText: 'Find vegetarian dosa', diet: 'veg', allergens: [],
      city: 'Bengaluru', displayedOptions: []
    }).catch(() => { throw new Error('LIVE-GEMINI: provider request or proposal validation failed'); });
    expect(out.proposal.intent).toBe('DISCOVER');
    expect(out.usage?.inputTokens).toBeGreaterThan(0);
    expect(out.usage?.outputTokens).toBeGreaterThan(0);
  }, 45_000);
});
