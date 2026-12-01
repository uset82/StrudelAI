# DS-2 · Evaluación del SDK oficial de DeepSeek Harness

**Fecha de comprobación:** 2026-12-01 (Europe/Oslo)
**Alcance:** viabilidad del SDK oficial para el chat musical de StrudelAI. No se integró nada: esta nota solo investiga y decide.
**Commit fijado:** `841f76d3c51966375ebed9b25512ebce4ac02079`, `master` del repositorio `deepseek-ai/deepseek-harness` el 2026-12-01 (commit del 2026-11-28, release `0.2.3-alpha.3`).
**Decisión propuesta:** **mantener el agente actual**. No integrar el Harness ahora. Reevaluar solo si se cumplen las condiciones de la sección 11.
**Estado en este release:** decisión aceptada por el agente DeepSeek. No se añadió ninguna dependencia, proceso `dsh` ni worker; `/api/agent` sigue usando `src/lib/music-agent`. La comparación de la ruta actual y la ruta gratuita está en `docs/evidence/DS-3-comparison.json` y en `docs/music-agent/DS-2-fallback-proof.md`.

## 1. Resumen ejecutivo

- El SDK oficial existe, es público (npm) y se puede fijar, pero está en canal **alpha** (`0.2.3-alpha.3`) y su runtime exige **Node `^24.22.3 || >=26.13.1`**. El despliegue actual del repo fija **Node 20** en `netlify.toml`.
- El cliente TypeScript **no es un cliente HTTP**: lanza un subproceso Node con el binario `dsh --profile sdk` y habla JSON-RPC por stdio. Instalado en limpio ocupó **640 paquetes y ~655 MB** en `node_modules`.
- El protocolo **no tiene `cancel` ni cierre de sesión**: un timeout solo deja de esperar; para detener trabajo hay que **cerrar el proceso**. Un `initialize` por defecto expira a los 10 s.
- Las **herramientas tipadas no se declaran desde el SDK**: las posee la composición del perfil. El perfil `sdk` monta el set de herramientas de código de escritorio (bash/pwsh, fs, subagentes, workflow, `plugin_manager`, etc.), no solo herramientas musicales.
- El runtime solo enruta por defecto al proveedor **`deepseek-official`** con `DEEPSEEK_API_KEY`; no habla OpenRouter ni Groq sin un adaptador propio.
- Medición local no representativa de Netlify: arrancar el perfil `sdk` costó **~23,2 s en frío** y **~5,7 s en caliente**; una sesión completa con error de credencial tardó **~23,9 s** en frío y cerró en **87 ms**.
- `SAFETY.md` declara el proyecto **experimental, sin auditoría de seguridad y no listo para producción**, y advierte que puede ejecutar código generado, cargar plugins y acceder a red, ficheros y credenciales.

## 2. Método

1. Lectura del repositorio oficial en el commit fijado, clonado en un directorio temporal **fuera** del workspace (`%TEMP%\ds2-harness\repo`).
2. Lectura de `packages/sdk/{README, client, protocol, server}`, `packages/bundle/sdk-app`, `packages/bundle/sdk-minimal`, `SAFETY.md`, `docs/architecture.md` y `apps/cli/package.json`.
3. Comprobaciones no destructivas en el registro npm (`npm view`).
4. Instalación de prueba **fuera del repo**, con Node `v24.23.0` descargado a un directorio temporal y npm `11.21.3`: `npm install @deepseek-ai/dsh@0.2.3-alpha.3` y luego `@deepseek-ai/dsh-sdk-client@0.2.3-alpha.3`.
5. `dsh --version`, `dsh --help`, `dsh --profile sdk --help`, `dsh --profile sdk --dump-config`.
6. Prueba del cliente SDK con un Harness home temporal y **sin credenciales** (no se leyó `.env.local` ni se envió ninguna petición de modelo de pago): arranque, `session.run`, timeout de inicialización y cierre.

No se modificó `src/`, `package.json`, tests ni ningún fichero versionado.

## 3. Identidad y publicación del paquete

