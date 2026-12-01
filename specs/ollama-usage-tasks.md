# Ollama Usage para Pi — Requisitos Funcionales

> Última actualización: 2026-12-01 (implementación v1.0.0)

---

## Módulo de Detección del Modelo Activo

- [x] **RF-OU-MOD-01** — Elegibilidad de Ollama Cloud
  - [x] Implementar la evaluación de `ctx.model` mediante hostname `ollama.com` o provider `ollama` con alias `:cloud`.
  - [x] Tratar como no elegibles otros proveedores, modelos locales no cloud y ausencia de modelo.
  - [x] Analizar `baseUrl` con parser de URL, sin coincidencias por substring ni por nombre comercial.
  - [x] Probar Ollama directo, alias local `:cloud`, Ollama local, otro proveedor, URL inválida y modelo ausente. (`test/domain.test.ts`)

- [x] **RF-OU-MOD-02** — Cambio de modelo
  - [x] Leer `ctx.model` en `session_start` y suscribirse a `model_select`.
  - [x] Al pasar a un modelo no elegible, limpiar el status, detener timers y abortar la request activa.
  - [x] No mostrar carga, errores, falta de clave ni datos anteriores mientras el modelo no sea elegible.
  - [x] Reanudar una única sesión de polling al volver a Ollama Cloud y bloquear refresh manual en modelos no elegibles.
  - [x] Probar cambios Ollama → otro proveedor → Ollama y eventos repetidos sin duplicar timers. (`test/adapter.test.ts`)

## Módulo de Configuración y Autenticación

- [x] **RF-OU-CFG-01** — Lectura de credencial
  - [x] Leer `OLLAMA_API_KEY` al iniciar la sesión y en cada refresh manual.
  - [x] Mostrar `Ollama · sin API key` solo con modelo elegible y evitar HTTP/polling cuando falte.
  - [x] Permitir reintento manual sin reinstalar ni recargar la extensión.
  - [x] Probar clave ausente, vacía y posteriormente disponible. (`test/controller.test.ts`)

- [x] **RF-OU-CFG-02** — Configuración cerrada y segura
  - [x] Fijar el origen runtime a `https://ollama.com` y no aceptar secretos por comando.
  - [x] Sanitizar errores y excluir headers/tokens de logs, snapshots y notificaciones.
  - [x] Añadir fixtures y ejemplos exclusivamente con credenciales ficticias.

## Módulo Cliente Ollama

- [x] **RF-OU-API-01** — Consulta de balance
  - [x] Implementar `OllamaClient.getBalance()` con `fetch` nativo y Bearer auth.
  - [x] Ejecutar GET sin query params a `/api/balance`; no llamar a inferencia ni `/api/usage`.
  - [x] Verificar método, URL, headers y parseo de respuestas 200 mediante mocks. (`test/ollama-client.test.ts`)

- [x] **RF-OU-API-02** — Validación del contrato
  - [x] Definir DTOs para saldo incluido, cupo del periodo, periodo y créditos comprados.
  - [x] Exigir `included.balance_usd`, `included.allowance_usd`, `included.period` y `purchased.balance_usd`.
  - [x] Validar importes finitos/no negativos y fechas válidas con `period.from < period.until`.
  - [x] Admitir cupo cero, ignorar campos desconocidos y rechazar estructuras no compatibles sin sobrescribir snapshots válidos.
  - [x] Probar el contrato actual, campos ausentes, JSON inválido, periodo inválido y valores frontera.

- [x] **RF-OU-API-03** — Timeout, cancelación y concurrencia
  - [x] Aplicar timeout de 10 segundos y propagar una señal de shutdown.
  - [x] Implementar single-flight para polling y refresh manual.
  - [x] Capturar timeout/abort sin promesas rechazadas no manejadas.
  - [x] Probar timeout, cancelación y dos refrescos simultáneos con una única llamada fetch.

## Módulo de Dominio y Cálculos

