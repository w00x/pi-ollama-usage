/**
 * Controller tests: polling session, single-flight, cache/stale, rate-limit,
 * hard-error suspension and lifecycle (SRS RF-OU-POLL-01/02/03/04,
 * RF-OU-CFG-01, RF-OU-API-03, RF-OU-LIFE-01). Covers acceptance criteria
 * 2, 5, 6 and 7.
 */

import { describe, expect, it, vi } from "vitest";
import {
  OllamaUsageController,
  POLL_INTERVAL_MS,
  RENDER_INTERVAL_MS,
  type BalanceClient,
} from "../src/controller.ts";
import { OllamaUsageError } from "../src/types.ts";
import type { UsageSnapshot } from "../src/types.ts";
import { FAKE_API_KEY, createManualClock, deferred, settle as settleMicrotasks } from "./helpers/clock.ts";

const T0 = 1_700_000_000_000;
const settle: () => Promise<void> = settleMicrotasks;
const READY_RE = /^Ollama · Plan 27\.5% /;
const STALE_RE = /^Ollama ⚠ Plan 27\.5% /;

function makeSnapshot(
  overrides: Partial<{ balance: number; allowance: number; purchased: number; now: number; endsInMs: number }> = {},
): UsageSnapshot {
  const balance = overrides.balance ?? 72.5;
  const allowance = overrides.allowance ?? 100;
  const now = overrides.now ?? T0;
  const purchased = overrides.purchased ?? 25;
  const endsInMs = overrides.endsInMs ?? 29 * 86_400_000 + 12 * 3_600_000; // "29d 12h" at T0
  const used = Math.max(0, allowance - balance);
  return {
    period: {
      used_usd: used,
      used_percent: allowance > 0 ? Math.min(100, Math.max(0, (used / allowance) * 100)) : null,
      starts_at: now - 3_600_000,
      ends_at: now + endsInMs,
    },
    credits: { included_usd: balance, purchased_usd: purchased, total_usd: balance + purchased },
    fetched_at: now,
  };
}

interface Harness {
  settle: () => Promise<void>;
  clock: ReturnType<typeof createManualClock>;
  client: { getBalance: ReturnType<typeof vi.fn> };
  publish: { lines: Array<string | undefined>; fn: (line: string | undefined) => void };
  getApiKey: ReturnType<typeof vi.fn>;
  controller: OllamaUsageController;
}

interface HarnessOptions {
  key?: string | undefined;
}

function createHarness(options: HarnessOptions = {}): Harness {
  const key = "key" in options ? options.key : FAKE_API_KEY;
  const clock = createManualClock(T0);
  const client = {
    getBalance: vi.fn<(apiKey: string, signal: AbortSignal) => Promise<UsageSnapshot>>(),
  };
  const publish = {
    lines: [] as Array<string | undefined>,
    fn(line: string | undefined) {
      publish.lines.push(line);
    },
  };
  const getApiKey = vi.fn<() => string | undefined>(() => key);
  const controller = new OllamaUsageController({
    client: client as unknown as BalanceClient,
    now: clock.clock.now,
    getApiKey,
    publish: publish.fn,
    timers: clock.timers,
  });
  return { settle, clock, client, publish, getApiKey, controller };
}

describe("startup and periodic refresh (RF-OU-POLL-01)", () => {
  it("publishes cargando, fetches immediately and renders the ready line", async () => {
    const h = createHarness();
    h.client.getBalance.mockResolvedValue(makeSnapshot());

    h.controller.start();
    expect(h.publish.lines[0]).toBe("Ollama · cargando…");

    await settle();
    expect(h.client.getBalance).toHaveBeenCalledTimes(1);
    expect(h.client.getBalance.mock.calls[0]?.[0]).toBe(FAKE_API_KEY);
    expect(h.publish.lines.at(-1)).toBe("Ollama · Plan 27.5% ↻29d 12h · $97.50");
    expect(h.controller.isActive()).toBe(true);
    expect(h.clock.pendingCount()).toBe(2); // poll (60 s) + render (30 s)
  });

  it("issues one read per 60 s tick without overlapping a slow request", async () => {
    const h = createHarness();
    const first = deferred<UsageSnapshot>();
    h.client.getBalance.mockImplementationOnce(() => first.promise);

    h.controller.start();
    await settle();
    expect(h.client.getBalance).toHaveBeenCalledTimes(1);

    // A tick arrives while the first request is still in flight: it must not stack.
    h.clock.advance(POLL_INTERVAL_MS);
    expect(h.client.getBalance).toHaveBeenCalledTimes(1);

    first.resolve(makeSnapshot());
    await settle();
    expect(h.publish.lines.at(-1)).toMatch(READY_RE);

    // The next tick runs a fresh request.
    h.client.getBalance.mockResolvedValue(makeSnapshot());
    h.clock.advance(POLL_INTERVAL_MS);
    await settle();
    expect(h.client.getBalance).toHaveBeenCalledTimes(2);
  });
});

