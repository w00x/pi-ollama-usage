/**
 * Presentation: compact minifooter lines and countdown formatting.
 * Pure functions returning plain text (no ANSI): understandable on narrow
 * terminals, theme changes and terminals without `⚠` or Unicode support
 * (SRS RF-OU-UI-01/02/03, RNF-OU-COMP-01).
 */

import type { OllamaUsageErrorKind, UsageSnapshot } from "./types.ts";

const PREFIX = "Ollama";
const WARN_GLYPH = "\u26A0"; // ⚠ — degrades gracefully if not rendered
const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

/* ------------------------------------------------------------------ *
 * Primitives
 * ------------------------------------------------------------------ */

/** Percent with at most one decimal and no trailing `.0`; `null` renders as `n/a` (SRS RF-OU-DOM-01). */
export function formatPercent(value: number | null): string {
  if (value === null) return "n/a";
  const rounded = Math.round(value * 10) / 10;
  const clamped = Math.min(100, Math.max(0, rounded));
  return Number.isInteger(clamped) ? `${clamped}%` : `${clamped.toFixed(1)}%`;
}

/**
 * Time remaining until `untilMs` relative to `nowMs`, computed from absolute
 * timestamps (never by decrementing a formatted string; SRS RF-OU-DOM-02):
 *  - past or zero → `0m`
 *  - minutes are rounded up so `0m` is never shown while seconds remain
 *  - < 1 h → `45m`; < 24 h → `2h 14m`; ≥ 24 h → `13d 9h` (minutes dropped)
 */
export function formatCountdown(untilMs: number, nowMs: number): string {
  const remainingMs = Math.max(0, untilMs - nowMs);
  const totalMinutes = Math.ceil(remainingMs / MINUTE_MS);
  if (totalMinutes <= 0) return "0m";

  if (remainingMs >= DAY_MS) {
    const days = Math.floor(totalMinutes / (24 * 60));
    const restMinutes = totalMinutes % (24 * 60);
    const hours = Math.floor(restMinutes / 60);
    return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  }

  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) return `${minutes}m`;
  return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
}

/** USD with the `$` symbol and exactly two decimals (SRS RF-OU-DOM-03). */
export function formatUsd(amountUsd: number): string {
  return `$${amountUsd.toFixed(2)}`;
}

/* ------------------------------------------------------------------ *
 * Ready / stale body (SRS RF-OU-UI-01)
 * ------------------------------------------------------------------ */

/** `Plan 27.5% ↻13d 9h · $97.50` — quota percent, countdown and available credits. */
export function formatSnapshotBody(snapshot: UsageSnapshot, nowMs: number): string {
  const percent = formatPercent(snapshot.period.used_percent);
  const countdown = formatCountdown(snapshot.period.ends_at, nowMs);
  const credits = formatUsd(snapshot.credits.total_usd);
  return `Plan ${percent} ↻${countdown} · ${credits}`;
}

/** Nominal line: `Ollama · Plan 27.5% ↻13d 9h · $97.50`. */
export function formatReadyLine(snapshot: UsageSnapshot, nowMs: number): string {
  return `${PREFIX} · ${formatSnapshotBody(snapshot, nowMs)}`;
}

/** Stale line (last valid data kept after a failure): `Ollama ⚠ Plan 27.5% ↻13d 9h · $97.50`. */
export function formatStaleLine(snapshot: UsageSnapshot, nowMs: number): string {
  return `${PREFIX} ${WARN_GLYPH} ${formatSnapshotBody(snapshot, nowMs)}`;
}

/* ------------------------------------------------------------------ *
 * State lines (SRS RF-OU-UI-02)
 * ------------------------------------------------------------------ */

/** `Ollama · cargando…` */
export function formatLoadingLine(): string {
  return `${PREFIX} · cargando…`;
}

/** `Ollama · sin API key` */
export function formatNoKeyLine(): string {
  return `${PREFIX} · sin API key`;
}

/** `Ollama · error respuesta`, `Ollama · error límite`, … */
export function formatErrorLine(kind: OllamaUsageErrorKind): string {
  return `${PREFIX} · error ${errorBrief(kind)}`;
}

/**
 * Brief, extension-controlled cause (SRS §6.2). The remote message is never
 * copied to the UI. `aborted` returns `undefined` because it must never be
 * published during shutdown.
 */
export function errorBrief(kind: OllamaUsageErrorKind): string | undefined {
  switch (kind) {
    case "invalid_request":
      return "solicitud";
    case "unauthorized":
      return "auth";
    case "forbidden":
      return "acceso";
    case "rate_limited":
      return "límite";
    case "unavailable":
      return "servicio";
    case "network":
      return "red";
    case "invalid_response":
      return "respuesta";
    case "aborted":
      return undefined;
  }
}
