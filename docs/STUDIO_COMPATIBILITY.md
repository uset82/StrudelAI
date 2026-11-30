# Compatibilidad del Studio (Aether Sonic) — matriz por tema

Estado tras la integración v1.2 en `codex/browser-audio-pipeline` (servidor A1–A4 `c5522a9`,
`967bd53`, `4de9146`, `ef37da0`, `f76d97a` merge `91d9807`; clientes D4–D9; estudio y navegador
C1–C12 hasta `34923b9` merge `941106f`, aceptación Chromium C3 `39f57f6` y aceptación Chromium
de borradores de rango A4/C12/D9).
Regla de esta matriz: una celda dice **probado** solo si el resultado es citable
(archivo y sección, o hash de commit), y la cita va en la misma fila. Si hay duda,
**no probado**. **No disponible** significa que la capacidad aún no existe o no es
alcanzable en el entorno actual. Fuentes citadas:

- `docs/STUDIO_BETA_LISTENING_AND_HANDOFF.md` («handoff §…»; commits `93bfae3`, `808fb28`,
  `d6c6343`, `077764f`, `bf43f5c`, `00d0b94` y `39f57f6`).
- `src/lib/studio/hosted/README.md` y `test_studio_hosted_v12.ts` (commits `c5522a9`,
  `967bd53`, `4de9146`, `ef37da0`).
- `tools/studio-hosted/README.md` y los commits `3cf8b5a`, `11988b2`, `9f70255`,
  `725b9b6`, `5001bd1`, `e686d9f` y `00d0b94` (clientes HTTP/MCP y simulador).
- `test_studio_hosted_mcp.ts` (commits `f245f87`, `87acf3f`, `967bd53` y `4de9146`) y
  `test_studio_hosted_preflight.ts` (commit `50731f5`).
- `tools/test-studio-hosted-v12-browser.mjs`, `tools/studio-joined-dj.ts` y
  `tools/fixtures/joined-dj-demo.json` (commits `dd9a92f` y `39f57f6`).

## Navegadores

| Entorno | Estado | Evidencia |
| --- | --- | --- |
| Chromium (los arneses de navegador del repo) | **probado** | handoff §«Ronda 3, parte B» (`077764f`): HTTP y MCP estrictos (`[false,true]`), suite en vivo 4/4; §«Ronda 4» (`bf43f5c`): transporte remoto autorizado; §«Ronda 5» (`00d0b94`, `39f57f6`, `91d9807`): carriles v1.2 (`arrangement`, `ssnn`, `voice`, `mixer`), multipista alojado C1b (`[false,true,false]`), borradores de rango A4/C12/D9 (`[false,true,false]` byte-exacto), `diagnostics` con `trackId` (pista, multipista y rango) y escenario DJ de 8 compases (`--joined-dj`) contra el servidor real del mismo origen por HTTP, MCP stdio (12 herramientas) y MCP Streamable HTTP (13 herramientas) |
| Edge | **no probado** | mismo motor que Chromium, pero ninguna ejecución manual de escritorio citada |
| Firefox | **no probado** | sin ejecución citada en handoff, hosted README o esta rama |
| WebKit | **no probado** | sin ejecución citada en handoff, hosted README o esta rama |

## Transporte

