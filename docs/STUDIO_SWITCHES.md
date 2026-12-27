# Interruptores del estudio (variables de entorno)

Estado:

- `codex/browser-audio-pipeline`: `009aeb3`
- `codex/antigravity-hosted-pairing`: `4ffa414`

Documento creado en `codex/zocde-hosted-clients`. Las citas de «Dónde se lee» son líneas tal como las imprime `git grep`; los grupos A y E se citan contra `codex/antigravity-hosted-pairing` (la rama más nueva para esos nombres) y el resto contra `codex/browser-audio-pipeline`. Solo se documentan nombres de variables: aquí no hay claves, tokens ni URLs de base de datos.

## A. Control remoto alojado (se ponen en el servidor o en el preview)

| Nombre | Para qué sirve | Qué pasa si no está puesta | Dónde se lee |
| --- | --- | --- | --- |
| `AETHER_HOSTED_PAIRING` | Enciende la ruta de control remoto alojado `/api/studio/v1/...`; solo el valor `1` la habilita. | Toda petición devuelve `404 not_found` y no se inicializa ni se toca ningún almacén. | `codex/antigravity-hosted-pairing:src/lib/studio/hosted/nextRoute.ts:24` |
| `AETHER_HOSTED_PAIRING_ORIGINS` | Lista exacta de orígenes de navegador permitidos, separados por comas; solo se lee en servidor (nunca `NEXT_PUBLIC_*`). | La lista queda vacía y la ruta responde `503 invalid_configuration` (con el flag encendido). | `codex/antigravity-hosted-pairing:src/lib/studio/hosted/nextRoute.ts:25` |
| `AETHER_HOSTED_PAIRING_DATABASE_URL` | URL de Postgres del almacén y del limitador por cliente; tiene prioridad sobre `NETLIFY_DATABASE_URL`. | Se usa `NETLIFY_DATABASE_URL`; si tampoco existe, en producción/serverless responde `503 storage_unavailable` y en local cae al almacén de fichero. | `codex/antigravity-hosted-pairing:src/lib/studio/hosted/postgresMigrate.ts:10` |
| `NETLIFY_DATABASE_URL` | URL de Postgres que inyecta Netlify; actúa como respaldo de `AETHER_HOSTED_PAIRING_DATABASE_URL`. | Sin ninguna de las dos URLs, en producción/serverless responde `503 storage_unavailable`; en local usa el almacén de fichero. | `codex/antigravity-hosted-pairing:src/lib/studio/hosted/postgresMigrate.ts:11` |
| `AETHER_HOSTED_PAIRING_RATE_KEY_SECRET` | Secreto de servidor (mínimo 16 caracteres) para derivar por HMAC-SHA256 la clave del limitador por cliente. | En producción/serverless, ausente o con menos de 16 caracteres devuelve `503 storage_unavailable`; en local, si falta se genera un secreto efímero por proceso (un valor no vacío de menos de 16 también da `503`). | `codex/antigravity-hosted-pairing:src/lib/studio/hosted/nextRoute.ts:26` |
| `AETHER_HOSTED_PAIRING_TRUST_PROXY_PROTO` | Con `1`, confía en `X-Forwarded-Proto` cuando hay un proxy que termina TLS (también se fuerza con almacén durable o Neon). | No se lee `X-Forwarded-Proto`; con orígenes https y un proxy TLS por delante la petición se rechaza con `403 insecure_transport` (no verificado en un despliegue real). | `codex/antigravity-hosted-pairing:src/lib/studio/hosted/nextRoute.ts:28` |
| `AETHER_HOSTED_PAIRING_STORE_PATH` | Ruta del fichero del almacén local de desarrollo (solo sin base de datos y fuera de producción/serverless). | Se usa `scratch/hosted-pairing-dev.json` bajo el directorio de trabajo. | `codex/antigravity-hosted-pairing:src/lib/studio/hosted/nextRoute.ts:27` |

## B. Generación de música y proveedores

