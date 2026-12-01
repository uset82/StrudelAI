# DS-2 · Ruta de proveedor gratuito para el chat musical

**Fecha de comprobación:** 2026-12-01 (Europe/Oslo)
**Alcance:** verificar una ruta gratuita real para la respuesta JSON musical (`update_tracks`) y decidir cuál usar. **No se hizo ninguna petición de pago.** La primera pasada no leyó `.env.local`; la verificación en vivo posterior (sección 12) usó la clave del entorno sin imprimirla.
**Decisión propuesta:** usar **`openrouter/free`** como ruta gratuita principal, con el generador integrado como fallback inmediato. Si se exige un id de modelo fijo y reproducible para la evidencia de release, usar **`particle-ai/particle-1:free`**.
**Hallazgo principal:** los tres modelos gratuitos por defecto del repo (`nex-agi/nex-n2-pro:free` y sus dos fallbacks) **ya no están servidos por ningún proveedor** en OpenRouter. La configuración actual no es una ruta gratuita documentada y disponible.

## 1. Resumen ejecutivo

- `openrouter/free` es el **Free Models Router** oficial: elige un modelo gratuito al azar, filtrando por capacidades necesarias (tool calling, structured outputs, imagen), y solo cae a otros modelos gratuitos. Precio $0 y usa la misma `OPENROUTER_API_KEY` que ya tiene el repo.
- Límites de las variantes gratuitas de OpenRouter: **20 peticiones/minuto** y **50 peticiones/día** con menos de 10 créditos comprados, o **1.000/día** con al menos 10 créditos.
- El modelo por defecto actual del repo, `nex-agi/nex-n2-pro:free`, existe en la página de OpenRouter pero está marcado como **"Not currently available — No provider has served this model since October 8, 2026"**; no aparece en la API pública de modelos. Sus dos fallbacks también están sin proveedor desde julio y marzo de 2026.
- El contrato `update_tracks` se valida **en el servidor** con Zod (`AgentResponseSchema` + `TrackMapSchema`), no con `response_format` del proveedor. Cualquier ruta que devuelva el JSON correcto es compatible; las que además soportan `response_format`/`structured_outputs` reducen el riesgo.
- El código actual ya contempla los fallos: sin clave, 429/402/cuota, timeout (15 s por defecto) y variación de preview terminan en el generador integrado con el aviso "Made with the built-in generator.".
- **Riesgo de datos:** en OpenRouter cada proveedor tiene su política de logging/entrenamiento y `openrouter/free` elige el proveedor al azar; no se puede prometer "sin entrenamiento" sin revisar la preferencia de privacidad de la cuenta. Groq sí documenta no retención por defecto, pero exigiría integrar un proveedor nuevo.
- No se hizo ninguna llamada real a `/chat/completions`: la comprobación es de catálogo, documentación oficial y código; queda bloqueada la verificación con clave.

## 2. Contrato actual que debe cumplir la ruta

`/api/agent` debe devolver la forma estable `{ type: "update_tracks", thought, bpm, tracks }`, con claves `drums`, `bass`, `melody`, `voice`, `fx` (AGENTS.md). En el agente OpenRouter:

- `AgentResponseSchema` valida `type`, `thought`, `bpm` (entero 40–240) y `tracks` (`TrackMapSchema`) en `src/lib/music-agent/openrouterAgent.ts`.
- El prompt pide "Return ONLY JSON matching: {…}" y el modelo recibe dos herramientas tipadas propias: `get_style_traits` y `validate_tracks` (`tool()` de `@openrouter/agent` con `inputSchema`/`outputSchema` Zod).
- La llamada usa `callModel` con `tools`, `temperature: 0.35`, `maxOutputTokens: 1400`, `stopWhen: [stepCountIs(3), maxCost(0.04)]`, `retries: { strategy: 'none' }`.
- Si el JSON no parsea o no valida, se intenta extraer código Strudel en crudo y, si tampoco, se rechaza y se prueba el siguiente modelo candidato; después se cae al pipeline local determinista.
- **No se envía `response_format`/`json_schema` al proveedor.** La "tipicidad" del contrato la garantiza el Zod local, no el proveedor.