| Elemento | Valor verificado |
|---|---|
| Cliente TypeScript | `@deepseek-ai/dsh-sdk-client` `0.2.3-alpha.3` |
| Protocolo | `@deepseek-ai/dsh-sdk-protocol` `0.2.3-alpha.3` |
| Servidor JSON-RPC (plugin del runtime) | `@deepseek-ai/dsh-sdk-jsonrpc-server` `0.2.3-alpha.3` |
| Runtime/CLI | `@deepseek-ai/dsh` `0.2.3-alpha.3` (bin `dsh`, `apps/cli`) |
| `engines` del runtime | `node: "^24.22.3 || >=26.13.1"` |
| Licencia en el commit fijado | MIT (`package.json` de los paquetes y `SAFETY.md`; la metadata npm de la alpha también dice MIT) |
| Dist-tags npm del cliente | `latest`: `0.0.1-rc.1`, `next`: `0.2.2-rc.5`, `alpha`: `0.2.3-alpha.3` |

Consecuencias prácticas:

- El tag `latest` del cliente está **por detrás** de la alpha: hay que fijar la versión exacta, no `@latest`.
- `@deepseek-ai/dsh-sdk-client@0.2.3-alpha.3` exige que `@deepseek-ai/dsh` sea **exactamente** la misma versión (`resolveDshBinFromManifests` lanza error si no coincide). El paquete del cliente arrastra `@deepseek-ai/dsh` como dependencia directa.
- **Cuidado:** el paquete npm `deepseek-harness@0.0.1` **no es oficial**. Está registrado por un tercero (`ccchimneyyy`) el 2026-08-19 y su descripción dice "Reserved package name for the DeepSeek Harness TUI project (dsh-tui). The real package will be published here when development completes." No usarlo.
- El repositorio no ofrece promesa de compatibilidad entre versiones: el README del protocolo indica "no protocol-version negotiation" y postura de pre-release.

## 4. Modelo de proceso

El cliente no se conecta a un servidor existente: **crea el runtime**.

- `resolveDshLaunch()` construye `command: process.execPath` y `args: [<bin de @deepseek-ai/dsh>, '--profile', profile, '--patch', <fichero>, ...]` (perfil por defecto `sdk`). El binario publicado es `lib/bin.js`.
- El transporte es **JSON-RPC 2.0 delimitado por líneas sobre stdio**; stdout está reservado al protocolo y los diagnósticos van a stderr.
- El cliente pasa `DSH_HOME` en el entorno del hijo (`dshHome`), resuelve rutas de `patches` antes de lanzar y permite un `dshBin` alternativo. `env` reemplaza por completo el entorno del hijo si se proporciona; el llamador es responsable de la política de credenciales.
- Arranque perezoso: el proceso nace en el primer uso y se reutiliza entre `run()`; `close()` (o `await using`) lo recolecta.
- Handshake `initialize` con `cwd`, `provider`, `model`, `reasoningEffort` opcional y `maxTokens` opcional. **Timeout por defecto del handshake: 10 s** (Python usa 30 s). Si el perfil no responde, se produce un `RequestTimeoutError`.
- Cierre: `shutdown` por protocolo (por defecto 1000 ms), luego escalera **stdin-EOF → SIGTERM → SIGKILL** hasta confirmar la salida (README del cliente).

## 5. Ciclo de vida: qué se puede y qué no

| Requisito del plan 06 | Veredicto | Evidencia |
|---|---|---|
| Iniciar sesión | **Sí** | `session/prompt` / `session/query` crean agente y sesión por `sessionId`; en la prueba local se creó `session-7d89…` |
| Responder | **No verificado aquí** | Sin `DEEPSEEK_API_KEY` no se puede completar un turno real. La prueba devolvió `finishReason: "error"` y `finalResponse` vacío (fallo de credencial esperado). El protocolo sí devuelve `RunResult { sessionId, finalResponse, finishReason, events }` |
| Cancelar un turno | **No** (limitación del protocolo) | El protocolo no tiene método de cancelación: "an RPC timeout or observer failure ends local waiting without stopping runtime work. Stopping runtime work requires closing the harness" (README del cliente). Cerrar la sesión tampoco existe: "No cancel or session-close methods" (README del protocolo) |
| Timeout | **Sí, local** | `initializeTimeoutMs` (10 s por defecto) y `requestTimeoutMs` (sin límite si se omite). En la prueba con 1000 ms se obtuvo `RequestTimeoutError: initialize timed out after 1000ms…`. Un timeout **no** hace rollback ni autoriza reintento automático |
| Cerrar | **Sí** | `close()`/`await using`; en la prueba cerró en **87 ms** (normal) y **0 ms** (timeout) y no quedaron procesos `dsh` huérfanos |
| Cerrar una sesión | **No** | No hay método de cierre de sesión; el runtime se cierra entero |

