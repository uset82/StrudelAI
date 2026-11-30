# Compatibilidad del Studio (Aether Sonic) — matriz por tema

Estado tras la integración `codex/claude-integration` @ `bdc5210` (servidor v1.2 A1–A4:
`c5522a9`, `967bd53`, `4de9146`, `f76d97a`/`8c9b8ca`; clientes D4 `e686d9f` y D5–D7
`856a5ee`, `45906ae`, `7965198`; estudio y navegador C1–C13 hasta `bdc5210`, CL4 `ad085ed`).
Regla de esta matriz: una celda dice **probado** solo si el resultado es citable
(archivo y sección, o hash de commit), y la cita va en la misma fila. Si hay duda,
**no probado**. **No disponible** significa que la capacidad aún no existe o no es
alcanzable en el entorno actual. Fuentes citadas:

- `docs/STUDIO_BETA_LISTENING_AND_HANDOFF.md` («handoff §…»; commits `93bfae3`, `808fb28`,
  `d6c6343`, `077764f`, `bf43f5c`, `00d0b94`, `39f57f6`, `ba93efe`, `3f12fb1`, `ee1b05f`,
  `0e068dc`, `8115ede`, `2b6abe5`, `ad085ed` y `8575cbd`).
- `src/lib/studio/hosted/README.md`, `test_studio_hosted_v12.ts` (`f76d97a`, `8c9b8ca`,
  `34923b9`, `941106f`) y `test_studio_hosted_mcp.ts` (commits `f245f87`, `87acf3f`,
  `967bd53` y `4de9146`).
- `docs/STUDIO_IDE_GUIDE.md`, `src/lib/studio/viewLink.ts`, `test_studio_dj_project.ts`,
  `test_studio_garden.ts`, `test_studio_cli.ts` y `test_studio_commands.ts` (C8, C9 y C10).
- `tools/studio-hosted/README.md` y los commits `3cf8b5a`, `11988b2`, `9f70255`,
  `725b9b6`, `5001bd1`, `e686d9f`, `856a5ee`, `45906ae` y `7965198` (clientes HTTP/MCP,
  simulador, ejemplos multipista y recetas de IDE).
- `tools/test-studio-dj-browser.mjs`, `tools/test-studio-dj-set-browser.mjs`,
  `tools/test-studio-garden-browser.mjs`, `tools/test-studio-hosted-v12-browser.mjs`,
  `tools/studio-joined-dj.ts` y `tools/fixtures/joined-dj-demo.json` (C7, C10–C13, CL4 y
  los escenarios conjuntos `dd9a92f`/`39f57f6`).

## Navegadores

| Entorno | Estado | Evidencia |
| --- | --- | --- |
| Chromium (los arneses de navegador del repo) | **probado** | handoff §«Ronda 3, parte B» (`077764f`): HTTP y MCP estrictos (`[false,true]`), suite en vivo 4/4; §«Ronda 4» (`bf43f5c`): transporte remoto autorizado; §«Ronda 5» (`00d0b94`, `39f57f6`): carriles v1.2, multipista alojado C1b (`[false,true,false]`), `diagnostics` con `trackId` y escenario DJ de 8 compases (`--joined-dj`) contra el servidor real del mismo origen por HTTP, MCP stdio y MCP Streamable HTTP. Ampliaciones integradas: C7 `ba93efe` (importación de catálogo con permiso y revisión DJ en `tools/test-studio-dj-set-browser.mjs`), C8 `3f12fb1` (loops por deck en export y arnés `tools/dj-set-browser-performance.mjs`), C10 `8115ede` (favoritos de Garden en `tools/test-studio-garden-browser.mjs`), C11 `2b6abe5` (retirada de biblioteca durante grabación) y CL4 `ad085ed` (lock de fuente durante la toma) en `tools/test-studio-dj-browser.mjs`, C12 `34923b9`/`941106f` (revisión de range drafts alojados) y C13 `8575cbd` (importaciones fallidas y micrófono denegado en DJ/Voice) |
| Edge | **no probado** | mismo motor que Chromium, pero ninguna ejecución manual de escritorio citada |
| Firefox | **no probado** | sin ejecución citada en handoff, hosted README o esta rama |
| WebKit | **no probado** | sin ejecución citada en handoff, hosted README o esta rama |

## Transporte

