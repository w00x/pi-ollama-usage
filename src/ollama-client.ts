/**
 * Infrastructure: Ollama Cloud balance HTTP client.
 *
 * One GET per call, native `fetch`, 10 s timeout, external cancellation
 * (shutdown abort), JSON parsing and typed error classification. It returns
 * already-validated `UsageSnapshot`s — domain parsing happens here, but the
 * client never touches Pi (SRS §3.1, §6.1, §6.2).
 */

import { computeUsageSnapshot, parseBalanceResponse } from "./domain.ts";
import { OllamaUsageError } from "./types.ts";
import type { UsageSnapshot } from "./types.ts";

/** Official report endpoint; the only host ever contacted (RF-OU-CFG-02). */
export const OLLAMA_BALANCE_URL = "https://ollama.com/api/balance";
/** Per-request timeout (SRS RF-OU-API-03). */
export const BALANCE_TIMEOUT_MS = 10_000;
/** Fallback wait applied when a 429 lacks a parseable `Retry-After` (RF-OU-POLL-03). */
export const RATE_LIMIT_FALLBACK_MS = 60_000;

export interface OllamaClientOptions {
  /** Injectable fetch (native by default); required indirection for tests. */
  fetchImpl?: typeof fetch;
  /** Injectable clock used to interpret HTTP-date `Retry-After` values. */
  now?: () => number;
  /** Balance endpoint; fixed to the official origin in production. */
  baseUrl?: string;
  timeoutMs?: number;
}

export class OllamaClient {
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly url: string;
  private readonly timeoutMs: number;

  constructor(options: OllamaClientOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.now = options.now ?? Date.now;
    this.url = options.baseUrl ?? OLLAMA_BALANCE_URL;
    this.timeoutMs = options.timeoutMs ?? BALANCE_TIMEOUT_MS;
  }

  /**
   * `GET <baseUrl>` with `Authorization: Bearer <apiKey>` and no query params.
   * Resolves with the normalized snapshot or rejects with `OllamaUsageError`.
   * The API key is used for the header only; it is never logged or stored.
   */
  async getBalance(apiKey: string, signal?: AbortSignal): Promise<UsageSnapshot> {
    const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
    const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;

    let response: Response;
    try {
      response = await this.fetchImpl(this.url, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: "application/json",
        },
        signal: combinedSignal,
      });
    } catch (error: unknown) {
      // Session shutdown abort → silently dropped by the controller (§6.2).
      if (signal?.aborted) throw new OllamaUsageError("aborted", "balance request aborted");
      // Timeout, DNS, connection refused, TLS errors and any TypeError → network.
      throw new OllamaUsageError("network", "balance request failed", { cause: error });
    }

    if (response.status === 200) {
      let payload: unknown;
      try {
        payload = await response.json();
      } catch (error: unknown) {
        throw new OllamaUsageError("invalid_response", "balance response is not valid JSON", {
          cause: error,
        });
      }
      const normalized = parseBalanceResponse(payload);
      return computeUsageSnapshot(normalized, this.now());
    }

    // Drain the error body so the socket is released; its content is never used.
    try {
      await response.arrayBuffer();
    } catch {
      // Ignored: body release is best-effort.
    }

    if (response.status === 429) {
      const retryAfterMs = parseRetryAfter(response.headers.get("retry-after"), this.now());
      throw new OllamaUsageError("rate_limited", "balance rate limited", { retryAfterMs });
    }
    if (response.status === 400) {
      throw new OllamaUsageError("invalid_request", "balance request rejected");
    }
    if (response.status === 401) {
      throw new OllamaUsageError("unauthorized", "balance request unauthorized");
    }
    if (response.status === 403) {
      throw new OllamaUsageError("forbidden", "balance request forbidden");
    }
    throw new OllamaUsageError("unavailable", `balance service unavailable (HTTP ${response.status})`);
  }
}

/**
 * Parses a `Retry-After` header (delta-seconds or HTTP-date) into a delay in
 * milliseconds. Returns `null` when absent or invalid — the controller then
 * applies a 60 s minimum wait (RF-OU-POLL-03).
 */
export function parseRetryAfter(
  value: string | null,
  nowMs: number,
): number | null {
  if (value === null) return null;
  const trimmed = value.trim();
  if (trimmed === "") return null;

  if (/^\d+$/.test(trimmed)) {
    return Number.parseInt(trimmed, 10) * 1_000;
  }

  const dateMs = Date.parse(trimmed);
  if (!Number.isFinite(dateMs)) return null;
  return Math.max(0, dateMs - nowMs);
}
