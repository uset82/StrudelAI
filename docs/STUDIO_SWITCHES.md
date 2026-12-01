# Interruptores del estudio (variables de entorno)

Estado:

- `codex/browser-audio-pipeline`: `009aeb3`
- `codex/antigravity-hosted-pairing`: `4ffa414`
- `codex/claude-integration`: `6d0a77f` (incluye `7384ab4`, que introduce `AETHER_BIND_HOST`)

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

## A2. Servidor local y red

`server.ts` sirve Next.js y Socket.IO en el mismo proceso y puerto. Hasta `7384ab4` llamaba a `server.listen(port)` sin host: el `'localhost'` que recibe `next()` solo nombra URLs, no limita el socket, así que un `npm run dev` quedaba accesible desde la red local. El commit `7384ab4` («Bind the dev Studio to loopback unless AETHER_BIND_HOST says otherwise») fija el host de escucha:

| Nombre | Para qué sirve | Qué pasa si no está puesta | Dónde se lee |
| --- | --- | --- | --- |
| `AETHER_BIND_HOST` | Host o interfaz donde `server.listen({port, host})` abre Next.js y Socket.IO. Sirve para abrir el Studio a la red a propósito (`0.0.0.0`) o para limitarlo a una interfaz concreta. Se aplica igual en desarrollo y en producción. | En desarrollo se usa `127.0.0.1` (solo loopback). En producción se deja `undefined`, es decir, el comportamiento por defecto de Node: escucha en todas las interfaces; no se abre a la red por una decisión explícita, sino por compatibilidad con el arranque anterior. | `codex/claude-integration:server.ts:17` en `7384ab4` |

Evidencia de comportamiento (no es una suite de tests del repositorio):

```powershell
# Sin AETHER_BIND_HOST, en desarrollo:
$env:PORT='3112'; npm run dev
Get-NetTCPConnection -State Listen -LocalPort 3112
# 127.0.0.1  3112
# http://127.0.0.1:3112/ responde 200

# Con AETHER_BIND_HOST=0.0.0.0, abierto a propósito:
$env:PORT='3113'; $env:AETHER_BIND_HOST='0.0.0.0'; npm run dev
Get-NetTCPConnection -State Listen -LocalPort 3113
# 0.0.0.0    3113
```

El commit `7384ab4` registra la misma comprobación con el puerto `3111` («it listened on `127.0.0.1:3111` only and answered 200»). Abrir `0.0.0.0` expone el Studio, su sesión de Socket.IO y las rutas de pairing habilitadas a la red local; úsalo solo de forma deliberada (por ejemplo, para probar desde un teléfono) y vuelve a quitarlo al terminar. El CORS de Socket.IO sigue siendo `origin: '*'`; `AETHER_BIND_HOST` limita la interfaz de red, no autentica clientes.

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

## Volver atrás

### 1. Apagar el control remoto alojado

Quitar `AETHER_HOSTED_PAIRING` del entorno (o darle un valor distinto de `1`) y volver a desplegar: la ruta alojada responde `404 not_found` sin tocar el almacén.

Evidencia:

- El test `returns 404 without creating a store when flag is off` de `codex/antigravity-hosted-pairing:test_studio_hosted_route.ts:68` recorre el flag sin valor, vacío, `0` y `true` y comprueba que la ruta responde `404 not_found` sin crear el fichero del almacén.
- En `git show codex/browser-audio-pipeline:docs/STUDIO_BETA_LISTENING_AND_HANDOFF.md`, el párrafo que empieza «Con `AETHER_HOSTED_PAIRING=0`» cuenta que las capacidades respondieron `disabled`, el inicio de pairing devolvió `404 not_found` y no se creó el almacén de pruebas, mientras el broker local con `AETHER_QA_PAIRING=1` siguió verificando revisión, Apply, Undo y revocación.
- El párrafo que menciona `npm run test:studio-hosted-production` del mismo documento: esa prueba levanta dos instancias temporales de Next con las variables de base de datos vacías y verifica `404 not_found` con el flag apagado, `503 storage_unavailable` con el flag encendido y que no aparezca PGlite, sin ejecutar migraciones ni conectar con Neon o Netlify.

### 2. Cerrar el Studio a la red

Quitar `AETHER_BIND_HOST` y reiniciar. En desarrollo vuelve a escuchar solo en `127.0.0.1`. En producción, quitarlo devuelve el comportamiento por defecto de Node (todas las interfaces), así que si el despliegue estaba limitado con `AETHER_BIND_HOST`, hay que mantenerlo o sustituirlo por un host más restrictivo; quitarlo no es una vuelta atrás segura en producción.

Evidencia: `codex/claude-integration:server.ts:17` en `7384ab4` calcula `bindHost = AETHER_BIND_HOST?.trim() || (dev ? '127.0.0.1' : undefined)`. Comprobado en esta rama en los puertos 3112 (loopback) y 3113 (`0.0.0.0`) con `Get-NetTCPConnection`; ver A2.

### 3. Estudio sin proveedor de IA

Quitar `OPENROUTER_API_KEY` y `OPENROUTER_KEY` (y `GOOGLE_API_KEY` si se usa la voz) sin tocar el resto de interruptores: `/api/agent` sigue respondiendo con la generación local determinista, sin llamar a un modelo en vivo.

Evidencia:

- En `git show codex/browser-audio-pipeline:docs/STUDIO_AGENT_AND_DJ_TASK_PLAN.md`, el párrafo «Beta browser check»: Chromium completó `hi → rock → change only the last bass bar` con generación local sin llamada a modelo en vivo y PCM medido en el navegador; un draft inválido no rompió la reproducción, aplicar cambió solo el bajo y avanzó una revisión, y Undo restauró las cinco pistas.
