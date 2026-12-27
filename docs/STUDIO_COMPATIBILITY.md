# Compatibilidad del Studio (Aether Sonic) — matriz por tema

> **Actualización 2026-12-27 (contrato 1.4, CH2.08 / CH2.14):** el catálogo vigente es de **32 herramientas**.
> La matriz por comando (32) y por IDE (ZCode, WorkBuddy, DeepSeek, Cursor, Claude Code, Codex, VS Code),
> con evidencia ejecutada, está en la sección final [«Contrato de cliente v1.4»](#contrato-de-cliente-v14-ch208--ch214--corte-2026-12-27).
> Los conteos de 12/13 herramientas de las secciones siguientes son históricos de la integración v1.2.
> Las apps IDE reales no se ejecutaron en esta pasada: se marcan **no probado**.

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

---

## Contrato de cliente v1.4 (CH2.08 / CH2.14) — corte 2026-12-27

**Base verificada:** `ee2f609` (DS-W2) + integración Gate 2 (`6e3fee9` actualiza `test_studio_hosted_mcp.ts` a 32 herramientas; `ca151a9` acepta WB-W2). Contrato `1.4` (`CLIENT_CONTRACT_VERSION`; ver `docs/STUDIO_CLIENT_CONTRACT.md`). Esta sección es la referencia vigente del contrato; las secciones anteriores describen la integración v1.2 y sus conteos de 12/13 herramientas son históricos.

Regla de esta sección: **verificado** = ejecutado en este checkout con el comando citado; **no probado** = sin ejecución citada; *no probado nunca se presenta como soportado*. Las aplicaciones IDE reales (ZCode, WorkBuddy, DeepSeek, Cursor, Claude Code, Codex, VS Code) **no se ejecutaron** en esta pasada: lo verificado son las tres rutas de cliente compartidas (HTTP MCP real, stdio `mcp-server.mjs`, CLI `live-cli.mjs`) y las recetas de configuración.

### A. Matriz por comando del contrato (32 herramientas)

Evidencia abreviada:

- **w2** = `npx tsx --test --test-force-exit test_dj4_deepseek_w1.ts test_dj4_deepseek_w2.ts` → **25/25** (W1: 8 tests; W2: 17 tests — 24/24 al aceptarse DS-CH2, más el test 17 del CLI de `championship-rank.mjs`; incluye las 7 herramientas v1.4 por HTTP MCP, stdio y CLI, el contrato CH2.08 contra los esquemas zod, `hosted_take_control` por HTTP MCP y CLI, los reintentos idempotentes CH2.11 y la timeline real CH0.04).
- **mcp** = `npx tsx --test --test-force-exit test_studio_hosted_mcp.ts` → **7/7** (catálogo de 32 herramientas, emparejamiento, revocación, MCP sobre File y PGlite).
- **v12** = `npx tsx --test --test-force-exit test_studio_hosted_v12.ts` → **14/14**.
- **node** = `node --test "tools/studio-hosted/tests/*.test.mjs"` → **104 tests: 99 pass, 5 skipped (live URL), 0 fail** (incluye `mcp-server` 16/16, `examples`, `ide-examples`, `v14-examples`, `contract`, `parity`).

| # | Comando | Scope | Estado | Evidencia ejecutada |
|---:|---|---|---|---|
| 1 | `hosted_pair_redeem` | ninguno | **verificado** | w2 (paridad y herramientas), mcp |
| 2 | `hosted_project_read` | `read` | **verificado** | mcp |
| 3 | `hosted_bass_read` | `read` | **verificado** | mcp |
| 4 | `hosted_draft_propose` | `draft` | **verificado** | mcp |
| 5 | `hosted_request_status` | `read`/`draft` | **verificado** | mcp |
| 6 | `hosted_transport` | `perform` | **verificado** | mcp |
| 7 | `hosted_command_status` | `perform` | **verificado** | mcp, w2 (recepción v1.4) |
| 8 | `hosted_lane_propose` | `draft` | **verificado** | mcp |
| 9 | `hosted_dj_read` | `read` | **verificado** | mcp |
| 10 | `hosted_dj_propose_set` | `draft` | **verificado** | mcp |
| 11 | `hosted_dj_perform` | `perform` | **verificado** | mcp |
| 12 | `hosted_multi_draft_propose` | `draft` | **verificado** | mcp, v12 |
| 13 | `hosted_range_draft_propose` | `draft` | **verificado** | mcp, v12 |
| 14 | `hosted_pair_request` | ninguno | **verificado** | mcp |
| 15 | `hosted_take_status` | `read` | **verificado** | mcp; w2 (base de HUD) |
| 16 | `hosted_setlist_propose` | `draft` | **verificado** | mcp |
| 17 | `hosted_cue_arm` | `perform` | **verificado** | mcp |
| 18 | `hosted_take_wait` | `read` | **verificado** | mcp |
| 19 | `hosted_slot_fill` | `perform` | **verificado** | mcp |
| 20 | `hosted_perform` | `control` | **verificado** | mcp; w2 (entrega de `perform.v14`) |
| 21 | `hosted_take_control` | `control` | **verificado** | w2 (test 16): `go_back`/`start`/`stop`/`save_loop`, `insufficient_scope` sin `control`, recibo idempotente, replay tras `applied` (mismo `requestId`/`expiresAt`, sin reenvío), campos opcionales pasados tal cual, una sola entrega y `scheduled`+`applied` en el mismo sync; paridad HTTP MCP + stdio + CLI `take-control go_back` (test 13). UI de Performer en navegador real: no ejecutada. |
| 22 | `hosted_sound_search` | ninguno | **verificado** | mcp |
| 23 | `hosted_style_guide` | ninguno | **verificado** | mcp |
| 24 | `hosted_rehearse` | `read` | **verificado** | mcp |
| 25 | `hosted_help` | ninguno | **verificado** | mcp, w1, w2 (catálogo de 32 y entradas `since: "1.4"`) |
| 26 | `hosted_studio_hud` | `read` | **verificado** | w1 (10+), w2 (8, 13); HTTP MCP real, stdio y CLI; la paridad (test 13) compara además el lead time calculado: `leadTimeMs` 875, `nextSafeBar` 6, `leadTimeBars` 0.4375 y corte de 50 ms |
| 27 | `hosted_crate_browse` | `read` | **verificado** | w2 (12+): grant activo/revocado/caducado/no compartido, sin rutas locales |
| 28 | `hosted_cue_preview` | `read` | **verificado** | w2 (10+): descriptor aislado determinista, nunca toca el máster; paridad HTTP MCP + stdio + CLI `preview` (test 13) |
| 29 | `hosted_deck_perform` | `control` | **verificado** | w2 (21+): eq/transición/stem/stop/play, `nextSafeBar`, replay, conflicto, scope; paridad HTTP MCP + stdio + CLI `deck` (test 13) |
| 30 | `hosted_bundle_schedule` | `control` | **verificado** | w2 (16+): atómico (inválido → nada guardado), un solo comando, replay/conflicto; paridad HTTP MCP + stdio + CLI `bundle` (test 13) |
| 31 | `hosted_cue_replace` | `perform` | **verificado** | w2 (11+): corte de 50 ms a ambos lados, `cue_locked` intacto, `cue_not_found`, replay; paridad HTTP MCP + stdio + CLI `cue-replace` (test 13) |
| 32 | `hosted_cue_cancel` | `perform` | **verificado** | w2 (10+): corte de 50 ms, comando `cue` cancel, replay tras desaparecer de `nextCues`; paridad HTTP MCP + stdio + CLI `cue-cancel` (test 13) |

**Cobertura de CH2.10 (superficies de cliente):** la paridad del test 13 ejecuta la misma operación por HTTP MCP real, stdio `mcp-server.mjs` y `live-cli.mjs serve-remote` + alias: vista de estado y lead time (`hosted_studio_hud`/`hud`, con valores calculados comparados), operación de grupo (`hosted_bundle_schedule`/`bundle`), reemplazo y cancelación de cue (`cue-replace`/`cue-cancel`), recuperación (`hosted_take_control go_back`/`take-control go_back`) y preview (`hosted_cue_preview`/`preview`). `timeline` tiene prueba de CLI (tests 13 y 14); **no** hay herramienta MCP de timeline (el catálogo sigue en 32 y la latencia segmentada se calcula desde un take log), así que timeline no tiene prueba MCP.

### B. Matriz por IDE / cliente (6 nombres + VS Code)

Todas las filas comparten el mismo transporte verificado (`mcp-server.mjs` en modo proxy MCP y `live-cli.mjs`); la columna **App real** es **no probado** en las seis. Los ficheros de configuración están en `tools/studio-hosted/examples/` y se validan en `v14-examples.test.mjs` / `ide-examples.test.mjs`.

| Cliente | Receta de configuración | Descubrimiento (`tools/list` 32) | stdio `mcp-server.mjs` | CLI `live-cli.mjs` | HTTP MCP `/api/studio/v1/mcp` | 7 herramientas v1.4 | App IDE real |
|---|---|---|---|---|---|---|---|
| **ZCode** | `examples/mcp-host-configs.md` (host MCP genérico) | **verificado** (transporte compartido) | **verificado** (transporte compartido) | **verificado** (paridad w2) | **verificado** (ruta real en w2) | **verificado** (w2) | **no probado** |
| **WorkBuddy** | `examples/mcp-host-configs.md` (host MCP genérico) | **verificado** (transporte compartido) | **verificado** (transporte compartido) | **verificado** (paridad w2) | **verificado** (ruta real en w2) | **verificado** (w2) | **no probado** |
| **DeepSeek** | `examples/mcp-host-configs.md` (host MCP genérico) | **verificado** (transporte compartido) | **verificado** (transporte compartido) | **verificado** (paridad w2) | **verificado** (ruta real en w2) | **verificado** (w2) | **no probado** (la app DeepSeek Harness no se usó como host MCP en la prueba) |
| **Cursor** | `examples/cursor-mcp.json` (ejecutado por `ide-examples.test.mjs` contra el servidor simulado) | **verificado** (transporte compartido) | **verificado** (receta + paridad) | **verificado** (paridad w2) | **verificado** (ruta real en w2) | **verificado** (w2) | **no probado** |
| **Claude Code** | `examples/claude-code-mcp.json` (`.mcp.json`; validado estáticamente por `v14-examples.test.mjs`) | **verificado** (transporte compartido) | **verificado** (transporte compartido) | **verificado** (paridad w2) | **verificado** (ruta real en w2) | **verificado** (w2) | **no probado** |
| **Codex** | `examples/codex-mcp.toml` (`~/.codex/config.toml`; validado estáticamente por `v14-examples.test.mjs`) | **verificado** (transporte compartido) | **verificado** (transporte compartido) | **verificado** (paridad w2) | **verificado** (ruta real en w2) | **verificado** (w2) | **no probado** |
| **VS Code (Copilot MCP)** | `examples/vscode-mcp.json` (ejecutado por `ide-examples.test.mjs`) | **verificado** (transporte compartido) | **verificado** (receta + paridad) | **verificado** (paridad w2) | **verificado** (ruta real en w2) | **verificado** (w2) | **no probado** |

«Transporte compartido» = el mismo código de `mcp-server.mjs` + `/mcp` alojado que la prueba de paridad ejecuta por HTTP MCP, stdio y `live-cli.mjs`. No implica que la UI, el parser de configuración ni el bucle de modelo de cada IDE se hayan probado aquí.

### C. Comandos de evidencia (reproducibles)

```powershell
npx tsx --test --test-force-exit test_dj4_deepseek_w1.ts test_dj4_deepseek_w2.ts   # 25/25 (W1 8 + W2 17; 24/24 al aceptarse DS-CH2)
npx tsx --test --test-force-exit test_studio_hosted_mcp.ts                        # 7/7 (32 herramientas)
npx tsx --test --test-force-exit test_studio_hosted_v12.ts                        # 14/14
node --test "tools/studio-hosted/tests/*.test.mjs"                                # 104: 99 pass, 5 skipped, 0 fail
npx tsc --noEmit                                                                  # 0 errores (verificado @ 14acfac)
```

### D. No probado / límites de esta matriz

- Apps IDE reales de ZCode, WorkBuddy, DeepSeek, Cursor, Claude Code, Codex o VS Code: **no ejecutadas**. Untested no es soportado.
- `hosted_take_control`: verificado por HTTP MCP (recibo, entrega, ack→`applied`, scope `control`) y por el alias CLI `take-control`; la **UI de Performer en navegador real** no se ejecutó en esta pasada.
- CH2.10: estado/lead time, operación de grupo, cue replace/cancel, recuperación (`go_back`) y preview tienen prueba por HTTP MCP real, stdio y CLI (test 13). `timeline` solo tiene prueba de CLI (tests 13/14): no se añadió herramienta MCP (catálogo fijado en 32).
- Ejecución real de navegador de las tareas de championship (requiere servidor Studio vivo y dispositivo de audio): no ejecutada; la lógica está cubierta por pruebas unitarias/integración.
- Motores reales Demucs/generativos y bucles de modelo de cada IDE: no ejecutados.
- La latencia (`SegmentedLatencyBreakdown`) se calcula con `live-cli timeline` desde un take log; no va embebida en los recibos de herramienta.