| Nombre | Para qué sirve | Qué pasa si no está puesta | Dónde se lee |
| --- | --- | --- | --- |
| `MUSIC_AGENT_PIPELINE` | Elige el camino de generación: `legacy` usa el camino antiguo; cualquier otro valor usa el pipeline de `src/lib/music-agent`. | Al no ser `legacy`, se usa el pipeline nuevo de `music-agent`. | `codex/browser-audio-pipeline:src/app/api/agent/route.ts:846` |
| `OPENROUTER_API_KEY` | Clave del proveedor OpenRouter, solo en servidor; si falta se prueba `OPENROUTER_KEY`. | Si tampoco existe `OPENROUTER_KEY`, se avisa por consola y se responde con generación local determinista. | `codex/browser-audio-pipeline:src/lib/ai/openrouter-config.ts:20`<br>`codex/browser-audio-pipeline:src/app/api/agent/route.ts:868` |
| `OPENROUTER_KEY` | Nombre alternativo para la misma clave de OpenRouter. | Se usa `OPENROUTER_API_KEY`; si ninguna de las dos existe, la generación cae al respaldo local. | `codex/browser-audio-pipeline:src/lib/ai/openrouter-config.ts:22` |
| `OPENROUTER_MODEL` | Modelo principal de OpenRouter. | Se usa el modelo por defecto definido en el código (`nex-agi/nex-n2-pro:free`). | `codex/browser-audio-pipeline:src/lib/ai/openrouter-config.ts:30` |
| `OPENROUTER_FALLBACK_MODELS` | Lista separada por comas de modelos de respaldo. | Se usa la lista de respaldo por defecto del código. | `codex/browser-audio-pipeline:src/lib/ai/openrouter-config.ts:35` |
| `OPENROUTER_TIMEOUT_MS` | Tiempo máximo en milisegundos para OpenRouter. | Se usa `15000`; un valor no numérico también cae a `15000`. | `codex/browser-audio-pipeline:src/lib/ai/openrouter-config.ts:25` |
| `GOOGLE_API_KEY` | Clave de Google Gemini para los comandos de voz. | La clave queda vacía y se registra un error por consola; el efecto exacto al invocar Gemini no está verificado. | `codex/browser-audio-pipeline:src/lib/gemini/client.ts:3` |
| `MUSICGEN_URL` | URL base del servidor MusicGen que usa `/api/agent`. | Se usa `http://localhost:5001`. | `codex/browser-audio-pipeline:src/app/api/agent/route.ts:31` |
| `NEXT_PUBLIC_MUSICGEN_URL` | URL base de MusicGen para el cliente de navegador. | Se usa `http://localhost:5001`. | `codex/browser-audio-pipeline:src/lib/musicgen/client.ts:8` |
| `NEXT_PUBLIC_APP_URL` | URL pública de la app para el Referer de OpenRouter y para construir URLs de socket. | Se usa `http://localhost:3000`; si no coincide con el host actual, se avisa y se usa `window.location`. | `codex/browser-audio-pipeline:src/components/StrudelCodeView.tsx:16` |
| `PORT` | Puerto de `server.ts` para Next.js y socket.io. | Se usa `3000`. | `codex/browser-audio-pipeline:server.ts:13` |
| `NODE_ENV` | Con `production` activa el modo producción y la detección de runtime serverless. | `server.ts` arranca en modo desarrollo (`dev = true`) y el runtime no se considera producción. | `codex/browser-audio-pipeline:server.ts:10` |

## C. Solo desarrollo y pruebas, nunca en producción

