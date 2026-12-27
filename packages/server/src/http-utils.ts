import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import {
  DomainError,
  sha256Hex,
  toErrorEnvelope,
  type Actor,
  type AppConfig,
  type IdGenerator,
  type Logger
} from '../../core/src/index.js';

export const SESSION_COOKIE_NAME = 'twiggy_session';

const LOCALHOST_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

export interface TwiggyContext {
  conversationId?: string;
  turnId?: string;
  questionId?: string;
}

export function getOrCreateTraceId(res: Response, ids: IdGenerator): string {
  const existing = res.locals.traceId as string | undefined;
  if (existing) {
    return existing;
  }
  const traceId = ids.nextId('tr');
  res.locals.traceId = traceId;
  return traceId;
}

export function paramString(value: string | string[] | undefined): string {
  if (Array.isArray(value)) {
    return value[0] ?? '';
  }
  return value ?? '';
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) {
    return out;
  }
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!name) continue;
    try {
      out[name] = decodeURIComponent(val);
    } catch {
      out[name] = val;
    }
  }
  return out;
}

export function getSessionCookie(req: Request): string | undefined {
  const cookies = parseCookies(req.headers.cookie);
  const val = cookies[SESSION_COOKIE_NAME];
  return val && val.length > 0 ? val : undefined;
}

export function extractBearerToken(authHeader: string | string[] | undefined): string {
  if (typeof authHeader !== 'string') {
    throw new DomainError('UNAUTHENTICATED', 'Missing Authorization bearer header');
  }
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  const token = match?.[1]?.trim();
  if (!token) {
    throw new DomainError('UNAUTHENTICATED', 'Invalid Authorization bearer header');
  }
  return token;
}

export function timingSafeEqualStrings(a: string, b: string): boolean {
  const digestA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const digestB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(digestA, digestB);
}

export function validateCsrfHeader(req: Request, expectedCsrfToken: string): void {
  const header = req.headers['x-csrf-token'];
  if (typeof header !== 'string' || header.length === 0) {
    throw new DomainError('FORBIDDEN_ORIGIN', 'Missing X-CSRF-Token header');
  }
  if (!timingSafeEqualStrings(header, expectedCsrfToken)) {
    throw new DomainError('FORBIDDEN_ORIGIN', 'Invalid X-CSRF-Token header');
  }
}

function getAllowedExactOrigins(config: AppConfig): Set<string> {
  const origins = new Set<string>();
  for (const raw of [config.PUBLIC_ORIGIN, config.MCP_ORIGIN]) {
    try {
      origins.add(new URL(raw).origin);
    } catch {
      // Ignore malformed config fallback
    }
  }
  return origins;
}

function isLocalhostAllowed(config: AppConfig): boolean {
  if (config.NODE_ENV !== 'production') {
    return true;
  }
  for (const raw of [config.PUBLIC_ORIGIN, config.MCP_ORIGIN]) {
    try {
      const host = new URL(raw).hostname.toLowerCase();
      if (LOCALHOST_HOSTNAMES.has(host)) {
        return true;
      }
    } catch {
      // Ignore
    }
  }
  return false;
}

export function isTrustedOrigin(originHeader: string | string[] | undefined, config: AppConfig): boolean {
  if (originHeader === undefined) {
    return true;
  }
  if (typeof originHeader !== 'string' || originHeader.trim().length === 0) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(originHeader);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }
  const exactOrigins = getAllowedExactOrigins(config);
  if (exactOrigins.has(parsed.origin)) {
    return true;
  }
  if (isLocalhostAllowed(config) && LOCALHOST_HOSTNAMES.has(parsed.hostname.toLowerCase())) {
    return true;
  }
  return false;
}

export function requireTrustedOrigin(config: AppConfig, ids: IdGenerator, logger: Logger) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!isTrustedOrigin(req.headers.origin, config)) {
      const traceId = getOrCreateTraceId(res, ids);
      sendErrorResponse(
        res,
        new DomainError('FORBIDDEN_ORIGIN', 'Untrusted request Origin'),
        traceId,
        logger
      );
      return;
    }
    next();
  };
}

export function extractIdempotencyKey(req: Request): string | undefined {
  const raw = req.headers['idempotency-key'];
  if (raw === undefined) {
    return undefined;
  }
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 128) {
    throw new DomainError(
      'INVALID_INPUT',
      'Idempotency-Key must be a nonempty string up to 128 characters'
    );
  }
  return raw;
}

