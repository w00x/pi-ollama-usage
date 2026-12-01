/**
 * Pi adapter tests (`src/index.ts`): eligibility wiring, model_select
 * transitions, command behavior and lifecycle cleanup (SRS RF-OU-MOD-02,
 * RF-OU-CMD-01, RF-OU-LIFE-01/02). Covers acceptance criterion 9.
 */

import { describe, expect, it, vi } from "vitest";
import ollamaUsageExtension from "../src/index.ts";
import { FAKE_API_KEY, VALID_BALANCE_PAYLOAD, createManualClock, deferred, settle } from "./helpers/clock.ts";

const T0 = 1_700_000_000_000;

interface ModelRef {
  id: string;
  provider: string;
  baseUrl: string;
}

type FakeCtx = {
  mode: "tui" | "rpc" | "json" | "print";
  model: ModelRef | undefined;
  ui: { setStatus: ReturnType<typeof vi.fn>; notify: ReturnType<typeof vi.fn> };
};

const ollamaCloud: ModelRef = { id: "gpt-oss:120b-cloud", provider: "ollama", baseUrl: "https://ollama.com" };
const ollamaAlias: ModelRef = { id: "qwen3-coder:cloud", provider: "ollama", baseUrl: "http://localhost:11434" };
const localModel: ModelRef = { id: "llama3:8b", provider: "ollama", baseUrl: "http://localhost:11434" };
const otherModel: ModelRef = { id: "claude-sonnet-4-5", provider: "anthropic", baseUrl: "https://api.anthropic.com" };

interface FakeCommand {
  handler: (args: string, ctx: FakeCtx) => Promise<void>;
  getArgumentCompletions?: (prefix: string) => unknown;
}

function createFakePi(): {
  pi: unknown;
  emit(name: string, event: unknown, ctx: FakeCtx): Promise<void>;
  commands: Map<string, FakeCommand>;
} {
  const handlers = new Map<string, Array<(event: never, ctx: never) => Promise<unknown>>>();
  const commands = new Map<string, FakeCommand>();
  const pi = {
    on(name: string, handler: (event: never, ctx: never) => Promise<unknown>) {
      const list = handlers.get(name) ?? [];
      list.push(handler);
      handlers.set(name, list);
      return () => {
        /* unused */
      };
    },
    registerCommand(name: string, definition: FakeCommand) {
      commands.set(name, definition);
    },
  };
  return {
    pi,
    commands,
    async emit(name, event, ctx) {
      for (const handler of handlers.get(name) ?? []) {
        await (handler as (e: unknown, c: unknown) => Promise<unknown>)(event, ctx);
      }
    },
  };
}

function createCtx(overrides: Partial<Pick<FakeCtx, "mode" | "model">> = {}): FakeCtx {
  return {
    mode: overrides.mode ?? "tui",
    model: overrides.model ?? undefined,
    ui: { setStatus: vi.fn(), notify: vi.fn() },
  };
}

function jsonOk(): () => Promise<Response> {
  return async () => new Response(JSON.stringify(VALID_BALANCE_PAYLOAD), { status: 200 });
}

interface Harness {
  settle: () => Promise<void>;
  emit: (name: string, event: unknown, ctx: FakeCtx) => Promise<void>;
  commands: Map<string, FakeCommand>;
  clock: ReturnType<typeof createManualClock>;
  fetchMock: ReturnType<typeof vi.fn>;
}

interface HarnessOptions {
  fetchBehavior?: () => Promise<Response>;
  /** `key: undefined` exercises the missing-credential path. */
  key?: string | undefined;
}

function createHarness(options: HarnessOptions = {}): Harness {
  const fake = createFakePi();
  const clock = createManualClock(T0);
  const fetchMock = vi.fn(options.fetchBehavior ?? jsonOk());
  const apiKey = "key" in options ? options.key : FAKE_API_KEY;
  ollamaUsageExtension(fake.pi as never, {
    fetchImpl: fetchMock as unknown as typeof fetch,
    now: clock.clock.now,
    timers: clock.timers,
    getApiKey: () => apiKey,
  });
  return {
    settle,
    emit: fake.emit,
    commands: fake.commands,
    clock,
    fetchMock,
  };
}

