import type { NextFunction, Request, Response, Router } from 'express';
import express from 'express';
import {
  CancelBodySchema,
  EditSchema,
  EmptySchema,
  MenuBodySchema,
  PlaceSchema,
  PreviewSchema,
  SearchSchema,
  TurnSchema,
  type OrderEvent
} from '../../contracts/src/index.js';
import {
  DomainError,
  toErrorEnvelope,
  type Actor,
  type AppConfig,
  type Clock,
  type IdGenerator,
  type Logger,
  type SystemPorts
} from '../../core/src/index.js';
import type { IdentityService } from '../../identity/src/index.js';
import {
  buildSessionSetCookieHeader,
  extractBearerToken,
  extractIdempotencyKey,
  extractTwiggyContext,
  getOrCreateTraceId,
  getSessionCookie,
  hashIpForRateLimit,
  paramString,
  parseSchemaInput,
  requireTrustedOrigin,
  sendErrorResponse,
  sendRateLimitResponse,
  validateCsrfHeader,
  type TwiggyContext
} from './http-utils.js';
import type {
  ActiveStreamTracker,
  FixedWindowLimiter,
  ResolvedRateLimits
} from './rate-limit.js';

export interface RoutesDeps {
  config: AppConfig;
  clock: Clock;
  ids: IdGenerator;
  logger: Logger;
  identityService: IdentityService;
  ports: SystemPorts;
  limits: ResolvedRateLimits;
  evalLimiter: FixedWindowLimiter;
  toolLimiter: FixedWindowLimiter;
  genieLimiter: FixedWindowLimiter;
  streamTracker: ActiveStreamTracker;
  activeStreamClosers: Set<() => void>;
}

class RateLimitExceededError extends Error {
  readonly retryAfterSec: number;

  constructor(retryAfterSec: number) {
    super('Rate limit exceeded');
    this.retryAfterSec = retryAfterSec;
  }
}

const TERMINAL_ORDER_STATES = new Set(['DELIVERED', 'CANCELLED']);

function writeOrderSseEvent(res: Response, evt: OrderEvent): void {
  res.write(`id: ${evt.data.seq}\nevent: ${evt.event}\ndata: ${JSON.stringify(evt.data)}\n\n`);
}

function parsePositiveIntHeader(raw: string | string[] | undefined): number | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!/^[1-9]\d*$/.test(trimmed)) return null;
  const num = Number(trimmed);
  return Number.isSafeInteger(num) && num >= 1 ? num : null;
}