| Nombre | Para qué sirve | Qué pasa si no está puesta | Dónde se lee |
| --- | --- | --- | --- |
| `NEXT_PUBLIC_AETHER_QA_HOSTED_PAIRING_ORIGIN` | Origen loopback del relay de pairing para aceptación aislada; solo se aplica en desarrollo (se lee en `src/components`, no en `tools/`). | Se resuelve sin override: mismo origen si el pairing alojado está habilitado y `LOCAL_RELAY` si no. | `codex/browser-audio-pipeline:src/components/StudioPairingPanel.tsx:16` |
| `AETHER_QA_PAIRING` | Con `1`, activa las comprobaciones de pairing vivo en los harness de navegador. | Esas comprobaciones se omiten; el resto del QA sigue. | `codex/browser-audio-pipeline:tools/test-studio-audio-browser.mjs:431` |
| `AETHER_QA_BROWSER` | Ruta al ejecutable de Chromium/Edge que usan los harness. | Se autodetecta Edge/Chrome en Windows o se usa `chromium`; si no aparece, el assert pide definirla. | `codex/browser-audio-pipeline:tools/test-studio-audio-browser.mjs:29` |
| `AETHER_QA_FAST` | Con `1`, acorta la prueba a 2 compases y simula un fallo de carga de samples con reintento. | Se usan 8 compases y no se simula el fallo. | `codex/browser-audio-pipeline:tools/test-studio-audio-browser.mjs:36` |
| `AETHER_QA_DRAFT_ONLY` | Con `1`, termina el QA tras verificar el audio del draft compartido. | El escenario completo continúa. | `codex/browser-audio-pipeline:tools/test-studio-audio-browser.mjs:566` |
| `AETHER_QA_SSNN_DENIED_MIC` | Con `1`, prueba el caso de micrófono denegado en SSNN. | Esa rama no se ejecuta. | `codex/browser-audio-pipeline:tools/test-studio-ssnn-browser.mjs:300` |
| `AETHER_QA_JOINED_TRANSPORT` | `http` o `mcp`: ejecuta la aceptación conjunta navegador/IDE. | Se hace el QA de audio normal con `audioQA=1` y no se ejecuta la aceptación conjunta. | `codex/browser-audio-pipeline:tools/test-studio-audio-browser.mjs:15` |
| `AETHER_QA_JOINED_RELAY_ORIGIN` | Origen loopback exacto del relay para las pruebas conjuntas. | Se usa el origen de la app (`app.origin`). | `codex/browser-audio-pipeline:tools/test-studio-audio-browser.mjs:21` |
| `AETHER_QA_JOINED_CLIENTS_CHECKOUT` | Ruta del checkout local de clientes que usa la aceptación conjunta. | `runHostedBrowserAcceptance` lanza un error pidiendo configurar el servidor loopback y el checkout local. | `codex/browser-audio-pipeline:tools/test-studio-audio-browser.mjs:223` |
| `AETHER_QA_ASSERT_HOSTED_APPLIED` | Con `1`, activa la comprobación de `applied` en la aceptación alojada. | `verifyApplied` queda en falso y no se comprueba `applied`. | `codex/browser-audio-pipeline:tools/test-studio-audio-browser.mjs:224` |

## D. En la máquina del IDE

| Nombre | Para qué sirve | Qué pasa si no está puesta | Dónde se lee |
| --- | --- | --- | --- |
| `STUDIO_HOSTED_BASE_URL` | URL base del estudio alojado para el MCP de `tools/studio-hosted/mcp-server.mjs` (o `--base-url`). | El MCP escribe un error de configuración y termina con código 2. | `codex/browser-audio-pipeline:tools/studio-hosted/mcp-server.mjs:119` |
| `STUDIO_HOSTED_SESSION` | Inyecta una sesión ya emparejada, pensada para pruebas. | El cliente arranca sin emparejar y las herramientas fallan con `not_paired` hasta canjear un código; no verificado el flujo completo en un IDE real. | `codex/browser-audio-pipeline:tools/studio-hosted/mcp-server.mjs:120` |
| `STUDIO_HOSTED_TOKEN` | Inyecta el token de una sesión emparejada; no se acepta como argumento de línea de comandos. | No hay token inyectado y hay que emparejar en runtime con `hosted_pair_redeem`. | `codex/browser-audio-pipeline:tools/studio-hosted/mcp-server.mjs:121` |
| `STUDIO_PAIRING_TOKEN` | Token para `studio call --live-session` contra el bridge loopback. | El cliente lanza `invalid_pairing` pidiendo la variable. | `codex/browser-audio-pipeline:tools/studio-cli.ts:87` |

