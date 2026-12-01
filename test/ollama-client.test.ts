/**
 * HTTP client tests: request shape, contract handling, timeout/cancel and
 * error classification (SRS RF-OU-API-01/02/03, §6.1, §6.2). All traffic is
 * mocked — no real network, no real credentials.
 */

import { describe, expect, it, vi } from "vitest";
import { OllamaClient, parseRetryAfter } from "../src/ollama-client.ts";
import { OllamaUsageError } from "../src/types.ts";
import { FAKE_API_KEY, VALID_BALANCE_PAYLOAD } from "./helpers/clock.ts";

function jsonOk(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function statusOnly(status: number, headers: Record<string, string> = {}): Response {
  return new Response("{}", { status, headers });
}

/** fetch that never resolves and rejects with AbortError when its signal fires. */
function hangingFetch(): typeof fetch {
  return ((_url: unknown, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      const signal = init?.["signal"] as AbortSignal | undefined;
      const abort = (): void => {
        reject(new DOMException("The operation was aborted.", "AbortError"));
      };
      if (signal?.aborted) return abort();
      signal?.addEventListener("abort", abort, { once: true });
    })) as unknown as typeof fetch;
}

async function expectKind(promise: Promise<unknown>, kind: OllamaUsageError["kind"]): Promise<OllamaUsageError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(OllamaUsageError);
    const typed = error as OllamaUsageError;
    expect(typed.kind).toBe(kind);
    return typed;
  }
  throw new Error(`expected promise to reject with ${kind}`);
}

describe("OllamaClient.getBalance — request shape (RF-OU-API-01)", () => {
  it("performs a GET without query params with Bearer auth and Accept JSON", async () => {
    const fetchMock = vi.fn(async () => jsonOk(VALID_BALANCE_PAYLOAD));
    const client = new OllamaClient({ fetchImpl: fetchMock as unknown as typeof fetch, now: () => 111 });

    await client.getBalance(FAKE_API_KEY);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://ollama.com/api/balance");
    expect(new URL(url).search).toBe("");
    expect(init.method).toBe("GET");
    expect(init.headers).toMatchObject({
      Authorization: `Bearer ${FAKE_API_KEY}`,
      Accept: "application/json",
    });
    expect(init.body).toBeUndefined();
  });

  it("resolves with the normalized snapshot using the injected clock", async () => {
    const client = new OllamaClient({
      fetchImpl: async () => jsonOk(VALID_BALANCE_PAYLOAD),
      now: () => 424242,
    });
    const snapshot = await client.getBalance(FAKE_API_KEY);
    expect(snapshot.period.used_percent).toBeCloseTo(27.5, 10);
    expect(snapshot.credits.total_usd).toBeCloseTo(97.5, 10);
    expect(snapshot.period.ends_at).toBe(Date.parse("2026-10-15T09:30:00Z"));
    expect(snapshot.fetched_at).toBe(424242);
  });
});

describe("OllamaClient.getBalance — contract rejection (RF-OU-API-02)", () => {
  it("rejects non-JSON bodies as invalid_response", async () => {
    const client = new OllamaClient({
      fetchImpl: async () => new Response("<html>oops</html>", { status: 200 }),
    });
    await expectKind(client.getBalance(FAKE_API_KEY), "invalid_response");
  });

  it("rejects structurally incompatible payloads without replacing data", async () => {
    const withoutPurchased = ({ included: VALID_BALANCE_PAYLOAD["included"] });
    const withBadPeriod = structuredClone(VALID_BALANCE_PAYLOAD) as Record<string, unknown>;
    (withBadPeriod as { included: { period: { from: string } } })["included"].period.from =
      "2026-12-31T00:00:00Z"; // from after until

    const client = new OllamaClient({ fetchImpl: async () => jsonOk({}) });
    await expectKind(client.getBalance(FAKE_API_KEY), "invalid_response");

    const client2 = new OllamaClient({ fetchImpl: async () => jsonOk(withoutPurchased) });
    await expectKind(client2.getBalance(FAKE_API_KEY), "invalid_response");

    const client3 = new OllamaClient({ fetchImpl: async () => jsonOk(withBadPeriod) });
    await expectKind(client3.getBalance(FAKE_API_KEY), "invalid_response");
  });
});