export function extractTwiggyContext(req: Request, actor: Actor): TwiggyContext {
  const rawConv = req.headers['twiggy-conversation'];
  const rawTurn = req.headers['twiggy-turn'];
  const rawQuestion = req.headers['twiggy-question'];

  const hasAny = rawConv !== undefined || rawTurn !== undefined || rawQuestion !== undefined;
  if (actor.channel !== 'GENIE') {
    if (hasAny) {
      throw new DomainError(
        'FORBIDDEN_ORIGIN',
        'Twiggy-* context headers are forbidden for non-Genie callers'
      );
    }
    return {};
  }

  const readSingleHeader = (val: string | string[] | undefined, name: string): string | undefined => {
    if (val === undefined) return undefined;
    if (typeof val !== 'string' || val.trim().length === 0) {
      throw new DomainError('INVALID_INPUT', `${name} header must be a nonempty string`);
    }
    return val.trim();
  };

  const conversationId = readSingleHeader(rawConv, 'Twiggy-Conversation');
  const turnId = readSingleHeader(rawTurn, 'Twiggy-Turn');
  const questionId = readSingleHeader(rawQuestion, 'Twiggy-Question');

  if (
    conversationId !== undefined &&
    actor.conversationId !== undefined &&
    conversationId !== actor.conversationId
  ) {
    throw new DomainError(
      'FORBIDDEN_ORIGIN',
      'Twiggy-Conversation header does not match credential conversation'
    );
  }

  const ctx: TwiggyContext = {};
  if (conversationId !== undefined) ctx.conversationId = conversationId;
  if (turnId !== undefined) ctx.turnId = turnId;
  if (questionId !== undefined) ctx.questionId = questionId;
  return ctx;
}

export function parseSchemaInput<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const msg =
      parsed.error.issues
        .map((issue) => {
          const p = issue.path.map(String).join('.');
          return p ? `${p}: ${issue.message}` : issue.message;
        })
        .join('; ') || 'Invalid request input';
    throw new DomainError('INVALID_INPUT', msg);
  }
  return parsed.data;
}

export function sendErrorResponse(
  res: Response,
  err: unknown,
  traceId: string,
  logger: Logger
): void {
  const { status, envelope } = toErrorEnvelope(err, traceId);
  const logMeta = {
    traceId,
    data: {
      status,
      code: envelope.error.code,
      message: envelope.error.message
    }
  };
  if (status >= 500) {
    logger.error('http.error', logMeta);
  } else {
    logger.warn('http.rejected', logMeta);
  }
  if (!res.headersSent) {
    res.status(status).json(envelope);
  }
}

export function sendRateLimitResponse(
  res: Response,
  retryAfterSec: number,
  traceId: string,
  logger: Logger
): void {
  res.setHeader('Retry-After', String(retryAfterSec));
  sendErrorResponse(
    res,
    new DomainError('RATE_LIMITED', 'Rate limit exceeded'),
    traceId,
    logger
  );
}

export function buildSessionSetCookieHeader(
  sessionToken: string,
  config: AppConfig,
  req: Request,
  clear = false
): string {
  const isSecure = config.PUBLIC_ORIGIN.startsWith('https://') || req.secure;
  const parts = [
    `${SESSION_COOKIE_NAME}=${clear ? '' : encodeURIComponent(sessionToken)}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/'
  ];
  if (clear) {
    parts.push('Max-Age=0');
  }
  if (isSecure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function getAllowedHostnames(config: AppConfig): string[] {
  const hosts = new Set<string>(['127.0.0.1', 'localhost', '[::1]', config.HOST]);
  for (const raw of [config.PUBLIC_ORIGIN, config.MCP_ORIGIN]) {
    try {
      const hostname = new URL(raw).hostname;
      if (hostname) hosts.add(hostname);
    } catch {
      // Ignore
    }
  }
  return [...hosts];
}

export function getAllowedOriginHostnames(config: AppConfig): string[] {
  const hosts = new Set<string>(['127.0.0.1', 'localhost', '[::1]']);
  for (const raw of [config.PUBLIC_ORIGIN, config.MCP_ORIGIN]) {
    try {
      const hostname = new URL(raw).hostname;
      if (hostname) hosts.add(hostname);
    } catch {
      // Ignore
    }
  }
  return [...hosts];
}

export function hashIpForRateLimit(ip: string): string {
  return sha256Hex(ip).slice(0, 16);
}
