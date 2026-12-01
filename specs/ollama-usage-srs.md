# **Documento de Arquitectura y Requisitos de Software (Ollama Usage para Pi SRS)**

**Proyecto:** ollama-usage  
**Versión:** 1.0  
**Fecha:** 2026-12-01  
**Autor:** AI Architect  

---

## 1. Visión General del Proyecto

### 1.1 Propósito

`ollama-usage` será una extensión de Pi que mostrará en el minifooter de la TUI un resumen actualizado del consumo de Ollama Cloud:

- **Periodo actual:** porcentaje consumido del cupo incluido y tiempo restante hasta el final del periodo.
- **Créditos incluidos:** relación entre `included.balance_usd` e `included.allowance_usd`.
- **Créditos disponibles:** suma del saldo incluido restante y los créditos comprados no expirados, en USD.

La extensión consultará exclusivamente la API pública de reportes de Ollama Cloud y no realizará llamadas de inferencia. Se integrará con el footer existente mediante `ctx.ui.setStatus()`; no sustituirá el footer completo ni los indicadores de otras extensiones.

El indicador será condicional al modelo activo: solo será visible cuando Pi esté usando Ollama Cloud. Con un modelo de otro proveedor, un modelo local no cloud o sin modelo seleccionado, no mostrará ningún estado ni realizará polling.

### 1.2 Interpretación de las métricas

Para eliminar la ambigüedad del término «usage», se adoptan estas reglas de producto:

1. El minifooter mostrará el **porcentaje del cupo incluido que se ha consumido**:

   ```text
   used_usd = max(0, included.allowance_usd - included.balance_usd)
   used_percent = (used_usd / included.allowance_usd) * 100
   ```

   Si `allowance_usd` es cero, el porcentaje será `n/a` para evitar una división por cero.
2. El «tiempo restante» será el intervalo entre el reloj actual e `included.period.until`, no la duración total del periodo.
3. El importe `$` representará **créditos restantes totales**, no gasto histórico: `included.balance_usd + purchased.balance_usd`.
4. El porcentaje corresponde exclusivamente al cupo incluido; no mezcla el consumo pagado con créditos comprados ni utiliza `usage_usd` del historial.
5. Solo se admitirá el contrato actual basado en saldos monetarios y `period`. Las respuestas con otra estructura se tratarán como no compatibles.

### 1.3 Objetivos

- Ofrecer una lectura compacta sin abandonar la sesión interactiva de Pi.
- Actualizar el saldo aproximadamente una vez por minuto, según la recomendación oficial.
- Mantener actualizados los countdowns sin efectuar peticiones de red adicionales.
- Degradar de forma segura ante falta de credenciales, errores HTTP, respuestas incompletas o pérdida de conectividad.
- No bloquear el arranque, la escritura, el streaming ni el cierre de Pi.

### 1.4 Alcance de la versión 1.0

**Incluido:**

- Instalación como paquete/extensión de Pi escrita en TypeScript.
- Detección del modelo activo y reacción inmediata a cambios de modelo.
- Autenticación mediante `OLLAMA_API_KEY`.
- Consulta de `GET https://ollama.com/api/balance`.
- Polling automático, refresh manual, caché en memoria y minifooter.
- Soporte exclusivo del contrato actual de balance: `balance_usd`, `allowance_usd`, `period` y créditos comprados.
- Manejo de timeout, cancelación, errores y rate limiting.
- Pruebas unitarias del cliente, normalización, cálculos y formato.

**Fuera de alcance:**

- Gráficas, histórico por modelo o desglose de tokens.
- Consultas a `/api/usage`, salvo una evolución posterior del SRS.
- Uso de `scope=team` o administración de equipos.
- Cambios de plan, compra de créditos o gestión de claves desde Ollama.
- Compatibilidad con respuestas de balance que no expongan el contrato monetario actual.
- Almacenamiento persistente, base de datos o sincronización entre dispositivos.
- Sustitución del footer nativo mediante `ctx.ui.setFooter()`.
- Estimaciones de gasto futuro o de tiempo hasta agotar los créditos.

### 1.5 Principios de diseño

