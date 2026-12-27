export type FaultMode =
  | 'DB_LOCK_TIMEOUT'
  | 'DB_SERIALIZATION_FAILURE'
  | 'LOST_COMMIT_REPLY'
  | 'PRE_DISPATCH_CRASH'
  | 'LOST_MEMORY_CHALLENGE'
  | 'MCP_TIMEOUT'
  | 'MODEL_RATE_LIMIT'
  | 'SIMULATOR_STALLED';

export class InjectedFaultError extends Error {
  readonly mode: FaultMode;
  readonly retryable: boolean;

  constructor(mode: FaultMode, message?: string) {
    super(message ?? `Injected fault: ${mode}`);
    this.name = 'InjectedFaultError';
    this.mode = mode;
    this.retryable =
      mode === 'DB_SERIALIZATION_FAILURE' ||
      mode === 'MCP_TIMEOUT' ||
      mode === 'MODEL_RATE_LIMIT';
  }
}

export class FaultInjector {
  private readonly armed = new Map<string, FaultMode>();

  arm(target: string, mode: FaultMode): void {
    this.armed.set(target, mode);
  }

  consume(target: string): FaultMode | undefined {
    const mode = this.armed.get(target);
    if (mode !== undefined) {
      this.armed.delete(target);
    }
    return mode;
  }

  maybeThrow(target: string): void {
    const mode = this.consume(target);
    if (mode !== undefined) {
      throw new InjectedFaultError(mode);
    }
  }

  clear(): void {
    this.armed.clear();
  }
}
