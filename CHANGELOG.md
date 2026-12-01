# Changelog — ollama-usage

## [1.0.0] - 2026-12-01

Primera versión estable.

- Minifooter `Ollama · Plan <pct>% ↻<countdown> · $<total>` vía `ctx.ui.setStatus("ollama-usage", ...)`.
- Elegibilidad de Ollama Cloud: hostname `ollama.com` o provider `ollama` + alias `id:cloud`; ocultación inmediata al cambiar de modelo.
- Polling de 60 s con single-flight, timeout de 10 s y cache en memoria; render local cada 30 s para countdowns.
- Manejo de errores tipado y saneado: 400/401/403 sin reintento automático, `429 Retry-After` respetado (mínimo 60 s), 5xx/red transitorios con datos stale `⚠`.
- Comando `/ollama-usage [refresh]` con single-flight, ayuda y respeto del bloqueo de rate limit.
- Ciclo de vida por sesión: recursos creados en `session_start` y liberados idempotentemente en `session_shutdown` (cero timers/requests tras `/reload`, `/new`, `/resume`, `/fork` o salida).
- 80 pruebas unitarias (vitest) con reloj, timers y HTTP inyectados; sin tráfico real ni credenciales.