Matiz importante para el plan 06: el requisito "cancelar" no se cumple por turno con este SDK. La única cancelación real es matar el runtime, lo que descarta el historial en memoria y obliga a recrear el proceso (y a restaurar la sesión con `session/resume` si se persistió).

## 6. Autenticación y routing de modelos

- El handshake fija `provider` y `model` para todos los agentes creados por el SDK. Valores por defecto documentados en el cliente: `provider: "deepseek-official"`, `model: "deepseek-v4-flash"`.
- El adaptador `deepseek-official` lee la credencial de `DEEPSEEK_API_KEY` (referencia `apiKeyEnv` de la ruta) y envía a `https://api.deepseek.com`; `DEEPSEEK_BASE_URL` puede cambiarla. El runtime del SDK también monta un almacén de credenciales en `DSH_HOME` cuya precedencia gana sobre la variable de entorno del proceso.
- "A registered model adapter wins the route; an unowned `deepseek-official` route mounts the DeepSeek adapter, and any other unowned provider fails initialization" (README del servidor). Es decir: **OpenRouter y Groq no están soportados de serie**; haría falta un adaptador/plugin propio registrado en la composición.
- El modelo por defecto del SDK (`deepseek-v4-flash`) es un alias heredado: la guía oficial de precios de DeepSeek indica que `deepseek-flash` es el nombre actual y que `deepseek-v4-flash` sigue aceptándose, sirviéndose con DeepSeek-V4.1-Flash y facturándose como Flash.
- Coste del proveedor verificado el 2026-12-01: `deepseek-flash` cuesta **$0,15 / 1M tokens de entrada** (cache miss, off-peak) y **$0,60 / 1M de salida** (off-peak); en peak se duplica ($0,30 y $1,20). Contexto 1M, JSON output y tool calls soportados.

Para el release actual esto es un problema de encaje: el plan 07 apuesta por una ruta gratuita OpenRouter/Groq, pero el Harness, tal cual, obliga a pagar DeepSeek o a construir un adaptador. Las dos rutas no son intercambiables sin trabajo de integración.

## 7. Herramientas tipadas

- El SDK **no expone registro de herramientas**. Cita literal del servidor: "The profile composition owns each root agent's tools" y "This package adds no system-prompt prose or tool schema; those come from the other plugins in the composition".
- El perfil `sdk` (ver `dsh --profile sdk --dump-config`, 461 líneas) monta `dsh-base` + `dsh-sdk-app`: incluye `tool-bash`, `tool-pwsh`, `shell-env`, `tool-fs`, `tool-fs-search`, `tool-jobs`, `tool-skill`, `tool-agent-team`, `tool-subagent`, `tool-subagent-control`, `tool-workflow`, `plugin-manager`, `cordis_inspect`, schedule, MCP, etc. **No es un runtime restringido a herramientas musicales**.
- El perfil `sdk-minimal` sí es más pequeño (shell persistente + `read_image` y algunas capacidades), pero sigue siendo un agente de código, no un endpoint de generación musical.
- Vías reales para "solo herramientas musicales tipadas":
  1. **Plugin Cordis propio** que registre la herramienta tipada y un perfil/`--patch` que desmonte el resto de herramientas. Requiere empaquetar y distribuir un plugin compatible con el runtime.
  2. **Servidor MCP** con esquema JSON, configurado en el `mcp-manager` del perfil (`servers` en el patch del perfil o en `$DSH_HOME/cordis.patch.yml`). El perfil `sdk` ya monta `mcp-manager`; la herramienta llegaría como `mcp__<server>__<tool>`.
- En ambos casos hace falta **composición de perfil** (perfil + patches) dentro del runtime, no una opción del cliente SDK. Además `SAFETY.md` avisa de que los plugins son composición confiable de la aplicación y de que un plugin de usuario puede romper la pureza de stdout.

## 8. Aislamiento entre salas