Implicación: la ruta gratuita debe soportar **tool calling** (las dos herramientas) y ser capaz de emitir un objeto JSON plano; `structured_outputs` es una mejora futura, no un requisito actual.

## 3. Estado de los modelos gratuitos del repo

`src/lib/ai/openrouter-config.ts` fija:

```ts
const DEFAULT_OPENROUTER_MODEL = 'nex-agi/nex-n2-pro:free';
const DEFAULT_OPENROUTER_FALLBACK_MODELS = [
    'nex-agi/deepseek-v3.1-nex-n1:free',
    'google/gemini-2.0-flash-exp:free',
];
```

Comprobación en la API pública de OpenRouter (`GET https://openrouter.ai/api/v1/models`, sin clave): **472 modelos**, de los cuales **10** son variantes `:free`, y **ninguno** es `nex-agi/*` ni `google/gemini-2.0-flash-exp:free`.

| Modelo del repo | Estado en OpenRouter (2026-12-01) | Evidencia |
|---|---|---|
| `nex-agi/nex-n2-pro:free` | Página viva pero **sin proveedor**: "No provider has served this model since October 8, 2026" | https://openrouter.ai/nex-agi/nex-n2-pro:free |
| `nex-agi/deepseek-v3.1-nex-n1:free` | **Sin proveedor** desde el 8 de julio de 2026; contexto 8K | https://openrouter.ai/nex-agi/deepseek-v3.1-nex-n1:free |
| `google/gemini-2.0-flash-exp:free` | **Sin proveedor** desde el 21 de marzo de 2026 | https://openrouter.ai/google/gemini-2.0-flash-exp:free |

Además, el `README.md` del repo anuncia `nex-agi/deepseek-v3.1-nex-n1:free` como modelo principal y `docs/STUDIO_SWITCHES.md` documenta `nex-agi/nex-n2-pro:free` como defecto; ambas referencias están desactualizadas respecto a la disponibilidad real.

**Conclusión:** el defecto y los dos fallbacks **no coinciden con ninguna ruta gratuita documentada y disponible** el 2026-12-01. En la práctica el agente intentaría tres llamadas externas condenadas y terminaría en el generador integrado (o en errores 404/400), sin evidencia de una ruta gratuita funcionando.

## 4. Rutas gratuitas verificadas (catálogo del 2026-12-01)

Las 10 variantes `:free` que la API pública devolvía ese día: `baidu/ernie-5.5-flash-preview:free`, `liquid/lfm-3-1.7b:free`, `particle-ai/particle-1:free`, `recursive/flint-v1.0:free`, `nvidia/nemotron-3.5-super-vl:free`, `nvidia/nemotron-3.5-lightning:free`, `nvidia/nemotron-3-ultra-550b-a55b:free`, `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free`, `google/gemma-4-26b-a4b-it:free`, `google/gemma-4-31b-it:free`. Aparte existe el router `openrouter/free`.

