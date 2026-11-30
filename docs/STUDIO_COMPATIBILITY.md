# Compatibilidad del Studio (Aether Sonic) — matriz por tema

Estado a cierre de la ronda 5, rama `codex/zocde-hosted-clients` (cliente `725b9b6`;
integración `c504d9f`).
Regla de esta matriz: una celda dice **probado** solo si el resultado es citable
(archivo y sección, o hash de commit), y la cita va en la misma fila. Si hay duda,
**no probado**. **No disponible** significa que la capacidad aún no existe o no es
alcanzable en el entorno actual. Fuentes citadas:

- `docs/STUDIO_BETA_LISTENING_AND_HANDOFF.md` en la rama `codex/browser-audio-pipeline`
  (secciones citadas como «handoff §…»; sus commits de integración `93bfae3`,
  `808fb28` y `d6c6343` viven en esa rama).
- `src/lib/studio/hosted/README.md` en la rama `codex/antigravity-hosted-pairing`
  («hosted README»).
- `tools/studio-hosted/README.md` y los commits `3cf8b5a`, `11988b2`, `9f70255` y
  `725b9b6` de esta rama (clientes y suites).
- `test_studio_hosted_mcp.ts` (commits `f245f87` y `87acf3f`) y
  `test_studio_hosted_preflight.ts` (commit `50731f5`) en la rama del servidor.
- `test_studio_joined_dj.ts` y `tools/fixtures/joined-dj-demo.json` (commit `dd9a92f`).

## Navegadores

| Entorno | Estado | Evidencia |
| --- | --- | --- |
| Chromium (los arneses de navegador del repo) | **probado** | handoff §«Ronda 3, parte B»: servidor `00ee1f1` + cliente `11988b2`, integrados en `d6c6343` — HTTP pasó en Chromium por el mismo origen, suite en vivo 4/4; §«Probar IDE → borrador → navegador → deshacer»: HTTP y MCP pasaron en Chromium contra el servidor local real (`93bfae3`) |
| Edge | **no probado** | mismo motor que Chromium, pero ninguna ejecución citada contra Studio |
| Firefox | **no probado** | sin ejecución citada en handoff, hosted README o esta rama |
| WebKit | **no probado** | sin ejecución citada en handoff, hosted README o esta rama |

## Transporte

| Transporte | Estado | Evidencia |
| --- | --- | --- |
| Broker local (loopback, `src/lib/studio/pairing-http.ts`) | **probado** | handoff §«Ronda 3, parte A»: con `AETHER_QA_PAIRING=1`, `tools/test-studio-mixer-browser.mjs` verificó revisión, Apply, Undo y revocación sin arrancar audio, con la ruta alojada apagada |
| HTTP alojado (`/api/studio/v1`, cliente `StudioHostedHttpClient`) | **probado** | suite en vivo 4/4 contra el servidor real en `127.0.0.1:43762` (commits `11988b2` y `9f70255`, tools/studio-hosted/README.md §«Compatibility matrix»); aceptación Chromium `d6c6343` (handoff §«Ronda 3, parte B») |
| MCP stdio (`tools/studio-hosted/mcp-server.mjs`, 7 herramientas) | **probado** | conformidad con el cliente oficial `@modelcontextprotocol/sdk` (`tools/studio-hosted/tests/sdk-conformance.mjs`); las 7 herramientas y el flujo `hosted_transport` → `hosted_command_status` están cubiertos por `tests/mcp-server.test.mjs` (commit `725b9b6`); flujo MCP normal pasó en Chromium (`d6c6343`, handoff §«Ronda 3, parte B»). Pendiente: repetir en Chromium el modo estricto `AETHER_QA_ASSERT_HOSTED_APPLIED=1` con el cliente `9f70255` o posterior, que arregla el indicador `applied` que falló allí |
| MCP alojado por HTTP (`/api/studio/v1/mcp`, Streamable HTTP sin SSE) | **probado** | hosted README §«IDE / External Client Routes» (sesión MCP que muere con la revocación o el lease del navegador); `test_studio_hosted_mcp.ts:44` (commits `f245f87` y `87acf3f`): cliente oficial del SDK sobre Streamable HTTP inicializa, lista 7 herramientas, canjea sin exponer el token, lee, propone draft, deriva `applied` y ejecuta `perform` sobre PGlite; `test_studio_hosted_mcp.ts:273` cubre ciclo de vida y seguridad (revocación, lease, `Origin` 403, flag apagado, rate limit, cero fugas de token); suite `test:studio-hosted-pairing` de la integración `c504d9f` |
| Comandos `perform` v1.1 (HTTP directo `/sessions/{id}/commands`) | **probado** (simulador) | hosted README §«Additive v1.1 perform Scope»; `tools/studio-hosted/tests/mock-server.test.mjs`, `http-client.test.mjs` y `mcp-server.test.mjs` (commit `725b9b6`): `pending → scheduled/rejected/expired`, un comando por sync, acuse at-most-once, TTL corto y `insufficient_scope` sin `perform`. No probado contra el servidor real: la suite en vivo no envía comandos |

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
| Cliente HTTP genérico (`StudioHostedHttpClient` / `Invoke-RestMethod`) | **probado** | 68 pruebas del simulador (64 pasan, 4 live omitidas sin URL) + suite en vivo 4/4 contra el servidor real con el cliente HTTP (commits `11988b2`, `9f70255` y `725b9b6`; tools/studio-hosted/README.md §«Test commands» y §«Compatibility matrix»); walkthrough PowerShell documentado en `examples/http-powershell.md` |

