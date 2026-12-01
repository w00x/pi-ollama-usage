/**
 * Domain: model eligibility, `/api/balance` contract validation and snapshot
 * normalization. Pure functions only — no HTTP, no Pi, no clocks (time is
 * passed in by the caller).
 */

import {
  OllamaUsageError,
  type EligibilityModelRef,
  type NormalizedBalance,
  type UsageSnapshot,
} from "./types.ts";

const OLLAMA_CLOUD_HOSTNAME = "ollama.com";

/* ------------------------------------------------------------------ *
 * Model eligibility (SRS RF-OU-MOD-01, RF-OU-MOD-02)
 * ------------------------------------------------------------------ */

/** `true` only when the URL parses and its hostname is exactly `ollama.com`. */
export function isOllamaCloudBaseUrl(baseUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    return false;
  }
  return parsed.hostname === OLLAMA_CLOUD_HOSTNAME;
}

/**
 * An Ollama Cloud model is eligible when:
 *  - `baseUrl` host is exactly `ollama.com`, or
 *  - `provider === "ollama"` and the `id` ends with `:cloud`
 *    (cloud aliases served through a local, authenticated Ollama).
 *
 * Everything else (other providers, local Ollama models without the `:cloud`
 * alias, missing model) is not eligible. No substring matching and no checks
 * based on the commercial model name.
 */
export function isModelEligible(
  model: EligibilityModelRef | undefined | null,
): boolean {
  if (model == null) return false;
  if (isOllamaCloudBaseUrl(model.baseUrl)) return true;
  return model.provider === "ollama" && model.id.endsWith(":cloud");
}

/* ------------------------------------------------------------------ *
 * Balance contract validation (SRS RF-OU-API-02)
 * ------------------------------------------------------------------ */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Returns the number when it is finite and `>= 0`; otherwise `null`. */
function finiteNonNegative(value: unknown): number | null {
  if (typeof value !== "number") return null;
  if (!Number.isFinite(value)) return null;
  if (value < 0) return null;
  return value;
}

function parseEpochMs(value: unknown): number | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function invalidResponse(reason: string): OllamaUsageError {
  return new OllamaUsageError("invalid_response", `incompatible balance response: ${reason}`);
}

/**
 * Validates the current monetary variant of `GET /api/balance`:
 *  - `included.balance_usd`, `included.allowance_usd`, `included.period.{from,until}`
 *  - `purchased.balance_usd`
 *  - amounts finite and non-negative (zero allowance is valid)
 *  - valid dates with `from` strictly before `until`
 *  - extra fields are ignored (forward-compatible)
 *
 * Any other structure is `invalid_response` and must not replace a previously
 * valid snapshot.
 */
export function parseBalanceResponse(payload: unknown): NormalizedBalance {
  if (!isRecord(payload)) throw invalidResponse("root is not an object");

  const included = payload["included"];
  if (!isRecord(included)) throw invalidResponse("missing included");

  const includedBalanceUsd = finiteNonNegative(included["balance_usd"]);
  if (includedBalanceUsd === null) throw invalidResponse("included.balance_usd");

  const allowanceUsd = finiteNonNegative(included["allowance_usd"]);
  if (allowanceUsd === null) throw invalidResponse("included.allowance_usd");

  const period = included["period"];
  if (!isRecord(period)) throw invalidResponse("missing included.period");

  const periodFromMs = parseEpochMs(period["from"]);
  if (periodFromMs === null) throw invalidResponse("included.period.from");

  const periodUntilMs = parseEpochMs(period["until"]);
  if (periodUntilMs === null) throw invalidResponse("included.period.until");

  if (periodFromMs >= periodUntilMs) throw invalidResponse("period.from is not before period.until");

  const purchased = payload["purchased"];
  if (!isRecord(purchased)) throw invalidResponse("missing purchased");

  const purchasedBalanceUsd = finiteNonNegative(purchased["balance_usd"]);
  if (purchasedBalanceUsd === null) throw invalidResponse("purchased.balance_usd");

  return {
    includedBalanceUsd,
    allowanceUsd,
    periodFromMs,
    periodUntilMs,
    purchasedBalanceUsd,
  };
}

/* ------------------------------------------------------------------ *
 * Snapshot normalization (SRS RF-OU-DOM-01, RF-OU-DOM-03)
 * ------------------------------------------------------------------ */

/**
 * Builds the normalized snapshot from a validated balance:
 *  - `used_usd = max(0, allowance_usd - balance_usd)`
 *  - `used_percent = clamp(used_usd / allowance_usd * 100, 0..100)`, or `null`
 *    when `allowance_usd === 0` (renders as `n/a`).
 *  - credits keep included/purchased separate plus their validated total.
 */
export function computeUsageSnapshot(balance: NormalizedBalance, fetchedAtMs: number): UsageSnapshot {
  const usedUsd = Math.max(0, balance.allowanceUsd - balance.includedBalanceUsd);
  const usedPercent =
    balance.allowanceUsd > 0
      ? Math.min(100, Math.max(0, (usedUsd / balance.allowanceUsd) * 100))
      : null;

  return {
    period: {
      used_usd: usedUsd,
      used_percent: usedPercent,
      starts_at: balance.periodFromMs,
      ends_at: balance.periodUntilMs,
    },
    credits: {
      included_usd: balance.includedBalanceUsd,
      purchased_usd: balance.purchasedBalanceUsd,
      total_usd: balance.includedBalanceUsd + balance.purchasedBalanceUsd,
    },
    fetched_at: fetchedAtMs,
  };
}