describe("model eligibility wiring (RF-OU-MOD-01/02, CA-9)", () => {
  it("starts one polling session for an Ollama Cloud model and hides it for others", async () => {
    // The very first request stays in flight so the model switch can abort it.
    const hanging = deferred<Response>();
    let firstCall = true;
    const h = createHarness({
      fetchBehavior: async () => {
        if (firstCall) {
          firstCall = false;
          return hanging.promise;
        }
        return jsonOk()();
      },
    });
    const startCtx = createCtx({ model: ollamaCloud });
    const selCtx = createCtx({ model: otherModel });

    await h.emit("session_start", { reason: "startup" }, startCtx);
    await h.settle();
    expect(h.fetchMock).toHaveBeenCalledTimes(1);
    expect(startCtx.ui.setStatus).toHaveBeenLastCalledWith("ollama-usage", "Ollama · cargando…");
    expect(h.clock.pendingCount()).toBe(2);

    // Switch to a non-eligible model while the request is in flight:
    // status cleared, timers cleared and the active request aborted.
    await h.emit("model_select", { model: otherModel, previousModel: ollamaCloud, source: "set" }, selCtx);
    await h.settle();
    expect(selCtx.ui.setStatus).toHaveBeenLastCalledWith("ollama-usage", undefined);
    expect(h.clock.pendingCount()).toBe(0);
    const inFlightSignal = (h.fetchMock.mock.calls.at(-1)?.[1] as RequestInit | undefined)?.["signal"] as AbortSignal;
    expect(inFlightSignal.aborted).toBe(true);

    // A very late response of the aborted session publishes nothing new.
    hanging.resolve(await jsonOk()());
    await h.settle();
    expect(selCtx.ui.setStatus).toHaveBeenLastCalledWith("ollama-usage", undefined);
    expect(h.fetchMock).toHaveBeenCalledTimes(1);

    // No pending timers → no requests even as time passes.
    h.clock.advance(600_000);
    expect(h.fetchMock).toHaveBeenCalledTimes(1);

    // Back to an eligible model: exactly one new session, one refresh, no duplicates.
    const backCtx = createCtx({ model: ollamaCloud });
    await h.emit("model_select", { model: ollamaCloud, previousModel: otherModel, source: "set" }, backCtx);
    await h.settle();
    expect(h.fetchMock).toHaveBeenCalledTimes(2);
    expect(backCtx.ui.setStatus).toHaveBeenLastCalledWith("ollama-usage", expect.stringContaining("Plan 27.5%"));

    await h.emit(
      "model_select",
      { model: ollamaAlias, previousModel: ollamaCloud, source: "cycle" },
      createCtx({ model: ollamaAlias }),
    );
    await h.settle();
    expect(h.fetchMock).toHaveBeenCalledTimes(2); // eligible → eligible: no extra request
    expect(h.clock.pendingCount()).toBe(2);

    // A local Ollama model without :cloud is not eligible either.
    await h.emit(
      "model_select",
      { model: localModel, previousModel: ollamaAlias, source: "cycle" },
      createCtx({ model: localModel }),
    );
    await h.settle();
    expect(h.clock.pendingCount()).toBe(0);
  });

  it("does nothing automatically outside TUI mode (RF-OU-LIFE-02)", async () => {
    for (const mode of ["rpc", "json", "print"] as const) {
      const h = createHarness();
      const ctx = createCtx({ mode, model: ollamaCloud });
      await h.emit("session_start", { reason: "startup" }, ctx);
      await h.settle();
      expect(h.fetchMock).not.toHaveBeenCalled();
      expect(ctx.ui.setStatus).not.toHaveBeenCalled();
      expect(h.clock.pendingCount()).toBe(0);
    }
  });

  it("shows sin API key without polling when the credential is missing", async () => {
    const h = createHarness({ key: undefined });
    const ctx = createCtx({ model: ollamaCloud });
    await h.emit("session_start", { reason: "startup" }, ctx);
    await h.settle();
    expect(ctx.ui.setStatus).toHaveBeenLastCalledWith("ollama-usage", "Ollama · sin API key");
    expect(h.fetchMock).not.toHaveBeenCalled();
    expect(h.clock.pendingCount()).toBe(0);
  });
});

