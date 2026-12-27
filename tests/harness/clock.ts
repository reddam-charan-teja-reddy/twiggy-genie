import type { Clock } from '../../packages/core/src/index.js';

export class FakeClock implements Clock {
  private currentMs: number;

  constructor(initialIso = '2026-12-26T12:00:00.000Z') {
    const parsed = Date.parse(initialIso);
    if (!Number.isFinite(parsed)) {
      throw new Error(`Invalid initial ISO timestamp: ${initialIso}`);
    }
    this.currentMs = parsed;
  }

  now(): Date {
    return new Date(this.currentMs);
  }

  nowDate(): Date {
    return this.now();
  }

  nowMs(): number {
    return this.currentMs;
  }

  toISOString(): string {
    return new Date(this.currentMs).toISOString();
  }

  advanceMs(ms: number): Date {
    if (ms < 0 || !Number.isFinite(ms)) {
      throw new Error(`FakeClock cannot advance by invalid delta: ${ms}`);
    }
    this.currentMs += ms;
    return this.now();
  }

  advanceSeconds(seconds: number): Date {
    return this.advanceMs(seconds * 1000);
  }

  advanceMinutes(minutes: number): Date {
    return this.advanceMs(minutes * 60_000);
  }

  setIso(iso: string): void {
    const parsed = Date.parse(iso);
    if (!Number.isFinite(parsed)) {
      throw new Error(`Invalid ISO timestamp: ${iso}`);
    }
    this.currentMs = parsed;
  }
}
