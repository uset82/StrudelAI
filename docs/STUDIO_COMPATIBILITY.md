# Compatibilidad del Studio (Aether Sonic) — matriz por tema

Estado tras la integración `codex/claude-integration` @ `c2b9c02` (servidor v1.2 A1–A4:
`c5522a9`, `967bd53`, `4de9146`, `f76d97a`/`8c9b8ca`; clientes D4 `e686d9f`, D5–D7
`856a5ee`, `45906ae`, `7965198`, D8 `3bd1c6a`/`5e36a82`, D9 `62aab06`/`df601ba`,
T06-U16 `311b7af` y T06-PENDING `ef19cfb`; estudio y navegador C1–C13 más C12b
`d672ba7`/`0183d12` hasta `c2b9c02`, CL4 `ad085ed`; T11 `d4a15c5`, `ae3e82d`,
`3fd3f13`).
Regla de esta matriz: una celda dice **probado** solo si el resultado es citable
(archivo y sección, o hash de commit), y la cita va en la misma fila. Si hay duda,
**no probado**. **No disponible** significa que la capacidad aún no existe o no es
alcanzable en el entorno actual. Fuentes citadas:

- `docs/STUDIO_BETA_LISTENING_AND_HANDOFF.md` («handoff §…»; commits `93bfae3`, `808fb28`,
  `d6c6343`, `077764f`, `bf43f5c`, `00d0b94`, `39f57f6`, `ba93efe`, `3f12fb1`, `ee1b05f`,
  `0e068dc`, `8115ede`, `2b6abe5`, `ad085ed`, `8575cbd`, `d4a15c5`, `ae3e82d` y `3fd3f13`).
- `src/lib/studio/hosted/README.md`, `test_studio_hosted_v12.ts` (`f76d97a`, `8c9b8ca`,
  `34923b9`, `941106f`) y `test_studio_hosted_mcp.ts` (commits `f245f87`, `87acf3f`,
  `967bd53` y `4de9146`).
- `tools/test-studio-hosted-range-browser.mjs` y `tools/studio-range-qa-adapters.mjs`
  (C12b `d672ba7` y `0183d12`; Chromium con HTTP crudo, MCP nativo alojado y stdio-mcp).
- `docs/STUDIO_IDE_GUIDE.md`, `src/lib/studio/viewLink.ts`, `test_studio_dj_project.ts`,
  `test_studio_garden.ts`, `test_studio_cli.ts` y `test_studio_commands.ts` (C8, C9 y C10).
- `tools/studio-hosted/README.md` y los commits `3cf8b5a`, `11988b2`, `9f70255`,
  `725b9b6`, `5001bd1`, `e686d9f`, `856a5ee`, `45906ae`, `7965198`, `62aab06`,
  `df601ba`, `311b7af` y `ef19cfb` (clientes HTTP/MCP, simulador, ejemplos multipista,
  range-drafts y regresiones de recetas/UTF-16/mutación prematura).
- `tools/test-studio-dj-browser.mjs`, `tools/test-studio-dj-set-browser.mjs`,
  `tools/test-studio-garden-browser.mjs`, `tools/test-studio-hosted-v12-browser.mjs`,
  `tools/check-dj-listening-kit.mjs`, `test_studio_dj_recording.ts`,
  `tools/studio-joined-dj.ts` y `tools/fixtures/joined-dj-demo.json` (C7, C10–C13, CL4,
  T11 y los escenarios conjuntos `dd9a92f`/`39f57f6`).
- Informes de QA de WorkBuddy WB5 (`msg_1796130126374_ae2dc61f`), WB6
  (`msg_1796130129560_d9c9e5e4`) y WB7 (`msg_1796130129773_8b174e92`), con capturas
  locales en `qa\workbuddy\shots\wb5-*`, `wb6-*` y `wb7-*` y datos en
  `qa\workbuddy\wb5-flow.json`, `wb6-flow.json` y `wb7-flow.json`. Es evidencia local
  fuera del repositorio: **no está versionada**.

## Navegadores

