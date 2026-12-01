/**
 * Coordinator: polling session, in-memory cache, single-flight refresh,
 * rate-limit gating, stale-on-failure and session-scoped resource lifecycle.
 *
 * The controller never touches Pi directly; it publishes minifooter text
 * through an injected `publish` callback and reads time/timers/key from
 * injected dependencies (manual DI, SRS §3.3, §5.3).
 */

import {
  formatErrorLine,
  formatLoadingLine,
  formatNoKeyLine,
  formatReadyLine,
  formatStaleLine,
} from "./format.ts";
import { HARD_ERROR_KINDS, OllamaUsageError } from "./types.ts";
import type { UsageSnapshot } from "./types.ts";

/** Balance fetcher needed by the controller (implemented by `OllamaClient`). */
export interface BalanceClient {
  getBalance(apiKey: string, signal: AbortSignal): Promise<UsageSnapshot>;
}

/** Injectable timer surface; real Node timers in production, manual in tests. */
export interface ControllerTimers {
  setInterval(callback: () => void, intervalMs: number): unknown;
  setTimeout(callback: () => void, timeoutMs: number): unknown;
  clearInterval(id: unknown): void;
  clearTimeout(id: unknown): void;
}

/** Publication callback; `undefined` clears the minifooter entry. */
export type PublishFn = (line: string | undefined) => void;

export interface ControllerDeps {
  client: BalanceClient;
  now: () => number;
  getApiKey: () => string | undefined;
  publish: PublishFn;
  timers: ControllerTimers;
}

export type ManualRefreshOutcome =
  | { outcome: "done" }
  | { outcome: "no_key" }
  | { outcome: "rate_limited"; waitMs: number };

/** Automatic refresh interval (SRS RF-OU-POLL-01). */
export const POLL_INTERVAL_MS = 60_000;
/** Local re-render interval — no network — for countdowns (RF-OU-POLL-02). */
export const RENDER_INTERVAL_MS = 30_000;
/** Minimum wait when `Retry-After` is missing or invalid (RF-OU-POLL-03). */
const RATE_LIMIT_MIN_MS = 60_000;

type TimerId = unknown;

export class OllamaUsageController {
  private readonly deps: ControllerDeps;

  private snapshot: UsageSnapshot | null = null;
  private lastError: OllamaUsageError | null = null;
  private loading = false;
  /** Epoch ms before which no request may be sent again (429 Retry-After). */
  private retryNotBefore: number | null = null;
  /** True after 400/401/403; automatic polling stops, manual refresh resumes it. */
  private pollingSuspended = false;
  /** Single-flight: the in-progress refresh (at most one request at a time). */
  private inFlight: Promise<void> | null = null;
  private pollTimer: TimerId | null = null;
  private renderTimer: TimerId | null = null;
  private abortController: AbortController | null = null;
  private disposed = false;
  private sessionActive = false;

  constructor(deps: ControllerDeps) {
    this.deps = deps;
  }

  /** Whether a polling session is active for an eligible model. */
  isActive(): boolean {
    return this.sessionActive && !this.disposed;
  }

  /** For diagnostics/tests only. */
  getSnapshot(): UsageSnapshot | null {
    return this.snapshot;
  }

  /** For diagnostics/tests only. */
  getLastError(): OllamaUsageError | null {
    return this.lastError;
  }

  /** For diagnostics/tests only. */
  getRetryNotBefore(): number | null {
    return this.retryNotBefore;
  }

  /**
   * Begins (or restarts, after `stop()`) the polling session for an eligible
   * model: `cargando…` → immediate non-blocking refresh → poll + render timers.
   * Without a key it only shows `sin API key` and starts neither timers nor
   * requests (RF-OU-CFG-01, RF-OU-POLL-01).
   */
  start(): void {
    if (this.disposed) return;
    this.resetState();

    const apiKey = this.deps.getApiKey();
    if (apiKey === undefined || apiKey === "") {
      // No credential: no polling session at all (RF-OU-CFG-01).
      this.sessionActive = false;
      this.deps.publish(formatNoKeyLine());
      return;
    }

    this.sessionActive = true;
    this.deps.publish(formatLoadingLine());
    this.schedulePoll();
    this.scheduleRender();
    void this.refreshOnce("auto");
  }

