# pi-ollama-usage

A [Pi](https://pi.dev) extension that shows **Ollama Cloud** usage in the TUI minifooter: percentage of the included plan quota already used, time remaining until the end of the period, and available credits in USD.

```text
Ollama · Plan 27.5% ↻13d 9h · $97.50
```

- **Plan 27.5%** — percentage of `included.allowance_usd` already consumed (`max(0, allowance − balance) / allowance`).
- **↻13d 9h** — time remaining until `included.period.until` (recomputed locally every 30 s, no network).
- **$97.50** — total available credits: remaining included balance + non-expired purchased credits.

The extension only queries `GET https://ollama.com/api/balance` (one automatic read per minute at most; never inference). It is **conditional on the active model**: it only appears when Pi is running an Ollama Cloud model; with any other provider, a local model without a `:cloud` alias, or no model selected, there is no status, no timers and no requests.

Official install method:

```bash
pi install git:github.com/w00x/pi-ollama-usage@master
```

## Requirements

- Pi 1.7.0 or compatible.
- Node.js 22.19+ (already part of the Pi runtime).
- The `OLLAMA_API_KEY` environment variable (your Ollama Cloud key).

No runtime dependencies: Pi supplies `@earendil-works/pi-coding-agent` as a peer; nothing else is needed at runtime.

## Installation

### Official method — managed install

```bash
pi install git:github.com/w00x/pi-ollama-usage@master
```

Pi clones the repository, reconciles it to the ref and registers it as a package in your `settings.json` (managed install, dependency handling included). Update later with:

```bash
pi update --extensions
```

### Alternatives

**Settings.json** (declarative equivalent) in `~/.pi/agent/settings.json`:

```json
{
  "packages": [
    "git:github.com/w00x/pi-ollama-usage@master"
  ]
}
```

**Manual clone — global (all projects):**

```bash
git clone git@github.com:w00x/pi-ollama-usage.git ~/.pi/agent/extensions/pi-ollama-usage
```

No `npm install` required. To update: `cd ~/.pi/agent/extensions/pi-ollama-usage && git pull`, then `/reload`.

**Manual clone — project only:**

```bash
git clone git@github.com:w00x/pi-ollama-usage.git /path/to/project/.pi/extensions/pi-ollama-usage
```

**Quick trial without installing:**

```bash
pi -e ~/projects/pi-ollama-usage/src/index.ts
```

## Configuration

| Variable | Required | Description |
| :--- | :--- | :--- |
| `OLLAMA_API_KEY` | Yes | Ollama Cloud key. Read from the environment at session start and on every manual refresh; never logged, persisted, or accepted as a command argument. |

Pi inherits your shell environment, so export the key before launching `pi` (e.g. in `~/.zshrc`):

```bash
export OLLAMA_API_KEY="your-ollama-cloud-key"
```

The key is sent only as `Authorization: Bearer <OLLAMA_API_KEY>` against `https://ollama.com/api/balance`.

## Minifooter format and states

| State | Line |
| :--- | :--- |
| Valid reading | `Ollama · Plan 27.5% ↻13d 9h · $97.50` |
| Loading without data | `Ollama · cargando…` |
| Missing API key | `Ollama · sin API key` |
| Stale data after a failure | `Ollama ⚠ Plan 27.5% ↻13d 9h · $97.50` |
| Error without data | `Ollama · error <cause>` |
| Zero included quota | `Ollama · Plan n/a ↻13d 9h · $97.50` |

Brief error causes: `solicitud` (400), `auth` (401), `acceso` (403), `límite` (429), `servicio` (5xx), `red` (timeout/DNS) and `respuesta` (incompatible JSON/contract). Status text is plain (no ANSI): it stays readable on narrow terminals or terminals without Unicode glyph support. The status labels are fixed Spanish keywords defined by the product spec and are shown as-is.

Calculation details:

- The percentage refers **only to the included quota**; purchased credits are never mixed in.
- With `allowance_usd: 0` the percentage renders as `n/a`; credits and countdown remain visible.
- The countdown is always derived from `period.until − now`, with minutes rounded up (`0m` when it ends).
- The `$` total does not represent historical spend (`usage_usd`); it is the available balance.

## Command

```text
/ollama-usage          # requests an update (alias of refresh)
/ollama-usage refresh  # ditto
```

- Requires interactive mode (TUI) and an active Ollama Cloud model; otherwise it reports and does not query anything.
- Reuses any in-flight request (single-flight) and respects an active `429 Retry-After` block, reporting the remaining wait.
- Unknown arguments show the usage help.

## Behavior

- First read at session start (or when an eligible model is selected) and automatic refresh every 60 s.
- The countdown refreshes locally every 30 s with zero requests.
- A network failure keeps the last values with the `⚠` marker and recovers on the next cycle without reloading Pi.
- After a `400/401/403` the automatic loop stops (manual attempts still possible); with `429` it waits at least the reported `Retry-After` (60 s minimum when the header is missing).
- `session_shutdown` clears timers, in-flight requests and the minifooter entry, so `/reload`, `/new`, `/resume`, `/fork` and exit leave no leftover resources.

## Privacy and security

- The key is read only from `OLLAMA_API_KEY`; it is never written to logs, errors, fixtures or history, and never accepted as an argument.
- Error messages are sanitized: they never include headers, tokens, URLs with credentials or the remote error body.
- Only `https://ollama.com/api/balance` is contacted; no inference calls and no `/api/usage` reads.
- Telemetry failures never interrupt prompts, streaming, tools or Pi shutdown.

## Development

```bash
npm install        # development dependencies (vitest, typescript)
npm test           # unit suites, no real network traffic
npm run typecheck  # tsc --noEmit
```

Optional authenticated smoke test (one non-destructive `GET /api/balance`; requires `OLLAMA_API_KEY` in the environment, never prints the key, never calls inference):

```bash
node scripts/smoke-balance.mjs
```

## Limitations (v1.0)

- Only the current monetary contract of `/api/balance`; any other structure is reported as `error respuesta`.
- No graphs, per-model history, token breakdown, team management (`scope=team`) or credit purchases.
- No persistence: the snapshot lives in memory per session.
