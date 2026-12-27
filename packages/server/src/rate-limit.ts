import type { Clock } from '../../core/src/index.js';

export interface RateLimitConfig {
  evalTokenPerMin?: number;
  toolCallsPerMin?: number;
  genieTurnsPerMin?: number;
  maxOrderStreamsPerOwner?: number;
  ssePollIntervalMs?: number;
}

export interface ResolvedRateLimits {
  evalTokenPerMin: number;
  toolCallsPerMin: number;
  genieTurnsPerMin: number;
  maxOrderStreamsPerOwner: number;
  ssePollIntervalMs: number;
}

export const DEFAULT_RATE_LIMITS: ResolvedRateLimits = {
  evalTokenPerMin: 60,
  toolCallsPerMin: 120,
  genieTurnsPerMin: 12,
  maxOrderStreamsPerOwner: 2,
  ssePollIntervalMs: 250
};

export function resolveRateLimits(overrides?: RateLimitConfig): ResolvedRateLimits {
  return {
    evalTokenPerMin: overrides?.evalTokenPerMin ?? DEFAULT_RATE_LIMITS.evalTokenPerMin,
    toolCallsPerMin: overrides?.toolCallsPerMin ?? DEFAULT_RATE_LIMITS.toolCallsPerMin,
    genieTurnsPerMin: overrides?.genieTurnsPerMin ?? DEFAULT_RATE_LIMITS.genieTurnsPerMin,
    maxOrderStreamsPerOwner:
      overrides?.maxOrderStreamsPerOwner ?? DEFAULT_RATE_LIMITS.maxOrderStreamsPerOwner,
    ssePollIntervalMs: overrides?.ssePollIntervalMs ?? DEFAULT_RATE_LIMITS.ssePollIntervalMs
  };
}

interface WindowBucket {
  count: number;
  resetAtMs: number;
}

export type RateLimitDecision =
  | { allowed: true }
  | { allowed: false; retryAfterSec: number };

/**
 * Deterministic fixed-window rate limiter backed by the injected Clock.
 */
export class FixedWindowLimiter {
  private readonly buckets = new Map<string, WindowBucket>();
  private readonly windowMs: number;
  private readonly limit: number;
  private readonly clock: Clock;

  constructor(limit: number, clock: Clock, windowMs = 60_000) {
    this.limit = limit;
    this.clock = clock;
    this.windowMs = windowMs;
  }

  consume(key: string): RateLimitDecision {
    const nowMs = this.clock.nowMs();
    if (this.buckets.size > 1000) {
      for (const [k, bucket] of this.buckets.entries()) {
        if (nowMs >= bucket.resetAtMs) {
          this.buckets.delete(k);
        }
      }
    }

    const existing = this.buckets.get(key);
    if (!existing || nowMs >= existing.resetAtMs) {
      if (this.limit <= 0) {
        return { allowed: false, retryAfterSec: Math.max(1, Math.ceil(this.windowMs / 1000)) };
      }
      this.buckets.set(key, { count: 1, resetAtMs: nowMs + this.windowMs });
      return { allowed: true };
    }

    if (existing.count >= this.limit) {
      const retryAfterSec = Math.max(1, Math.ceil((existing.resetAtMs - nowMs) / 1000));
      return { allowed: false, retryAfterSec };
    }

    existing.count += 1;
    return { allowed: true };
  }
}

/**
 * Tracks concurrent active SSE streams per owner.
 */
export class ActiveStreamTracker {
  private readonly activeCounts = new Map<string, number>();
  private readonly maxPerOwner: number;

  constructor(maxPerOwner: number) {
    this.maxPerOwner = maxPerOwner;
  }

  tryAcquire(owner: string): boolean {
    const current = this.activeCounts.get(owner) ?? 0;
    if (current >= this.maxPerOwner) {
      return false;
    }
    this.activeCounts.set(owner, current + 1);
    return true;
  }

  release(owner: string): void {
    const current = this.activeCounts.get(owner) ?? 0;
    if (current <= 1) {
      this.activeCounts.delete(owner);
    } else {
      this.activeCounts.set(owner, current - 1);
    }
  }
}
