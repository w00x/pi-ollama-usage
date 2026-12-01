#!/usr/bin/env node
/**
 * Optional authenticated smoke test for `ollama-usage`.
 *
 * Performs ONE non-destructive GET https://ollama.com/api/balance with the
 * key from the OLLAMA_API_KEY environment variable (SRS §6.5). It never
 * prints the key, never calls inference endpoints and never writes the
 * response to disk.
 *
 * Usage: OLLAMA_API_KEY=... node scripts/smoke-balance.mjs
 */

const URL_ = "https://ollama.com/api/balance";

const key = process.env["OLLAMA_API_KEY"];
if (typeof key !== "string" || key.trim() === "") {
  console.error("OLLAMA_API_KEY is not set; skipping the smoke test.");
  process.exit(1);
}

try {
  const response = await fetch(URL_, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${key.trim()}`,
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(10_000),
  });

  console.log(`HTTP status: ${response.status}`);
  if (response.status === 429) {
    console.log(`Retry-After: ${response.headers.get("retry-after") ?? "<absent>"}`);
  }
  if (response.status !== 200) {
    console.log("Non-200 response: not printing the body.");
    process.exit(0);
  }

  const payload = (await response.json());
  const included = payload?.included;
  const purchased = payload?.purchased;
  const contractOk =
    typeof included?.balance_usd === "number" &&
    typeof included?.allowance_usd === "number" &&
    typeof included?.period?.from === "string" &&
    typeof included?.period?.until === "string" &&
    typeof purchased?.balance_usd === "number";

  console.log(`Current monetary contract: ${contractOk ? "OK" : "NOT RECOGNIZED"}`);
  if (contractOk) {
    const allowance = included.allowance_usd;
    const balance = included.balance_usd;
    const used = Math.max(0, allowance - balance);
    const percent = allowance > 0 ? `${Math.round((used / allowance) * 1000) / 10}%` : "n/a";
    console.log(`Period: ${included.period.from} → ${included.period.until}`);
    console.log(`Included quota used: ${percent}`);
    console.log(`Available credits: $${(balance + purchased.balance_usd).toFixed(2)}`);
    console.log("No inference calls were made.");
  }
} catch (error) {
  const name = error?.name ?? "unknown";
  console.error(`Request failed: ${name}`); // never log the key or the full error payload
  process.exit(1);
}
