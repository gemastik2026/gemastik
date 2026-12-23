export class LeaseLostError extends Error {
  readonly retryable = false;

  constructor() {
    super("WORKER_LEASE_LOST");
    this.name = "LeaseLostError";
  }
}

export function leaseRenewed(result: unknown): boolean {
  if (result === true) return true;
  if (!Array.isArray(result) || result.length === 0) return false;
  const first: unknown = result[0];
  if (first === true) return true;
  if (typeof first === "object" && first !== null) {
    const values = Object.values(first as Record<string, unknown>);
    return values.length > 0 && values[0] === true;
  }
  return false;
}

export class LeaseHeartbeat {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private inFlight: Promise<void> | null = null;
  private readonly intervalMs: number;
  private readonly controller = new AbortController();
  lost = false;

  constructor(
    private readonly renew: () => Promise<boolean>,
    leaseSeconds: number,
    intervalMs?: number,
  ) {
    const leaseMs = Math.max(1, leaseSeconds) * 1000;
    this.intervalMs = Math.max(50, intervalMs ?? Math.floor(leaseMs / 3));
  }

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  start(): void {
    if (this.stopped || this.lost || this.timer) return;
    this.schedule();
  }

  private schedule(): void {
    if (this.stopped || this.lost) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.beat();
    }, this.intervalMs);
    this.timer.unref?.();
  }

  private markLost(): void {
    this.lost = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (!this.controller.signal.aborted) this.controller.abort(new LeaseLostError());
  }

  private async beat(): Promise<void> {
    if (this.stopped || this.lost) return;
    if (this.inFlight) {
      await this.inFlight;
      return;
    }
    this.inFlight = (async () => {
      try {
        const renewed = await this.renew();
        if (!renewed) this.markLost();
      } catch {
        this.markLost();
      }
    })().finally(() => {
      this.inFlight = null;
      if (!this.stopped && !this.lost) this.schedule();
    });
    await this.inFlight;
  }

  ensureOwned(): void {
    if (this.lost || this.controller.signal.aborted) throw new LeaseLostError();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.inFlight) await this.inFlight.catch(() => undefined);
  }
}