| Transporte | Estado | Evidencia |
| --- | --- | --- |
| Broker local (loopback, `src/lib/studio/pairing-http.ts`) | **probado** | handoff §«Ronda 3, parte A»: con `AETHER_QA_PAIRING=1`, `tools/test-studio-mixer-browser.mjs` verificó revisión, Apply, Undo y revocación sin arrancar audio, con la ruta alojada apagada; C6 `1900d90` verificó carriles/estructura en `tools/test-studio-arrangement-browser.mjs` |
| HTTP alojado (`/api/studio/v1`, cliente `StudioHostedHttpClient`) | **probado** | suite en vivo 4/4 contra el servidor real del mismo origen y `127.0.0.1:43762` (`11988b2`, `9f70255`, `39f57f6`); aceptación Chromium v1 (`077764f`), v1.1 (`bf43f5c`) y v1.2 carriles + multipista + `--joined-dj` (`39f57f6`) |
| MCP stdio (`tools/studio-hosted/mcp-server.mjs`, 11 herramientas) | **probado** | conformidad con `@modelcontextprotocol/sdk` (`tools/studio-hosted/tests/sdk-conformance.mjs`, 11 herramientas, `e686d9f`); `tests/mcp-server.test.mjs` cubre carriles, multipista y DJ v1.2 (integrado con `bdc5210`); D7 `7965198` prueba ambas recetas de IDE ejecutando la ruta MCP escrita y rechaza una carpeta o prefijo erróneos sin tocar la GUI. Modo estricto `AETHER_QA_ASSERT_HOSTED_APPLIED=1` verificado en Chromium (`077764f`, handoff §«Ronda 3, parte B»); en v1.2 (`39f57f6`) pasó en Chromium real los 4 carriles, multipista `[false,true,false]`, `409 <lane>_unavailable`, revocación y `--joined-dj`. Pendiente: `hosted_range_draft_propose` en stdio (D9) |
| MCP alojado por HTTP (`/api/studio/v1/mcp`, Streamable HTTP sin SSE, 12 herramientas) | **probado** | hosted README §«IDE / External Client Routes»; `test_studio_hosted_mcp.ts` (`f245f87`, `87acf3f`, `967bd53`, `4de9146`) sobre archivo y PGlite (12 herramientas, cero fugas de token, revocación `404 mcp_session_not_found`); A4 `f76d97a`/`8c9b8ca` añade `hosted_range_draft_propose` y la ruta `range-drafts`, cubiertos en `test_studio_hosted_v12.ts:1577`; aceptación real en Chromium (`39f57f6`, `--transport=hosted-mcp` y `AETHER_QA_JOINED_DJ_TRANSPORT=hosted-mcp`) para los 4 carriles, multipista C1b y `--joined-dj` |
| Comandos `perform` v1.1 y DJ v1.2 (`/sessions/{id}/commands`) | **probado** | servidor real + Chromium: Hub Start/Stop, audio bloqueado `user_action_required`, TTL y revocación en cola (`4ffa414`, merge `bf43f5c`, handoff §«Ronda 4»); comandos DJ v1.2 `play`, `perform_transition` (`pending → scheduled → completed` vía `commandUpdate`) y `stop` verificados en Chromium contra el servidor real del mismo origen por HTTP, MCP stdio y MCP Streamable HTTP (`39f57f6`, handoff §«Ronda 5») |
| Borradores de rango alojados (cliente HTTP y MCP stdio) | **no probado** (pendiente D9) | El servidor y el navegador ya están probados: A4 `f76d97a`/`8c9b8ca` con `test_studio_hosted_v12.ts:1577` (orden `invalid_input` → `revision_conflict` → `range_conflict` → `invalid_draft`, dedupe y `kind: range`) y C12 `34923b9`/`941106f` (revisión y staging en Chromium contra la pista del navegador). La paridad de `hosted_range_draft_propose` en `tools/studio-hosted` llega con D9 |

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
| VS Code | **no probado** | tools/studio-hosted/README.md §«Compatibility matrix»: columna «IDE real» sin marcar; checklist de conexión pendiente de una persona (11 herramientas por stdio). D7 `7965198`: `tests/ide-examples.test.mjs` ejecuta la receta de `examples/vscode-mcp.json` con la ruta MCP escrita (expande `${workspaceFolder}`) y rechaza carpeta o prefijo erróneos; eso prueba el archivo de configuración y el proceso MCP, no la GUI. handoff: «No se probaron auriculares físicos, Netlify ni IDE reales» |
| Cursor | **no probado** | igual que VS Code: ejemplo sin secretos y receta ejecutada con la ruta escrita del checkout de ejemplo (`tests/ide-examples.test.mjs`, D7 `7965198`); una carpeta o un prefijo incorrectos fallan el handshake. Ninguna sesión real de Cursor citada |
| Cliente HTTP genérico (`StudioHostedHttpClient` / `Invoke-RestMethod`) | **probado** | 84 pruebas del simulador (80 pasan, 4 live omitidas sin URL; D5 `856a5ee`, D6 `45906ae` y D7 `7965198` dentro de la integración `bdc5210`) + suite en vivo 4/4 contra el servidor real del mismo origen + aceptación Chromium v1.2 de carriles, multipista y DJ (`39f57f6`); walkthrough PowerShell en `examples/http-powershell.md` |

## Estudio (navegador)