Los tokens nunca van en archivos, URLs, logs ni chats.

## E. Las pone la plataforma y no se tocan

| Nombre | Para qué sirve | Qué pasa si no está puesta | Dónde se lee |
| --- | --- | --- | --- |
| `NETLIFY` | Marca el runtime de Netlify para tratar el entorno como producción/serverless. | Esa marca no cuenta; sin ninguna marca de este grupo (ni `NODE_ENV=production`) el entorno no se trata como serverless. | `codex/antigravity-hosted-pairing:src/lib/studio/hosted/nextRoute.ts:79` |
| `CONTEXT` | Marca el contexto de despliegue de Netlify como entorno serverless. | Esa marca no cuenta; sin ninguna marca de este grupo (ni `NODE_ENV=production`) el entorno no se trata como serverless. | `codex/antigravity-hosted-pairing:src/lib/studio/hosted/nextRoute.ts:85` |
| `VERCEL` | Marca el runtime de Vercel. | Esa marca no cuenta; sin ninguna marca de este grupo (ni `NODE_ENV=production`) el entorno no se trata como serverless. | `codex/antigravity-hosted-pairing:src/lib/studio/hosted/nextRoute.ts:83` |
| `AWS_LAMBDA_FUNCTION_NAME` | Marca un runtime de AWS Lambda. | Esa marca no cuenta; sin ninguna marca de este grupo (ni `NODE_ENV=production`) el entorno no se trata como serverless. | `codex/antigravity-hosted-pairing:src/lib/studio/hosted/nextRoute.ts:80` |
| `LAMBDA_TASK_ROOT` | Marca un runtime de AWS Lambda. | Esa marca no cuenta; sin ninguna marca de este grupo (ni `NODE_ENV=production`) el entorno no se trata como serverless. | `codex/antigravity-hosted-pairing:src/lib/studio/hosted/nextRoute.ts:81` |
| `AWS_EXECUTION_ENV` | Marca un runtime de AWS. | Esa marca no cuenta; sin ninguna marca de este grupo (ni `NODE_ENV=production`) el entorno no se trata como serverless. | `codex/antigravity-hosted-pairing:src/lib/studio/hosted/nextRoute.ts:82` |
| `CF_PAGES` | Marca el runtime de Cloudflare Pages. | Esa marca no cuenta; sin ninguna marca de este grupo (ni `NODE_ENV=production`) el entorno no se trata como serverless. | `codex/antigravity-hosted-pairing:src/lib/studio/hosted/nextRoute.ts:84` |

---

## F. Contrato v1.4, puentes de cliente y championship (corte 2026-12-27)

Base verificada: `ee2f609` (DS-W2) + integración Gate 2 (`6e3fee9`, `ca151a9`). Las secciones A–E siguen siendo válidas para el servidor alojado; esta sección añade lo que trajo Wave 2. Regla: **verificado** = ejecutado en este checkout con la evidencia citada; **no probado** = sin ejecución citada (nunca se presenta como soportado).

### F.1 Variables de entorno