| Entorno | Estado | Evidencia |
| --- | --- | --- |
| Chromium (los arneses de navegador del repo) | **probado** | handoff §«Ronda 3, parte B» (`077764f`): HTTP y MCP estrictos (`[false,true]`), suite en vivo 4/4; §«Ronda 4» (`bf43f5c`): transporte remoto autorizado; §«Ronda 5» (`00d0b94`, `39f57f6`): carriles v1.2, multipista alojado C1b (`[false,true,false]`), `diagnostics` con `trackId` y escenario DJ de 8 compases (`--joined-dj`) contra el servidor real del mismo origen por HTTP, MCP stdio y MCP Streamable HTTP. Ampliaciones integradas: C7 `ba93efe` (importación de catálogo con permiso y revisión DJ en `tools/test-studio-dj-set-browser.mjs`), C8 `3f12fb1` (loops por deck en export y arnés `tools/dj-set-browser-performance.mjs`), C10 `8115ede` (favoritos de Garden en `tools/test-studio-garden-browser.mjs`), C11 `2b6abe5` (retirada de biblioteca durante grabación) y CL4 `ad085ed` (lock de fuente durante la toma) en `tools/test-studio-dj-browser.mjs` y C13 `8575cbd` (importaciones fallidas y micrófono denegado en DJ/Voice) |
| Edge | **no probado** | mismo motor que Chromium, pero ninguna ejecución manual de escritorio citada |
| Firefox | **no probado** | sin ejecución citada en handoff, hosted README o esta rama |
| WebKit | **no probado** | sin ejecución citada en handoff, hosted README o esta rama |

## Integración continua