| Ruta | Precio | Clave | Límites documentados | Tools | Salida estructurada | Estado / fecha |
|---|---|---|---|---|---|---|
| **`openrouter/free`** (Free Models Router) | $0 | `OPENROUTER_API_KEY` | 20 RPM; 50 RPD (<10 créditos) o 1.000 RPD (≥10 créditos) | Sí (`tools`, `tool_choice`) | `response_format` y `structured_outputs` soportados por el router; filtra modelos por capacidad | Disponible en API y página; verificado 2026-12-01 |
| `particle-ai/particle-1:free` | $0 | `OPENROUTER_API_KEY` | mismos límites de variante gratuita de OpenRouter | Sí | Sí (`response_format`, `structured_outputs`) | Disponible; contexto 1.0M; proveedor Particle AI (US), 100% uptime en la página; verificado 2026-12-01 |
| `nvidia/nemotron-3-ultra-550b-a55b:free` | $0 | `OPENROUTER_API_KEY` | mismos límites de variante gratuita | Sí | **No** lista `response_format`/`structured_outputs` | Disponible; 1M contexto; top de uso de la colección free; verificado 2026-12-01 |
| `baidu/ernie-5.5-flash-preview:free` | $0 | `OPENROUTER_API_KEY` | mismos límites de variante gratuita | Sí | Sí (`response_format`, `structured_outputs`) | Disponible; 1M contexto; verificado 2026-12-01 |
| Groq `openai/gpt-oss-120b` | Plan gratuito (no es "$0 sin cuenta": requiere clave) | `GROQ_API_KEY` | Free plan: **30 RPM, 1.000 RPD, 8K TPM, 200K TPD**; Developer plan: 250K TPM/1K RPM | Sí (tool use JSON Schema) | Sí, **strict JSON Schema** con `strict: true` | Disponible; requiere adaptador OpenAI-compatible nuevo; verificado 2026-12-01 |

Notas de los límites de OpenRouter (documentación oficial de límites): la tabla es "Less than 10 credits: 20 RPM / 50 RPD; At least 10 credits: 20 RPM / 1.000 RPD". El límite diario depende de los créditos comprados históricamente, no de `is_free_tier`. Un saldo negativo puede hacer fallar incluso modelos gratuitos. Los 429 de OpenRouter pueden venir del límite de plataforma o del proveedor; conviene tratarlos como cuota y no reintentar modelos.

Notas de Groq: la tabla de rate limits de la página oficial es la pestaña **Free Plan Limits** (30 RPM/1.000 RPD/8K TPM/200K TPD para `openai/gpt-oss-120b`); la propia página advierte que son límites de resumen y que los exactos están en la configuración de la cuenta. `openai/gpt-oss-120b` figura como modelo de producción en la página de modelos y soporta `strict: true` de Structured Outputs.

Catálogos del plan revisados como pista (no como fuente de verdad): `awesome-free-llm-apis` lista OpenRouter con 17 modelos `:free`, 20 RPM y 50 RPD, y Groq con 30 RPM / 1.000 RPD / 8.000 TPM / 200.000 TPD, además de advertir que los proveedores gratuitos pueden registrar prompts para entrenamiento. `free-llm-api-hub` (dataset verificado el 2026-11-29) coincide con los límites de OpenRouter (50 RPD, 1.000 con 10 créditos) y de Groq. El recuento de 17 modelos del catálogo **no** coincide con los 10 que devolvía la API pública el 2026-12-01; por eso la disponibilidad se confirmó siempre en la fuente primaria (API y páginas de OpenRouter), y los catálogos solo se usaron para localizar candidatos.

## 5. Ruta recomendada

**Recomendación primaria: `openrouter/free`** como valor de `OPENROUTER_MODEL`.

Motivos:

1. **No puede quedar obsoleto por retirada de un modelo concreto**, que es exactamente el fallo actual: el router elige entre los modelos gratuitos disponibles y solo cae a otros gratuitos.
2. **Usa la misma clave y el mismo cliente** (`@openrouter/agent` 0.7.1) sin añadir proveedor ni secreto nuevo.
3. **Soporta tools y filtra por capacidad** (tool calling/structured outputs), aunque el código actual solo declare tools, no `response_format`.
4. **No puede facturar un fallback de pago** si se usa el router solo (la documentación advierte que una lista `models` con un `:free` puede caer a un modelo de pago y facturarse; `openrouter/free` solo cae a gratuitos).

**Alternativa si se exige un id fijo para la evidencia:** `particle-ai/particle-1:free`. Es un id concreto, disponible, con tools + `response_format` + `structured_outputs`, contexto 1M y un único proveedor (Particle AI, EE. UU.), lo que hace la ejecución más reproducible. Su contra es que puede retirarse como los `nex-agi`.

