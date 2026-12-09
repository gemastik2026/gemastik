export type HostnameLimiter = {
  withPermit<T>(hostname: string, operation: () => Promise<T>): Promise<T>;
};

type Entry = {
  active: number;
  queue: Array<{ resolve: () => void; reject: (reason: unknown) => void }>;
  lastStart: number;
};

const STALE_MS = 60_000;

export function createHostnameLimiter(input: {
  maxActivePerHostname: number;
  minimumStartIntervalMs: number;
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
}): HostnameLimiter {
  const maxActive = input.maxActivePerHostname;
  const minInterval = input.minimumStartIntervalMs;
  const nowFn = input.now ?? (() => Date.now());
  const waitFn = input.wait ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const state = new Map<string, Entry>();

  function sweep(): void {
    const now = nowFn();
    for (const [hostname, entry] of state) {
      if (entry.active === 0 && entry.queue.length === 0 && now - entry.lastStart > STALE_MS) {
        state.delete(hostname);
      }
    }
  }

  function scheduleNext(hostname: string, entry: Entry): void {
    if (entry.queue.length === 0) return;
    const elapsed = nowFn() - entry.lastStart;
    const delay = elapsed < minInterval ? minInterval - elapsed : 0;
    const run = () => {
      const next = entry.queue.shift();
      if (!next) return;
      entry.active++;
      entry.lastStart = nowFn();
      next.resolve();
    };
    if (delay > 0) {
      void waitFn(delay).then(run);
    } else {
      run();
    }
  }

  async function acquire(hostname: string): Promise<void> {
    sweep();
    let entry = state.get(hostname);
    if (!entry) {
      entry = { active: 1, queue: [], lastStart: nowFn() };
      state.set(hostname, entry);
      return;
    }
    if (entry.active < maxActive && nowFn() - entry.lastStart >= minInterval) {
      entry.active++;
      entry.lastStart = nowFn();
      return;
    }
    const queued = new Promise<void>((resolve, reject) => {
      entry.queue.push({ resolve, reject });
    });
    if (entry.active === 0) {
      scheduleNext(hostname, entry);
    }
    return queued;
  }

  function release(hostname: string): void {
    const entry = state.get(hostname);
    if (!entry) return;
    entry.active--;
    scheduleNext(hostname, entry);
  }

  return {
    async withPermit<T>(hostname: string, operation: () => Promise<T>): Promise<T> {
      await acquire(hostname);
      try {
        return await operation();
      } finally {
        release(hostname);
      }
    },
  };
}
