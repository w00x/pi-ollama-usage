/**
 * Contracts shared across the ollama-usage extension.
 *
 * Layers:
 *  - Ollama DTO shapes (raw `/api/balance` payload, treated as `unknown` until validated).
 *  - Normalized internal model: `UsageSnapshot` (the only type the UI-facing layers ever see).
 *  - Typed, sanitized errors (`OllamaUsageError`); never carries the API key or response bodies.
 */

/* ------------------------------------------------------------------ *
 * Ollama DTO (raw contract documented in the SRS §5.1)
 * ------------------------------------------------------------------ */

/** Raw Ollama balance period (`included.period`). */
export interface OllamaPeriodDto {
  from?: unknown;
  until?: unknown;
}

/** Raw included balance (`included`). */
export interface OllamaIncludedDto {
  balance_usd?: unknown;
  allowance_usd?: unknown;
  period?: unknown;
}

/** Raw purchased credits (`purchased`). */
export interface OllamaPurchasedDto {
  balance_usd?: unknown;
}

/** Raw `/api/balance` response root. */
export interface OllamaBalanceResponseDto {
  included?: unknown;
  purchased?: unknown;
}

/* ------------------------------------------------------------------ *
 * Normalized internal model (SRS §5.2)
 * ------------------------------------------------------------------ */

/** Quota consumption for the current included period, normalized. */
export interface PeriodSnapshot {
  /** `max(0, allowance_usd - balance_usd)`, computed once at fetch time. */
  used_usd: number;
  /** Percent of the included allowance already used; `null` when the allowance is zero (renders as `n/a`). */
  used_percent: number | null;
  /** Epoch ms of `included.period.from`. */
  starts_at: number;
  /** Epoch ms of `included.period.until`; the formatter derives the countdown from the injected clock. */
  ends_at: number;
}

/** Available credits, normalized and kept by provenance (SRS RF-OU-DOM-03). */
export interface CreditSnapshot {
  /** Remaining included balance of the current period. */
  included_usd: number;
  /** Non-expired purchased credits. */
  purchased_usd: number;
  /** `included_usd + purchased_usd`; never the historical spend (`usage_usd`). */
  total_usd: number;
}

/** Last valid balance reading, already normalized. Kept in memory only. */
export interface UsageSnapshot {
  period: PeriodSnapshot;
  credits: CreditSnapshot;
  /** Epoch ms of the successful fetch, taken from the injected clock. */
  fetched_at: number;
}

/* ------------------------------------------------------------------ *
 * Typed errors (SRS §6.2)
 * ------------------------------------------------------------------ */

export type OllamaUsageErrorKind =
  /** HTTP 400. */
  | "invalid_request"
  /** HTTP 401. */
  | "unauthorized"
  /** HTTP 403. */
  | "forbidden"
  /** HTTP 429; carries `retryAfterMs` when `Retry-After` was parseable. */
  | "rate_limited"
  /** HTTP 5xx and unexpected HTTP statuses. */
  | "unavailable"
  /** Timeouts, DNS and any network failure. */
  | "network"
  /** Invalid JSON or a payload missing the current monetary contract. */
  | "invalid_response"
  /** Abort raised while shutting down the session; must never reach the UI. */
  | "aborted";

/** Error kinds that must stop automatic retries (manual refresh still allowed). */
export const HARD_ERROR_KINDS: ReadonlySet<OllamaUsageErrorKind> = new Set([
  "invalid_request",
  "unauthorized",
  "forbidden",
]);

export interface OllamaUsageErrorOptions {
  /** Parsed `Retry-After` delay in milliseconds, or `null` when the header is absent/invalid. */
  retryAfterMs?: number | null;
  /** Original error, for diagnostics only; never rendered to the UI. */
  cause?: unknown;
}

/**
 * Typed error for the balance flow. Messages are static, human-readable and
 * sanitized: they never embed API keys, headers, URLs with credentials or
 * unbounded remote error bodies (SRS RF-OU-CFG-02).
 */
export class OllamaUsageError extends Error {
  readonly kind: OllamaUsageErrorKind;
  readonly retryAfterMs: number | null;

  constructor(kind: OllamaUsageErrorKind, message: string, options?: OllamaUsageErrorOptions) {
    super(message, { cause: options?.cause });
    this.name = "OllamaUsageError";
    this.kind = kind;
    this.retryAfterMs = options?.retryAfterMs ?? null;
  }
}

/* ------------------------------------------------------------------ *
 * Validated balance (domain boundary)
 * ------------------------------------------------------------------ */

/**
 * The balance payload after contract validation, with timestamps parsed to
 * epoch ms and amounts typed as finite, non-negative numbers.
 */
export interface NormalizedBalance {
  includedBalanceUsd: number;
  allowanceUsd: number;
  periodFromMs: number;
  periodUntilMs: number;
  purchasedBalanceUsd: number;
}

/* ------------------------------------------------------------------ *
 * Model eligibility (SRS RF-OU-MOD-01)
 * ------------------------------------------------------------------ */

/**
 * Minimal structural view of a Pi model. Kept structural (instead of importing
 * `Model<T>` from the host) so domain logic has zero host dependencies.
 */
export interface EligibilityModelRef {
  id: string;
  provider: string;
  baseUrl: string;
}