describe("countdown without network (RF-OU-POLL-02, CA-2)", () => {
  it("render ticks refresh the countdown while requests stay blocked", async () => {
    const h = createHarness();
    // Period ends exactly 134 minutes after T0 → first render shows 2h 14m.
    h.client.getBalance
      .mockResolvedValueOnce(makeSnapshot({ endsInMs: 134 * 60_000 }))
      .mockRejectedValueOnce(new OllamaUsageError("rate_limited", "limited", { retryAfterMs: 3_600_000 }));

    h.controller.start();
    await settle();
    expect(h.publish.lines.at(-1)).toBe("Ollama · Plan 27.5% ↻2h 14m · $97.50");
    expect(h.client.getBalance).toHaveBeenCalledTimes(1);

    // Poll tick at +60 s hits the 429 (second call) and keeps data as stale.
    h.clock.advance(POLL_INTERVAL_MS);
    await settle();
    expect(h.client.getBalance).toHaveBeenCalledTimes(2);
    expect(h.publish.lines.at(-1)).toBe("Ollama ⚠ Plan 27.5% ↻2h 13m · $97.50");

    // Render-only ticks (30 s each) decrease the countdown with zero requests.
    h.clock.advance(RENDER_INTERVAL_MS);
    h.clock.advance(RENDER_INTERVAL_MS); // +90 s → ceil keeps 2h 13m
    h.clock.advance(RENDER_INTERVAL_MS); // +120 s → 2h 12m
    await settle();
    expect(h.client.getBalance).toHaveBeenCalledTimes(2);
    expect(h.publish.lines.at(-1)).toBe("Ollama ⚠ Plan 27.5% ↻2h 12m · $97.50");
  });
});

describe("missing credential (RF-OU-CFG-01)", () => {
  it("shows sin API key, starts no timers and performs no requests", async () => {
    const h = createHarness({ key: undefined });
    h.controller.start();
    await settle();

    expect(h.publish.lines).toEqual(["Ollama · sin API key"]);
    expect(h.client.getBalance).not.toHaveBeenCalled();
    expect(h.clock.pendingCount()).toBe(0);
  });

  it("allows a later manual refresh once the key is available", async () => {
    const h = createHarness({ key: undefined });
    h.controller.start();
    await settle();

    h.getApiKey.mockReturnValue(FAKE_API_KEY);
    h.client.getBalance.mockResolvedValue(makeSnapshot());
    const outcome = await h.controller.refreshManual();
    await settle();

    expect(outcome).toEqual({ outcome: "done" });
    expect(h.client.getBalance).toHaveBeenCalledTimes(1);
    expect(h.publish.lines.at(-1)).toMatch(READY_RE);
    expect(h.clock.pendingCount()).toBe(2); // the polling session has begun
  });
});

