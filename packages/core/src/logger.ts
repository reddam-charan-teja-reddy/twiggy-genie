import { SystemClock, type Clock } from './clock.js';

const REDACTED_KEYS = new Set([
  'token',
  'bearer',
  'authorization',
  'cookie',
  'set-cookie',
  'x-csrf-token',
  'csrf_token',
  'confirmation_id',
  'challenge',
  'challenge_digest',
  'digest',
  'password',
  'secret',
  'api_key',
  'gemini_api_key',
  'address',
  'address_label',
  'input_text',
  'raw_text',
  'user_text'
]);

export function redactValue(value: unknown, depth = 0): unknown {
  if (depth > 8) return '[TRUNCATED]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    if (value.toLowerCase().startsWith('bearer ')) {
      return '[REDACTED_BEARER]';
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (REDACTED_KEYS.has(k.toLowerCase())) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactValue(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

export interface LogEntry {
  level: 'info' | 'warn' | 'error';
  event: string;
  traceId?: string;
  owner?: string;
  data?: Record<string, unknown>;
  timestamp: string;
}

export interface Logger {
  info(event: string, meta?: { traceId?: string; owner?: string; data?: Record<string, unknown> }): void;
  warn(event: string, meta?: { traceId?: string; owner?: string; data?: Record<string, unknown> }): void;
  error(event: string, meta?: { traceId?: string; owner?: string; data?: Record<string, unknown> }): void;
}

export class StructuredLogger implements Logger {
  constructor(
    private readonly sink: (entry: LogEntry) => void = () => undefined,
    private readonly clock: Clock = new SystemClock()
  ) {}

  private emit(
    level: LogEntry['level'],
    event: string,
    meta?: { traceId?: string; owner?: string; data?: Record<string, unknown> }
  ): void {
    const entry: LogEntry = {
      level,
      event,
      timestamp: this.clock.toISOString()
    };
    if (meta?.traceId !== undefined) entry.traceId = meta.traceId;
    if (meta?.owner !== undefined) entry.owner = meta.owner;
    if (meta?.data !== undefined) entry.data = redactValue(meta.data) as Record<string, unknown>;
    this.sink(entry);
  }

  info(event: string, meta?: { traceId?: string; owner?: string; data?: Record<string, unknown> }): void {
    this.emit('info', event, meta);
  }

  warn(event: string, meta?: { traceId?: string; owner?: string; data?: Record<string, unknown> }): void {
    this.emit('warn', event, meta);
  }

  error(event: string, meta?: { traceId?: string; owner?: string; data?: Record<string, unknown> }): void {
    this.emit('error', event, meta);
  }
}
