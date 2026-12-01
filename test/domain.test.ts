/**
 * Domain tests: model eligibility, balance contract validation and snapshot
 * calculus (SRS RF-OU-MOD-01, RF-OU-API-02, RF-OU-DOM-01, RF-OU-DOM-03).
 * Covers acceptance criteria 1 and 4.
 */

import { describe, expect, it } from "vitest";
import { computeUsageSnapshot, isModelEligible, isOllamaCloudBaseUrl, parseBalanceResponse } from "../src/domain.ts";
import { OllamaUsageError } from "../src/types.ts";
import { VALID_BALANCE_PAYLOAD } from "./helpers/clock.ts";

describe("isModelEligible (RF-OU-MOD-01)", () => {
  it("accepts a model whose baseUrl host is exactly ollama.com", () => {
    expect(
      isModelEligible({ id: "gpt-oss:120b-cloud", provider: "ollama", baseUrl: "https://ollama.com" }),
    ).toBe(true);
  });

  it("accepts any provider whose baseUrl is ollama.com (hostname wins)", () => {
    expect(
      isModelEligible({ id: "some-alias", provider: "ollama-cloud-edge", baseUrl: "https://ollama.com/api" }),
    ).toBe(true);
  });

  it("accepts provider ollama with :cloud alias served through a local Ollama", () => {
    expect(
      isModelEligible({ id: "qwen3-coder:cloud", provider: "ollama", baseUrl: "http://localhost:11434" }),
    ).toBe(true);
  });

  it("rejects local Ollama models without the :cloud alias", () => {
    expect(
      isModelEligible({ id: "llama3:8b", provider: "ollama", baseUrl: "http://localhost:11434" }),
    ).toBe(false);
  });

  it("rejects hosts that merely contain ollama.com (no substring matching)", () => {
    expect(
      isModelEligible({ id: "gpt-oss:120b-cloud", provider: "ollama", baseUrl: "https://ollama.com.evil.io" }),
    ).toBe(false);
    expect(
      isModelEligible({ id: "gpt-oss:120b-cloud", provider: "ollama", baseUrl: "https://evil.io/?host=ollama.com" }),
    ).toBe(false);
  });

  it("rejects other providers", () => {
    expect(
      isModelEligible({ id: "claude-sonnet-4-5", provider: "anthropic", baseUrl: "https://api.anthropic.com" }),
    ).toBe(false);
  });

  it("rejects a missing model", () => {
    expect(isModelEligible(undefined)).toBe(false);
    expect(isModelEligible(null)).toBe(false);
  });

  it("rejects an unparseable baseUrl unless the provider/id rule matches", () => {
    expect(
      isModelEligible({ id: "some-model", provider: "unknown", baseUrl: "not-a-url" }),
    ).toBe(false);
    expect(
      isModelEligible({ id: "x:cloud", provider: "ollama", baseUrl: "not-a-url" }),
    ).toBe(true);
  });

  it("is case-insensitive on host and exact on :cloud suffix", () => {
    expect(isOllamaCloudBaseUrl("https://OLLAMA.COM/path")).toBe(true);
    expect(
      isModelEligible({ id: "x:CLOUD", provider: "ollama", baseUrl: "http://localhost" }),
    ).toBe(false);
  });
});