describe("rate limiting (RF-OU-POLL-03, CA-6)", () => {
  it("blocks requests for the full Retry-After window, including manual refresh", async () => {
    const h = createHarness();
    h.client.getBalance
      .mockResolvedValueOnce(makeSnapshot())
      .mockRejectedValueOnce(
        new OllamaUsageError("rate_limited", "balance rate limited", { retryAfterMs: 120_000 }),
      )
      .mockResolvedValue(makeSnapshot());

    h.controller.start();
    await settle();
    expect(h.client.getBalance).toHaveBeenCalledTimes(1);
    expect(h.publish.lines.at(-1)).toMatch(READY_RE);

    // Poll tick at +60 s gets the 429; the block lasts until +180 s.
    h.clock.advance(POLL_INTERVAL_MS);
    await settle();
    expect(h.client.getBalance).toHaveBeenCalledTimes(2);
    expect(h.publish.lines.at(-1)).toMatch(STALE_RE);

    // Manual refresh inside the block is refused without a request.
    const blocked = await h.controller.refreshManual();
    expect(blocked).toMatchObject({ outcome: "rate_limited" });
    expect(blocked).toMatchObject({ outcome: "rate_limited", waitMs: 120_000 });
    expect(h.client.getBalance).toHaveBeenCalledTimes(2);

    // A tick inside the block is skipped (window not yet elapsed).
    h.clock.advance(POLL_INTERVAL_MS);
    await settle();
    expect(h.client.getBalance).toHaveBeenCalledTimes(2);

    // Once the Retry-After window elapses, the automatic cycle resumes.
    h.clock.advance(POLL_INTERVAL_MS);
    await settle();
    expect(h.client.getBalance).toHaveBeenCalledTimes(3);
    expect(h.publish.lines.at(-1)).toMatch(READY_RE);
  });

  it("falls back to 60 s when Retry-After is missing", async () => {
    const h = createHarness();
    h.client.getBalance.mockRejectedValueOnce(new OllamaUsageError("rate_limited", "no header"));

    h.controller.start();
    await settle();
    expect(h.client.getBalance).toHaveBeenCalledTimes(1);
    expect(h.publish.lines.at(-1)).toBe("Ollama · error límite");

    h.client.getBalance.mockResolvedValue(makeSnapshot());
    h.clock.advance(POLL_INTERVAL_MS - 1_000); // still inside the 60 s fallback
    await settle();
    expect(h.client.getBalance).toHaveBeenCalledTimes(1);

    h.clock.advance(1_000); // the fallback window completes
    await settle();
    expect(h.client.getBalance).toHaveBeenCalledTimes(2);
  });
});

describe("failures and stale data (RF-OU-POLL-04, CA-5)", () => {
  it("keeps the last valid reading and marks it stale after a network failure", async () => {
    const h = createHarness();
    h.client.getBalance.mockResolvedValueOnce(makeSnapshot());

    h.controller.start();
    await settle();
    expect(h.publish.lines.at(-1)).toMatch(READY_RE);

    h.client.getBalance.mockRejectedValueOnce(new OllamaUsageError("network", "timeout"));
    h.clock.advance(POLL_INTERVAL_MS);
    await settle();
    expect(h.publish.lines.at(-1)).toMatch(STALE_RE);
    expect(h.publish.lines.at(-1)).toContain("$97.50");

    // Recovery on the next cycle without reloading Pi.
    h.client.getBalance.mockResolvedValue(makeSnapshot());
    h.clock.advance(POLL_INTERVAL_MS);
    await settle();
    expect(h.publish.lines.at(-1)).toMatch(READY_RE);
    expect(h.controller.getLastError()).toBeNull();
  });

  it("shows the brief error when there is no previous reading", async () => {
    const h = createHarness();
    h.client.getBalance.mockRejectedValueOnce(new OllamaUsageError("unavailable", "503"));

    h.controller.start();
    await settle();
    expect(h.publish.lines).toEqual(["Ollama · cargando…", "Ollama · error servicio"]);

    // A later success recovers the ready state.
    h.client.getBalance.mockResolvedValue(makeSnapshot());
    h.clock.advance(POLL_INTERVAL_MS);
    await settle();
    expect(h.publish.lines.at(-1)).toMatch(READY_RE);
  });

  it("marks invalid_response as stale without replacing the snapshot", async () => {
    const h = createHarness();
    h.client.getBalance.mockResolvedValueOnce(makeSnapshot());

    h.controller.start();
    await settle();

    h.client.getBalance.mockRejectedValueOnce(new OllamaUsageError("invalid_response", "bad contract"));
    h.clock.advance(POLL_INTERVAL_MS);
    await settle();

    expect(h.publish.lines.at(-1)).toMatch(STALE_RE);
    expect(h.controller.getSnapshot()?.credits.total_usd).toBeCloseTo(97.5, 10);
  });

  it("stops the automatic loop after 401, but manual refresh can retry", async () => {
    const h = createHarness();
    h.client.getBalance.mockRejectedValueOnce(new OllamaUsageError("unauthorized", "401"));

    h.controller.start();
    await settle();
    expect(h.publish.lines.at(-1)).toBe("Ollama · error auth");
    expect(h.client.getBalance).toHaveBeenCalledTimes(1);
    expect(h.clock.pendingCount()).toBe(1); // only the render timer remains

    // The automatic loop must not retry auth failures.
    h.clock.advance(2 * POLL_INTERVAL_MS);
    await settle();
    expect(h.client.getBalance).toHaveBeenCalledTimes(1);

    // Manual refresh performs a single new attempt and succeeds.
    h.client.getBalance.mockResolvedValue(makeSnapshot());
    const outcome = await h.controller.refreshManual();
    await settle();
    expect(outcome).toEqual({ outcome: "done" });
    expect(h.client.getBalance).toHaveBeenCalledTimes(2);
    expect(h.publish.lines.at(-1)).toMatch(READY_RE);
    expect(h.clock.pendingCount()).toBe(2); // polling restored

    // The loop stays healthy afterwards.
    h.client.getBalance.mockResolvedValue(makeSnapshot());
    h.clock.advance(POLL_INTERVAL_MS);
    await settle();
    expect(h.client.getBalance).toHaveBeenCalledTimes(3);
  });
});