- **Integración no invasiva:** añadir un estado al minifooter sin apropiarse de la UI.
- **Fail-soft:** un fallo de telemetría nunca debe interrumpir al agente.
- **Seguridad por defecto:** la API key solo se lee del entorno y nunca se registra, persiste ni muestra.
- **Dominio explícito:** separar el contrato HTTP de las métricas normalizadas y de su representación visual.
- **Red acotada:** una sola petición en vuelo, timeout, polling de baja frecuencia y respeto de `Retry-After`.
- **Testabilidad:** inyección manual de `fetch`, reloj y temporizadores; sin dependencias de red en las pruebas unitarias.

---

## 2. Stack Tecnológico

| Capa | Tecnología | Justificación |
| :--- | :--- | :--- |
| **Host** | **Pi Coding Agent 1.7.0 o compatible** | Proporciona el ciclo de vida, comandos y `ctx.ui.setStatus()` para el minifooter. |
| **Lenguaje** | **TypeScript 5.x, ESM** | Pi carga extensiones TypeScript mediante Jiti sin exigir compilación para uso local. |
| **Runtime** | **Node.js 22.19+ o runtime compatible con Pi** | Dispone de `fetch`, `AbortController` y APIs de temporización modernas. |
| **Integración Pi** | **`@earendil-works/pi-coding-agent`** | Tipos `ExtensionAPI`, contextos y eventos `session_start`/`session_shutdown`. |
| **Cliente HTTP** | **`fetch` nativo** | Una única operación GET no justifica incorporar el SDK de Ollama ni otra dependencia runtime. |
| **Presentación** | **`ctx.ui.setStatus("ollama-usage", text)`** | Conserva el footer nativo y convive con otros estados de extensiones. |
| **Configuración** | **Variable de entorno `OLLAMA_API_KEY`** | Evita crear un almacén propio de secretos. |
| **Estado** | **Memoria por sesión** | Los datos son volátiles y no requieren persistencia. |
| **Pruebas** | **Vitest como dependencia de desarrollo** | Facilita mocks de HTTP, reloj y temporizadores. |
| **Distribución** | **Paquete npm/git con manifiesto `pi.extensions`** | Permite instalación local, global o mediante `pi install`. |

Los paquetes proporcionados por Pi se declararán como `peerDependencies` con rango `*`; no se incluirán en `dependencies`. La versión 1.0 no necesita dependencias runtime externas.

---

## 3. Arquitectura de Software

### 3.1 Estilo y responsabilidades

Se utilizará una arquitectura modular ligera, sin introducir Clean Architecture completa para una extensión pequeña:

1. **Adaptador Pi (`src/index.ts`)**: registra eventos y comandos; evalúa `ctx.model`, escucha `model_select` e inicia, pausa o detiene el controlador.
2. **Coordinador (`src/controller.ts`)**: controla polling, refresh manual, concurrencia, cancelación y estado de la última lectura.
3. **Infraestructura HTTP (`src/ollama-client.ts`)**: autenticación, timeout, parseo y clasificación de errores.
4. **Dominio (`src/domain.ts`)**: validación del contrato monetario actual y cálculo de consumo del cupo, periodo y créditos.
5. **Presentación (`src/format.ts`)**: formato compacto, estados de carga/error/stale y countdown.
6. **Contratos (`src/types.ts`)**: DTO de Ollama, snapshot interno y errores tipados.

La UI recibirá snapshots ya normalizados; no conocerá la estructura JSON de Ollama. El cliente HTTP tampoco llamará directamente a Pi.

### 3.2 Estructura prevista

```text
ollama-usage/
├── package.json                 # Paquete ESM y manifiesto pi.extensions
├── tsconfig.json
├── README.md                    # Instalación, configuración y estados visuales
├── specs/
│   ├── ollama-usage-srs.md
│   └── ollama-usage-tasks.md
├── src/
│   ├── index.ts                 # Entry point y wiring de Pi
│   ├── controller.ts            # Scheduler, caché, single-flight y shutdown
│   ├── ollama-client.ts         # GET /api/balance y errores HTTP/red
│   ├── domain.ts                # Validación y normalización
│   ├── format.ts                # Texto del minifooter y countdown
│   └── types.ts                 # DTOs, snapshot y contratos internos
└── test/
    ├── ollama-client.test.ts
    ├── domain.test.ts
    ├── format.test.ts
    └── controller.test.ts
```

