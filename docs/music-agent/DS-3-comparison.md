# DS-3 · Comparación y decisión de agente

**Comando:** `npx tsx tools/music-agent-compare.ts`
**Artefacto:** `docs/evidence/DS-3-comparison.json`
**Revisión:** árbol de trabajo sobre `9250623` (sin commit propio).
**Fecha:** 2026-12-01.

## Comparación con las mismas entradas

La ruta integrada (`generationMode: "preview"`) y la ruta propuesta (misma petición sin preview, que intenta proveedor) recibieron los mismos cuatro fixtures:

| Fixture | Integrado | Ruta proveedor | Llamadas externas |
|---|---|---|---|
| Deep house 120 BPM, cinco pistas | cinco pistas activas, 54 ms | `openrouter/free` texto vacío y `particle-ai/particle-1:free` 429; cae al integrado con aviso, 9,0 s | 2 |
| Edición solo del bajo | solo `bass`, resto `null`, 5 ms | el mismo handler determinista antes del proveedor, 4 ms | 0 |
| Chat de patrón | `chat`, 2 ms | `chat`, 1 ms | 0 |
| Reparación inválida | `melody` reparada, 2 ms | igual, 1 ms | 0 |

En una pasada intermedia de la misma prueba el proveedor sí devolvió una toma válida de cinco pistas (8,0 s; 2 llamadas), pero el artefacto final conserva una pasada de caída (texto vacío + 429 + timeout de variación). La ruta gratuita **funciona de forma intermitente**, no como primera respuesta fiable. No se conservó la toma intermedia como WAV; la escucha comparativa de audio sigue siendo trabajo de CX-3.

Conclusión medida: el integrado es rápido, determinista y válido; el proveedor puede producir una toma musical válida pero añade 8–9 s y fallos intermitentes. El fallback está probado en ambos sentidos: cuota/JSON inválido y timeout. El agente predeterminado sigue siendo el integrado.

## Entregables

- **Cinco pistas válidas:** `docs/evidence/DS-1-baseline.json` (`create-boom-bap-96`).
- **Edición solo del bajo:** mismo artefacto (`edit-bass-bar-four`), `tracks.drums/melody/voice/fx === null`.
- **Respuesta de chat:** mismo artefacto (`explain-strudel-pattern`), `type: "chat"`.
- **Caída del proveedor:** `docs/evidence/DS-3-comparison.json` (`providerPath.notice`, `providerFailure`, `providerCalls`) y `docs/music-agent/DS-2-fallback-proof.md`.
- **Contrato conservado:** `{ type: "update_tracks", thought, bpm, tracks }` con `drums`, `bass`, `melody`, `voice`, `fx`; chat/code/musicgen/Strudel directo siguen su curso anterior.
- **Playlist:** no se toca; la sincronización sigue siendo explícita (`Sync session to Playlist` en el cliente).

## Decisión y vuelta atrás

**Recomendación:** generador integrado primero para el chat musical de Inicio; proveedor como variación opcional y siempre con fallback. Motivos medidos: 46–54 ms frente a 8–9 s, salida válida y determinista, y proveedor intermitente (texto vacío/429/timeout).

**Estado real de la integración:** `sendHomeRequest` en `useSonicSocket.ts` envía la petición sin `generationMode`, así que el servidor intenta primero el proveedor y cae al integrado. Para aplicar la recomendación, Codex debe pasar `generationMode: 'preview'` en esa llamada (cambio de cliente, no de servidor); mientras no se haga, el fallback cubre la experiencia y el aviso informa al músico.

- **Integrado primero (recomendado):** `generationMode: 'preview'`; sin llamada externa.
- **Proveedor primero (estado actual de Inicio):** dejar la petición sin `generationMode`; el 429/timeout/JSON inválido cae al integrado con aviso.
- **Desactivar proveedor por completo:** vaciar `OPENROUTER_API_KEY`.
- **Volver al bucle anterior de OpenAI-compatible:** `MUSIC_AGENT_PIPELINE=legacy` (ruta existente en `/api/agent`).
- **Harness:** no hay camino activo que revertir; no se añadió dependencia. Reevaluar según `docs/music-agent/DS-2-harness-evaluation.md`.

## Límites

- No hay escucha física en esta comparación; CX-3 debe reproducir los `effectiveTracks` y confirmar ataque/timbre.
- La ruta gratuita no se desplegó en Canner; el proveedor concreto del router y su política de datos no están verificados.
- El proveedor no generó música válida en esta medición; no se usa como evidencia de calidad musical del agente propuesto.
