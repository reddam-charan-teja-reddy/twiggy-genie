export class DeterministicIds {
  private counters = new Map<string, number>();

  next(prefix: string): string {
    const n = (this.counters.get(prefix) ?? 0) + 1;
    this.counters.set(prefix, n);
    return `${prefix}_${String(n).padStart(4, '0')}`;
  }

  uuid(index: number): string {
    const hex = index.toString(16).padStart(12, '0');
    return `00000000-0000-4000-8000-${hex}`;
  }

  reset(): void {
    this.counters.clear();
  }
}