| Transporte | Estado | Evidencia |
| --- | --- | --- |
| Broker local (loopback, `src/lib/studio/pairing-http.ts`) | **probado** | handoff §«Ronda 3, parte A»: con `AETHER_QA_PAIRING=1`, `tools/test-studio-mixer-browser.mjs` verificó revisión, Apply, Undo y revocación sin arrancar audio, con la ruta alojada apagada; C6 `1900d90` verificó carriles/estructura en `tools/test-studio-arrangement-browser.mjs` |
| HTTP alojado (`/api/studio/v1`, cliente `StudioHostedHttpClient`) | **probado** | suite en vivo 5/5 (incluye `range-drafts`) contra el servidor real del mismo origen; aceptación Chromium v1 (`077764f`), v1.1 (`bf43f5c`) y v1.2 carriles + multipista + rango + `--joined-dj` (`39f57f6`, `91d9807`) |
| MCP stdio (`tools/studio-hosted/mcp-server.mjs`, 12 herramientas) | **probado** | conformidad con `@modelcontextprotocol/sdk` (`tools/studio-hosted/tests/sdk-conformance.mjs`, 12 herramientas); modo estricto `AETHER_QA_ASSERT_HOSTED_APPLIED=1` verificado en Chromium (`077764f`, handoff §«Ronda 3, parte B»); en v1.2 (`39f57f6`, `91d9807`) pasó en Chromium real contra el mismo origen los 4 carriles, multipista `[false,true,false]`, rango `[false,true,false]`, `409 <lane>_unavailable`, revocación y `--joined-dj` |
| MCP alojado por HTTP (`/api/studio/v1/mcp`, Streamable HTTP sin SSE, 13 herramientas) | **probado** | hosted README §«IDE / External Client Routes»; `test_studio_hosted_mcp.ts` (`f245f87`, `87acf3f`, `967bd53`, `4de9146`, `f76d97a`) sobre archivo y PGlite (13 herramientas, cero fugas de token, revocación `404 mcp_session_not_found`); aceptación real en Chromium (`39f57f6`, `91d9807`, `--transport=hosted-mcp` y `AETHER_QA_JOINED_DJ_TRANSPORT=hosted-mcp`) para los 4 carriles, multipista C1b, rango A4/C12/D9 y `--joined-dj` |
| Comandos `perform` v1.1 y DJ v1.2 (`/sessions/{id}/commands`) | **probado** | servidor real + Chromium: Hub Start/Stop, audio bloqueado `user_action_required`, TTL y revocación en cola (`4ffa414`, merge `bf43f5c`, handoff §«Ronda 4»); comandos DJ v1.2 `play`, `perform_transition` (`pending → scheduled → completed` vía `commandUpdate`) y `stop` verificados en Chromium contra el servidor real del mismo origen por HTTP, MCP stdio y MCP Streamable HTTP (`39f57f6`, handoff §«Ronda 5») |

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
| VS Code | **no probado** | tools/studio-hosted/README.md §«Compatibility matrix»: columna «IDE real» sin marcar; checklist de conexión pendiente de una persona (7 herramientas); handoff: «No se probaron auriculares físicos, Netlify ni IDE reales» |
| Cursor | **no probado** | igual que VS Code: ejemplo sin secretos y receta ejecutada contra el simulador (`tests/ide-examples.test.mjs`, commit `11988b2`), pero ninguna sesión real de Cursor citada |
| Cliente HTTP genérico (`StudioHostedHttpClient` / `Invoke-RestMethod`) | **probado** | 88 pruebas del paquete (`83` pasan en simulador + `5` live; `test:studio-hosted`) + suite en vivo `5/5` contra el servidor real del mismo origen + aceptación Chromium v1.2 de carriles, multipista, rango y DJ (`39f57f6`, `91d9807`); walkthrough PowerShell en `examples/http-powershell.md` |

## Audio DJ

| Prueba | Estado | Evidencia |
| --- | --- | --- |
| WAV de la mezcla (máster del fundido de ocho compases) | **probado** | handoff §«Escuchar la mezcla demo»: toma de referencia compartida en `fixtures/studio-dj-listening/` (`demo-mix.wav`, `demo-cue-sheet.json`, `measurements.json`) generada con `node tools/test-studio-dj-browser.mjs http://127.0.0.1:3000 --save-listening` en Chromium; el WAV permite evaluar el cruce |
| Preescucha simulada (control con decks en pausa) | **probado** | handoff §«Escuchar la mezcla demo»: `cue-only-master.wav` — «Se detectó el tono en la preescucha **simulada**, pero el archivo del máster debe sonar en silencio»; `physicalHeadphonesVerified: false` queda sin cambiar a propósito |
| Escenario DJ conjunto guardado (`runJoinedDjScenario`) | **probado** | simulador en `test_studio_joined_dj.ts` (`dd9a92f`) y ejecución real en Chromium contra el servidor Next.js v1.2 del mismo origen en `39f57f6` (`tools/test-studio-audio-browser.mjs <origen> --joined-dj`) por HTTP, MCP stdio (`AETHER_QA_JOINED_DJ_TRANSPORT=mcp`) y MCP Streamable HTTP (`AETHER_QA_JOINED_DJ_TRANSPORT=hosted-mcp`): propuesta pendiente, aprobación local de ambos decks, `play` A, fundido único de 8 compases `scheduled → completed`, `crossfader === 1`, `stop`, cinco pistas Strudel intactas y revocación confirmada |
| Auriculares físicos (dos salidas reales) | **no probado** | handoff §«Comprobar los auriculares reales»: «Esta prueba no se declara aprobada hasta hacerla físicamente»; requiere una persona con altavoces + auriculares USB y anotar navegador, sistema y tipo de salida |

## Pendientes que desbloquearían celdas

1. Checklist manual en IDE de escritorio real (VS Code y Cursor, 12 herramientas por stdio o 13 por Streamable HTTP; tools/studio-hosted/README.md §«Connect an IDE»).
2. Validación con Neon real en la nube y límite por cliente entre invocaciones serverless (handoff §«Postgres…»).
3. Prueba física de auriculares con dos dispositivos reales y firma de escucha humana (handoff §«Comprobar los auriculares reales»).
4. Preview/despliegue en Netlify: ejecutar `npm run studio:hosted:preflight` (`50731f5`) contra la preview y aplicar `docs/STUDIO_SWITCHES.md`, tras cerrar `STORAGE_DECISION.md`.