**No recomendado como primario:** Groq `openai/gpt-oss-120b`, aunque su JSON Schema estricto es atractivo, porque requiere una clave nueva (`GROQ_API_KEY`), un adaptador OpenAI-compatible y un cambio de proveedor en el agente; encaja mejor como segunda ruta en una fase posterior.

### Cambio de configuración sugerido (sin tocar código en esta tarea)

```dotenv
OPENROUTER_MODEL=openrouter/free
OPENROUTER_FALLBACK_MODELS=openrouter/free
```

Mantener la lista de fallbacks **solo con ids `:free`** (o con el router) para no arriesgar cargos. Si se elige la alternativa fija: `OPENROUTER_MODEL=particle-ai/particle-1:free` y el fallback `openrouter/free`.

La actualización de `DEFAULT_OPENROUTER_MODEL`/`DEFAULT_OPENROUTER_FALLBACK_MODELS` en `src/lib/ai/openrouter-config.ts` es un cambio de código de aplicación: lo debe hacer el agente que posee ese fichero, no esta investigación.

## 6. Compatibilidad con el contrato `update_tracks`

- Las 10 variantes `:free` de la API listaban `tools` en `supported_parameters`; el router también. Por tanto el agente puede seguir enviando `get_style_traits` y `validate_tracks`.
- El contrato se cierra en el servidor con Zod: aunque el modelo no use JSON Schema del proveedor, si devuelve el objeto con `type/thought/bpm/tracks` el pipeline lo acepta; si no, se prueba el siguiente candidato y luego el generador integrado.
- `openrouter/free` y `particle-ai/particle-1:free` anuncian `response_format` y `structured_outputs`; el código **todavía no los usa**. Mejora recomendada para una tarea posterior (detrás de flag): enviar `response_format` con un JSON Schema derivado de `AgentResponseSchema` para reducir el riesgo de JSON inválido. No es requisito para este release.
- El router devuelve el campo `model` con el modelo realmente elegido; conviene registrarlo **solo en logs de servidor** (nunca en la respuesta normal) para la evidencia del plan 07.

## 7. Condiciones de fallback (comportamiento actual del código)

El módulo `src/lib/music-agent/providerFallback.ts` y `refineWithOpenRouterAgent()` ya implementan el contrato del plan 07:

| Condición | Detección | Comportamiento |
|---|---|---|
| **Sin clave** (`OPENROUTER_API_KEY` vacía) | Comprobación previa | No hay llamada externa; `onProviderFailure('unavailable')`; se responde con el pipeline local y el aviso "Made with the built-in generator." |
| **Cuota / rate limit** (HTTP 429 o 402; texto `rate limit`, `quota`, `credits`, `payment required`) | `providerFailureKind()` | Se marca cooldown de 60 s por `prompt+preview`, se corta la rotación de modelos **inmediatamente** y no se reintenta; se usa una generación local con aviso. En la variación de preview además se cachea la respuesta para que un reintento del cliente no vuelva a generar ni a llamar al proveedor. |
| **Timeout** | `AbortSignal.timeout(min(60 s, OPENROUTER_TIMEOUT_MS))`, por defecto 15 s; `@openrouter/agent` con `retries: none` | `onProviderFailure('timeout')`; se responde con el pipeline local y aviso. El timeout es local: no cancela el trabajo que el proveedor ya tenga en marcha (limitación de la API). |
| **JSON inválido / sin variación** | `extractJson` + Zod + validaciones de Strudel | No se clasifica como fallo de proveedor: se prueba el siguiente modelo candidato; si ninguno sirve, se usa el resultado local. Para que no haya llamadas externas extra conviene que los fallbacks configurados sean solo rutas gratuitas y disponibles. |
| **Ruta no disponible / error 4xx-5xx** | `providerFailureKind()` → `unavailable` | Se prueba el siguiente candidato; si se agotan, pipeline local. |