### 3.3 Patrones y decisiones clave

- **Manual Dependency Injection:** el controlador recibirá cliente, reloj y scheduler para pruebas deterministas.
- **Single-flight:** los refrescos automáticos o manuales compartirán la petición activa; nunca habrá dos GET concurrentes desde una instancia.
- **Última lectura válida:** un fallo transitorio conserva el último snapshot y lo marca como desactualizado.
- **Timestamps absolutos:** el countdown se deriva siempre de `included.period.until - now`; no se decrementa una cadena ya formateada.
- **Recursos por sesión:** los timers se crean después de `session_start`, no en la factory de la extensión, y se destruyen en `session_shutdown`.

---

## 4. Requisitos Funcionales (Detallados)

### 4.1 Módulo de Configuración y Autenticación (CFG)

* **RF-OU-CFG-01 (Lectura de credencial):** La extensión debe obtener la clave exclusivamente de `process.env.OLLAMA_API_KEY` al iniciar una sesión TUI y al ejecutar un refresh manual.
  * Si está ausente o vacía y el modelo activo es elegible, debe mostrar `Ollama · sin API key`; con otro modelo no debe mostrar nada.
  * No debe efectuar peticiones ni iniciar polling periódico mientras falte la clave.
  * Debe poder reintentar mediante `/ollama-usage refresh` sin reinstalar la extensión.

* **RF-OU-CFG-02 (Configuración cerrada y segura):** La versión 1.0 debe usar `https://ollama.com` como origen y no debe solicitar ni almacenar la clave en archivos, comandos, notificaciones o entradas de sesión.
  * Los mensajes de error deben estar saneados y no incluir headers, tokens ni URLs con credenciales.
  * No se admitirán claves como argumento del comando slash.

### 4.2 Módulo de Detección del Modelo Activo (MOD)

* **RF-OU-MOD-01 (Elegibilidad de Ollama Cloud):** La extensión debe evaluar el modelo activo mediante `ctx.model` antes de mostrar estados, crear timers o efectuar peticiones.
  * Se considerará elegible un modelo cuyo `baseUrl` tenga hostname exacto `ollama.com`.
  * También será elegible un modelo con `provider === "ollama"` e `id` terminado en `:cloud`, lo que cubre aliases cloud servidos mediante un Ollama local autenticado.
  * Un modelo local sin alias `:cloud`, un modelo de cualquier otro proveedor y `ctx.model === undefined` serán no elegibles.
  * La URL se analizará con un parser de URL; no se buscará `ollama` como substring ni se usará el nombre comercial del modelo como prueba.

  ```text
  elegible = hostname(model.baseUrl) == "ollama.com"
             OR (model.provider == "ollama" AND model.id endsWith ":cloud")
  ```

* **RF-OU-MOD-02 (Cambio de modelo):** La extensión debe leer `ctx.model` en `session_start` y suscribirse a `model_select` para reevaluar la elegibilidad.
  * Al pasar a un modelo no elegible debe ejecutar inmediatamente `ctx.ui.setStatus("ollama-usage", undefined)`, detener los timers y abortar la petición activa.
  * Mientras el modelo no sea elegible no debe mostrar `cargando`, `sin API key`, errores ni datos anteriores, y debe ignorar los ticks de red pendientes.
  * Al volver a un modelo elegible debe iniciar una única sesión de polling y solicitar un refresh; no debe duplicar timers si ya estaba activo.
  * Un refresh manual con modelo no elegible no debe consultar Ollama ni hacer visible el minifooter.

### 4.3 Módulo Cliente Ollama (API)

* **RF-OU-API-01 (Consulta de balance):** El cliente debe ejecutar `GET https://ollama.com/api/balance` sin query params y con `Authorization: Bearer <OLLAMA_API_KEY>`.
  * Debe aceptar únicamente respuestas JSON válidas con HTTP 200 para actualizar el snapshot.
  * No debe llamar a endpoints de inferencia ni a `/api/usage` en esta versión.