- Un solo proceso puede alojar **varias sesiones** (`sessionId`), pero el runtime **notifica todos los eventos de sesión sin filtrar**: "the runtime notifies for every session in its context, and scoping is client-side" (README del cliente). El filtro por árbol de sesión es responsabilidad del cliente.
- Todas las sesiones del mismo proceso comparten `DSH_HOME`, workspace, credenciales y herramientas. Persistencia y sesiones viven bajo `$DSH_HOME/sessions`.
- Por tanto, para cumplir "una segunda sala no puede ver el borrador de la primera" hay que usar **un proceso y un `DSH_HOME` por sala** (o como mínimo un proceso por sala y filtrado estricto en el cliente). Eso multiplica el coste de arranque y memoria por sala.
- No hay API de cierre de sesión: reciclar salas implica cerrar el proceso completo.

## 9. Compatibilidad con el despliegue Next.js en Netlify/Canner

| Dimensión | Realidad verificada | Veredicto |
|---|---|---|
| Node runtime | `netlify.toml` fija `NODE_VERSION = "20"`; el runtime `@deepseek-ai/dsh@0.2.3-alpha.3` exige `^24.22.3 \|\| >=26.13.1` | **Bloqueante hoy**. Netlify documenta que las Functions usan la versión de Node del build y permiten forzar `AWS_LAMBDA_JS_RUNTIME=nodejs24.x` desde UI/CLI/API (no desde `netlify.toml`); habría que cambiar la configuración de despliegue y **Canner no está verificado** |
| Subproceso | El SDK necesita `child_process` (spawn de Node con el binario `dsh`). En la prueba local Windows funcionó | En Functions de Netlify (base AWS Lambda) el spawn es teóricamente posible, pero **no se probó**; los detalles de Lambda (rutas, `/tmp`, binarios) no están verificados en esta sesión |
| Sistema de ficheros | `DSH_HOME` debe ser escribible (perfiles, sesiones, credenciales). En Functions el sistema es efímero | Habría que apuntar `DSH_HOME` a `/tmp` o a un volumen persistente; **no verificado**, y sin persistencia se pierden sesiones/credenciales |
| Credenciales | El hijo hereda entorno (o un `env` explícito); el almacén de `DSH_HOME` tiene precedencia | Gestionable, pero hay que evitar logs y snapshots; el runtime declara que puede acceder a credenciales. En serverless el secreto debe inyectarse en el proceso |
| Tamaño del artefacto | Instalación limpia: **640 paquetes, 654.961.415 bytes (~655 MB)** de `node_modules`; el tarball de `@deepseek-ai/dsh` solo son 7,1 MB, pero arrastra 96 dependencias directas y binarios nativos (`node-pty`, `koffi`, `protobufjs`, `dsh-subprocess-local`) | Riesgo alto para funciones serverless; el límite y el bundling con `@netlify/plugin-nextjs` **no se verificaron**. En la prueba npm 11.21 **no ejecutó** los scripts de instalación de 4 paquetes (política `allowScripts`), y aun así el CLI arrancó; un runtime completo con shell/pty puede necesitarlos |
| Arranque en frío | Medido en local Windows: `dsh --help` 420 ms; `--profile sdk --help` **23.248 ms en frío** y **5.706 ms en caliente**; una sesión SDK completa (con fallo de credencial) **23.943 ms** en frío | El handshake por defecto expira a **10 s**, menos que el arranque frío medido. En Netlify el límite síncrono es **60 s** (background 15 min), así que un turno musical con arranque + modelo puede no caber. Medición no representativa de Netlify (Windows, disco local, primera carga) |
| Aislamiento | Ver sección 8: proceso y home por sala | Coste lineal por sala y arranque frío por sala |

**Canner:** no se localizó documentación pública de su runtime en esta sesión; no se puede afirmar nada sobre versión de Node, subprocesos, límites o sistema de ficheros. Se marca como **bloqueado / pendiente de operaciones**.

## 10. Coste