  /**
   * Pauses everything (model no longer eligible): clears timers, aborts the
   * in-flight request, discards session state and hides the status line
   * (RF-OU-MOD-02). Reusable via `start()`.
   */
  stop(): void {
    if (this.disposed) return;
    this.clearTimers();
    this.abortController?.abort();
    this.sessionActive = false;
    this.resetState();
    this.deps.publish(undefined);
  }

  /**
   * Manual refresh (`/ollama-usage [refresh]`). Reuses any in-flight request
   * (single-flight, RF-OU-API-03) and refuses to send while the rate-limit
   * block is active (RF-OU-POLL-03). A manual success restarts automatic
   * polling after a suspension.
   */
  async refreshManual(): Promise<ManualRefreshOutcome> {
    if (this.disposed) return { outcome: "done" };

    const apiKey = this.deps.getApiKey();
    if (apiKey === undefined || apiKey === "") {
      this.deps.publish(formatNoKeyLine());
      return { outcome: "no_key" };
    }

    const nowMs = this.deps.now();
    if (this.retryNotBefore !== null && nowMs < this.retryNotBefore) {
      return { outcome: "rate_limited", waitMs: this.retryNotBefore - nowMs };
    }

    if (!this.sessionActive) {
      this.start(); // begins a single polling session (no duplicate timers)
    }

    await this.refreshOnce("manual");
    return { outcome: "done" };
  }

  /**
   * Session teardown (RF-OU-LIFE-01): idempotent; cancels timers, aborts the
   * active request and clears the status line.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.sessionActive = false;
    this.clearTimers();
    this.abortController?.abort();
    this.abortController = null;
    this.snapshot = null;
    this.lastError = null;
    this.loading = false;
    this.retryNotBefore = null;
    this.pollingSuspended = false;
    this.deps.publish(undefined);
  }

  /* ---------------------------------------------------------------- *
   * Refresh cycle
   * ---------------------------------------------------------------- */

  private resetState(): void {
    this.snapshot = null;
    this.lastError = null;
    this.loading = false;
    this.retryNotBefore = null;
    this.pollingSuspended = false;
  }

  /**
   * Single-flight entry point: joins the running refresh instead of starting
   * another one; auto ticks never stack on top of a slow request
   * (RF-OU-API-03, RF-OU-POLL-01).
   */
  private refreshOnce(mode: "auto" | "manual"): Promise<void> {
    const existing = this.inFlight;
    if (existing !== null) return existing;

    const run = this.performRefresh(mode);
    this.inFlight = run;
    const clear = (): void => {
      if (this.inFlight === run) this.inFlight = null;
    };
    run.then(clear, clear);
    return run;
  }