* **RF-OU-API-02 (Validación del contrato):** El cliente/dominio debe admitir únicamente la variante monetaria actual de `included`.
  * `included` debe contener `balance_usd`, `allowance_usd` y `period`.
  * `purchased.balance_usd` debe estar presente.
  * Los tres importes deben ser números finitos no negativos.
  * `period.from` y `period.until` deben ser fechas válidas, con `from` anterior a `until`.
  * `allowance_usd: 0` es válido, pero su porcentaje consumido será `n/a`.
  * Los campos adicionales deben ignorarse para permitir evolución compatible de la API.
  * Una respuesta con otra estructura o con campos requeridos inválidos se clasificará como `invalid_response` y no reemplazará una lectura válida anterior.

* **RF-OU-API-03 (Timeout, cancelación y concurrencia):** Cada petición debe tener un timeout de 10 segundos, ser cancelable durante `session_shutdown` y quedar sometida a single-flight.
  * Un refresh manual durante otra petición debe esperar/reutilizar esa operación, no abrir otra.
  * El timeout o abort no debe producir un rechazo de promesa no manejado.

### 4.4 Módulo de Dominio y Cálculos (DOM)

* **RF-OU-DOM-01 (Consumo del cupo incluido):** El sistema debe calcular el gasto incluido como `used_usd = max(0, allowance_usd - balance_usd)`.
  * Si `allowance_usd > 0`, debe calcular `used_percent = (used_usd / allowance_usd) * 100` y limitarlo defensivamente a `[0,100]`.
  * Si `allowance_usd` es cero, `used_percent` debe ser `null` y la UI debe mostrar `n/a`.
  * Si el saldo restante supera el cupo, el consumo calculado será cero.
  * Se mostrará como máximo un decimal, omitiendo `.0`; ejemplo: cupo 100 y saldo 72.50 → `27.5%` consumido.

* **RF-OU-DOM-02 (Tiempo hasta el final del periodo):** El sistema debe calcular `max(0, included.period.until - now)` al renderizar.
  * Un timestamp pasado debe mostrar `0m`.
  * Menos de 24 horas: formato compacto con horas/minutos, por ejemplo `2h 14m`; menos de una hora, por ejemplo `45m`.
  * Desde 24 horas: días y horas, por ejemplo `13d 9h`.
  * El redondeo debe hacerse a minutos completos hacia arriba para no mostrar `0m` mientras aún queden segundos.
  * Los timestamps se interpretan como instantes UTC; no se debe aplicar manualmente la zona horaria local.

* **RF-OU-DOM-03 (Créditos disponibles):** El sistema debe calcular `total_usd = included.balance_usd + purchased.balance_usd`.
  * El saldo incluido y el comprado deben conservarse por separado en el snapshot para mantener la procedencia del total.
  * Se mostrará el total con símbolo `$` y dos decimales, por ejemplo `$97.50`.
  * `allowance_usd` representa el cupo total del periodo y no debe sumarse al saldo disponible.
  * El total no representa el gasto acumulado `usage_usd`.

### 4.5 Módulo de Actualización y Caché (POLL)

* **RF-OU-POLL-01 (Actualización inicial y periódica):** Con TUI, modelo elegible y credencial válida, el controlador debe iniciar un refresh inmediato no bloqueante y posteriores lecturas cada 60 segundos.
  * El intervalo no debe iniciarse desde la factory de la extensión.
  * Tras una respuesta correcta debe guardarse `fetched_at` y el snapshot normalizado en memoria.
  * Una ejecución lenta no debe solaparse con el siguiente tick.

* **RF-OU-POLL-02 (Countdown sin red):** El texto visible debe actualizarse localmente cada 30 segundos para reflejar el tiempo restante.
  * Este render no debe llamar a Ollama.
  * Los porcentajes y créditos permanecerán en la última lectura hasta el siguiente refresh.

* **RF-OU-POLL-03 (Rate limit):** Ante HTTP 429, el sistema debe leer `Retry-After` en segundos y no efectuar otra petición antes del instante indicado.
  * El siguiente intento automático debe ocurrir, como mínimo, cuando haya vencido ese plazo; se conservará el intervalo normal de 60 segundos si es mayor.
  * Un refresh manual durante el bloqueo debe informar del espera y no enviar la petición.
  * Si el header falta o es inválido, se debe esperar al menos 60 segundos antes del siguiente intento.