Importante para la aceptación del plan 07 ("cuota simulada → exactamente una generación integrada y cero llamadas externas posteriores, incluidos reintentos y refinamiento en segundo plano"):

- La ruta principal corta la rotación y el cooldown de 60 s evita nuevas llamadas externas para la misma petición; la caché de fallback existe de forma explícita en la ruta de variación.
- En la ruta principal, un reintento del cliente con el mismo `prompt+preview` vuelve a ejecutar el pipeline local (determinista, sin llamadas externas), pero **no** vuelve a llamar al proveedor. Si el criterio de aceptación exige "una sola generación local" también en ese caso, hay que extender la caché al pipeline principal; es un cambio de código pequeño, fuera del alcance de esta nota.
- El timeout de 15 s es agresivo para modelos gratuitos con razonamiento; se puede subir por entorno (`OPENROUTER_TIMEOUT_MS`) manteniendo el corte de 60 s. Para el release conviene medir la latencia real de la ruta elegida antes de fijarlo.

## 8. Términos de datos

- **OpenRouter:** cada proveedor aplica su propia política de logging/retención y de entrenamiento con prompts. La documentación de *Provider Logging* indica que la cuenta tiene un ajuste separado para modelos de pago y gratuitos que decide si se enruta a proveedores que pueden entrenar con los datos; si se activa la exclusión, no se enruta a esos proveedores. Con `openrouter/free` el proveedor se elige al azar, así que la política de datos concreta **depende del modelo seleccionado**; no se puede afirmar "sin entrenamiento" de forma global.
- **Groq:** "By default, Groq does not retain customer data for inference requests"; puede registrar entradas/salidas hasta 30 días solo para fiabilidad/abuso, con opción de Zero Data Retention en Data Controls; los datos se almacenan en buckets de GCP en EE. UU.
- Antes de producción: revisar la preferencia de privacidad de OpenRouter y documentar qué proveedores pueden entrenar; si no se acepta, usar una ruta fija con proveedor verificado o el generador integrado.

## 9. Evidencia

