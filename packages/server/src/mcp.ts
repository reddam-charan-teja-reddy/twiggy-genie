import { McpServer, fromJsonSchema } from '@modelcontextprotocol/server';
import { createMcpExpressApp } from '@modelcontextprotocol/express';
import { NodeStreamableHTTPServerTransport } from '@modelcontextprotocol/node';
import type { Express, Request, Response } from 'express';
import {
  loadFrozenOpenApi,
  type CancelSchema as _CancelSchema,
  type Edit,
  type MenuInput,
  type OpenApiContract,
  type Place,
  type PreviewInput,
  type SearchInput,
  type TrackInput
} from '../../contracts/src/index.js';
import {
  DomainError,
  toErrorEnvelope,
  type Actor,
  type AppConfig,
  type IdGenerator,
  type Logger,
  type SystemPorts
} from '../../core/src/index.js';
import type { IdentityService } from '../../identity/src/index.js';
import {
  extractBearerToken,
  extractTwiggyContext,
  getAllowedHostnames,
  getAllowedOriginHostnames,
  getOrCreateTraceId,
  sendErrorResponse,
  sendRateLimitResponse,
  type TwiggyContext
} from './http-utils.js';
import type { FixedWindowLimiter } from './rate-limit.js';

interface CompiledToolDef {
  name: string;
  inputSchema: ReturnType<typeof fromJsonSchema>;
  outputSchema: ReturnType<typeof fromJsonSchema>;
}

function resolveSchemaRefs(
  node: unknown,
  schemas: Record<string, Record<string, unknown>>,
  seen = new Set<string>()
): unknown {
  if (Array.isArray(node)) {
    return node.map((item) => resolveSchemaRefs(item, schemas, seen));
  }
  if (node && typeof node === 'object') {
    const obj = node as Record<string, unknown>;
    if (typeof obj.$ref === 'string') {
      const key = obj.$ref.split('/').pop()!;
      const target = schemas[key];
      if (!target) {
        throw new Error(`Missing schema ref in OpenAPI contract: ${key}`);
      }
      if (seen.has(key)) {
        return target;
      }
      const nextSeen = new Set(seen);
      nextSeen.add(key);
      return resolveSchemaRefs(target, schemas, nextSeen);
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      out[k] = resolveSchemaRefs(v, schemas, seen);
    }
    return out;
  }
  return node;
}

function compileTools(spec: OpenApiContract): CompiledToolDef[] {
  const schemas = spec.components.schemas;
  return spec['x-mcp'].tools.map((tool) => {
    const resolvedIn = resolveSchemaRefs(tool.inputSchema, schemas);
    const resolvedOut = resolveSchemaRefs(tool.outputSchema, schemas);
    return {
      name: tool.name,
      inputSchema: fromJsonSchema(resolvedIn as Parameters<typeof fromJsonSchema>[0]),
      outputSchema: fromJsonSchema(resolvedOut as Parameters<typeof fromJsonSchema>[0])
    };
  });
}

function isToolCallBody(body: unknown): boolean {
  if (!body || typeof body !== 'object') {
    return false;
  }
  if (Array.isArray(body)) {
    return body.some((item) => isToolCallBody(item));
  }
  return (body as { method?: unknown }).method === 'tools/call';
}

export interface McpRouterDeps {
  config: AppConfig;
  ids: IdGenerator;
  logger: Logger;
  identityService: IdentityService;
  ports: SystemPorts;
  toolLimiter: FixedWindowLimiter;
  openApiSpec?: OpenApiContract;
}