describe("parseBalanceResponse (RF-OU-API-02)", () => {
  const BASE = () => structuredClone(VALID_BALANCE_PAYLOAD);

  it("accepts the current monetary contract and ignores extra fields", () => {
    const payload = {
      ...BASE(),
      usage_window: { whatever: true },
      included: { ...BASE()["included"], extra: "ignored" },
    };
    const normalized = parseBalanceResponse(payload);
    expect(normalized.includedBalanceUsd).toBe(72.5);
    expect(normalized.allowanceUsd).toBe(100);
    expect(normalized.purchasedBalanceUsd).toBe(25);
    expect(normalized.periodFromMs).toBe(Date.parse("2026-09-15T09:30:00Z"));
    expect(normalized.periodUntilMs).toBe(Date.parse("2026-10-15T09:30:00Z"));
  });

  it("rejects a non-object root", () => {
    expect(() => parseBalanceResponse(null)).toThrow(OllamaUsageError);
    expect(() => parseBalanceResponse([1])).toThrow(OllamaUsageError);
    expect(() => parseBalanceResponse("nope")).toThrow(OllamaUsageError);
  });

  it("rejects missing sections", () => {
    expect(() => parseBalanceResponse({ included: BASE()["included"] })).toThrow(OllamaUsageError);
    expect(() => parseBalanceResponse({ purchased: BASE()["purchased"] })).toThrow(OllamaUsageError);
  });

  it("rejects invalid or negative amounts", () => {
    const negative = BASE();
    (negative.included as { balance_usd: number }).balance_usd = -1;
    expect(() => parseBalanceResponse(negative)).toThrow(OllamaUsageError);

    expect(() => parseBalanceResponse({ ...BASE(), purchased: { balance_usd: Number.NaN } })).toThrow(
      OllamaUsageError,
    );
    expect(() => parseBalanceResponse({ ...BASE(), purchased: { balance_usd: Infinity } })).toThrow(
      OllamaUsageError,
    );
    expect(() => parseBalanceResponse({ ...BASE(), purchased: { balance_usd: "25" } })).toThrow(
      OllamaUsageError,
    );
  });

  it("accepts a zero allowance", () => {
    const payload = BASE();
    (payload.included as { allowance_usd: number }).allowance_usd = 0;
    expect(parseBalanceResponse(payload).allowanceUsd).toBe(0);
  });

  it("rejects invalid or non-ordered periods", () => {
    const reversed = BASE();
    const period = (reversed.included as { period: { from: string; until: string } }).period;
    period.from = period.until;
    period.until = "2026-09-15T09:30:00Z";
    expect(() => parseBalanceResponse(reversed)).toThrow(OllamaUsageError);

    const badDate = BASE();
    (badDate.included as { period: { from: string } }).period.from = "2026-13-45T00:00:00Z";
    expect(() => parseBalanceResponse(badDate)).toThrow(OllamaUsageError);

    const emptyDate = BASE();
    (emptyDate.included as { period: { until: string } }).period.until = "";
    expect(() => parseBalanceResponse(emptyDate)).toThrow(OllamaUsageError);

    const equal = BASE();
    const eqPeriod = (equal.included as { period: { from: string; until: string } }).period;
    eqPeriod.until = eqPeriod.from;
    expect(() => parseBalanceResponse(equal)).toThrow(OllamaUsageError);
  });

  it("classifies every rejection as invalid_response", () => {
    try {
      parseBalanceResponse({});
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(OllamaUsageError);
      expect((error as OllamaUsageError).kind).toBe("invalid_response");
    }
  });
});

describe("computeUsageSnapshot (RF-OU-DOM-01, RF-OU-DOM-03)", () => {
  it("computes the consumed quota and percent: 100 allowance / 72.50 balance → 27.5%", () => {
    const snapshot = computeUsageSnapshot(
      {
        includedBalanceUsd: 72.5,
        allowanceUsd: 100,
        periodFromMs: Date.parse("2026-09-15T09:30:00Z"),
        periodUntilMs: Date.parse("2026-10-15T09:30:00Z"),
        purchasedBalanceUsd: 25,
      },
      1_700_000_000_000,
    );
    expect(snapshot.period.used_usd).toBeCloseTo(27.5, 10);
    expect(snapshot.period.used_percent).toBeCloseTo(27.5, 10);
    expect(snapshot.credits.total_usd).toBe(97.5);
    expect(snapshot.fetched_at).toBe(1_700_000_000_000);
  });

  it("clamps to 0 when the remaining balance exceeds the allowance", () => {
    const snapshot = computeUsageSnapshot(
      {
        includedBalanceUsd: 120,
        allowanceUsd: 100,
        periodFromMs: 0,
        periodUntilMs: 3_600_000,
        purchasedBalanceUsd: 0,
      },
      0,
    );
    expect(snapshot.period.used_usd).toBe(0);
    expect(snapshot.period.used_percent).toBe(0);
  });

  it("uses null percent for a zero allowance (renders as n/a)", () => {
    const snapshot = computeUsageSnapshot(
      {
        includedBalanceUsd: 0,
        allowanceUsd: 0,
        periodFromMs: 0,
        periodUntilMs: 3_600_000,
        purchasedBalanceUsd: 10,
      },
      0,
    );
    expect(snapshot.period.used_percent).toBeNull();
    expect(snapshot.credits.total_usd).toBe(10);
  });

  it("covers percent boundaries 0 and 100", () => {
    const atZero = computeUsageSnapshot(
      { includedBalanceUsd: 100, allowanceUsd: 100, periodFromMs: 0, periodUntilMs: 1, purchasedBalanceUsd: 0 },
      0,
    );
    expect(atZero.period.used_percent).toBe(0);

    const atFull = computeUsageSnapshot(
      { includedBalanceUsd: 0, allowanceUsd: 100, periodFromMs: 0, periodUntilMs: 1, purchasedBalanceUsd: 0 },
      0,
    );
    expect(atFull.period.used_percent).toBe(100);
  });

  it("sums included + purchased credits and keeps them separate", () => {
    const snapshot = computeUsageSnapshot(
      { includedBalanceUsd: 3.33, allowanceUsd: 10, periodFromMs: 0, periodUntilMs: 1, purchasedBalanceUsd: 1.67 },
      0,
    );
    expect(snapshot.credits.included_usd).toBe(3.33);
    expect(snapshot.credits.purchased_usd).toBe(1.67);
    expect(snapshot.credits.total_usd).toBeCloseTo(5, 10);
  });
});