describe("OllamaClient.getBalance — HTTP errors (§6.2)", () => {
  const cases: Array<{ status: number; kind: OllamaUsageError["kind"] }> = [
    { status: 400, kind: "invalid_request" },
    { status: 401, kind: "unauthorized" },
    { status: 403, kind: "forbidden" },
    { status: 503, kind: "unavailable" },
    { status: 404, kind: "unavailable" },
    { status: 500, kind: "unavailable" },
  ];

  for (const { status, kind } of cases) {
    it(`maps HTTP ${status} → ${kind}`, async () => {
      const client = new OllamaClient({ fetchImpl: async () => statusOnly(status) });
      const error = await expectKind(client.getBalance(FAKE_API_KEY), kind);
      expect(error.message).not.toContain(FAKE_API_KEY);
      expect(error.message).not.toContain("Bearer");
    });
  }

  it("maps 429 to rate_limited carrying the parsed Retry-After", async () => {
    const client = new OllamaClient({ fetchImpl: async () => statusOnly(429, { "retry-after": "120" }) });
    const error = await expectKind(client.getBalance(FAKE_API_KEY), "rate_limited");
    expect(error.retryAfterMs).toBe(120_000);
  });

  it("returns null Retry-After when the header is missing or invalid", async () => {
    const client = new OllamaClient({ fetchImpl: async () => statusOnly(429) });
    const error = await expectKind(client.getBalance(FAKE_API_KEY), "rate_limited");
    expect(error.retryAfterMs).toBeNull();

    const client2 = new OllamaClient({ fetchImpl: async () => statusOnly(429, { "retry-after": "soon" }) });
    const error2 = await expectKind(client2.getBalance(FAKE_API_KEY), "rate_limited");
    expect(error2.retryAfterMs).toBeNull();
  });

  it("sanitizes error messages: no remote body and no credentials leak", async () => {
    const client = new OllamaClient({
      fetchImpl: async () => new Response('{"error":"secret leak attempt SK-1234"}', { status: 403 }),
    });
    const error = await expectKind(client.getBalance(FAKE_API_KEY), "forbidden");
    expect(error.message).not.toContain("secret leak");
    expect(error.message).not.toContain("SK-1234");
  });
});

describe("OllamaClient.getBalance — timeout, cancel and network (RF-OU-API-03)", () => {
  it("classifies the 10s timeout as network", async () => {
    const client = new OllamaClient({ fetchImpl: hangingFetch(), timeoutMs: 15 });
    const error = await expectKind(client.getBalance(FAKE_API_KEY), "network");
    expect(error.message).not.toContain("Bearer");
  });

  it("propagates an external shutdown abort as aborted", async () => {
    const controller = new AbortController();
    const client = new OllamaClient({ fetchImpl: hangingFetch(), timeoutMs: 10_000 });
    const promise = client.getBalance(FAKE_API_KEY, controller.signal);
    setTimeout(() => controller.abort(), 5);
    await expectKind(promise, "aborted");
  });

  it("rejects immediately when the external signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const client = new OllamaClient({ fetchImpl: hangingFetch(), timeoutMs: 10_000 });
    await expectKind(client.getBalance(FAKE_API_KEY, controller.signal), "aborted");
  });

  it("maps DNS/socket failures (TypeError) to network", async () => {
    const client = new OllamaClient({
      fetchImpl: (async () => {
        throw new TypeError("fetch failed: getaddrinfo EAI_AGAIN ollama.com");
      }) as unknown as typeof fetch,
    });
    await expectKind(client.getBalance(FAKE_API_KEY), "network");
  });
});

describe("parseRetryAfter (RF-OU-POLL-03)", () => {
  const NOW = 1_000_000_000_000;

  it("parses delta-seconds", () => {
    expect(parseRetryAfter("120", NOW)).toBe(120_000);
    expect(parseRetryAfter("0", NOW)).toBe(0);
  });

  it("parses HTTP-date relative to the injected clock", () => {
    expect(parseRetryAfter(new Date(NOW + 30_000).toUTCString(), NOW)).toBe(30_000);
    expect(parseRetryAfter(new Date(NOW - 30_000).toUTCString(), NOW)).toBe(0);
  });

  it("returns null for absent, empty or invalid values", () => {
    expect(parseRetryAfter(null, NOW)).toBeNull();
    expect(parseRetryAfter("", NOW)).toBeNull();
    expect(parseRetryAfter("now please", NOW)).toBeNull();
  });
});