* **RF-OU-POLL-04 (Fallos y datos desactualizados):** Ante error de red, timeout, HTTP 503 o JSON inválido, el sistema debe conservar la última lectura válida y marcarla como desactualizada.
  * Si no hay lectura previa, debe mostrar un estado breve de error en lugar de valores inventados.
  * HTTP 400, 401 y 403 no deben reintentarse automáticamente en bucle; el usuario podrá forzar una nueva comprobación con el comando manual.
  * Los errores transitorios deben permitir recuperación en un ciclo posterior sin recargar Pi.

### 4.6 Módulo Minifooter (UI)

* **RF-OU-UI-01 (Representación compacta):** La extensión debe publicar una sola línea mediante `ctx.ui.setStatus("ollama-usage", text)`.
  * Orden: consumo del periodo y créditos disponibles totales.
  * Formato nominal:

    ```text
    Ollama · Plan 27.5% ↻13d 9h · $97.50
    ```

  * `Plan 27.5%` es el porcentaje consumido de `included.allowance_usd`.
  * `↻13d 9h` es el tiempo hasta `included.period.until`.
  * `$97.50` es la suma del saldo incluido restante y el comprado.
  * Con cupo cero, el porcentaje será `Plan n/a`; los créditos y el countdown seguirán visibles.
  * La salida no debe incluir saltos de línea, desgloses adicionales ni información sensible.

* **RF-OU-UI-02 (Estados visibles):** El minifooter debe distinguir, como mínimo, los estados siguientes:
  * Cargando sin datos: `Ollama · cargando…`.
  * Sin clave: `Ollama · sin API key`.
  * Datos válidos: formato nominal.
  * Datos antiguos tras fallo: mismo formato precedido por `Ollama ⚠`.
  * Error sin datos: `Ollama · error <causa breve>`.
  * Contrato no compatible: `Ollama · error respuesta`, sin intentar adaptar campos de otras versiones.
  * Cupo incluido igual a cero: `Plan n/a`.

* **RF-OU-UI-03 (Convivencia con Pi):** La extensión debe usar colores semánticos discretos del tema cuando aporte claridad y no debe reemplazar el footer nativo.
  * Debe usar una clave de estado única y estable: `ollama-usage`.
  * No debe crear un renderer de terminal propio.
  * El texto debe mantenerse compacto y funcionar sin depender de caracteres ANSI para transmitir el estado.

### 4.7 Módulo de Comandos (CMD)

* **RF-OU-CMD-01 (Refresh manual):** Debe registrarse `/ollama-usage` y su subcomando `/ollama-usage refresh`.
  * Ambos deben solicitar una actualización únicamente con un modelo elegible, respetando single-flight y cualquier bloqueo `Retry-After` activo.
  * Al finalizar, debe actualizarse el minifooter sin reiniciar el scheduler ni duplicar timers.
  * Sin UI TUI debe informar de que la visualización requiere modo interactivo, sin iniciar polling.
  * Los argumentos desconocidos deben mostrar una ayuda breve con los usos válidos.

### 4.8 Módulo de Ciclo de Vida (LIFE)

* **RF-OU-LIFE-01 (Inicio y cierre):** Los recursos deben inicializarse en `session_start` y liberarse de forma idempotente en `session_shutdown`.
  * El cierre debe cancelar timers y la petición activa.
  * Debe limpiarse el estado `ollama-usage` al destruir la sesión.
  * `/reload`, `/new`, `/resume`, `/fork` y salida de Pi no deben dejar timers ni requests de la instancia anterior.

* **RF-OU-LIFE-02 (Modos de Pi):** El polling y la UI automática solo deben activarse cuando `ctx.mode === "tui"` y el modelo activo sea elegible.
  * En `rpc`, `json` y `print` no se deben crear timers ni efectuar lecturas automáticas.
  * La extensión no debe interferir con la ejecución del agente en ningún modo.

### 4.9 Requisitos No Funcionales