| Variable | Dónde | Para qué sirve | Estado / evidencia |
| --- | --- | --- | --- |
| `STUDIO_HOSTED_BASE_URL` | máquina del IDE | URL base por defecto de `mcp-server.mjs` / `live-cli.mjs` si no se pasa `--base-url` | Existente. La paridad y las recetas pasan `--base-url` explícito (verificado); el uso de la variable por defecto **no probado en W2**. |
| `STUDIO_LIVE_BRIDGE_PORT` | máquina del IDE | Puerto por defecto del puente local si no se pasa `--port` | Existente. `--port` explícito verificado en la paridad; la variable **no probada en W2**. |
| `STUDIO_HOSTED_SESSION`, `STUDIO_HOSTED_TOKEN` | solo tests / cliente REST legacy | Inyección de emparejamiento para el servidor simulado REST. El **modo proxy MCP** (`mcp-server.mjs` contra un `/mcp` real) no las usa. Nunca en archivos ni argumentos. | Existentes (`mcp-server` 16/16, `http-client`). Sin secretos en ejemplos ni docs. |
| `AETHER_CHAMPIONSHIP_R2_KEY` | servidor / operador | Clave **base64 de 32 bytes** para el sobre AES-256-GCM de la Ronda 2; sustituye a la clave de desarrollo. | **Verificado** en `test_dj4_deepseek_w2.ts`: `loadServerKey({ env })` devuelve `source: "env:AETHER_CHAMPIONSHIP_R2_KEY"`, la clave coincide, y una clave corta se rechaza. |
| `AETHER_CHAMPIONSHIP_R2_KEY_FILE` | servidor / operador | Ruta a un fichero JSON `{ "keyBase64": "…" }` con la clave de R2. | Implementado en `loadServerKey`; el fichero por defecto `tools/live-dj-bench/server-held/championship-r2-key.json` está verificado. El override a otro fichero **no probado** en W2. |
| `AETHER_CHAMPIONSHIP_TOOL_NAMES` | operador / runner | JSON con la lista de herramientas para el `toolSetHash` del manifiesto de championship. | Implementado (`parseToolNamesEnv` en `run.mjs`); `createRunManifest` con `toolNames` está verificado, pero la lectura de la variable **no probada** en W2. Alternativa verificada: `--tool-names a,b,c`. |
| `AETHER_BENCH_AUTOAPPROVE` | runner local | Auto-aprobar el emparejamiento **solo en loopback** (guardrail existente; se rechaza en destinos no-loopback). | Sin cambios en W2; cubierto por `test_live_dj_bench.ts`. |
| `AETHER_QA_BROWSER` | runner | Navegador para el runner. | Sin cambios en W2. |
| `BENCH_REVEAL_FILE`, `BENCH_REVEAL_BAR`, `BENCH_CHAMPIONSHIP_ROUND`, `BENCH_MANIFEST_FILE` | runner → agente | Las exporta `run.mjs` en modo `championship-v1`: ruta de `surprises.revealed.json` (que no existe antes de la barra de revelación), barra de revelación, ronda y ruta de `manifest.json`. | Implementadas; la construcción de extras (`resolveChampionshipExtras`) está probada. La ejecución real navegador+agente **no probada** en W2. |

### F.2 Flags de cliente y de herramientas (verificados)