- Coste de modelo verificado con la página oficial de DeepSeek: `deepseek-flash` off-peak **$0,15/1M entrada (cache miss)** y **$0,60/1M salida**; peak el doble. Un turno musical con, por ejemplo, 8K tokens de entrada y 1,5K de salida costaría del orden de **$0,002** off-peak, sin contar herramientas/subagentes ni caché.
- Coste de plataforma: un proceso Node de ~655 MB de dependencias, con 1 GB de memoria por función en Netlify por defecto, arranques fríos de decenas de segundos y un proceso/home por sala. El coste real depende del host y **no se midió**; es plausible que el coste de cómputo supere al de tokens en un uso con muchas salas.
- No se usó ninguna clave ni se hizo ninguna petición de pago en esta investigación.

## 11. Riesgos no resueltos y recomendación

Riesgos:

1. **Alpha y sin promesa de compatibilidad**: `0.2.3-alpha.3`, protocolo sin negociación de versión; `latest` del cliente es una rc anterior.
2. **Node 24 obligatorio** frente a Node 20 en `netlify.toml`; Canner sin verificar.
3. **Sin cancelación ni cierre de sesión**: el requisito del plan 06 no se puede cumplir por turno; solo matando el runtime.
4. **Timeout local no cancela trabajo**: un `requestTimeoutMs` deja el turno corriendo en el proceso.
5. **Herramientas**: el perfil `sdk` trae un agente de código completo, no herramientas musicales; habría que construir un perfil restringido con plugin propio o MCP.
6. **Aislamiento**: notificaciones globales del runtime y `DSH_HOME` compartido; un proceso por sala.
7. **Seguridad**: software experimental sin auditoría, que ejecuta código generado, carga plugins y accede a credenciales/ficheros/red; `SAFETY.md` pide mínimo privilegio y entorno desechable.
8. **Despliegue**: 655 MB de dependencias, binarios nativos, scripts de instalación no ejecutados en la prueba, bundling serverless sin verificar.
9. **Modelo**: solo `deepseek-official` de serie; no aprovecha la ruta gratuita OpenRouter del plan 07.
10. **Sin verificación end-to-end**: no hay clave DeepSeek disponible; "responder" y la latencia real de un turno musical quedan **bloqueados**.

**Recomendación: mantener el agente actual y no integrar el Harness en este release.** La ruta `/api/agent` + `src/lib/music-agent` sigue siendo la opción de menor riesgo y ya cubre el contrato `update_tracks` y el fallback determinista.

Si en el futuro se quiere reabrir, la forma prudente es **detrás de un feature flag y en un worker separado** (no dentro de la función de Next.js): Node 24, `DSH_HOME` persistente, un proceso + home por sala, perfil personalizado que exponga **solo** herramientas musicales tipadas (plugin Cordis o MCP), timeout de handshake por encima del arranque frío medido y una envoltura que "cancele" cerrando y recreando el runtime.

**Desbloqueadores** para una integración posterior:

- Confirmar runtime Node 24 en Canner y en Netlify Functions (y probar spawn + `/tmp` + persistencia allí).
- Verificar que el artefacto con 655 MB de dependencias y binarios nativos cabe/arranca en el host elegido; decidir si se acepta un worker de larga duración.
- Construir y auditar el perfil restringido (solo herramientas musicales tipadas) y probar `plugin_manager`/aprobaciones.
- Implementar cancelación por cierre de runtime y medir latencia de un turno real.
- Decidir presupuesto DeepSeek y si se renuncia a la ruta gratuita o se construye un adaptador OpenRouter/Groq.
- Repetir la prueba de aislamiento entre dos salas con dos procesos/homes.

## 12. Evidencia

