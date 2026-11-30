/**
 * Measures how long each stage of a request takes, so a slow answer can be
 * traced to retrieval, generation, the grounding check or a correction loop.
 */
export class StageTimer {
  private readonly start = performance.now();
  private last = this.start;
  private readonly stages = new Map<string, number>();

  /** Records the time since the previous mark under `name`. */
  mark(name: string): void {
    const now = performance.now();
    this.add(name, now - this.last);
    this.last = now;
  }

  /** Times one awaited call; repeated calls under the same name add up. */
  async time<T>(name: string, fn: () => Promise<T>): Promise<T> {
    const t = performance.now();
    try {
      return await fn();
    } finally {
      const now = performance.now();
      this.add(name, now - t);
      this.last = now;
    }
  }

  elapsed(): number {
    return Math.round(performance.now() - this.start);
  }

  summary(): string {
    const parts = [...this.stages].map(([k, v]) => `${k}=${Math.round(v)}ms`);
    return [...parts, `total=${this.elapsed()}ms`].join(" ");
  }

  private add(name: string, ms: number) {
    this.stages.set(name, (this.stages.get(name) ?? 0) + ms);
  }
}