export function createApiRouter(deps: RoutesDeps): Router {
  const {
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
  } = deps;

  const router = express.Router();
  const originGuard = requireTrustedOrigin(config, ids, logger);

  const requireSessionAuth = async (
    req: Request,
    requireCsrf: boolean
  ): Promise<{ actor: Actor; csrfToken: string }> => {
    const cookie = getSessionCookie(req);
    if (!cookie) {
      throw new DomainError('UNAUTHENTICATED', 'Missing session cookie');
    }
    const session = await identityService.authenticateSession(cookie);
    if (requireCsrf) {
      validateCsrfHeader(req, session.csrfToken);
    }
    return session;
  };

  const requireBearerAuth = async (
    req: Request
  ): Promise<{ actor: Actor; twiggyContext: TwiggyContext }> => {
    const bearer = extractBearerToken(req.headers.authorization);
    const actor = await identityService.authenticateBearer(bearer);
    const twiggyContext = extractTwiggyContext(req, actor);
    const decision = toolLimiter.consume(`owner:${actor.owner}`);
    if (!decision.allowed) {
      throw new RateLimitExceededError(decision.retryAfterSec);
    }
    return { actor, twiggyContext };
  };

  const handleRoute = (
    fn: (req: Request, res: Response, traceId: string) => Promise<void>
  ) => {
    return (req: Request, res: Response, _next: NextFunction): void => {
      const traceId = getOrCreateTraceId(res, ids);
      void fn(req, res, traceId).catch((err: unknown) => {
        if (err instanceof RateLimitExceededError) {
          sendRateLimitResponse(res, err.retryAfterSec, traceId, logger);
          return;
        }
        sendErrorResponse(res, err, traceId, logger);
      });
    };
  };

  // Health probe
  router.get('/healthz', (_req: Request, res: Response) => {
    res.status(200).json({
      ok: true,
      mode: config.DATABASE_URL ? 'postgres' : 'offline',
      timestamp: clock.toISOString()
    });
  });

  // Public evaluation token issuance
  router.post(
    '/api/eval/token',
    originGuard,
    handleRoute(async (req, res, traceId) => {
      res.setHeader('Cache-Control', 'no-store');
      const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
      const decision = evalLimiter.consume(`ip:${hashIpForRateLimit(clientIp)}`);
      if (!decision.allowed) {
        sendRateLimitResponse(res, decision.retryAfterSec, traceId, logger);
        return;
      }
      const result = await ports.identity.issueEvaluation(req.body ?? {});
      res.status(200).json(result);
    })
  );

  // Session lifecycle & public auth metadata
  router.get(
    '/api/v1/auth/config',
    originGuard,
    (_req: Request, res: Response) => {
      const hasSupabase = Boolean(config.SUPABASE_URL && config.SUPABASE_ANON_KEY);
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json({
        mode: hasSupabase ? 'supabase' : 'local',
        supabaseUrl: hasSupabase ? config.SUPABASE_URL! : null,
        supabaseAnonKey: hasSupabase ? config.SUPABASE_ANON_KEY! : null,
        demoLoginEnabled: true
      });
    }
  );

  router.post(
    '/api/v1/session/demo',
    originGuard,
    handleRoute(async (req, res, traceId) => {
      res.setHeader('Cache-Control', 'no-store');
      const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
      const decision = evalLimiter.consume(`ip:${hashIpForRateLimit(clientIp)}`);
      if (!decision.allowed) {
        sendRateLimitResponse(res, decision.retryAfterSec, traceId, logger);
        return;
      }
      parseSchemaInput(EmptySchema, req.body ?? {});
      const { sessionCookie, csrfToken } = await identityService.issueDemoSession();
      res.setHeader('Set-Cookie', buildSessionSetCookieHeader(sessionCookie, config, req, false));
      res.setHeader('X-CSRF-Token', csrfToken);
      res.status(200).json({ authenticated: true });
    })
  );

  router.post(
    '/api/v1/session',
    originGuard,
    handleRoute(async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      parseSchemaInput(EmptySchema, req.body ?? {});
      const providerBearer = extractBearerToken(req.headers.authorization);
      const { sessionCookie, csrfToken } = await identityService.exchangeSession(providerBearer);
      res.setHeader('Set-Cookie', buildSessionSetCookieHeader(sessionCookie, config, req, false));
      res.setHeader('X-CSRF-Token', csrfToken);
      res.status(200).json({ authenticated: true });
    })
  );

  router.get(
    '/api/v1/session',
    originGuard,
    handleRoute(async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      const { csrfToken } = await requireSessionAuth(req, false);
      res.setHeader('X-CSRF-Token', csrfToken);
      res.status(200).json({ authenticated: true });
    })
  );

  router.delete(
    '/api/v1/session',
    originGuard,
    handleRoute(async (req, res) => {
      const { actor } = await requireSessionAuth(req, true);
      await identityService.revokeSession(actor);
      res.setHeader('Set-Cookie', buildSessionSetCookieHeader('', config, req, true));
      res.status(204).end();
    })
  );

  // Profile & credentials (browser session)
  router.get(
    '/api/v1/profile',
    originGuard,
    handleRoute(async (req, res) => {
      const { actor } = await requireSessionAuth(req, false);
      const profile = await ports.identity.getProfile(actor);
      res.status(200).json(profile);
    })
  );

  router.put(
    '/api/v1/profile',
    originGuard,
    handleRoute(async (req, res) => {
      const { actor } = await requireSessionAuth(req, true);
      const profile = await ports.identity.putProfile(actor, req.body ?? {});
      res.status(200).json(profile);
    })
  );

  router.post(
    '/api/v1/credentials',
    originGuard,
    handleRoute(async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      const { actor } = await requireSessionAuth(req, true);
      parseSchemaInput(EmptySchema, req.body ?? {});
      const credential = await ports.identity.createExternalCredential(actor);
      res.status(200).json(credential);
    })
  );

  router.delete(
    '/api/v1/credentials/:id',
    originGuard,
    handleRoute(async (req, res) => {
      const { actor } = await requireSessionAuth(req, true);
      await ports.identity.revokeCredential(actor, paramString(req.params.id));
      res.status(204).end();
    })
  );

  // Commerce HTTP routes (bearer only)
  router.post(
    '/api/v1/restaurants/search',
    originGuard,
    handleRoute(async (req, res) => {
      const { actor } = await requireBearerAuth(req);
      const input = parseSchemaInput(SearchSchema, req.body ?? {});
      const result = await ports.catalogue.searchRestaurants(actor, input);
      res.status(200).json(result);
    })
  );

  router.post(
    '/api/v1/restaurants/:id/menu',
    originGuard,
    handleRoute(async (req, res) => {
      const { actor } = await requireBearerAuth(req);
      const body = parseSchemaInput(MenuBodySchema, req.body ?? {});
      const result = await ports.catalogue.getMenu(actor, {
        ...body,
        restaurant_id: paramString(req.params.id)
      });
      res.status(200).json(result);
    })
  );

  router.get(
    '/api/v1/cart',
    originGuard,
    handleRoute(async (req, res) => {
      const { actor } = await requireBearerAuth(req);
      const cart = await ports.cart.viewCart(actor);
      res.status(200).json(cart);
    })
  );

  router.post(
    '/api/v1/cart/edits',
    originGuard,
    handleRoute(async (req, res) => {
      const { actor } = await requireBearerAuth(req);
      const headerKey = extractIdempotencyKey(req);
      const edit = parseSchemaInput(EditSchema, req.body);
      if (
        headerKey !== undefined &&
        edit.request_id !== undefined &&
        headerKey !== edit.request_id
      ) {
        throw new DomainError(
          'REQUEST_CONFLICT',
          'Idempotency-Key header conflicts with body request_id'
        );
      }
      const cart = await ports.cart.editCart(actor, edit, headerKey);
      res.status(200).json(cart);
    })
  );

  router.post(
    '/api/v1/previews',
    originGuard,
    handleRoute(async (req, res) => {
      const { actor, twiggyContext } = await requireBearerAuth(req);
      const effectiveActor =
        actor.channel === 'GENIE' &&
        actor.conversationId === undefined &&
        twiggyContext.conversationId !== undefined
          ? { ...actor, conversationId: twiggyContext.conversationId }
          : actor;
      const input = parseSchemaInput(PreviewSchema, req.body ?? {});
      const quote = await ports.checkout.previewOrder(effectiveActor, input);
      res.status(200).json(quote);
    })
  );

  router.post(
    '/api/v1/orders',
    originGuard,
    handleRoute(async (req, res) => {
      const { actor, twiggyContext } = await requireBearerAuth(req);
      const effectiveActor =
        actor.channel === 'GENIE' &&
        actor.conversationId === undefined &&
        twiggyContext.conversationId !== undefined
          ? { ...actor, conversationId: twiggyContext.conversationId }
          : actor;
      const headerKey = extractIdempotencyKey(req);
      const placeInput = parseSchemaInput(PlaceSchema, req.body);

      if (placeInput.action === 'STATUS') {
        if (headerKey !== undefined) {
          throw new DomainError(
            'INVALID_INPUT',
            'STATUS action does not accept an Idempotency-Key header'
          );
        }
      } else if (
        headerKey !== undefined &&
        placeInput.request_id !== undefined &&
        headerKey !== placeInput.request_id
      ) {
        throw new DomainError(
          'REQUEST_CONFLICT',
          'Idempotency-Key header conflicts with body request_id'
        );
      }

      const placeContext: {
        conversationId?: string;
        turnId?: string;
        questionId?: string;
        headerIdempotencyKey?: string;
      } = {};
      if (headerKey !== undefined) {
        placeContext.headerIdempotencyKey = headerKey;
      }
      if (actor.channel === 'GENIE') {
        if (twiggyContext.conversationId !== undefined) {
          placeContext.conversationId = twiggyContext.conversationId;
        }
        if (twiggyContext.turnId !== undefined) {
          placeContext.turnId = twiggyContext.turnId;
        }
        if (twiggyContext.questionId !== undefined) {
          placeContext.questionId = twiggyContext.questionId;
        }
      }

      const decision = await ports.checkout.placeOrder(
        effectiveActor,
        placeInput,
        Object.keys(placeContext).length > 0 ? placeContext : undefined
      );
      res.status(200).json(decision);
    })
  );

  router.get(
    '/api/v1/orders/:id',
    originGuard,
    handleRoute(async (req, res) => {
      const { actor } = await requireBearerAuth(req);
      const order = await ports.orders.trackOrder(actor, paramString(req.params.id));
      res.status(200).json(order);
    })
  );

  router.post(
    '/api/v1/orders/:id/cancel',
    originGuard,
    handleRoute(async (req, res) => {
      const { actor } = await requireBearerAuth(req);
      const headerKey = extractIdempotencyKey(req);
      const body = parseSchemaInput(CancelBodySchema, req.body ?? {});
      if (
        headerKey !== undefined &&
        body.request_id !== undefined &&
        headerKey !== body.request_id
      ) {
        throw new DomainError(
          'REQUEST_CONFLICT',
          'Idempotency-Key header conflicts with body request_id'
        );
      }
      const order = await ports.orders.cancelOrder(
        actor,
        paramString(req.params.id),
        body.request_id ?? headerKey
      );
      res.status(200).json(order);
    })
  );

  // Order SSE stream (cookie or bearer auth)
  router.get(
    '/api/v1/orders/:id/events',
    originGuard,
    handleRoute(async (req, res, traceId) => {
      let actor: Actor;
      let recheckCredential: () => Promise<Actor>;
      const authHeader = req.headers.authorization;
      if (typeof authHeader === 'string' && authHeader.trim().length > 0) {
        const bearer = extractBearerToken(authHeader);
        actor = await identityService.authenticateBearer(bearer);
        extractTwiggyContext(req, actor);
        recheckCredential = () => identityService.authenticateBearer(bearer);
      } else {
        const cookie = getSessionCookie(req);
        if (!cookie) {
          throw new DomainError('UNAUTHENTICATED', 'Missing session cookie');
        }
        const session = await identityService.authenticateSession(cookie);
        actor = session.actor;
        recheckCredential = async () => (await identityService.authenticateSession(cookie)).actor;
      }

      const orderId = paramString(req.params.id);
      const initialOrder = await ports.orders.trackOrder(actor, orderId);

      if (!streamTracker.tryAcquire(actor.owner)) {
        sendRateLimitResponse(res, 5, traceId, logger);
        return;
      }

      let closed = false;
      let pollTimer: ReturnType<typeof setTimeout> | undefined;
      let polling = false;

      const closeStream = (): void => {
        if (closed) return;
        closed = true;
        if (pollTimer !== undefined) {
          clearTimeout(pollTimer);
          pollTimer = undefined;
        }
        streamTracker.release(actor.owner);
        activeStreamClosers.delete(closeStream);
        if (!res.writableEnded) {
          res.end();
        }
      };

      activeStreamClosers.add(closeStream);
      req.on('close', closeStream);
      res.on('close', closeStream);

      res.status(200);
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders();

      let lastSentSeq = 0;
      let terminalReached = false;
      const rawLastId = req.headers['last-event-id'];
      const parsedLastId = parsePositiveIntHeader(rawLastId);

      if (parsedLastId !== null && parsedLastId <= initialOrder.seq) {
        lastSentSeq = parsedLastId;
        if (parsedLastId < initialOrder.seq) {
          const catchUp = await ports.orders.readEvents(actor, orderId, parsedLastId);
          const ordered = catchUp
            .filter((e) => e.data.seq > lastSentSeq)
            .sort((a, b) => a.data.seq - b.data.seq);

          const hasGap =
            ordered.length === 0 ||
            ordered[0]!.data.seq > parsedLastId + 1 ||
            ordered.at(-1)!.data.seq < initialOrder.seq;

          if (hasGap) {
            writeOrderSseEvent(res, { event: 'snapshot', data: initialOrder });
            lastSentSeq = initialOrder.seq;
            if (TERMINAL_ORDER_STATES.has(initialOrder.status)) {
              terminalReached = true;
            }
          } else {
            for (const evt of ordered) {
              if (evt.data.seq <= lastSentSeq) continue;
              writeOrderSseEvent(res, evt);
              lastSentSeq = evt.data.seq;
              if (TERMINAL_ORDER_STATES.has(evt.data.status)) {
                terminalReached = true;
                break;
              }
            }
          }
        } else if (TERMINAL_ORDER_STATES.has(initialOrder.status)) {
          terminalReached = true;
        }
      } else {
        writeOrderSseEvent(res, { event: 'snapshot', data: initialOrder });
        lastSentSeq = initialOrder.seq;
        if (TERMINAL_ORDER_STATES.has(initialOrder.status)) {
          terminalReached = true;
        }
      }

      if (terminalReached || closed) {
        closeStream();
        return;
      }

      const schedulePoll = (): void => {
        if (closed) return;
        pollTimer = setTimeout(() => {
          void pollOnce();
        }, limits.ssePollIntervalMs);
      };

      const pollOnce = async (): Promise<void> => {
        if (closed || polling) return;
        polling = true;
        try {
          const freshActor = await recheckCredential();
          if (closed || freshActor.owner !== actor.owner) {
            closeStream();
            return;
          }
          const events = await ports.orders.readEvents(freshActor, orderId, lastSentSeq);
          const fresh = events
            .filter((e) => e.data.seq > lastSentSeq)
            .sort((a, b) => a.data.seq - b.data.seq);

          for (const evt of fresh) {
            if (closed) return;
            if (evt.data.seq <= lastSentSeq) continue;
            if (evt.data.seq > lastSentSeq + 1) {
              const snap = await ports.orders.trackOrder(freshActor, orderId);
              if (closed) return;
              writeOrderSseEvent(res, { event: 'snapshot', data: snap });
              lastSentSeq = snap.seq;
              if (TERMINAL_ORDER_STATES.has(snap.status)) {
                closeStream();
                return;
              }
              break;
            }
            writeOrderSseEvent(res, evt);
            lastSentSeq = evt.data.seq;
            if (TERMINAL_ORDER_STATES.has(evt.data.status)) {
              closeStream();
              return;
            }
          }
        } catch {
          closeStream();
          return;
        } finally {
          polling = false;
        }
        schedulePoll();
      };

      schedulePoll();
    })
  );

  // Genie browser routes (cookie auth + CSRF on writes)
  router.post(
    '/api/v1/conversations',
    originGuard,
    handleRoute(async (req, res) => {
      const { actor } = await requireSessionAuth(req, true);
      parseSchemaInput(EmptySchema, req.body ?? {});
      const created = await ports.genie.createConversation(actor);
      res.status(200).json(created);
    })
  );

  router.get(
    '/api/v1/conversations/:id',
    originGuard,
    handleRoute(async (req, res) => {
      const { actor } = await requireSessionAuth(req, false);
      const conversation = await ports.genie.getConversation(actor, paramString(req.params.id));
      res.status(200).json(conversation);
    })
  );

  router.post(
    '/api/v1/conversations/:id/questions/:question_id/displayed',
    originGuard,
    handleRoute(async (req, res) => {
      const { actor } = await requireSessionAuth(req, true);
      parseSchemaInput(EmptySchema, req.body ?? {});
      const ack = await ports.genie.acknowledgeDisplayed(
        actor,
        paramString(req.params.id),
        paramString(req.params.question_id)
      );
      res.status(200).json(ack);
    })
  );

  router.post(
    '/api/v1/conversations/:id/turns',
    originGuard,
    handleRoute(async (req, res, traceId) => {
      const { actor } = await requireSessionAuth(req, true);
      const turn = parseSchemaInput(TurnSchema, req.body);
      // Keep repeated edits from spending the allowance for checkout approvals.
      const lane = 'text' in turn.input ? 'text'
        : ['SELECT', 'EDIT'].includes(turn.input.action) ? 'cart' : 'order';
      const decision = genieLimiter.consume(`owner:${actor.owner}:${lane}`);
      if (!decision.allowed) {
        sendRateLimitResponse(res, decision.retryAfterSec, traceId, logger);
        return;
      }

      let streamStarted = false;
      let streamedAny = false;
      const ensureSseHeaders = (): void => {
        if (streamStarted) return;
        streamStarted = true;
        res.status(200);
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Connection', 'keep-alive');
        res.flushHeaders();
      };

      try {
        const events = await ports.genie.submitTurn(actor, paramString(req.params.id), turn, (evt) => {
          streamedAny = true;
          if (res.writableEnded || res.destroyed) return;
          ensureSseHeaders();
          res.write(`data: ${JSON.stringify(evt)}\n\n`);
        });

        ensureSseHeaders();
        if (!streamedAny && !res.writableEnded && !res.destroyed) {
          for (const evt of events) {
            res.write(`data: ${JSON.stringify(evt)}\n\n`);
          }
        }
        if (!res.writableEnded) {
          res.end();
        }
      } catch (err) {
        if (!streamStarted && !res.headersSent) {
          throw err;
        }
        const { envelope } = toErrorEnvelope(err, traceId);
        if (!res.writableEnded && !res.destroyed) {
          res.write(
            `data: ${JSON.stringify({ turn_id: 'unknown', seq: 1, type: 'error', payload: envelope })}\n\n`
          );
          res.write(
            `data: ${JSON.stringify({ turn_id: 'unknown', seq: 2, type: 'done', payload: { status: 'failed' } })}\n\n`
          );
          res.end();
        }
      }
    })
  );

  return router;
}