- [x] **RF-OU-DOM-01** — Consumo del cupo incluido
  - [x] Implementar `used_usd = max(0, allowance_usd - balance_usd)` y `(used_usd / allowance_usd) * 100`.
  - [x] Representar como `null`/`n/a` el porcentaje cuando el cupo sea cero.
  - [x] Limitar defensivamente el porcentaje a `[0,100]` y mostrar como máximo un decimal sin `.0` innecesario.
  - [x] Probar cupo 100/saldo 72.50 → 27.5%, saldo mayor que cupo, cupo cero, 0%, 100% y decimales.

- [x] **RF-OU-DOM-02** — Tiempo hasta el final del periodo
  - [x] Calcular el countdown desde `included.period.until` y un reloj inyectado.
  - [x] Implementar formatos `45m`, `2h 14m`, `13d 9h` y `0m`.
  - [x] Redondear a minutos hacia arriba y limitar valores negativos a cero.
  - [x] Probar pasado, segundos residuales, cambio de día y timestamps UTC.

- [x] **RF-OU-DOM-03** — Créditos disponibles
  - [x] Calcular siempre `included.balance_usd + purchased.balance_usd`.
  - [x] Conservar saldos incluido/comprado por separado y el total normalizado.
  - [x] Formatear USD con dos decimales sin usar `allowance_usd` como saldo.
  - [x] Probar el contrato actual, cero y valores decimales.

## Módulo de Actualización y Caché

- [x] **RF-OU-POLL-01** — Actualización inicial y periódica
  - [x] Crear el controlador tras `session_start` con modelo elegible y primer refresh no bloqueante.
  - [x] Programar lecturas cada 60 segundos sin solapamiento.
  - [x] Guardar `fetched_at` y el último snapshot válido únicamente en memoria.
  - [x] Probar arranque, ticks consecutivos y petición más lenta que el intervalo. (`test/controller.test.ts`)

- [x] **RF-OU-POLL-02** — Countdown sin red
  - [x] Programar render local cada 30 segundos.
  - [x] Recalcular únicamente countdowns, sin cambiar porcentajes/saldos ni llamar a fetch.
  - [x] Probar que varios ticks de render no incrementan el contador de requests.

- [x] **RF-OU-POLL-03** — Rate limit
  - [x] Extraer y validar `Retry-After` y calcular `retry_not_before`.
  - [x] Bloquear polling y refresh manual hasta vencer el plazo.
  - [x] Aplicar una espera mínima de 60 segundos si el header falta o es inválido.
  - [x] Probar `Retry-After: 120`, header inválido y comando durante el bloqueo.

- [x] **RF-OU-POLL-04** — Fallos y datos desactualizados
  - [x] Conservar y marcar el último snapshot ante red, timeout, 503 o respuesta inválida.
  - [x] Mostrar error breve cuando no exista lectura previa.
  - [x] Evitar bucles automáticos para 400/401/403 y permitir comprobación manual.
  - [x] Probar recuperación posterior sin recargar Pi.

## Módulo Minifooter

- [x] **RF-OU-UI-01** — Representación compacta
  - [x] Publicar una línea con clave `ollama-usage` mediante `ctx.ui.setStatus()`.
  - [x] Implementar `Ollama · Plan 27.5% ↻13d 9h · $97.50` y el orden periodo → créditos.
  - [x] Mostrar `Plan n/a` únicamente cuando el cupo incluido sea cero.
  - [x] Probar porcentaje entero/decimal, countdown, créditos y ausencia de saltos de línea. (`test/format.test.ts`)

- [x] **RF-OU-UI-02** — Estados visibles
  - [x] Implementar carga, falta de clave, datos válidos, stale y error sin datos.
  - [x] Añadir `Ollama ⚠` cuando se conserven datos tras un fallo.
  - [x] Probar cada transición visual, cupo cero y respuestas con estructura no compatible.

- [x] **RF-OU-UI-03** — Convivencia con Pi
  - [x] Usar el tema de Pi de forma discreta sin depender de ANSI para el significado. (decisión: texto plano sin ANSI, legible en cualquier terminal)
  - [x] No invocar `ctx.ui.setFooter()` ni crear un renderer de terminal.
  - [ ] Verificar footer estrecho, cambio de tema y coexistencia con otro `setStatus()`. *(pendiente: verificación manual en TUI)*

## Módulo de Comandos