* **RNF-OU-SEC-01 (Secretos):** Ningún log, error, snapshot, test fixture o documentación debe contener una API key real.
* **RNF-OU-REL-01 (Aislamiento de fallos):** Ningún fallo de Ollama debe impedir escribir prompts, recibir respuestas, ejecutar herramientas o cerrar Pi.
* **RNF-OU-PERF-01 (Coste y frecuencia):** El funcionamiento normal debe realizar como máximo una lectura automática por minuto y ninguna inferencia. El render debe ser O(1) respecto al historial de Pi.
* **RNF-OU-COMP-01 (TUI):** La extensión no debe romper en terminales estrechos, cambios de tema o ausencia de soporte Unicode; el texto seguirá siendo comprensible si el símbolo `⚠` no se representa.
* **RNF-OU-MNT-01 (Calidad):** Los cálculos deben tener pruebas deterministas con reloj fijo y cobertura del contrato monetario actual, límites frontera y errores documentados.

### 4.10 Criterios de Aceptación

1. Con `allowance_usd: 100` y `included.balance_usd: 72.50`, el footer muestra `Plan 27.5%` consumido.
2. Con `included.period.until` dos horas en el futuro, el countdown disminuye con el reloj sin nuevas peticiones.
3. Con saldos incluidos de 72.50 USD y comprados de 25 USD, se muestra `$97.50`.
4. Con `allowance_usd: 0`, el porcentaje aparece como `Plan n/a` y los créditos siguen visibles; una respuesta sin el contrato monetario actual se rechaza.
5. Después de una lectura válida, un fallo de red conserva los valores y añade el indicador de datos desactualizados.
6. Un 429 con `Retry-After: 120` impide llamadas durante al menos 120 segundos, incluidos refrescos manuales.
7. `session_shutdown` deja cero timers y ninguna petición activa de la instancia.
8. Las pruebas automatizadas no realizan tráfico real ni imprimen credenciales.
9. Al seleccionar un modelo de otro proveedor desaparece inmediatamente todo el estado de Ollama, no hay polling ni requests; al volver a un modelo elegible se reanuda una única sesión de actualización.

---

## 5. Diseño de Base de Datos / Dominio

No se utilizará base de datos ni almacenamiento persistente. Todos los modelos residen en memoria y se descartan al cerrar la sesión.

### 5.1 DTO de respuesta de Ollama

#### **OllamaBalanceResponse**

| Propiedad | Tipo | Notas |
| :--- | :--- | :--- |
| `included` | `IncludedBalance` | Requerido; contrato monetario actual. |
| `purchased` | `PurchasedBalance` | Requerido. |

#### **IncludedBalance**

| Propiedad | Tipo | Notas |
| :--- | :--- | :--- |
| `balance_usd` | `number` | Saldo incluido restante; requerido, finito y `>= 0`. |
| `allowance_usd` | `number` | Cupo incluido total del periodo; requerido, finito y `>= 0`. No se suma al saldo. |
| `period.from` | `string (date-time)` | UTC, inicio inclusivo; debe ser anterior a `until`. |
| `period.until` | `string (date-time)` | UTC, fin exclusivo; origen del countdown. |

#### **PurchasedBalance**

| Propiedad | Tipo | Notas |
| :--- | :--- | :--- |
| `balance_usd` | `number` | Créditos comprados, no expirados; finito y `>= 0`. |

### 5.2 Modelo interno normalizado

#### **UsageSnapshot**

| Propiedad | Tipo | Notas |
| :--- | :--- | :--- |
| `period` | `PeriodSnapshot` | Consumo del cupo y límites temporales normalizados. |
| `credits` | `CreditSnapshot` | Saldo disponible ya normalizado. |
| `fetched_at` | `number` | Epoch ms obtenido del reloj inyectado. |

#### **PeriodSnapshot**

| Propiedad | Tipo | Notas |
| :--- | :--- | :--- |
| `used_usd` | `number` | Consumo del cupo incluido, calculado desde allowance y balance. |
| `used_percent` | `number \| null` | Porcentaje consumido; `null` si el cupo es cero. |
| `starts_at` | `number` | Epoch ms de `included.period.from`. |
| `ends_at` | `number` | Epoch ms de `included.period.until`; el formatter calcula el restante. |

#### **CreditSnapshot**

| Propiedad | Tipo | Notas |
| :--- | :--- | :--- |
| `included_usd` | `number` | Saldo incluido restante. |
| `purchased_usd` | `number` | Saldo comprado disponible. |
| `total_usd` | `number` | Suma definida en RF-OU-DOM-03. |