export function createMcpSubApp(deps: McpRouterDeps): Express {
  const { config, ids, logger, identityService, ports, toolLimiter } = deps;
  const spec = deps.openApiSpec ?? loadFrozenOpenApi();
  const compiledTools = compileTools(spec);

  const mcpApp = createMcpExpressApp({
    allowedHosts: getAllowedHostnames(config),
    allowedOrigins: getAllowedOriginHostnames(config),
    jsonLimit: '64kb'
  });

  const buildServerForRequest = (
    actor: Actor,
    twiggyContext: TwiggyContext,
    traceId: string
  ): McpServer => {
    const server = new McpServer({ name: 'twiggy-mcp', version: '0.1.2' });

    const invokeTool = async (
      toolName: string,
      args: Record<string, unknown>
    ): Promise<{
      isError?: boolean;
      content: Array<{ type: 'text'; text: string }>;
      structuredContent: Record<string, unknown>;
    }> => {
      try {
        let result: unknown;
        switch (toolName) {
          case 'search_restaurants':
            result = await ports.catalogue.searchRestaurants(actor, args as SearchInput);
            break;
          case 'get_menu':
            result = await ports.catalogue.getMenu(actor, args as MenuInput);
            break;
          case 'add_to_cart':
            result = await ports.cart.editCart(actor, args as Edit);
            break;
          case 'view_cart':
            result = await ports.cart.viewCart(actor);
            break;
          case 'preview_order': {
            const effectiveActor =
              actor.channel === 'GENIE' &&
              actor.conversationId === undefined &&
              twiggyContext.conversationId !== undefined
                ? { ...actor, conversationId: twiggyContext.conversationId }
                : actor;
            result = await ports.checkout.previewOrder(effectiveActor, args as PreviewInput);
            break;
          }
          case 'place_order': {
            const effectiveActor =
              actor.channel === 'GENIE' &&
              actor.conversationId === undefined &&
              twiggyContext.conversationId !== undefined
                ? { ...actor, conversationId: twiggyContext.conversationId }
                : actor;
            const placeCtx: {
              conversationId?: string;
              turnId?: string;
              questionId?: string;
            } = {};
            if (effectiveActor.channel === 'GENIE') {
              if (twiggyContext.conversationId !== undefined) {
                placeCtx.conversationId = twiggyContext.conversationId;
              }
              if (twiggyContext.turnId !== undefined) {
                placeCtx.turnId = twiggyContext.turnId;
              }
              if (twiggyContext.questionId !== undefined) {
                placeCtx.questionId = twiggyContext.questionId;
              }
            }
            result = await ports.checkout.placeOrder(
              effectiveActor,
              args as Place,
              Object.keys(placeCtx).length > 0 ? placeCtx : undefined
            );
            break;
          }
          case 'track_order': {
            const input = args as TrackInput;
            result = await ports.orders.trackOrder(actor, input.order_id);
            break;
          }
          case 'cancel_order': {
            const input = args as { order_id: string; request_id?: string };
            result = await ports.orders.cancelOrder(actor, input.order_id, input.request_id);
            break;
          }
          default:
            throw new DomainError('INVALID_INPUT', `Unknown MCP tool: ${toolName}`);
        }

        return {
          content: [{ type: 'text', text: JSON.stringify(result) }],
          structuredContent: result as Record<string, unknown>
        };
      } catch (err) {
        const { envelope } = toErrorEnvelope(err, traceId);
        return {
          isError: true,
          content: [{ type: 'text', text: JSON.stringify(envelope) }],
          structuredContent: envelope as unknown as Record<string, unknown>
        };
      }
    };

    for (const tool of compiledTools) {
      server.registerTool(
        tool.name,
        {
          inputSchema: tool.inputSchema,
          outputSchema: tool.outputSchema
        },
        async (args) => invokeTool(tool.name, (args ?? {}) as Record<string, unknown>)
      );
    }

    return server;
  };

  mcpApp.all('/', async (req: Request, res: Response) => {
    const traceId = getOrCreateTraceId(res, ids);

    let actor: Actor;
    let twiggyContext: TwiggyContext;
    try {
      const bearer = extractBearerToken(req.headers.authorization);
      actor = await identityService.authenticateBearer(bearer);
      twiggyContext = extractTwiggyContext(req, actor);
    } catch (err) {
      sendErrorResponse(res, err, traceId, logger);
      return;
    }

    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      sendErrorResponse(
        res,
        new DomainError('INVALID_INPUT', `Method ${req.method} not allowed on /mcp`, {
          httpStatus: 405
        }),
        traceId,
        logger
      );
      return;
    }

    if (isToolCallBody(req.body)) {
      const decision = toolLimiter.consume(`owner:${actor.owner}`);
      if (!decision.allowed) {
        sendRateLimitResponse(res, decision.retryAfterSec, traceId, logger);
        return;
      }
    }

    const server = buildServerForRequest(actor, twiggyContext, traceId);
    const transport = new NodeStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true
    });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      sendErrorResponse(res, err, traceId, logger);
    }
  });

  return mcpApp;
}