describe("manual command (RF-OU-CMD-01)", () => {
  it("registers /ollama-usage and refreshes with TUI + eligible model", async () => {
    const h = createHarness();
    const ctx = createCtx({ model: ollamaCloud });

    await h.emit("session_start", { reason: "startup" }, ctx);
    await h.settle();
    const baseCalls = h.fetchMock.mock.calls.length;
    expect(baseCalls).toBe(1);

    const command = h.commands.get("ollama-usage");
    expect(command).toBeDefined();
    await command?.handler("refresh", ctx);
    await h.settle();
    expect(h.fetchMock.mock.calls.length).toBe(baseCalls + 1);
    expect(ctx.ui.setStatus).toHaveBeenLastCalledWith("ollama-usage", expect.stringContaining("Plan 27.5%"));
  });

  it("requires interactive mode and an eligible model", async () => {
    const h = createHarness();
    const jsonCtx = createCtx({ mode: "json", model: ollamaCloud });
    const foreignCtx = createCtx({ model: otherModel });

    const command = h.commands.get("ollama-usage");
    await command?.handler("refresh", jsonCtx);
    await command?.handler("refresh", foreignCtx);
    await h.settle();

    expect(jsonCtx.ui.notify).toHaveBeenCalledWith(expect.stringContaining("requiere"), "info");
    expect(foreignCtx.ui.notify).toHaveBeenCalledWith(expect.stringContaining("no es de Ollama Cloud"), "info");
    expect(h.fetchMock).not.toHaveBeenCalled();
  });

  it("shows help for unknown arguments and offers refresh completion", async () => {
    const h = createHarness();
    const ctx = createCtx({ model: ollamaCloud });

    const command = h.commands.get("ollama-usage");
    await command?.handler("force 9000", ctx);
    expect(ctx.ui.notify).toHaveBeenCalledWith("Uso: /ollama-usage [refresh]", "info");

    expect(command?.getArgumentCompletions?.("ref")).toEqual([
      { value: "refresh", label: "refresh", description: "Refresh Ollama balance now" },
    ]);
    expect(command?.getArgumentCompletions?.("x")).toBeNull();
  });

  it("informs the wait when the command runs during a Retry-After block", async () => {
    const h = createHarness({
      fetchBehavior: async () => new Response("{}", { status: 429, headers: { "retry-after": "120" } }),
    });
    const ctx = createCtx({ model: ollamaCloud });

    await h.emit("session_start", { reason: "startup" }, ctx);
    await h.settle();
    const calls = h.fetchMock.mock.calls.length;
    expect(calls).toBe(1);

    const command = h.commands.get("ollama-usage");
    await command?.handler("refresh", ctx);
    await h.settle();

    expect(h.fetchMock.mock.calls.length).toBe(calls);
    expect(ctx.ui.notify).toHaveBeenCalledWith(expect.stringContaining("espera 120s"), "info");
  });
});

describe("session lifecycle (RF-OU-LIFE-01)", () => {
  it("session_shutdown clears timers, aborts the request and clears the status", async () => {
    const h = createHarness();
    const ctx = createCtx({ model: ollamaCloud });

    await h.emit("session_start", { reason: "startup" }, ctx);
    await h.settle();
    expect(h.clock.pendingCount()).toBe(2);

    await h.emit("session_shutdown", { reason: "quit" }, ctx);
    expect(h.clock.pendingCount()).toBe(0);
    expect(ctx.ui.setStatus).toHaveBeenLastCalledWith("ollama-usage", undefined);

    h.clock.advance(600_000);
    const calls = h.fetchMock.mock.calls.length;
    await h.settle();
    expect(h.fetchMock.mock.calls.length).toBe(calls);
  });
});