- [x] **RF-OU-CMD-01** — Refresh manual
  - [x] Registrar `/ollama-usage` y `/ollama-usage refresh`.
  - [x] Reutilizar single-flight, respetar elegibilidad y `Retry-After`, y no duplicar schedulers.
  - [x] Mostrar ayuda para argumentos desconocidos y requisito TUI fuera de modo interactivo.
  - [x] Probar comando durante request, durante rate limit y tras una lectura válida. (`test/adapter.test.ts`)

## Módulo de Ciclo de Vida

- [x] **RF-OU-LIFE-01** — Inicio y cierre
  - [x] Inicializar recursos en `session_start`, nunca en la factory.
  - [x] Implementar shutdown idempotente: limpiar timers, abortar fetch y retirar el status.
  - [x] Probar quit/reload/new/resume/fork sin recursos de instancias anteriores. (criterio CA-7 cubierto con `dispose()` idempotente en `test/controller.test.ts`)

- [x] **RF-OU-LIFE-02** — Modos de Pi
  - [x] Activar polling/UI automática solo con `ctx.mode === "tui"` y modelo elegible.
  - [x] Confirmar que RPC, JSON y print no crean timers ni requests automáticas.
  - [ ] Ejecutar una prueba de humo en cada modo compatible. *(pendiente: requiere ejecución interactiva de `pi`)*

## Infraestructura Transversal

- [x] Crear `package.json` ESM con `pi.extensions`, scripts y `peerDependencies` de Pi en `"*"`.
- [x] Configurar TypeScript y Vitest sin dependencias runtime externas.
- [x] Implementar inyección manual de fetch, reloj y timers.
- [x] Añadir pruebas para los nueve criterios de aceptación del SRS. (80 tests en `test/`)
- [x] Verificar RNF de seguridad: ninguna clave real en logs, fixtures, historial Git o documentación.
- [x] Verificar RNF de fiabilidad: errores de telemetría no interrumpen prompts, streaming, herramientas ni salida. (fail-soft por diseño; refresh y render nunca propagan excepciones)
- [x] Redactar `README.md` con instalación local/global, `OLLAMA_API_KEY`, formato, `n/a`, errores y refresh.
- [ ] Probar carga local con `pi -e ./src/index.ts` y después como paquete instalado. *(pendiente: requiere TUI interactiva; estructura y manifiesto preparados)*
- [ ] Ejecutar una única prueba autenticada no destructiva de `GET /api/balance` si se dispone de autorización; no imprimir la clave ni ejecutar inferencia. *(script listo: `scripts/smoke-balance.mjs`; sin `OLLAMA_API_KEY` en el entorno de implementación)*
- [x] Confirmar que `/reload` y salida dejan cero timers/requests y que no hay llamadas en segundo plano fuera de TUI. (unit test de `session_shutdown` y modos no TUI)

---

## Notas de implementación (2026-12-01)

- **Estructura:** `src/index.ts` (adaptador Pi), `src/controller.ts` (scheduler/single-flight), `src/ollama-client.ts` (HTTP), `src/domain.ts` (validación/cálculo/elegibilidad), `src/format.ts` (presentación), `src/types.ts` (contratos).
- **Decisión presentación:** las líneas del minifooter son texto plano sin ANSI (RNF-OU-COMP-01 prioriza legibilidad sin Unicode/temas); `⚠` degrada a texto si el terminal no lo soporta.
- **Countdown:** derivado siempre de `ends_at − now` con el reloj inyectado en cada render; los ticks de 30 s solo recalculan cadenas.
- **Elegibilidad:** parser `new URL()` con hostname exacto `ollama.com` (case-insensitive por el estándar URL) como primera regla; segunda regla `provider === "ollama" && id.endsWith(":cloud")` para aliases vía Ollama local autenticado.
- **Estado:** 80 tests unitarios en verde + `tsc --noEmit` limpio; sin tráfico real de red en tests (fetch, reloj y timers inyectados).
- **Pendiente operativo:** smoke manual en TUI (`pi -e ./src/index.ts`), verificación visual de footer estrecho/temas y prueba autenticada de balance (requieren entorno interactivo y credencial).