| Fuente | Fecha comprobada | Qué se verificó |
|---|---|---|
| https://github.com/deepseek-ai/deepseek-harness/tree/master/packages/sdk (commit `841f76d…`) | 2026-12-01 | Estructura del grupo SDK (`protocol`, `client`, `server`), READMEs y código fuente; commit = `master` |
| https://raw.githubusercontent.com/deepseek-ai/deepseek-harness/841f76d3c51966375ebed9b25512ebce4ac02079/packages/sdk/client/package.json | 2026-12-01 | Nombre `@deepseek-ai/dsh-sdk-client`, versión `0.2.3-alpha.3`, dependencias y peer deps |
| https://github.com/deepseek-ai/deepseek-harness/blob/master/SAFETY.md | 2026-12-01 | Estado experimental, sin auditoría, ejecución de código/plugins, mínimo privilegio |
| https://registry.npmjs.org (vía `npm view`) | 2026-12-01 | Existencia de `@deepseek-ai/dsh-sdk-client`, `dsh-sdk-protocol`, `dsh-sdk-jsonrpc-server`, `@deepseek-ai/dsh`; dist-tags; `engines`; tamaño; y que `deepseek-harness@0.0.1` es un placeholder de tercero |
| https://docs.netlify.com/build/functions/configuration.md | 2026-12-01 | Node del build determina Functions; fallback Node 24; `AWS_LAMBDA_JS_RUNTIME`; límite síncrono 60 s, background 15 min, memoria 1024 MB por defecto |
| https://api-docs.deepseek.com/quick_start/pricing/ | 2026-12-01 | `deepseek-flash` y precios; alias `deepseek-v4-flash`; JSON output y tool calls; contexto 1M |
| Instalación temporal propia (Node v24.23.0, npm 11.21.3) | 2026-12-01 | 640 paquetes, ~655 MB; `dsh --version`; `--help`; tiempos de `--profile sdk --help`; `--dump-config` con el set de herramientas |
| Prueba del cliente SDK sin credenciales (home temporal) | 2026-12-01 | Sesión creada; `finishReason: "error"` sin credencial; `RequestTimeoutError` con `initializeTimeoutMs=1000`; `close()` en 87/0 ms; sin procesos huérfanos |

## 13. Comandos ejecutados (resumen, sin secretos)

```powershell
# temp dir fuera del workspace
git init %TEMP%\ds2-harness\repo
git -C %TEMP%\ds2-harness\repo fetch --depth 1 origin 841f76d3c51966375ebed9b25512ebce4ac02079
git -C %TEMP%\ds2-harness\repo checkout --detach FETCH_HEAD

npm view deepseek-harness name version dist-tags --json   # placeholder de tercero
npm view @deepseek-ai/dsh-sdk-client@0.2.3-alpha.3 version engines license dist.unpackedSize --json
npm view @deepseek-ai/dsh@0.2.3-alpha.3 version engines dist.unpackedSize --json

# Node 24.23.0 temporal + instalación limpia fuera del repo
npm install @deepseek-ai/dsh@0.2.3-alpha.3 --no-audit --no-fund   # 640 paquetes, 3 min
node node_modules/@deepseek-ai/dsh/lib/bin.js --version           # 0.2.3-alpha.3
node node_modules/@deepseek-ai/dsh/lib/bin.js --help              # exit 0, 420 ms
node node_modules/@deepseek-ai/dsh/lib/bin.js --profile sdk --help          # exit 0, 23.248 ms frío
node node_modules/@deepseek-ai/dsh/lib/bin.js --profile sdk --help          # exit 0, 5.706 ms caliente
node node_modules/@deepseek-ai/dsh/lib/bin.js --profile sdk --dump-config   # 461 líneas, set de herramientas

# cliente SDK con home temporal, SIN DEEPSEEK_API_KEY
node probe-sdk.mjs normal    # sessionId creado; finishReason "error"; close 87 ms; total 23.943 ms
node probe-sdk.mjs timeout   # RequestTimeoutError initialize 1000 ms; close 0 ms; total 3.654 ms
```

(La sonda `probe-sdk.mjs` se ejecutó desde `%TEMP%\ds2-harness\dshprobe`, nunca desde el repo, y no leyó `.env.local`.)

## 14. Bloqueos de esta investigación

- **Responder con un modelo real:** bloqueado. No hay `DEEPSEEK_API_KEY` disponible para esta prueba y no se debía leer `.env.local`. La ruta "answer" queda sin verificar end-to-end.
- **Latencia/arranque en Netlify o Canner:** bloqueado. No se desplegó nada (la tarea prohíbe integrar); las cifras son locales Windows y no extrapolables.
- **Runtime de Canner:** bloqueado. Sin documentación pública localizada en esta sesión.
- **Cancelación:** no existe en el protocolo; no es un bloqueo de verificación, es una limitación del producto.
- **Bundle/scripts nativos en serverless:** no verificado. En la instalación de prueba npm 11.21 no ejecutó 4 scripts de instalación (`node-pty`, `koffi`, `protobufjs`, `dsh-subprocess-local`); el CLI arrancó, pero el runtime completo con shell puede requerirlos.
