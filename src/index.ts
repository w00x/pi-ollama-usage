/**
 * `ollama-usage` — Pi extension entry point.
 *
 * Shows Ollama Cloud usage (plan quota %, period countdown, available credits)
 * in the minifooter via `ctx.ui.setStatus("ollama-usage", text)`.
 *
 * Responsibilities (SRS §3.1, §4.2, §4.7, §4.8):
 *  - evaluate `ctx.model` eligibility and react to `model_select` / lifecycle events
 *  - run the controller only in TUI mode with an eligible model
 *  - register `/ollama-usage` (+ `refresh`) with single-flight and Retry-After respect
 *  - release all timers/requests on `session_shutdown`
 *
 * The extension is fail-soft: telemetry failures never interrupt the agent
 * (RNF-OU-REL-01), and the API key is read from the environment only
 * (RF-OU-CFG-01/02). Lines are plain text, theme-independent (RNF-OU-COMP-01).
 */

import type { ExtensionAPI, ExtensionContext, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { OllamaUsageController, type ControllerDeps, type ControllerTimers } from "./controller.ts";
import { isModelEligible } from "./domain.ts";
import { OllamaClient } from "./ollama-client.ts";

/** Stable, unique status key shared by every publication (RF-OU-UI-03). */
const STATUS_KEY = "ollama-usage";

/** Injectable seams for deterministic testing (production ignores them). */
export interface ExtensionOverrides {
  fetchImpl?: typeof fetch;
  now?: () => number;
  timers?: ControllerTimers;
  getApiKey?: () => string | undefined;
}

/**
 * Node timer adapter used in production. Timers are created only from
 * lifecycle events (never from the factory; SRS §3.3 "Resources per session").
 */
function nodeTimers(): ControllerTimers {
  return {
    setInterval: (callback, intervalMs) => setInterval(callback, intervalMs),
    setTimeout: (callback, timeoutMs) => setTimeout(callback, timeoutMs),
    clearInterval: (id) => clearInterval(id as ReturnType<typeof setInterval>),
    clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
  };
}

export default function ollamaUsageExtension(
  pi: ExtensionAPI,
  overrides: ExtensionOverrides = {},
): void {
  let ctxRef: ExtensionContext | null = null;
  let controller: OllamaUsageController | null = null;

  const now = overrides.now ?? Date.now;
  const timers = overrides.timers ?? nodeTimers();
  const getApiKey = overrides.getApiKey ?? defaultGetApiKey;
  const client = new OllamaClient({
    ...(overrides.fetchImpl ? { fetchImpl: overrides.fetchImpl } : {}),
    now,
  });
  const controllerDeps: ControllerDeps = {
    client,
    now,
    getApiKey,
    timers,
    publish: (line) => {
      const ctx = ctxRef;
      // Publishing requires an interactive session; elsewhere it is a no-op.
      if (ctx !== null && ctx.mode === "tui") {
        ctx.ui.setStatus(STATUS_KEY, line);
      }
    },
  };

  /**
   * Aligns the polling session with model eligibility (RF-OU-MOD-02):
   *  - ineligible → stop timers/requests and hide the status;
   *  - eligible → a single polling session (starting one never duplicates timers).
   */
  const syncModel = (ctx: ExtensionContext, model: ExtensionContext["model"]): void => {
    ctxRef = ctx;
    if (!isModelEligible(model)) {
      controller?.stop();
      return;
    }
    if (controller === null) controller = new OllamaUsageController(controllerDeps);
    if (!controller.isActive()) controller.start();
  };

  pi.on("session_start", async (_event, ctx) => {
    ctxRef = ctx;
    // Only TUI creates timers or performs automatic reads (RF-OU-LIFE-02).
    if (ctx.mode === "tui") syncModel(ctx, ctx.model);
  });

  pi.on("model_select", async (event, ctx) => {
    if (ctx.mode !== "tui") return;
    syncModel(ctx, event.model ?? ctx.model);
  });

  pi.on("session_shutdown", async () => {
    controller?.dispose();
    controller = null;
    ctxRef = null;
  });

  pi.registerCommand("ollama-usage", {
    description: "Ollama Cloud usage: refresh balance, quota and credits in the minifooter",
    getArgumentCompletions: (prefix: string) => {
      const items = [{ value: "refresh", label: "refresh", description: "Refresh Ollama balance now" }];
      const filtered = items.filter((item) => item.value.startsWith(prefix));
      return filtered.length > 0 ? filtered : null;
    },
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      const subcommand = (args ?? "").trim().toLowerCase();

      if (subcommand !== "" && subcommand !== "refresh") {
        ctx.ui.notify("Uso: /ollama-usage [refresh]", "info");
        return;
      }
      if (ctx.mode !== "tui") {
        ctx.ui.notify("ollama-usage: la visualización en el minifooter requiere modo interactivo (TUI)", "info");
        return;
      }
      if (!isModelEligible(ctx.model)) {
        ctx.ui.notify("ollama-usage: el modelo activo no es de Ollama Cloud", "info");
        return;
      }

      ctxRef = ctx;
      if (controller === null) controller = new OllamaUsageController(controllerDeps);
      if (!controller.isActive()) controller.start();

      const outcome = await controller.refreshManual();
      if (outcome.outcome === "rate_limited") {
        const seconds = Math.ceil(outcome.waitMs / 1000);
        ctx.ui.notify(`ollama-usage: límite de peticiones; espera ${seconds}s y vuelve a intentarlo`, "info");
      } else if (outcome.outcome === "no_key") {
        ctx.ui.notify("ollama-usage: OLLAMA_API_KEY no está definida en el entorno", "info");
      }
    },
  });
}

/** Reads the credential from the environment only, without trimming secrets into logs (RF-OU-CFG-01). */
function defaultGetApiKey(): string | undefined {
  const value = process.env["OLLAMA_API_KEY"];
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}
