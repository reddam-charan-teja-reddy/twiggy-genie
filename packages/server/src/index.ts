import fs from 'node:fs';
import path from 'node:path';
import type { Server } from 'node:http';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import type { OpenApiContract } from '../../contracts/src/index.js';
import {
  DomainError,
  type AppConfig,
  type Clock,
  type IdGenerator,
  type Logger,
  type SystemPorts
} from '../../core/src/index.js';
import type { IdentityService } from '../../identity/src/index.js';
import { getOrCreateTraceId, requireTrustedOrigin, sendErrorResponse } from './http-utils.js';
import { createMcpSubApp } from './mcp.js';
import {
  ActiveStreamTracker,
  FixedWindowLimiter,
  resolveRateLimits,
  type RateLimitConfig
} from './rate-limit.js';
import { createApiRouter } from './routes.js';

export type { RateLimitConfig } from './rate-limit.js';

export interface HttpServerDeps {
  config: AppConfig;
  clock: Clock;
  ids: IdGenerator;
  logger: Logger;
  identityService: IdentityService;
  ports: SystemPorts;
  rateLimits?: RateLimitConfig;
  openApiSpec?: OpenApiContract;
  webDistDir?: string;
}

export interface HttpServerAddress {
  port: number;
  host: string;
  url: string;
}

export interface HttpServerInstance {
  app: Express;
  start(port?: number, host?: string, options?: { unref?: boolean }): Promise<HttpServerAddress>;
  stop(): Promise<void>;
}

interface BodyParserError {
  type?: string;
  status?: number;
}

export function createHttpServer(deps: HttpServerDeps): HttpServerInstance {
  const { config, clock, ids, logger, identityService, ports } = deps;
  const limits = resolveRateLimits(deps.rateLimits);

  const evalLimiter = new FixedWindowLimiter(limits.evalTokenPerMin, clock);
  const toolLimiter = new FixedWindowLimiter(limits.toolCallsPerMin, clock);
  const genieLimiter = new FixedWindowLimiter(limits.genieTurnsPerMin, clock);
  const streamTracker = new ActiveStreamTracker(limits.maxOrderStreamsPerOwner);
  const activeStreamClosers = new Set<() => void>();

  const app = express();
  app.disable('x-powered-by');
  if (config.NODE_ENV === 'production') {
    app.set('trust proxy', 1);
  }
  app.use(express.json({ limit: 65536 }));

  // Body-parser limit and JSON syntax error normalization
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction): void => {
    if (!err) {
      next();
      return;
    }
    const traceId = getOrCreateTraceId(res, ids);
    const bodyErr = err as BodyParserError;
    if (bodyErr.type === 'entity.too.large' || bodyErr.status === 413) {
      sendErrorResponse(
        res,
        new DomainError('PAYLOAD_TOO_LARGE', 'Request body exceeds 64 KiB limit'),
        traceId,
        logger
      );
      return;
    }
    if (
      bodyErr.type === 'entity.parse.failed' ||
      (err instanceof SyntaxError && bodyErr.status === 400)
    ) {
      sendErrorResponse(
        res,
        new DomainError('INVALID_INPUT', 'Malformed JSON request body'),
        traceId,
        logger
      );
      return;
    }
    sendErrorResponse(res, err, traceId, logger);
  });

  const apiRouter = createApiRouter({
    config,
    clock,
    ids,
    logger,
    identityService,
    ports,
    limits,
    evalLimiter,
    toolLimiter,
    genieLimiter,
    streamTracker,
    activeStreamClosers
  });
  app.use(apiRouter);

  const mcpSubApp = createMcpSubApp({
    config,
    ids,
    logger,
    identityService,
    ports,
    toolLimiter,
    ...(deps.openApiSpec !== undefined ? { openApiSpec: deps.openApiSpec } : {})
  });
  app.use('/mcp', requireTrustedOrigin(config, ids, logger), mcpSubApp);

  const webDistDir = deps.webDistDir ?? path.resolve(process.cwd(), 'dist/web');
  const webIndexHtml = path.join(webDistDir, 'index.html');
  if (fs.existsSync(webIndexHtml)) {
    app.use(express.static(webDistDir, { index: false }));
    app.get('/', (_req: Request, res: Response) => {
      res.sendFile(webIndexHtml);
    });
  }

  // Fallback 404 in ErrorEnvelope shape
  app.use((_req: Request, res: Response) => {
    const traceId = getOrCreateTraceId(res, ids);
    sendErrorResponse(res, new DomainError('NOT_FOUND', 'Route not found'), traceId, logger);
  });

  // Final uncaught error handler
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction): void => {
    const traceId = getOrCreateTraceId(res, ids);
    sendErrorResponse(res, err, traceId, logger);
  });

  let listener: Server | null = null;

  return {
    app,
    async start(
      port = config.PORT,
      host = config.HOST,
      options?: { unref?: boolean }
    ): Promise<HttpServerAddress> {
      if (listener) {
        const addr = listener.address();
        if (addr && typeof addr !== 'string') {
          return {
            port: addr.port,
            host,
            url: `http://${host}:${addr.port}`
          };
        }
      }
      const srv = app.listen(port, host);
      if (options?.unref) {
        srv.unref();
      }
      await new Promise<void>((resolve, reject) => {
        srv.once('listening', () => resolve());
        srv.once('error', (err) => reject(err));
      });
      listener = srv;
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        throw new Error('Expected TCP listener address');
      }
      return {
        port: addr.port,
        host,
        url: `http://${host}:${addr.port}`
      };
    },
    async stop(): Promise<void> {
      if (!listener) {
        for (const closeStream of [...activeStreamClosers]) {
          closeStream();
        }
        return;
      }
      const srv = listener;
      listener = null;
      const closePromise = new Promise<void>((resolve, reject) => {
        srv.close((err) => {
          if (err) reject(err);
          else resolve();
        });
      });
      for (const closeStream of [...activeStreamClosers]) {
        closeStream();
      }
      srv.closeIdleConnections?.();
      await closePromise;
    }
  };
}
