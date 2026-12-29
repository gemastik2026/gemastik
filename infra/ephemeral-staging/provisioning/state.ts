import { randomBytes } from "node:crypto";

const MAX_TTL_MS = 60 * 60 * 1000;

export interface StateStoreOptions {
  readonly ttlMs?: number;
  readonly now?: () => number;
  readonly randomBytesImpl?: (size: number) => Buffer;
}

export interface StateStore {
  issue(appId: unknown): string;
  consume(state: unknown): string;
  invalidate(appId: string): void;
  readonly size: number;
}

interface StateEntry {
  readonly appId: string;
  readonly expiresAt: number;
}

export function createStateStore({
  ttlMs = MAX_TTL_MS,
  now = () => Date.now(),
  randomBytesImpl = randomBytes,
}: StateStoreOptions = {}): StateStore {
  if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0 || ttlMs > MAX_TTL_MS) {
    throw new Error("TTL state harus 1 ms sampai 1 jam");
  }
  const entries = new Map<string, StateEntry>();
  const appStates = new Map<string, string>();

  function purgeExpired(time: number): void {
    for (const [state, entry] of entries) {
      if (entry.expiresAt <= time) {
        entries.delete(state);
        if (appStates.get(entry.appId) === state) appStates.delete(entry.appId);
      }
    }
  }

  function issue(appId: unknown): string {
    if (typeof appId !== "string" || appId.length === 0) {
      throw new Error("appId state wajib diisi");
    }
    const time = now();
    purgeExpired(time);
    const previous = appStates.get(appId);
    if (previous !== undefined) {
      entries.delete(previous);
      appStates.delete(appId);
    }
    let state: string;
    do {
      state = randomBytesImpl(32).toString("base64url");
    } while (entries.has(state));
    if (!/^[A-Za-z0-9_-]{43}$/.test(state)) {
      throw new Error("State acak tidak memenuhi panjang minimum");
    }
    entries.set(state, { appId, expiresAt: time + ttlMs });
    appStates.set(appId, state);
    return state;
  }

  function consume(state: unknown): string {
    if (typeof state !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(state)) {
      throw new Error("State CSRF tidak valid");
    }
    const entry = entries.get(state);
    if (!entry) throw new Error("State CSRF tidak dikenal atau sudah dipakai");
    entries.delete(state);
    if (appStates.get(entry.appId) === state) appStates.delete(entry.appId);
    if (entry.expiresAt <= now()) throw new Error("State CSRF kedaluwarsa");
    return entry.appId;
  }

  function invalidate(appId: string): void {
    const state = appStates.get(appId);
    if (state === undefined) return;
    entries.delete(state);
    appStates.delete(appId);
  }

  return {
    issue,
    consume,
    invalidate,
    get size(): number {
      purgeExpired(now());
      return entries.size;
    },
  };
}
