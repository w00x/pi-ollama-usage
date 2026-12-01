/**
 * Deterministic clock + registry-based timers for controller tests.
 * No real waiting: time moves only through `advance()`.
 */

export interface ManualTimerRegistry {
  readonly clock: { now(): number };
  readonly timers: {
    setInterval(callback: () => void, intervalMs: number): unknown;
    setTimeout(callback: () => void, timeoutMs: number): unknown;
    clearInterval(id: unknown): void;
    clearTimeout(id: unknown): void;
  };
  /** Moves the clock and fires due callbacks in time order, including chained ones. */
  advance(ms: number): void;
  /** Number of pending (not fired/cleared) timers. */
  pendingCount(): number;
  /** All active timer ids. */
  pendingIds(): number[];
}

interface ManualTimer {
  id: number;
  kind: "interval" | "timeout";
  ms: number;
  nextAt: number;
  callback: () => void;
}

export function createManualClock(startMs = 1_700_000_000_000): ManualTimerRegistry {
  let current = startMs;
  let idCounter = 0;
  const timers = new Map<number, ManualTimer>();

  const registry: ManualTimerRegistry = {
    clock: { now: () => current + 0 },
    timers: {
      setInterval(callback, intervalMs) {
        const id = ++idCounter;
        timers.set(id, { id, kind: "interval", ms: intervalMs, nextAt: current + intervalMs, callback });
        return id;
      },
      setTimeout(callback, timeoutMs) {
        const id = ++idCounter;
        timers.set(id, { id, kind: "timeout", ms: timeoutMs, nextAt: current + timeoutMs, callback });
        return id;
      },
      clearInterval(id) {
        timers.delete(id as number);
      },
      clearTimeout(id) {
        timers.delete(id as number);
      },
    },
    advance(ms) {
      const end = current + ms;
      for (;;) {
        let nextId: number | null = null;
        let nextAt = Number.POSITIVE_INFINITY;
        for (const timer of timers.values()) {
          if (timer.nextAt < nextAt) {
            nextAt = timer.nextAt;
            nextId = timer.id;
          }
        }
        if (nextId === null || nextAt > end) break;
        const timer = timers.get(nextId);
        if (timer === undefined) continue;
        current = nextAt; // jump the clock to the callback instant
        if (timer.kind === "timeout") {
          timers.delete(timer.id);
        } else {
          timer.nextAt = nextAt + timer.ms;
        }
        timer.callback();
      }
      current = end;
    },
    pendingCount: () => timers.size,
    pendingIds: () => [...timers.keys()],
  };
  return registry;
}

/* ------------------------------------------------------------------ *
 * Shared fixtures (no real credentials, SRS RNF-OU-SEC-01)
 * ------------------------------------------------------------------ */

export const FAKE_API_KEY = "fake-key-for-tests";

export const VALID_BALANCE_PAYLOAD = {
  included: {
    balance_usd: 72.5,
    allowance_usd: 100,
    period: {
      from: "2026-09-15T09:30:00Z",
      until: "2026-10-15T09:30:00Z",
    },
  },
  purchased: {
    balance_usd: 25,
  },
};

export function jsonPayload(overrides: Record<string, unknown> = {}): unknown {
  const cloned = JSON.parse(JSON.stringify(VALID_BALANCE_PAYLOAD)) as Record<string, unknown>;
  return { ...cloned, ...overrides };
}

/** Resolvable promise handed out through a deferred. */
export function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Drains pending microtasks so async chains (fetch → json → normalize) settle. */
export async function settle(hops = 100): Promise<void> {
  for (let i = 0; i < hops; i++) await Promise.resolve();
}