| Entorno | Estado | Evidencia |
| --- | --- | --- |
| CI en Linux (Ubuntu, Node 22) | **probado** | `.github/workflows/studio-ci.yml` introducido en `6d0a77f`: `runs-on: ubuntu-latest`, `actions/setup-node` con `node-version: '22'`, `npm ci` desde el lockfile, permisos `contents: read` y sin secretos. La ejecución [46649245218](https://github.com/uset82/StrudelAI/actions/runs/46649245218) terminó `completed`/`success` sobre `head_sha 6d0a77f` y ejecutó lint, `npx tsc --noEmit`, `test:music-quality`, `test:audio-measurement`, routing/validator, `test:studio`, `test:studio-cli`, `test:studio-joined`, `test:studio-hosted`, `test:studio-hosted-pairing`, `build` y `test:studio-hosted-production`. Chromium, IDE de escritorio y escucha física **no** forman parte de este CI; siguen siendo puertas manuales. |

## Transporte

| Transporte | Estado | Evidencia |
| --- | --- | --- |
| Broker local (loopback, `src/lib/studio/pairing-http.ts`) | **probado** | handoff §«Ronda 3, parte A»: con `AETHER_QA_PAIRING=1`, `tools/test-studio-mixer-browser.mjs` verificó revisión, Apply, Undo y revocación sin arrancar audio, con la ruta alojada apagada; C6 `1900d90` verificó carriles/estructura en `tools/test-studio-arrangement-browser.mjs` |
| HTTP alojado (`/api/studio/v1`, cliente `StudioHostedHttpClient`) | **probado** | suite en vivo 4/4 contra el servidor real del mismo origen y `127.0.0.1:43762` (`11988b2`, `9f70255`, `39f57f6`); aceptación Chromium v1 (`077764f`), v1.1 (`bf43f5c`) y v1.2 carriles + multipista + `--joined-dj` (`39f57f6`) |
| MCP stdio (`tools/studio-hosted/mcp-server.mjs`, 12 herramientas) | **probado** | conformidad con `@modelcontextprotocol/sdk` (`tools/studio-hosted/tests/sdk-conformance.mjs`, 12 herramientas, `e686d9f` y D9 `62aab06`/`df601ba`); `tests/mcp-server.test.mjs` cubre carriles, multipista, DJ v1.2 y `hosted_range_draft_propose`; D7 `7965198` prueba ambas recetas de IDE ejecutando la ruta MCP escrita y rechaza una carpeta o prefijo erróneos sin tocar la GUI. C12b `0183d12` ejecutó la aceptación real en Chromium con el cliente stdio integrado de D9: `staged` con las cinco pistas intactas, Apply solo en el bajo (`1→2`), Undo (`2→3`), `applied` `[false,true,false]`, replay del mismo recibo tras Apply, `request_conflict` al reutilizar el ID con otra edición y `range_conflict`/`invalid_draft` en los negativos. T06-U16 `311b7af` añade la regresión UTF-16 con emoji y T06-PENDING `ef19cfb` comprueba que una propuesta no muta el proyecto antes del sync. Modo estricto `AETHER_QA_ASSERT_HOSTED_APPLIED=1` verificado en Chromium (`077764f`); en v1.2 (`39f57f6`) pasó en Chromium real los 4 carriles, multipista `[false,true,false]`, `409 <lane>_unavailable`, revocación y `--joined-dj`. No es una GUI de IDE |
| MCP alojado por HTTP (`/api/studio/v1/mcp`, Streamable HTTP sin SSE, 13 herramientas) | **probado** | hosted README §«IDE / External Client Routes»; `test_studio_hosted_mcp.ts` (`f245f87`, `87acf3f`, `967bd53`, `4de9146`) sobre archivo y PGlite (13 herramientas, cero fugas de token, revocación `404 mcp_session_not_found`); A4 `f76d97a`/`8c9b8ca` añade `hosted_range_draft_propose` y la ruta `range-drafts`, cubiertos en `test_studio_hosted_v12.ts:1577`; aceptación real en Chromium (`39f57f6`, `--transport=hosted-mcp` y `AETHER_QA_JOINED_DJ_TRANSPORT=hosted-mcp`) para los 4 carriles, multipista C1b y `--joined-dj`. WB7 (`msg_1796130129773_8b174e92`): VS Code 1.148.0 contra el endpoint real del servidor de desarrollo en `127.0.0.1:3100`, 13 herramientas (las 12 de stdio + `hosted_dj_propose_set`), **10 PASS / 0 FAIL** en handshake y flujo emparejado; `initialize` 200, `GET` SSE 405 `method_not_allowed`, `POST` sin sesión 400, `DELETE` 204 y lectura posterior 404 `mcp_session_not_found`. Capturas locales `qa\workbuddy\shots\wb7-*` (fuera del repo) |
| Comandos `perform` v1.1 y DJ v1.2 (`/sessions/{id}/commands`) | **probado** | servidor real + Chromium: Hub Start/Stop, audio bloqueado `user_action_required`, TTL y revocación en cola (`4ffa414`, merge `bf43f5c`, handoff §«Ronda 4»); comandos DJ v1.2 `play`, `perform_transition` (`pending → scheduled → completed` vía `commandUpdate`) y `stop` verificados en Chromium contra el servidor real del mismo origen por HTTP, MCP stdio y MCP Streamable HTTP (`39f57f6`, handoff §«Ronda 5») |
| Borradores de rango alojados (HTTP y MCP stdio) | **probado** | Servidor: A4 `f76d97a`/`8c9b8ca` con `test_studio_hosted_v12.ts:1577` (orden de errores, dedupe y `kind:range`). Clientes: D9 `62aab06`/`df601ba` (`validateRangeRequest`/`spliceRange`, `proposeRangeDraft`, `hosted_range_draft_propose` y `/range-drafts` en el simulador). Chromium real: C12 `34923b9`/`941106f` (staging del navegador, unitario) y C12b `d672ba7`/`0183d12` (HTTP crudo, MCP alojado nativo y stdio-mcp: revisiones `1→2→3`, Apply solo en el bajo, Undo restaura las cinco pistas, `applied` `[false,true,false]`, replay del mismo recibo y `request_conflict`; negativos `range_conflict`/`invalid_draft`). T06-U16 `311b7af` cubre offsets UTF-16 con emoji y T06-PENDING `ef19cfb` verifica que la propuesta no muta el proyecto antes del sync |

## Servidor

| Despliegue | Estado | Evidencia |
| --- | --- | --- |
| Servidor local en `127.0.0.1:43762` (`src/lib/studio/hosted/server.ts`) | **probado** | suite en vivo 4/4 contra la instancia real (tools/studio-hosted/README.md §«Compatibility matrix»; commits `11988b2`, `9f70255`); aceptación Chromium `d6c6343` y `93bfae3` (handoff) |
| Ruta del mismo origen Next.js (`/api/studio/v1` con `AETHER_HOSTED_PAIRING=1`) | **probado** | handoff §«Ronda 3, parte A»: con servidor `00ee1f1` integrado en `808fb28`, Chromium confirmó `pairingRoute: "same_origin"`, lectura del bajo, Apply/Undo (`1 → 2 → 3`) y revocación; con el flag apagado, `capabilities` respondió `disabled` y `pair/start` devolvió `404 not_found` |
| Preview de Netlify | **no disponible** | sin despliegue ni preview: handoff §«Probar IDE → borrador…» — «Pasar la prueba local no acredita un despliegue ni una conexión a Netlify»; hosted README §«…Why NOT on Netlify Yet». Comprobación previa local añadida en `src/lib/studio/hosted/preflight.ts` (commit `50731f5`; `test_studio_hosted_preflight.ts:24` y `:59`): valida flag, orígenes https exactos, BD migrada alcanzable, secreto y proxy sin imprimir valores, y falla con configuración inválida; no sustituye a un preview real |

## Almacén

| Backend | Estado | Evidencia |
| --- | --- | --- |
| Archivo (`FileHostedPairingStore`) | **probado** | hosted README §«Reusable Store Conformance Suite»: `test_studio_hosted_store_conformance.ts` incluye carrera de redeem entre dos procesos reales de SO; el servidor local `43762` que pasó la suite en vivo usa este almacén (commit `11988b2`) |
| PGlite (Postgres WASM, `PostgresHostedPairingStore`) | **probado** | hosted README §«Reusable Store Conformance Suite & Postgres Tests»: `test_studio_hosted_postgres.ts` ejecuta `runHostedStoreConformance` sobre PostgreSQL WASM real con carreras CAS/capacidad; handoff §«Postgres: comprobación local de la build de producción»: build de producción con `404 not_found` (flag apagado) y `503 storage_unavailable` (flag encendido sin almacén) |
| Neon (Postgres serverless real) | **no probado** | handoff §«Postgres…»: «la validación con Neon real y el límite por cliente siguen pendientes»; hosted README documenta la implementación (`postgresMigrate.ts`, fail-closed 503) sin ejecución contra Neon citada; decisión de almacén pendiente en `STORAGE_DECISION.md` (rama del servidor) |

## IDE

| Cliente | Estado | Evidencia |
| --- | --- | --- |
| VS Code | **probado (transporte y UI; chat escrito por persona: no probado)** | WB5 (`msg_1796130126374_ae2dc61f`), VS Code 1.148.0: el comando declarado en `.vscode/mcp.json` (MCP stdio) arranca y lista 12 herramientas, y la UI real del estudio recorre emparejar sin token → `hosted_project_read` → `hosted_bass_read` → `hosted_draft_propose` pending → Apply en el navegador (`applied:true`, revisión 2) → Undo (`applied:false`, revisión 3) → desconectar (`401 unauthorized`): **10 PASS / 0 FAIL**. Capturas locales `qa\workbuddy\shots\wb5-*` y datos `qa\workbuddy\wb5-flow.json`, fuera del repo y **no versionados**. Lo que **no** se probó: escribir la petición en el chat de Copilot desde una persona; WB5 ejecutó el proceso MCP real y la UI, no la ventana del chat. Historial: D7 `7965198` probó la receta escrita; WB2 descubrió herramientas; WB3/WB4 comprobaron `not_paired` sin datos. |
| Cursor | **probado (transporte y UI; chat escrito por persona: no probado)** | WB6 (`msg_1796130129560_d9c9e5e4`), Cursor 3.32.10: el `mcp.json` con ruta absoluta (Cursor no expande `${workspaceFolder}`) arranca el mismo servidor stdio y lista 12 herramientas; la UI real recorre el mismo flujo emparejado con Apply (`applied:true`, revisión 2), Undo (`applied:false`, revisión 3) y desconexión (`401`): **10 PASS / 0 FAIL**. Capturas locales `qa\workbuddy\shots\wb6-*` y `qa\workbuddy\wb6-flow.json`, fuera del repo y **no versionados**. Pendiente: escribir en el chat de Cursor desde una persona. D7 `7965198` probó la receta escrita; no hay una GUI de Cursor automatizada. |
| Cliente HTTP genérico (`StudioHostedHttpClient` / `Invoke-RestMethod`) | **probado** | 95 pruebas del simulador (91 pasan, 4 live omitidas sin URL; D9 `62aab06`/`df601ba`, T06-U16 `311b7af` y T06-PENDING `ef19cfb` dentro de la integración `c2b9c02`) + suite en vivo 4/4 contra el servidor real del mismo origen + aceptación Chromium v1.2 de carriles, multipista y DJ (`39f57f6`); walkthrough PowerShell en `examples/http-powershell.md` |

## Estudio (navegador)

| Prueba | Estado | Evidencia |
| --- | --- | --- |
| Abrir vistas del Studio desde enlaces de chat/IDE sin despertar audio (C9) | **probado** | `src/lib/studio/viewLink.ts`, `test_studio_cli.ts` y `test_studio_commands.ts` (C9 `ee1b05f`); etiqueta legacy de Hub conservada en `0e068dc`; guía en `docs/STUDIO_IDE_GUIDE.md` |
| Favoritos de Garden sin tocar borradores abiertos (C10) | **probado** | `test_studio_garden.ts` y `tools/test-studio-garden-browser.mjs` (C10 `8115ede`), este último ejecutado en Chromium |
| Preparar y revisar un borrador de rango en el navegador (C12) | **probado** | `src/lib/studio/browser-range-draft.ts` y `test_studio_pairing.ts` (C12 `34923b9`/`941106f`) prueban que el navegador rehace el splice sobre su pista antes de staging. C12b `d672ba7`/`0183d12` añade la aceptación real en Chromium (`tools/test-studio-hosted-range-browser.mjs` con `tools/studio-range-qa-adapters.mjs`): revisiones `1→2→3`, staging con las cinco pistas intactas, Apply solo del bajo, Undo restaura las cinco, `applied` false/true/false en MCP nativo y stdio-mcp, y negativos `range_conflict`/`invalid_draft` |

## Audio DJ

| Prueba | Estado | Evidencia |
| --- | --- | --- |
| WAV de la mezcla (máster del fundido de ocho compases) | **probado** | handoff §«Escuchar la mezcla demo»: toma de referencia compartida en `fixtures/studio-dj-listening/` (`demo-mix.wav`, `demo-cue-sheet.json`, `measurements.json`) generada con `node tools/test-studio-dj-browser.mjs http://127.0.0.1:3000 --save-listening` en Chromium; el WAV permite evaluar el cruce |
| Preescucha simulada (control con decks en pausa) | **probado** | handoff §«Escuchar la mezcla demo»: `cue-only-master.wav` — «Se detectó el tono en la preescucha **simulada**, pero el archivo del máster debe sonar en silencio»; `physicalHeadphonesVerified: false` queda sin cambiar a propósito |
| Kit de escucha archivado y de una toma nueva (T11 d4a15c5) | **probado** | `tools/check-dj-listening-kit.mjs` verifica offline `demo-mix.wav`, `cue-only-master.wav`, `demo-cue-sheet.json` y `measurements.json` (frames, picos, duración, orden/créditos, marcas de cue y fundido de 8 compases), separa las tres tomas y exige silencio digital en el control; `test_studio_dj_recording.ts` añade las pruebas del kit archivado. La ejecución de integración midió 1.030.048 frames de máster y 32.160 frames de control con pico PCM 0. Sin servidor, navegador, red ni audio; no sustituye la escucha física |
| Pérdida emulada de salida de auriculares (T11 ae3e82d) | **probado** | `tools/test-studio-dj-browser.mjs` en Chromium: durante una grabación real retira la salida de cue emulada y comprueba que el stream pasa a `ended`, desaparecen las acciones de cue, el máster sigue grabando y **Silent**, y al reconectar hay que volver a elegir salida y confirmar; registra `cueDeviceLoss`. No prueba conectores ni altavoces físicos |
| Importación local de MP3 por selector nativo (T11 3fd3f13) | **probado** | `tools/test-studio-dj-browser.mjs` en Chromium: el selector nativo decodifica un MP3 local una vez en la biblioteca, lo asigna al deck B sin sustituir A ni arrancar reproducción, la waveform coincide con el fixture decodificado y no hereda derechos de exportación CC0 (grabar sigue bloqueado hasta el consentimiento). Registra `localMp3Picker`; no evalúa calidad musical ni hardware |
| Auriculares físicos (dos salidas reales) | **no probado** | handoff §«Comprobar los auriculares reales»: «Esta prueba no se declara aprobada hasta hacerla físicamente»; requiere una persona con altavoces + auriculares USB y anotar navegador, sistema y tipo de salida. Chromium con salidas emuladas no equivale a escucha física ni a downbeats musicales verificados |
| Escenario DJ conjunto guardado (`runJoinedDjScenario`) | **probado** | simulador en `test_studio_joined_dj.ts` (`dd9a92f`) y ejecución real en Chromium contra el servidor Next.js v1.2 del mismo origen en `39f57f6` (`tools/test-studio-audio-browser.mjs <origen> --joined-dj`) por HTTP, MCP stdio (`AETHER_QA_JOINED_DJ_TRANSPORT=mcp`) y MCP Streamable HTTP (`AETHER_QA_JOINED_DJ_TRANSPORT=hosted-mcp`): propuesta pendiente, aprobación local de ambos decks, `play` A, fundido único de 8 compases `scheduled → completed`, `crossfader === 1`, `stop`, cinco pistas Strudel intactas y revocación confirmada |
| Importación de catálogo con permiso y revisión DJ (C7) | **probado** | `tools/test-studio-dj-set-browser.mjs` (C7 `ba93efe`), ejecutado en Chromium: la importación pasa por revisión antes de tocar un deck |
| Export de proyecto con loop por deck (C8) | **probado** | `test_studio_dj_project.ts` y `tools/dj-set-browser-performance.mjs` (C8 `3f12fb1`); el arnés de rendimiento se ejecuta en Chromium |
| Journeys negativas de la biblioteca y el micrófono (C11, CL4 y C13) | **probado** | `tools/test-studio-dj-browser.mjs` para C11 `2b6abe5` (retirada de una entrada durante la grabación), CL4 `ad085ed` (un fichero solo-mezcla no sustituye un deck en la toma) y C13 `8575cbd` (importaciones fallidas), y `tools/test-studio-voice-browser.mjs` para la denegación nativa de micrófono (C13); Chromium |

## Pendientes que desbloquearían celdas

1. Checklist manual en IDE de escritorio real (VS Code y Cursor; 12 herramientas por stdio y 13 por Streamable HTTP). WB2 (descubrimiento), WB3 (`not_paired` sin datos de proyecto) y WB4 (`hosted_range_draft_propose` sin emparejar → `not_paired`, `confirmacion_gui: no`) están hechos en VS Code 1.148.0; faltan el flujo emparejado con Apply/Undo en GUI (WB5) y Cursor GUI.
2. Validación con Neon real en la nube y límite por cliente entre invocaciones serverless (handoff §«Postgres…»).
3. Prueba física de auriculares con dos dispositivos reales y firma de escucha humana (handoff §«Comprobar los auriculares reales»).
4. Preview/despliegue en Netlify: ejecutar `npm run studio:hosted:preflight` (`50731f5`) contra la preview y aplicar `docs/STUDIO_SWITCHES.md`, tras cerrar `STORAGE_DECISION.md`.