### 5.3 Estado del controlador

| Propiedad | Tipo | Notas |
| :--- | :--- | :--- |
| `status` | `"idle" \| "loading" \| "ready" \| "error"` | Estado de presentación. |
| `snapshot` | `UsageSnapshot \| null` | Última lectura válida; se conserva en errores transitorios. |
| `last_error` | `OllamaUsageError \| null` | Error tipado y saneado. |
| `retry_not_before` | `number \| null` | Epoch ms derivado de `Retry-After`. |
| `in_flight` | `Promise<void> \| null` | Garantiza single-flight. |
| `poll_timer` | `Timer \| null` | Lectura cada 60 s. |
| `render_timer` | `Timer \| null` | Render local cada 30 s. |
| `abort_controller` | `AbortController \| null` | Cancelación al cerrar. |

No se debe usar `pi.appendEntry()` para estas métricas: hacerlo ensuciaría el historial de la conversación con telemetría efímera.

---

## 6. Especificación de Endpoints y Flujos (API)

### 6.1 Ollama Cloud — Balance

**Endpoint externo:** `GET https://ollama.com/api/balance`  
**Handler interno:** `OllamaClient.getBalance()`  
**Autenticación:** `Authorization: Bearer ${OLLAMA_API_KEY}`  
**Query/body:** ninguno  
**Timeout:** 10 segundos

**Request:**

```http
GET /api/balance HTTP/1.1
Host: ollama.com
Authorization: Bearer <OLLAMA_API_KEY>
Accept: application/json
```

**Respuesta 200 — plan actual:**

```json
{
  "included": {
    "balance_usd": 72.5,
    "allowance_usd": 100,
    "period": {
      "from": "2026-09-15T09:30:00Z",
      "until": "2026-10-15T09:30:00Z"
    }
  },
  "purchased": {
    "balance_usd": 25
  }
}
```

### 6.2 Errores externos y comportamiento interno

Ollama puede devolver un cuerpo JSON con esta forma:

```json
{
  "error": "Human readable message"
}
```

El mensaje remoto no debe copiarse sin límite a la UI; se utilizará una causa breve controlada por la extensión.

| Condición | Clasificación interna | Reintento automático | Presentación |
| :--- | :--- | :--- | :--- |
| `400 Bad Request` | `invalid_request` | No; revisar implementación o refresh manual | `Ollama · error solicitud` |
| `401 Unauthorized` | `unauthorized` | No en bucle; refresh manual | `Ollama · error auth` |
| `403 Forbidden` | `forbidden` | No en bucle; refresh manual | `Ollama · error acceso` |
| `429 Too Many Requests` | `rate_limited` | Solo tras `Retry-After` | Conserva datos con `⚠`, o `error límite` |
| `503 Service Unavailable` | `unavailable` | Siguiente ciclo de 60 s | Conserva datos con `⚠`, o `error servicio` |
| Timeout/red/DNS | `network` | Siguiente ciclo de 60 s | Conserva datos con `⚠`, o `error red` |
| JSON/contrato inválido | `invalid_response` | Siguiente ciclo; no sobrescribir snapshot | Conserva datos con `⚠`, o `error respuesta` |
| Abort por shutdown | `aborted` | No | No publicar error durante el cierre |

### 6.3 Endpoint deliberadamente no utilizado

`GET /api/usage` ofrece histórico de peticiones, tokens y `usage_usd` para 24 h, 7 d o 30 d. Ese gasto puede incluir consumo cubierto por el plan y consumo pagado con créditos comprados, por lo que no sirve para aislar el porcentaje del cupo incluido. El porcentaje y el countdown se obtienen directamente de `allowance_usd`, `balance_usd` y `period.until`; llamar a ambos endpoints duplicaría tráfico sin mejorar el minifooter.

### 6.4 Flujo de actualización

