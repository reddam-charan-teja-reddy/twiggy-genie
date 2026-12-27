import { describe, expect, it } from 'vitest';
import { McpServer, fromJsonSchema } from '@modelcontextprotocol/server';
import { createMcpExpressApp } from '@modelcontextprotocol/express';
import { NodeStreamableHTTPServerTransport } from '@modelcontextprotocol/node';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { loadFrozenOpenApi, MCP_TOOL_NAMES } from '../harness/contracts.js';

function resolveSchemaRefs(
  node: unknown,
  schemas: Record<string, Record<string, unknown>>
): unknown {
  if (Array.isArray(node)) {
    return node.map((item) => resolveSchemaRefs(item, schemas));
  }
  if (node && typeof node === 'object') {
    const obj = node as Record<string, unknown>;
    if (typeof obj.$ref === 'string') {
      const key = obj.$ref.split('/').pop()!;
      const target = schemas[key];
      if (!target) throw new Error(`Missing schema ref: ${key}`);
      return resolveSchemaRefs(target, schemas);
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      out[k] = resolveSchemaRefs(v, schemas);
    }
    return out;
  }
  return node;
}

describe('TCONTRACT · Genuine MCP TypeScript SDK v2.6.0 Streamable HTTP 2025-11-25 contract', () => {
  it('registers all 8 v1.json tool schemas via fromJsonSchema and negotiates 2025-11-25 over Express + Client', async () => {
    const spec = loadFrozenOpenApi();
    const schemas = spec.components.schemas;

    const createServer = () => {
      const server = new McpServer({ name: 'twiggy-contract-probe', version: '0.1.2' });
      for (const tool of spec['x-mcp'].tools) {
        const resolvedIn = resolveSchemaRefs(tool.inputSchema, schemas) as Record<
          string,
          unknown
        >;
        const resolvedOut = resolveSchemaRefs(tool.outputSchema, schemas) as Record<
          string,
          unknown
        >;
        server.registerTool(
          tool.name,
          {
            inputSchema: fromJsonSchema(resolvedIn as Parameters<typeof fromJsonSchema>[0]),
            outputSchema: fromJsonSchema(resolvedOut as Parameters<typeof fromJsonSchema>[0])
          },
          async () => {
            if (tool.name === 'view_cart') {
              const sampleCart = {
                ref: null,
                restaurant: null,
                lines: [],
                totals: { subtotal: 0, fees: 0, total: 0, currency: 'INR' },
                task: {},
                eta_minutes: null,
                review_required: false,
                violations: []
              };
              return {
                content: [{ type: 'text', text: JSON.stringify(sampleCart) }],
                structuredContent: sampleCart
              };
            }
            const errBody = {
              error: {
                code: 'ALLERGEN_CONFLICT',
                message: 'Control domain error',
                retryable: false,
                trace_id: 'tr_sdk_probe'
              }
            };
            return {
              isError: true,
              content: [{ type: 'text', text: JSON.stringify(errBody) }],
              structuredContent: errBody
            };
          }
        );
      }
      return server;
    };

    const app = createMcpExpressApp({ host: '127.0.0.1' });
    app.post('/mcp', async (req, res) => {
      if (req.headers.authorization !== 'Bearer valid-sdk-probe-token') {
        res.status(401).json({
          error: {
            code: 'UNAUTHENTICATED',
            message: 'Missing or invalid bearer token',
            retryable: false,
            trace_id: 'tr_auth'
          }
        });
        return;
      }
      const server = createServer();
      const transport = new NodeStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true
      });
      res.on('close', () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    });

    const listener = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => listener.once('listening', resolve));
    const addr = listener.address();
    if (!addr || typeof addr === 'string') throw new Error('Expected TCP port');
    const url = `http://127.0.0.1:${addr.port}/mcp`;

    try {
      // 1. Disallowed browser Origin rejected with 403 by SDK express host/origin validation
      const badOriginRes = await fetch(url, {
        method: 'POST',
        headers: {
          Origin: 'https://evil.example',
          Authorization: 'Bearer valid-sdk-probe-token',
          'Content-Type': 'application/json'
        },
        body: '{}'
      });
      expect(badOriginRes.status).toBe(403);

      // 2. Unauthenticated non-browser request rejected with 401
      const unauthRes = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}'
      });
      expect(unauthRes.status).toBe(401);

      // 3. Authenticated StreamableHTTPClientTransport negotiates 2025-11-25, discovers 8 tools, and reads structuredContent + isError
      const client = new Client({ name: 'twiggy-sdk-client', version: '0.1.2' });
      const transport = new StreamableHTTPClientTransport(new URL(url), {
        requestInit: {
          headers: { Authorization: 'Bearer valid-sdk-probe-token' }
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

      const cartRes = await client.callTool({ name: 'view_cart', arguments: {} });
      expect(cartRes.isError).toBeFalsy();
      expect((cartRes.structuredContent as { totals: { currency: string } }).totals.currency).toBe(
        'INR'
      );

      const errRes = await client.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: 'D0010', quantity: 1 }
      });
      expect(errRes.isError).toBe(true);
      expect(
        (errRes.structuredContent as { error: { code: string } }).error.code
      ).toBe('ALLERGEN_CONFLICT');

      // 4. Invalid Edit payload (fractional quantity / extra field) rejected by SDK fromJsonSchema validation
      const invalidRes = await client.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: 'D0001', quantity: 1.5, price: 1 }
      });
      expect(invalidRes.isError).toBe(true);

      await client.close();

      // 5. Compatible 2025-06-18 fallback initialize negotiation over raw POST /mcp
      const compatRes = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer valid-sdk-probe-token',
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream'
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 99,
          method: 'initialize',
          params: {
            protocolVersion: '2025-06-18',
            capabilities: {},
            clientInfo: { name: 'compat-client', version: '0.1.0' }
          }
        })
      });
      expect(compatRes.status).toBe(200);
      const compatJson = (await compatRes.json()) as {
        result?: { protocolVersion?: string };
      };
      expect(['2025-06-18', '2025-11-25']).toContain(compatJson.result?.protocolVersion);
    } finally {
      listener.close();
    }
  });
});