| Comando / flag | Uso | Estado / evidencia |
| --- | --- | --- |
| `mcp-server.mjs --base-url <url>` | Puente stdio; si `<url>` expone `/api/studio/v1/mcp`, entra en **modo proxy MCP** (32 herramientas); si es un mock REST antiguo, usa el cliente REST de siempre. | **Verificado**: paridad W2 (HTTP MCP ↔ stdio ↔ CLI), `mcp-server` 16/16. |
| `live-cli.mjs serve-remote <url> --port <p>` + `call --tool <nombre> --args/--args-file` | Puente local y llamada genérica a cualquiera de las 32 herramientas. | **Verificado**: paridad W2. |
| `live-cli hud`, `crate`, `preview`, `deck`, `bundle`, `cue-replace`, `cue-cancel`, `take-control` | Azúcares de las 7 herramientas v1.4 + recuperación. | **Verificado**: paridad W2 (HTTP MCP real ⇄ stdio `mcp-server.mjs` ⇄ CLI) para `hud` (con lead time 875 ms / `nextSafeBar` 6), `deck`, `bundle`, `preview`, `cue-replace`, `cue-cancel` y `take-control go_back`; `crate` se compara HTTP vs CLI; `hosted_take_control` se prueba además por MCP en el test 16 (scope `control`, idempotencia, ack→`applied`). |
| `live-cli timeline --log <take-log.json> [--json]` | `SegmentedLatencyBreakdown` en ms y barras + rechazos, reintentos, recuperación e intervenciones; ausente = `missing`, nunca 0. Acepta el formato real `PerformanceTimeline.toJSON()` (`{events,intents}`), `{takeId,timeline}` (también anidado en `snapshot`/`log`/`takeLog`/`start`/`archive`) y el genérico `{events}`/`{requests}`. Un log sin timeline falla con `timeline: no timeline events found in the log…` en vez de imprimir un informe vacío. | **Verificado**: tests 13 y 14 de W2 (fixtures genéricos + 7/8 + `requests` anidado + log real creado con `PerformanceTimeline`: barras por `bar`/`beat`, reintento por `cmd_received` repetido, intents, recuperación, `missingObservation` → `null`; wrapper plano y anidado `{snapshot:{timeline}}`; take log sin timeline → salida ≠ 0 con mensaje claro). |
| `blind-pack.mjs --runs … --out … --seed … --judges … --round … --target-lufs … --tolerance …` | Pack ciego a −14.0 LUFS ±0.2, anonimizado, mapa separado. | **Verificado**: test 9 de W2 (ffmpeg real; originales intactos; rechazo de rondas mezcladas). |
| `championship-rank.mjs --evidence … --out … --md …` | Ranking adaptativo 70/30, 50/50, 40/60 + títulos + HELD + no comparable. | **Verificado**: función (test 10 de W2) y CLI (test 17 de W2: `--evidence/--out/--md/--automated-only`, el resultado CLI es igual a la biblioteca, `--md` = stdout, no comparable → exit 2, sin `--evidence` → exit 64). |
| `recompute-audit.mjs --evidence … --out … [--fail-on-disputes] [--fail-on-incomplete]` | Auditoría determinista; códigos de salida 0/1; evidencia ilegible 2. | **Verificado**: test 11 de W2 (CLI real, ambos flags). |
| `run.mjs` (championship): `--entrant-index --entrant-count --block --model-version --ide-version --extension-version --audio-device --sample-rate --recording-settings --prep-budget-sec --tool-names --no-reference-check --no-clean-room` | Orden rotado, manifiesto, clean-room, probes pre/post, extras, revelado R2. | Helpers puros y de fichero **verificados** (tests 8 y 4 de W2). Ejecución completa con navegador **no probada** en W2. |
| `hosted_studio_hud`, `hosted_crate_browse`, `hosted_cue_preview`, `hosted_deck_perform`, `hosted_bundle_schedule`, `hosted_cue_replace`, `hosted_cue_cancel` | Herramientas MCP v1.4. | **Verificadas** en W2 por HTTP MCP real, stdio y CLI (ver `docs/STUDIO_CLIENT_CONTRACT.md`). |

### F.3 Clave de la Ronda 2: rotar, sellar y no filtrar

1. La clave de desarrollo vive en `tools/live-dj-bench/server-held/championship-r2-key.json`. Está **fuera** del clean-room (`CLEAN_ROOM_EXCLUDED_FILES`) y nunca debe copiarse a un pack de jueces ni a un workspace de entrante.
2. Para un evento real: exportar `AETHER_CHAMPIONSHIP_R2_KEY` (base64 de 32 bytes) o `AETHER_CHAMPIONSHIP_R2_KEY_FILE`, rotar por evento y volver a sellar:
   ```powershell
   node tools/live-dj-bench/championship.mjs --seal --secret <plaintext.json> --out bench/live-dj/tasks/championship-r2-surprises.sealed.json --aad "championship-r2-live-challenge:live_challenge:25"
   ```
   Copiar el `envelopeSha256` nuevo a `bench/live-dj/tasks/championship-r2-live-challenge.json` (`surprises.envelopeSha256`). El plaintext **no** se commitea.
3. `championship-r2-key.json` y el sobre sellado se añadieron en `ee2f609`. Si falta la clave, `openTaskSurprises` falla en cerrado con «No server-held R2 key…».
4. `--open --task bench/live-dj/tasks/championship-r2-live-challenge.json` verifica el descifrado sin escribir el plaintext a disco.

### F.4 Volver atrás / desactivar

