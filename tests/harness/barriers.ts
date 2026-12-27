export class ConcurrencyBarrier {
  private readonly parties: number;
  private arrived = 0;
  private release!: () => void;
  private readonly gate: Promise<void>;

  constructor(parties: number) {
    if (!Number.isInteger(parties) || parties < 1) {
      throw new Error(`Invalid barrier parties: ${parties}`);
    }
    this.parties = parties;
    this.gate = new Promise<void>((resolve) => {
      this.release = resolve;
    });
  }

  async wait(): Promise<void> {
    this.arrived += 1;
    if (this.arrived >= this.parties) {
      this.release();
    }
    return this.gate;
  }
}

export async function runBarrierRace<T>(
  iterations: number,
  buildParticipants: (iteration: number, barrier: ConcurrencyBarrier) => Array<() => Promise<T>>
): Promise<Array<Array<PromiseSettledResult<T>>>> {
  const outcomes: Array<Array<PromiseSettledResult<T>>> = [];
  for (let i = 0; i < iterations; i += 1) {
    const tasks = buildParticipants(i, new ConcurrencyBarrier(2));
    const settled = await Promise.allSettled(tasks.map((fn) => fn()));
    outcomes.push(settled);
  }
  return outcomes;
}
