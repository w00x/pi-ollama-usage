# ollama-usage

Extensión de [Pi](https://pi.dev) que muestra el consumo de **Ollama Cloud** en el minifooter de la TUI: porcentaje consumido del cupo incluido, tiempo restante hasta el fin del periodo y créditos disponibles en USD.

```text
Ollama · Plan 27.5% ↻13d 9h · $97.50
```

- **Plan 27.5%** — porcentaje consumido de `included.allowance_usd` (`max(0, allowance − balance) / allowance`).
- **↻13d 9h** — tiempo restante hasta `included.period.until` (se recalcula local cada 30 s, sin red).
- **$97.50** — créditos disponibles totales: saldo incluido restante + créditos comprados no expirados.

La extensión solo consulta `GET https://ollama.com/api/balance` (una lectura automática por minuto como máximo; nunca inferencia). Es **condicional al modelo activo**: solo se muestra cuando Pi usa un modelo de Ollama Cloud; con otro proveedor, un modelo local sin alias `:cloud` o sin modelo, no hay estado, timers ni peticiones.

## Requisitos

- Pi 1.7.0 o compatible.
- Node.js 22.19+ (incluido en el runtime de Pi).
- Variable de entorno `OLLAMA_API_KEY` (clave de Ollama Cloud).

## Instalación

### Global (todos los proyectos)

```bash
git clone <este-repositorio> ~/.pi/agent/extensions/ollama-usage
# o como paquete npm/git habilitado para Pi:
pi install npm:ollama-usage   # si se publica en npm
pi install git:<url-del-repo> # instalación directa desde git
```

### Local (solo un proyecto)

```bash
git clone <este-repositorio> .pi/extensions/ollama-usage
```

### Prueba rápida sin instalar

```bash
OLLAMA_API_KEY=... pi -e ./src/index.ts
```

Tras `pi install` o la clonación en `~/.pi/agent/extensions/`, la extensión se carga y recarga automáticamente con `/reload`.

## Configuración

| Variable | Obligatoria | Descripción |
| :--- | :--- | :--- |
| `OLLAMA_API_KEY` | Sí | Clave de Ollama Cloud. Se lee del entorno al iniciar la sesión y en cada refresh manual; nunca se registra, persiste ni acepta por comando. |

La clave se envía únicamente como `Authorization: Bearer <OLLAMA_API_KEY>` contra `https://ollama.com/api/balance`.

## Formato y estados del minifooter

| Estado | Línea |
| :--- | :--- |
| Lectura válida | `Ollama · Plan 27.5% ↻13d 9h · $97.50` |
| Cargando sin datos | `Ollama · cargando…` |
| Sin API key | `Ollama · sin API key` |
| Datos antiguos tras fallo | `Ollama ⚠ Plan 27.5% ↻13d 9h · $97.50` |
| Error sin datos | `Ollama · error <causa>` |
| Cupo incluido en 0 | `Ollama · Plan n/a ↻13d 9h · $97.50` |

Causas breves de error: `solicitud` (400), `auth` (401), `acceso` (403), `límite` (429), `servicio` (5xx), `red` (timeout/DNS) y `respuesta` (JSON o contrato no compatible). El texto es plano (sin ANSI): sigue siendo legible en terminales estrechos o sin soporte Unicode.

Detalles de cálculo:

- El porcentaje corresponde **solo al cupo incluido**; los créditos comprados no se mezclan.
- Con `allowance_usd: 0` el porcentaje se muestra como `n/a`; créditos y countdown siguen visibles.
- El countdown se deriva siempre de `period.until − ahora` con redondeo de minutos hacia arriba (`0m` cuando termina).
- El total `$` no representa gasto histórico (`usage_usd`); es saldo disponible.

## Comando

```text
/ollama-usage          # solicita una actualización (alias de refresh)
/ollama-usage refresh  # ídem
```

- Requiere modo interactivo (TUI) y un modelo de Ollama Cloud activo; en caso contrario informa y no consulta.
- Reutiliza la petición en curso (single-flight) y respeta cualquier bloqueo por `429 Retry-After` activo, informando del tiempo de espera.
- Argumentos desconocidos muestran la ayuda.

## Comportamiento

- Primera lectura al iniciar la sesión (o al seleccionar un modelo elegible) y refresco automático cada 60 s.
- El countdown se refresca localmente cada 30 s sin peticiones.
- Un fallo de red conserva los últimos valores con el prefijo `⚠` y se recupera en el siguiente ciclo sin recargar Pi.
- Tras un `401/403/400` el polling automático se detiene (permitiendo el intento manual); con `429` se espera al menos el `Retry-After` indicado (mínimo 60 s si falta el header).
- `session_shutdown` limpia timers, requests en vuelo y el estado del minifooter (`/reload`, `/new`, `/resume`, `/fork` y salida no dejan recursos residuals).

## Privacidad y seguridad

- La clave solo se lee de `OLLAMA_API_KEY`; no se registra en logs, errores, fixtures ni historial, y no se acepta como argumento.
- Los mensajes de error están saneados: nunca incluyen headers, tokens, URLs con credenciales ni el cuerpo de error remoto.
- Solo se habla con `https://ollama.com/api/balance`; no hay llamadas de inferencia ni a `/api/usage`.
- Errores de telemetría nunca interrumpen prompts, streaming, herramientas ni el cierre de Pi.

## Desarrollo

```bash
npm install        # dependencias de desarrollo (vitest, typescript)
npm test           # suites unitarias, sin tráfico real de red
npm run typecheck  # tsc --noEmit
```

Prueba de humo opcional (una única petición autenticada, sin inferencia; requiere `OLLAMA_API_KEY` en el entorno y no imprime la clave):

```bash
node scripts/smoke-balance.mjs
```

## Limitaciones (v1.0)

- Solo el contrato monetario actual de `/api/balance`; otras estructuras se marcan como `error respuesta`.
- Sin gráficas, histórico por modelo, desglose de tokens, gestión de equipos (`scope=team`) ni compra de créditos.
- Sin persistencia: el snapshot vive en memoria por sesión.
