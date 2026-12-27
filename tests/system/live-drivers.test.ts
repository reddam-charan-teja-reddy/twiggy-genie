import { describe, expect, it } from 'vitest';
import pg from 'pg';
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
  });

  it('LIVE-GEMINI: verifies GEMINI_API_KEY availability for gemini-3.1-flash-lite', async () => {
    if (!process.env.GEMINI_API_KEY) {
      expect(getLiveBlockedReasons().gemini).toContain('GEMINI_API_KEY unset');
      throw new Error('BLOCKED_EXTERNAL_PREREQUISITE: GEMINI_API_KEY unset (owner deferred live credentials)');
    }
    expect(process.env.GEMINI_API_KEY.length).toBeGreaterThan(10);
  });
});