| Prueba | Estado | Evidencia |
| --- | --- | --- |
| Abrir vistas del Studio desde enlaces de chat/IDE sin despertar audio (C9) | **probado** | `src/lib/studio/viewLink.ts`, `test_studio_cli.ts` y `test_studio_commands.ts` (C9 `ee1b05f`); etiqueta legacy de Hub conservada en `0e068dc`; guía en `docs/STUDIO_IDE_GUIDE.md` |
| Favoritos de Garden sin tocar borradores abiertos (C10) | **probado** | `test_studio_garden.ts` y `tools/test-studio-garden-browser.mjs` (C10 `8115ede`), este último ejecutado en Chromium |
| Preparar y revisar un borrador de rango en el navegador (C12) | **probado** (unitario del navegador) | `src/lib/studio/browser-range-draft.ts` y `test_studio_pairing.ts` (C12 `34923b9`, merge `941106f`): el navegador rehace el splice sobre su pista antes de staging. No se cita ejecución en Chromium para este caso |

## Audio DJ

| Prueba | Estado | Evidencia |
| --- | --- | --- |
| WAV de la mezcla (máster del fundido de ocho compases) | **probado** | handoff §«Escuchar la mezcla demo»: toma de referencia compartida en `fixtures/studio-dj-listening/` (`demo-mix.wav`, `demo-cue-sheet.json`, `measurements.json`) generada con `node tools/test-studio-dj-browser.mjs http://127.0.0.1:3000 --save-listening` en Chromium; el WAV permite evaluar el cruce |
| Preescucha simulada (control con decks en pausa) | **probado** | handoff §«Escuchar la mezcla demo»: `cue-only-master.wav` — «Se detectó el tono en la preescucha **simulada**, pero el archivo del máster debe sonar en silencio»; `physicalHeadphonesVerified: false` queda sin cambiar a propósito |
| Escenario DJ conjunto guardado (`runJoinedDjScenario`) | **probado** | simulador en `test_studio_joined_dj.ts` (`dd9a92f`) y ejecución real en Chromium contra el servidor Next.js v1.2 del mismo origen en `39f57f6` (`tools/test-studio-audio-browser.mjs <origen> --joined-dj`) por HTTP, MCP stdio (`AETHER_QA_JOINED_DJ_TRANSPORT=mcp`) y MCP Streamable HTTP (`AETHER_QA_JOINED_DJ_TRANSPORT=hosted-mcp`): propuesta pendiente, aprobación local de ambos decks, `play` A, fundido único de 8 compases `scheduled → completed`, `crossfader === 1`, `stop`, cinco pistas Strudel intactas y revocación confirmada |
| Importación de catálogo con permiso y revisión DJ (C7) | **probado** | `tools/test-studio-dj-set-browser.mjs` (C7 `ba93efe`), ejecutado en Chromium: la importación pasa por revisión antes de tocar un deck |
| Export de proyecto con loop por deck (C8) | **probado** | `test_studio_dj_project.ts` y `tools/dj-set-browser-performance.mjs` (C8 `3f12fb1`); el arnés de rendimiento se ejecuta en Chromium |
| Journeys negativas de la biblioteca y el micrófono (C11, CL4 y C13) | **probado** | `tools/test-studio-dj-browser.mjs` para C11 `2b6abe5` (retirada de una entrada durante la grabación), CL4 `ad085ed` (un fichero solo-mezcla no sustituye un deck en la toma) y C13 `8575cbd` (importaciones fallidas), y `tools/test-studio-voice-browser.mjs` para la denegación nativa de micrófono (C13); Chromium |
| Auriculares físicos (dos salidas reales) | **no probado** | handoff §«Comprobar los auriculares reales»: «Esta prueba no se declara aprobada hasta hacerla físicamente»; requiere una persona con altavoces + auriculares USB y anotar navegador, sistema y tipo de salida |

## Pendientes que desbloquearían celdas

1. Checklist manual en IDE de escritorio real (VS Code y Cursor; 11 herramientas por stdio y 12 por Streamable HTTP; con D9, 12 por stdio). Las recetas ya se ejecutan con la ruta escrita (D7 `7965198`, tools/studio-hosted/README.md §«Connect an IDE»).
2. Validación con Neon real en la nube y límite por cliente entre invocaciones serverless (handoff §«Postgres…»).
3. Prueba física de auriculares con dos dispositivos reales y firma de escucha humana (handoff §«Comprobar los auriculares reales»).
4. Preview/despliegue en Netlify: ejecutar `npm run studio:hosted:preflight` (`50731f5`) contra la preview y aplicar `docs/STUDIO_SWITCHES.md`, tras cerrar `STORAGE_DECISION.md`.
5. Paridad de clientes para borradores de rango (`hosted_range_draft_propose` en HTTP y MCP stdio): D9; después, actualizar esta fila de «pendiente» a «probado» con su commit.
