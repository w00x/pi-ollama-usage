/**
 * Presentation tests: compact minifooter text, countdowns and state lines
 * (SRS RF-OU-DOM-02, RF-OU-UI-01, RF-OU-UI-02). Covers acceptance criteria
 * 1, 3, 4 and 5.
 */

import { describe, expect, it } from "vitest";
import {
  errorBrief,
  formatCountdown,
  formatErrorLine,
  formatLoadingLine,
  formatNoKeyLine,
  formatPercent,
  formatReadyLine,
  formatStaleLine,
  formatUsd,
} from "../src/format.ts";
import { computeUsageSnapshot } from "../src/domain.ts";

const NOW = 1_000_000_000_000;

function snapshotFor(overrides: {
  balance?: number;
  allowance?: number;
  purchased?: number;
  endsInMs?: number;
}): ReturnType<typeof computeUsageSnapshot> {
  return computeUsageSnapshot(
    {
      includedBalanceUsd: overrides.balance ?? 72.5,
      allowanceUsd: overrides.allowance ?? 100,
      periodFromMs: NOW - 3_600_000,
      periodUntilMs: NOW + (overrides.endsInMs ?? 86_400_000),
      purchasedBalanceUsd: overrides.purchased ?? 25,
    },
    NOW,
  );
}

describe("formatPercent (RF-OU-DOM-01)", () => {
  it("shows at most one decimal without a trailing .0", () => {
    expect(formatPercent(27.5)).toBe("27.5%");
    expect(formatPercent(27)).toBe("27%");
    expect(formatPercent(27.25)).toBe("27.3%"); // rounds to one decimal
    expect(formatPercent(0)).toBe("0%");
    expect(formatPercent(100)).toBe("100%");
  });

  it("renders null as n/a", () => {
    expect(formatPercent(null)).toBe("n/a");
  });

  it("clamps defensively to [0, 100]", () => {
    expect(formatPercent(-5)).toBe("0%");
    expect(formatPercent(140)).toBe("100%");
  });
});

describe("formatCountdown (RF-OU-DOM-02)", () => {
  it("rounds up to full minutes and clamps the past to 0m", () => {
    expect(formatCountdown(NOW + 5_000, NOW)).toBe("1m"); // seconds become a shown minute
    expect(formatCountdown(NOW + 59_000, NOW)).toBe("1m");
    expect(formatCountdown(NOW + 60_000, NOW)).toBe("1m");
    expect(formatCountdown(NOW + 60_001, NOW)).toBe("2m");
    expect(formatCountdown(NOW - 1, NOW)).toBe("0m");
    expect(formatCountdown(NOW - 999_999, NOW)).toBe("0m");
  });

  it("formats minutes under an hour", () => {
    expect(formatCountdown(NOW + 45 * 60_000, NOW)).toBe("45m");
    expect(formatCountdown(NOW + 59 * 60_000, NOW)).toBe("59m");
  });

  it("formats hours and minutes under 24h", () => {
    expect(formatCountdown(NOW + 2 * 3_600_000 + 14 * 60_000, NOW)).toBe("2h 14m");
    expect(formatCountdown(NOW + 3 * 3_600_000, NOW)).toBe("3h");
  });

  it("formats days and hours at or above 24h", () => {
    expect(formatCountdown(NOW + 13 * 86_400_000 + 9 * 3_600_000 + 5 * 60_000, NOW)).toBe("13d 9h");
    expect(formatCountdown(NOW + 24 * 3_600_000, NOW)).toBe("1d");
    expect(formatCountdown(NOW + 25 * 3_600_000, NOW)).toBe("1d 1h");
  });
});

describe("formatUsd (RF-OU-DOM-03)", () => {
  it("renders the total with two decimals", () => {
    expect(formatUsd(97.5)).toBe("$97.50");
    expect(formatUsd(0)).toBe("$0.00");
    expect(formatUsd(41.244)).toBe("$41.24");
  });
});

describe("ready / stale lines (RF-OU-UI-01)", () => {
  it("renders the nominal line in order quota → credits", () => {
    const line = formatReadyLine(snapshotFor({}), NOW);
    expect(line).toBe("Ollama · Plan 27.5% ↻1d · $97.50");
  });

  it("keeps credits visible with a zero quota (Plan n/a)", () => {
    const line = formatReadyLine(snapshotFor({ balance: 0, allowance: 0, purchased: 10 }), NOW);
    expect(line).toBe("Ollama · Plan n/a ↻1d · $10.00");
  });

  it("prepends the stale warning while keeping the same body", () => {
    const ready = formatReadyLine(snapshotFor({}), NOW);
    const stale = formatStaleLine(snapshotFor({}), NOW);
    expect(stale).toBe("Ollama ⚠ Plan 27.5% ↻1d · $97.50");
    expect(stale.replace("Ollama ⚠ ", "")).toBe(ready.replace("Ollama · ", ""));
  });

  it("updates the countdown as the clock moves without new data", () => {
    const snapshot = snapshotFor({ endsInMs: 2 * 3_600_000 + 14 * 60_000 });
    const early = formatReadyLine(snapshot, NOW);
    const later = formatReadyLine(snapshot, NOW + 3_600_000);
    expect(early).toBe("Ollama · Plan 27.5% ↻2h 14m · $97.50");
    expect(later).toBe("Ollama · Plan 27.5% ↻1h 14m · $97.50");
  });

  it("never includes newlines or extra segments", () => {
    const line = formatReadyLine(snapshotFor({}), NOW);
    expect(line).not.toMatch(/[\n\r]/);
    expect(line.split("·").length).toBeLessThanOrEqual(3);
  });
});

describe("state lines (RF-OU-UI-02)", () => {
  it("renders loading, no-key and error states", () => {
    expect(formatLoadingLine()).toBe("Ollama · cargando…");
    expect(formatNoKeyLine()).toBe("Ollama · sin API key");
    expect(formatErrorLine("invalid_request")).toBe("Ollama · error solicitud");
    expect(formatErrorLine("unauthorized")).toBe("Ollama · error auth");
    expect(formatErrorLine("forbidden")).toBe("Ollama · error acceso");
    expect(formatErrorLine("rate_limited")).toBe("Ollama · error límite");
    expect(formatErrorLine("unavailable")).toBe("Ollama · error servicio");
    expect(formatErrorLine("network")).toBe("Ollama · error red");
    expect(formatErrorLine("invalid_response")).toBe("Ollama · error respuesta");
  });

  it("never resolves a brief for aborted", () => {
    expect(errorBrief("aborted")).toBeUndefined();
  });
});