- **Quitar el contrato v1.4 de un cliente:** usar el commit anterior (`5b4c515` o `70909dd`) o simplemente no llamar a las 7 herramientas nuevas; el contrato es aditivo (ninguna herramienta v1.0–v1.3 cambió de nombre, scope ni forma).
- **Desactivar championship:** usar tareas `protocol-v1` / `arena-v2` (sin `rubric: "championship-v1"`). `run.mjs` solo activa clean-room, manifiesto, probes y revelado cuando `task.rubric === "championship-v1"`.
- **Quitar el puente MCP proxy:** `--base-url` apuntando a un servidor sin `/mcp` hace que `mcp-server.mjs` use el cliente REST antiguo; no hay flag que desactive el proxy contra un servidor real.
- **Clave R2:** no hay interruptor de «off»; si se retira la clave, la ronda 2 falla en cerrado (no se revela nada).

### F.5 Evidencia reproducible

```powershell
npx tsx --test --test-force-exit test_dj4_deepseek_w1.ts test_dj4_deepseek_w2.ts   # 25/25 (W1 8 + W2 17; 24/24 at DS-CH2 acceptance)
npx tsx --test --test-force-exit test_studio_hosted_mcp.ts                        # 7/7 (32 herramientas)
npx tsx --test --test-force-exit test_studio_hosted_v12.ts                        # 14/14
node --test "tools/studio-hosted/tests/*.test.mjs"                                # 104: 99 pass, 5 skipped, 0 fail
npx tsc --noEmit                                                                  # 0 errores
```

No probado en esta pasada: apps IDE reales, ejecución real de navegador de las tareas de championship y motores Demucs/generativos reales. La UI de Performer en navegador real para `hosted_take_control` no se ejecutó (sí probado por HTTP MCP y CLI `take-control`), y los flags de `championship-rank.mjs` por CLI ya están probados (test 17 de W2).

## Volver atrás

### 1. Apagar el control remoto alojado

Quitar `AETHER_HOSTED_PAIRING` del entorno (o darle un valor distinto de `1`) y volver a desplegar: la ruta alojada responde `404 not_found` sin tocar el almacén.

Evidencia:

- El test `returns 404 without creating a store when flag is off` de `codex/antigravity-hosted-pairing:test_studio_hosted_route.ts:68` recorre el flag sin valor, vacío, `0` y `true` y comprueba que la ruta responde `404 not_found` sin crear el fichero del almacén.
- En `git show codex/browser-audio-pipeline:docs/STUDIO_BETA_LISTENING_AND_HANDOFF.md`, el párrafo que empieza «Con `AETHER_HOSTED_PAIRING=0`» cuenta que las capacidades respondieron `disabled`, el inicio de pairing devolvió `404 not_found` y no se creó el almacén de pruebas, mientras el broker local con `AETHER_QA_PAIRING=1` siguió verificando revisión, Apply, Undo y revocación.
- El párrafo que menciona `npm run test:studio-hosted-production` del mismo documento: esa prueba levanta dos instancias temporales de Next con las variables de base de datos vacías y verifica `404 not_found` con el flag apagado, `503 storage_unavailable` con el flag encendido y que no aparezca PGlite, sin ejecutar migraciones ni conectar con Neon o Netlify.

### 2. Estudio sin proveedor de IA

Quitar `OPENROUTER_API_KEY` y `OPENROUTER_KEY` (y `GOOGLE_API_KEY` si se usa la voz) sin tocar el resto de interruptores: `/api/agent` sigue respondiendo con la generación local determinista, sin llamar a un modelo en vivo.

Evidencia:

- En `git show codex/browser-audio-pipeline:docs/STUDIO_AGENT_AND_DJ_TASK_PLAN.md`, el párrafo «Beta browser check»: Chromium completó `hi → rock → change only the last bass bar` con generación local sin llamada a modelo en vivo y PCM medido en el navegador; un draft inválido no rompió la reproducción, aplicar cambió solo el bajo y avanzó una revisión, y Undo restauró las cinco pistas.
