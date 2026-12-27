import crypto from 'node:crypto';

export interface Clock {
  nowMs(): number;
  nowDate(): Date;
  toISOString(): string;
}

export class SystemClock implements Clock {
  nowMs(): number {
    return Date.now();
  }

  nowDate(): Date {
    return new Date(this.nowMs());
  }

  toISOString(): string {
    return this.nowDate().toISOString();
  }
}

export interface IdGenerator {
  nextId(prefix?: string): string;
  randomToken(bytes?: number): string;
}

export class CryptoIdGenerator implements IdGenerator {
  nextId(prefix?: string): string {
    const uuid = crypto.randomUUID();
    return prefix ? `${prefix}_${uuid}` : uuid;
  }

  randomToken(bytes = 32): string {
    return crypto.randomBytes(bytes).toString('base64url');
  }
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}