| Fuente | Fecha comprobada | Qué se verificó |
|---|---|---|
| https://openrouter.ai/api/v1/models (sin clave) | 2026-12-01 | 472 modelos; 10 variantes `:free`; ausencia de `nex-agi/*` y `google/gemini-2.0-flash-exp:free`; `supported_parameters` de cada ruta (tools, response_format, structured_outputs) |
| https://openrouter.ai/nex-agi/nex-n2-pro:free | 2026-12-01 | "No provider has served this model since October 8, 2026"; precio Free; 262K contexto |
| https://openrouter.ai/nex-agi/deepseek-v3.1-nex-n1:free | 2026-12-01 | Sin proveedor desde 2026-07-08; 8K contexto |
| https://openrouter.ai/google/gemini-2.0-flash-exp:free | 2026-12-01 | Sin proveedor desde 2026-03-21 |
| https://openrouter.ai/collections/free-models/ | 2026-12-01 | Ranking de modelos gratuitos más usados; mención de `openrouter/free` |
| https://openrouter.ai/openrouter/free | 2026-12-01 | Página del Free Models Router; endpoints `/api/v1/chat/completions` y `/api/v1/responses`; "Models in this router 20" |
| https://openrouter.ai/docs/guides/routing/routers/free-router.md | 2026-12-01 | Selección aleatoria, filtro por capacidades, solo gratuitos, limitaciones y respuesta con `model` |
| https://openrouter.ai/docs/api_reference/limits.md | 2026-12-01 | Límites de variantes free: 20 RPM; 50/1.000 RPD según créditos; manejo de 429; cabeceras X-RateLimit |
| https://openrouter.ai/docs/guides/routing/model-variants/free.md | 2026-12-01 | Variante `:free`; advertencia de que un fallback a modelo de pago se factura; usar solo gratuitos o el router |
| https://openrouter.ai/docs/guides/privacy/provider-logging.md | 2026-12-01 | Políticas de logging/entrenamiento por proveedor y ajuste de privacidad de la cuenta |
| https://console.groq.com/docs/rate-limits | 2026-12-01 | Free plan: `openai/gpt-oss-120b` 30 RPM / 1K RPD / 8K TPM / 200K TPD |
| https://console.groq.com/docs/models | 2026-12-01 | `openai/gpt-oss-120b` como modelo de producción (contexto 131K, 65K salida) |
| https://console.groq.com/docs/structured-outputs | 2026-12-01 | `strict: true` (constrained decoding) soportado por `openai/gpt-oss-120b`, `gpt-oss-20b` y `qwen/qwen3.8-27b` |
| https://console.groq.com/docs/tool-use/overview | 2026-12-01 | Tool calling con `tools` JSON Schema |
| https://console.groq.com/docs/your-data | 2026-12-01 | Sin retención por defecto; logs de fiabilidad/abuso hasta 30 días; ZDR; datos en EE. UU. |
| https://github.com/mnfst/awesome-free-llm-apis | 2026-12-01 | Catálogo del plan (secundario): OpenRouter 17 `:free` y 20 RPM/50 RPD; Groq 30 RPM/1.000 RPD/8.000 TPM/200.000 TPD; aviso de logging/entrenamiento en proveedores gratuitos |
| https://github.com/pacocartones/free-llm-api-hub | 2026-12-01 | Catálogo del plan (dataset verificado el 2026-11-29): OpenRouter 50 RPD / 1.000 con 10 créditos; límites de Groq; no se usó como fuente primaria |
| `src/lib/ai/openrouter-config.ts`, `src/lib/music-agent/openrouterAgent.ts`, `src/lib/music-agent/providerFallback.ts` | 2026-12-01 | Modelo por defecto y fallbacks; esquema Zod `update_tracks`; clasificación de cuota/timeout; cooldown/caché de fallback |

## 10. Verificación realizada y bloqueos

- Se consultó la API pública de modelos y las páginas de modelo de OpenRouter **sin clave**. No se envió ninguna petición de completions ni de pago.
- No se leyó `.env.local` ni ningún valor de secreto; no se imprime ninguna clave.
- **Bloqueado en la primera pasada:** no se pudo hacer una llamada real con `openrouter/free` ni con `particle-ai/particle-1:free` porque esta investigación no tiene clave disponible y no debía usar la del entorno. **Resuelto después por el agente DeepSeek en la sección 12**, sin imprimir la clave.
- **Bloqueado:** no se verificó individualmente qué proveedor concreto elige `openrouter/free` ni su política de datos; varía por petición.
- **Discrepancia detectada:** la página del router dice "Models in this router 20", mientras la API pública listaba 10 entradas `:free` ese día. No se reconcilió el origen exacto del recuento; para el release conviene registrar el campo `model` de la respuesta.
- **Groq:** los límites y capacidades están verificados en documentación, pero **la integración no existe** en el repo (hay cliente `openai`, pero no configuración Groq). Se propone como fase posterior, no como ruta de este release.

## 11. Recomendación operativa para el plan 07

1. Configurar `OPENROUTER_MODEL=openrouter/free` (o `particle-ai/particle-1:free` si se necesita id fijo y evidencia reproducible) y `OPENROUTER_FALLBACK_MODELS` solo con rutas gratuitas.
2. Simular un 429/rate limit (por ejemplo con un mock o un valor de modelo que responda 429) y comprobar: una sola generación integrada, aviso "Made with the built-in generator.", resultado reproducible y **cero** llamadas externas posteriores para esa petición.
3. Probar por separado: sin clave, timeout (`OPENROUTER_TIMEOUT_MS` bajo) y JSON inválido.
4. Verificar Play y See code sobre el resultado del fallback.
5. Registrar en el lado servidor (solo en logs) el modelo realmente usado por el router y la fecha; no exponer metadatos de depuración en la respuesta normal.
6. No usar `nex-agi/*` ni `google/gemini-2.0-flash-exp:free`: no son rutas disponibles el 2026-12-01.