## Audio DJ

| Prueba | Estado | Evidencia |
| --- | --- | --- |
| WAV de la mezcla (máster del fundido de ocho compases) | **probado** | handoff §«Escuchar la mezcla demo»: toma de referencia compartida en `fixtures/studio-dj-listening/` (`demo-mix.wav`, `demo-cue-sheet.json`, `measurements.json`) generada con `node tools/test-studio-dj-browser.mjs http://127.0.0.1:3000 --save-listening` en Chromium; el WAV permite evaluar el cruce |
| Preescucha simulada (control con decks en pausa) | **probado** | handoff §«Escuchar la mezcla demo»: `cue-only-master.wav` — «Se detectó el tono en la preescucha **simulada**, pero el archivo del máster debe sonar en silencio»; `physicalHeadphonesVerified: false` queda sin cambiar a propósito |
| Escenario DJ conjunto guardado (`runJoinedDjScenario`) | **probado** (arnés) | `test_studio_joined_dj.ts:5` y `tools/fixtures/joined-dj-demo.json` (commit `dd9a92f`): el escenario exige aprobación local y observa un único fundido completo confirmado por el servidor, con ambos decks parados y sin tocar las pistas; usa relé simulado, no HTTP/MCP reales (handoff §«Ronda 5», pendiente v1.2) |
| Auriculares físicos (dos salidas reales) | **no probado** | handoff §«Comprobar los auriculares reales»: «Esta prueba no se declara aprobada hasta hacerla físicamente»; requiere una persona con altavoces + auriculares USB y anotar navegador, sistema y tipo de salida |

## Pendientes que desbloquearían celdas

1. Repetir la aceptación Chromium en modo estricto (`AETHER_QA_ASSERT_HOSTED_APPLIED=1`) con el cliente `9f70255` o posterior (handoff §«Ronda 3, parte B» pide exactamente eso tras el arreglo de `deriveApplied`).
2. Checklist de conexión IDE en VS Code y Cursor (tools/studio-hosted/README.md §«Connect an IDE», 7 herramientas).
3. Validación con Neon real y límite por cliente (handoff §«Postgres…»).
4. Prueba física de auriculares (handoff §«Comprobar los auriculares reales»).
5. Preview/despliegue en Netlify: ejecutar `preflight.ts` (commit `50731f5`) en la preview y aplicar `docs/STUDIO_SWITCHES.md`, tras `STORAGE_DECISION.md`.
6. Escenario DJ conjunto y comandos `perform` contra HTTP/MCP reales v1.2: el arnés guardado (`dd9a92f`) usa relé simulado y la suite en vivo no envía comandos (handoff §«Ronda 5»).