  /** Never rejects; all failures become typed state transitions. */
  private async performRefresh(mode: "auto" | "manual"): Promise<void> {
    if (!this.sessionActive || this.disposed) return;

    if (mode === "auto") {
      if (this.pollingSuspended) return;
      const nowMs = this.deps.now();
      if (this.retryNotBefore !== null && nowMs < this.retryNotBefore) return;
    }

    const apiKey = this.deps.getApiKey();
    if (apiKey === undefined || apiKey === "") {
      // Credential vanished: no polling without it (RF-OU-CFG-01).
      this.clearTimers();
      this.sessionActive = false;
      this.snapshot = null;
      this.lastError = null;
      this.loading = false;
      this.deps.publish(formatNoKeyLine());
      return;
    }

    this.loading = this.snapshot === null;
    // Note: start() already publishes `cargando…` when a session begins; here the
    // flag only drives render() (e.g. 30 s ticks while the first read is pending).

    const abortController = new AbortController();
    this.abortController = abortController;

    try {
      const fetched = await this.deps.client.getBalance(apiKey, abortController.signal);
      // Ignore late results after a model switch or shutdown (RF-OU-MOD-02).
      if (!this.sessionActive || this.disposed) return;

      this.snapshot = fetched;
      this.lastError = null;
      this.loading = false;
      this.retryNotBefore = null;
      if (this.pollingSuspended) {
        this.pollingSuspended = false;
        this.schedulePoll();
      }
      this.render();
    } catch (error: unknown) {
      if (this.sessionActive && !this.disposed) {
        this.loading = false;
        this.handleFailure(toOllamaUsageError(error));
      }
    } finally {
      if (this.abortController === abortController) this.abortController = null;
    }
  }

  private handleFailure(error: OllamaUsageError): void {
    if (error.kind === "aborted") return; // shutdown abort publishes nothing (§6.2)

    this.lastError = error;
    if (error.kind === "rate_limited") {
      const delayMs = error.retryAfterMs !== null && error.retryAfterMs > 0
        ? error.retryAfterMs
        : RATE_LIMIT_MIN_MS;
      this.retryNotBefore = this.deps.now() + delayMs;
    }
    if (HARD_ERROR_KINDS.has(error.kind)) {
      // 400/401/403: stop the automatic loop; manual refresh may retry (RF-OU-POLL-04).
      this.pollingSuspended = true;
      this.clearPollTimer();
    }
    this.render();
  }

  /* ---------------------------------------------------------------- *
   * Rendering
   * ---------------------------------------------------------------- */

  /** Publishes the best available line for the current state. */
  private render(): void {
    if (!this.sessionActive || this.disposed) return;

    const snapshot = this.snapshot;
    if (snapshot === null) {
      if (this.loading) {
        this.deps.publish(formatLoadingLine());
      } else if (this.lastError !== null && this.lastError.kind !== "aborted") {
        this.deps.publish(formatErrorLine(this.lastError.kind));
      }
      return;
    }
    // Countdown derives from the injected clock at every render (30 s ticks
    // refresh it without network; RF-OU-POLL-02).
    const nowMs = this.deps.now();
    this.deps.publish(
      this.lastError !== null && this.lastError.kind !== "aborted"
        ? formatStaleLine(snapshot, nowMs)
        : formatReadyLine(snapshot, nowMs),
    );
  }

  private onPollTick(): void {
    void this.refreshOnce("auto");
  }

  private onRenderTick(): void {
    this.render();
  }

  /* ---------------------------------------------------------------- *
   * Timer helpers
   * ---------------------------------------------------------------- */

  private schedulePoll(): void {
    if (this.pollTimer !== null || this.disposed) return;
    if (!this.sessionActive || this.pollingSuspended) return;
    this.pollTimer = this.deps.timers.setInterval(() => this.onPollTick(), POLL_INTERVAL_MS);
  }

  private scheduleRender(): void {
    if (this.renderTimer !== null || this.disposed) return;
    if (!this.sessionActive) return;
    this.renderTimer = this.deps.timers.setInterval(() => this.onRenderTick(), RENDER_INTERVAL_MS);
  }

  private clearPollTimer(): void {
    if (this.pollTimer !== null) {
      this.deps.timers.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private clearTimers(): void {
    this.clearPollTimer();
    if (this.renderTimer !== null) {
      this.deps.timers.clearInterval(this.renderTimer);
      this.renderTimer = null;
    }
  }
}

/** Defensive wrapper: unexpected exceptions become sanitized `network` errors. */
function toOllamaUsageError(error: unknown): OllamaUsageError {
  if (error instanceof OllamaUsageError) return error;
  return new OllamaUsageError("network", "unexpected balance failure", { cause: error });
}