1. Pi emite `session_start` o `model_select`.
2. El adaptador comprueba `ctx.mode === "tui"` y evalúa el modelo activo.
3. Si no es elegible, limpia el estado, detiene timers y aborta cualquier request; el flujo termina sin red.
4. Si es elegible, publica `cargando…` y delega en el controlador.
5. El controlador lee la credencial y ejecuta single-flight.
6. El cliente realiza GET con timeout y abort.
7. El dominio valida y normaliza la respuesta.
8. El controlador guarda el snapshot y solicita el render.
9. El formatter calcula los countdowns con el reloj actual y publica el estado.
10. Los timers de 60 s y 30 s actualizan red y presentación respectivamente mientras el modelo siga siendo elegible.

### 6.5 Verificación documental

Contratos contrastados con las fuentes oficiales el 2026-12-01:

- Balance: <https://docs.ollama.com/api/balance>
- Cloud usage: <https://docs.ollama.com/api/cloud-usage>
- Uso y balances: <https://docs.ollama.com/cloud/usage>
- Extensiones Pi: `docs/extensions.md`, secciones de eventos, comandos y `Widgets, Status, and Footer`.
- Ejemplo Pi: `examples/extensions/status-line.ts`.

No se realizó una llamada autenticada real durante la elaboración de este SRS. La prueba de humo con `GET /api/balance` deberá ejecutarse durante la validación, sin imprimir la credencial y sin realizar inferencia facturable.

---

## 7. Diagramas

### 7.1 Secuencia de arranque y actualización

```mermaid
sequenceDiagram
    participant Pi as Pi TUI
    participant C as UsageController
    participant API as OllamaClient
    participant D as Domain
    participant O as Ollama Cloud

    Pi->>C: session_start(ctx) / model_select(ctx.model)
    C->>C: Evaluar modo TUI y elegibilidad del modelo
    alt modelo Ollama Cloud elegible
        C->>Pi: setStatus("ollama-usage", "cargando…")
        C->>API: getBalance(signal)
        API->>O: GET /api/balance (Bearer key)
        O-->>API: 200 + BalanceResponse
        API->>D: validateAndNormalize(json)
        D-->>API: UsageSnapshot
        API-->>C: UsageSnapshot
        C->>C: Guardar snapshot y fetched_at
        C->>Pi: setStatus(format(snapshot, now))
        C->>C: Programar poll 60 s y render 30 s
    else otro proveedor, modelo local o sin modelo
        C->>C: Detener timers y abortar request activa
        C->>Pi: setStatus("ollama-usage", undefined)
    end

    Note over C,O: Single-flight, timeout 10 s y Retry-After en 429

    Pi->>C: session_shutdown
    C->>C: Cancelar timers
    C->>API: Abort petición activa
    C->>Pi: setStatus("ollama-usage", undefined)
```

### 7.2 Arquitectura y separación de responsabilidades

```mermaid
flowchart LR
    Pi[Pi ExtensionAPI] --> Adapter[Adaptador de sesión y comandos]
    Adapter --> Controller[Controlador\npolling + caché + single-flight]
    Controller --> Client[Cliente HTTP]
    Client --> Cloud[GET ollama.com/api/balance]
    Client --> Domain[Validación y normalización]
    Domain --> Controller
    Controller --> Formatter[Formatter y countdown]
    Formatter --> Status[ctx.ui.setStatus\nminifooter nativo]
```

### 7.3 Transición de estados

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Hidden: modo no TUI, sin modelo o modelo no elegible
    Idle --> Loading: sesión TUI con modelo elegible
    Hidden --> Loading: model_select a modelo elegible
    Loading --> Hidden: model_select a modelo no elegible
    Loading --> NoKey: falta OLLAMA_API_KEY
    NoKey --> Hidden: model_select a modelo no elegible
    NoKey --> Loading: refresh con clave disponible
    Loading --> Ready: respuesta válida
    Loading --> Error: fallo sin snapshot
    Ready --> Hidden: model_select a modelo no elegible
    Ready --> Loading: refresh periódico/manual
    Loading --> Ready: respuesta válida
    Loading --> Stale: fallo con snapshot previo
    Stale --> Hidden: model_select a modelo no elegible
    Stale --> Loading: siguiente intento permitido
    Error --> Hidden: model_select a modelo no elegible
    Error --> Loading: siguiente intento permitido
    Hidden --> [*]: session_shutdown
    Ready --> [*]: session_shutdown
    Stale --> [*]: session_shutdown
    Error --> [*]: session_shutdown
    NoKey --> [*]: session_shutdown
```