## 12. Verificación en vivo con la clave del entorno (2026-12-01, 12:08 Europe/Oslo)

El agente DeepSeek repitió la comprobación con la clave ya configurada en el entorno local. **La clave no se imprimió, no se copió a los artefactos y no se usó ningún fallback de pago.** Comando reproducible:

```powershell
npx tsx tools/music-agent-compare.ts   # lee .env.local en privado; escribe docs/evidence/DS-3-comparison.json
```

Resultados reales de la ruta gratuita (petición simple `Return only JSON: {"ok":true}`):

| Ruta | Endpoint del agente | Resultado observado |
|---|---|---|
| `nex-agi/nex-n2-pro:free` | `/api/v1/responses` y `/api/v1/chat/completions` | **404** en ambos; confirma que el defecto antiguo no tiene proveedor |
| `nex-agi/deepseek-v3.1-nex-n1:free` | `/api/v1/responses` | **404** |
| `google/gemini-2.0-flash-exp:free` | `/api/v1/responses` | **404** |
| `openrouter/free` | `/api/v1/responses` (vía `@openrouter/agent` 0.7.1) | **OK**, devuelve `{"ok":true}`; también OK por `chat/completions` |
| `particle-ai/particle-1:free` | `/api/v1/responses` | **OK**, devuelve `{"ok":true}` |
| `baidu/ernie-5.5-flash-preview:free` | `/api/v1/responses` | **429** del proveedor en esa llamada; se clasifica como cuota y no se reintenta |

Prueba musical completa (prompt de deep house, tool calling y validación Zod): el artefacto final de `docs/evidence/DS-3-comparison.json` registra que `openrouter/free` devolvió texto vacío tras la fase de herramientas y `particle-ai/particle-1:free` devolvió **429**; el servidor cortó la rotación al 429, usó **una** generación integrada y devolvió el aviso en 9,0 s. En una pasada intermedia se observó una toma válida de cinco pistas (8,0 s; 2 llamadas), pero no se conservó como WAV y la variación posterior agotó el timeout. La ruta gratuita es real pero **intermitente**, y el fallback funciona en ambos sentidos.

**Cambio aplicado en el repo (agente DeepSeek):**

- `src/lib/ai/openrouter-config.ts`: modelo por defecto `openrouter/free`; fallback `particle-ai/particle-1:free`; los ids retirados (`nex-agi/*`, `google/gemini-2.0-flash-exp:free`) se ignoran tanto en `OPENROUTER_MODEL`/`MODEL_NAME` como en `OPENROUTER_FALLBACK_MODELS`. Así una variable de entorno antigua no condena la ruta a tres 404.
- La ruta del agente usa `@openrouter/agent` 0.7.1 sobre `/responses`; la ruta gratuita existe y responde, pero **la fiabilidad del bucle de herramientas con modelos gratuitos no es suficiente para promoverla a agente predeterminado**. La decisión de release es mantener el generador integrado como primera respuesta y el proveedor solo como variación opcional con fallback.
- Para desplegar la ruta gratuita, actualizar también las variables de entorno del host a `OPENROUTER_MODEL=openrouter/free` y `OPENROUTER_FALLBACK_MODELS=particle-ai/particle-1:free`. Un `.env.local` con `MODEL_NAME=nex-agi/nex-n2-pro:free` ya no bloquea la ruta: el valor retirado se ignora.

**Sigue bloqueado:** Canner no está desplegado; no se verificó el proveedor concreto elegido por el router ni su política de datos; el agente de herramientas gratuitas no produjo una respuesta musical válida en esta medición. Por eso el plan 07 se marca como **fallback verificado**, no como "proveedor gratuito fiable como primario".