describe("single-flight (RF-OU-API-03)", () => {
  it("joins concurrent refreshes into one request", async () => {
    const h = createHarness();
    const pending = deferred<UsageSnapshot>();
    h.client.getBalance.mockImplementation(() => pending.promise);

    h.controller.start();
    await settle();
    const manual = h.controller.refreshManual(); // joins the in-flight refresh
    await settle();
    expect(h.client.getBalance).toHaveBeenCalledTimes(1);

    pending.resolve(makeSnapshot());
    await manual;
    await settle();
    expect(h.client.getBalance).toHaveBeenCalledTimes(1);
    expect(h.publish.lines.at(-1)).toMatch(READY_RE);
  });
});

describe("lifecycle (RF-OU-LIFE-01, RF-OU-MOD-02)", () => {
  it("dispose clears timers, aborts the request and clears the status (CA-7)", async () => {
    const h = createHarness();
    const pending = deferred<UsageSnapshot>();
    h.client.getBalance.mockImplementation(() => pending.promise);

    h.controller.start();
    await settle();
    expect(h.clock.pendingCount()).toBe(2);

    h.controller.dispose();
    expect(h.clock.pendingCount()).toBe(0);
    expect(h.controller.isActive()).toBe(false);
    expect(h.publish.lines.at(-1)).toBe(undefined);
    // The active request was aborted by the shutdown.
    expect((h.client.getBalance.mock.calls[0]?.[1] as AbortSignal).aborted).toBe(true);

    // A late response must not publish anything new.
    const publishCount = h.publish.lines.length;
    pending.resolve(makeSnapshot());
    await settle();
    expect(h.publish.lines.length).toBe(publishCount);

    h.controller.dispose(); // idempotent
    expect(h.publish.lines.length).toBe(publishCount);
  });

  it("stop hides the state and a later start keeps a single session", async () => {
    const h = createHarness();
    h.client.getBalance.mockResolvedValue(makeSnapshot());

    h.controller.start();
    await settle();
    expect(h.publish.lines.at(-1)).toMatch(READY_RE);

    h.controller.stop();
    expect(h.publish.lines.at(-1)).toBe(undefined);
    expect(h.clock.pendingCount()).toBe(0);
    expect(h.controller.getSnapshot()).toBeNull();

    h.controller.start();
    h.controller.start(); // repeated starts must not duplicate timers
    await settle();
    expect(h.clock.pendingCount()).toBe(2);
    const callsAfterRestart = h.client.getBalance.mock.calls.length;
    h.clock.advance(RENDER_INTERVAL_MS); // only a render tick; no extra fetch
    await settle();
    expect(h.client.getBalance.mock.calls.length).toBe(callsAfterRestart);
    expect(h.publish.lines.at(-1)).toMatch(READY_RE);
  });

  it("ignores timers of the previous session after stop", async () => {
    const h = createHarness();
    h.client.getBalance.mockResolvedValue(makeSnapshot());

    h.controller.start();
    await settle();

    h.controller.stop();
    const calls = h.client.getBalance.mock.calls.length;
    h.clock.advance(10 * POLL_INTERVAL_MS); // timers were cancelled: nothing fires
    await settle();
    expect(h.client.getBalance.mock.calls.length).toBe(calls);
  });
});

describe("fixture safety (RNF-OU-SEC-01)", () => {
  it("uses only fake credentials", () => {
    expect(FAKE_API_KEY.startsWith("fake-")).toBe(true);
    expect(harnessSecretLeak()).toBe(false);
  });
});

function harnessSecretLeak(): boolean {
  return Object.values(process.env).some((value) => typeof value === "string" && /^sk-[A-Za-z0-9]{10,}$/.test(value));
}
