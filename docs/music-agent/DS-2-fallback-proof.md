# DS-2 · Prueba de caída del proveedor y aviso integrado

**Estado:** fallback verificado en local; despliegue en Canner y respuesta musical del proveedor siguen bloqueados.
**Revisión probada:** árbol de trabajo sobre `9250623` (sin commit propio; Codex cierra CX-4).
**Fecha:** 2026-12-01, Europe/Oslo.

## 1. Qué se cambió

| Archivo | Cambio |
|---|---|
| `src/lib/music-agent/providerFallback.ts` | Clasifica cuota (429/402), timeout y proveedor no disponible; aviso estable; cooldown de 60 s; caché de la respuesta integrada por petición. |
| `src/lib/music-agent/openrouterAgent.ts` | Corta la rotación de modelos en el primer 429/402; no reintenta; devuelve una sola variación integrada con aviso; registra `providerFailure` solo en `debug`; respeta el cooldown también desde la ruta principal. |
| `src/lib/music-agent/pipeline.ts` | `variationOffset` para que la variación integrada sea determinista y distinta del preview. |
| `src/app/api/agent/route.ts` | La ruta legacy también corta en 402/429 y añade el aviso; sin clave, la respuesta integrada lleva el aviso. |
| `src/lib/music-agent/patternChat.ts` | Preguntas "explain this pattern" devuelven chat; no generan música. |
| `src/lib/music-agent/bassEdit.ts` | "Change only the fourth bar of the bass" edita solo el bajo y devuelve `null` para las demás pistas. |
| `src/lib/ai/openrouter-config.ts` | Ruta gratuita viva: `openrouter/free`, fallback `particle-ai/particle-1:free`; los ids retirados del entorno se ignoran. |

El aviso usa exactamente el campo existente `thought`, con el prefijo:

```text
Made with the built-in generator.
```

Ese valor coincide con `HOME_BUILTIN_NOTICE` de `src/components/homeGardenContracts.ts` (WorkBuddy) y el test lo comprueba.

## 2. Comando y resultado

```powershell
npx tsx test_agent_variation.ts
```

Resultado: **Agent variation regressions passed.**

La prueba intercepta todo el transporte. Cubre:

1. Preview local sin llamada al proveedor.
2. Variación proveedor válida (1 llamada).
3. Variación idéntica al preview: se rechaza y no se aplica.
4. **429 simulado:** exactamente **1** llamada externa, **1** generación integrada, `update_tracks`, aviso y toma distinta del preview.
5. **Reintento de refinamiento** con la misma petición/preview: **0** llamadas externas nuevas, **0** generaciones nuevas; devuelve la respuesta cacheada.
6. **Misma petición por la ruta principal:** respeta el cooldown; **0** llamadas externas nuevas.
7. **Timeout simulado:** el transporte se aborta, se devuelve una variación integrada con aviso en menos de 5 s.

Salida relevante (sin secretos):

```text
[MusicAgent] Provider quota reached for model "test-model"; using the built-in fallback once.
[MusicAgent] Provider quota; returning one built-in variation with the fallback notice.
[MusicAgent] Provider timeout; returning one built-in variation with the fallback notice.
Agent variation regressions passed.
```

## 3. Clave ausente

```powershell
npx tsx test_agent_routing.ts
```

Resultado: **Agent routing regressions passed.** El test borra `OPENROUTER_API_KEY` antes de importar la ruta y comprueba que la variación responde `type: "chat"` sin llamada externa; el preview local sigue siendo reproducible.

## 4. Ruta gratuita verificada

Ver `docs/music-agent/DS-2-free-provider.md`, sección 12. Resumen:

- `openrouter/free` y `particle-ai/particle-1:free` responden por `/api/v1/responses` con `@openrouter/agent` 0.7.1.
- `nex-agi/*` y `google/gemini-2.0-flash-exp:free` dan 404 y ya no son rutas.
- Con el prompt musical completo, el artefacto final registra `openrouter/free` con texto vacío y `particle-ai/particle-1:free` con 429; el servidor cortó en el 429, cayó al integrado con aviso en 9,0 s y dejó las cinco pistas. En una pasada intermedia se observó una toma válida de cinco pistas (8,0 s), no reproducida en el artefacto final. Es un resultado de caída real, no una simulación.

### Prueba HTTP contra el servidor local

Con `npm run dev` en el puerto 3100 se envió el mismo prompt sin `generationMode` (la ruta que usa Inicio). Resultado real:

```text
type: update_tracks
bpm: 120
thought: Made with the built-in generator. House: warm kick, clap on 2 and 4, offbeat hats, and simple chord ...
tracks: drums,bass,melody,voice,fx  (no nulos)
elapsed_ms: 15155
```

La respuesta llegó después de agotar los candidatos gratuitos y cayó al integrado con el aviso; las cinco pistas estaban presentes y el cliente puede reproducirlas. Esta es la prueba que Inicio/WorkBuddy debe representar con `HOME_BUILTIN_NOTICE`.

## 5. Handoff a Codex

- Si `data.thought` empieza por `Made with the built-in generator.`, trata el resultado como **integrado** y muestra el aviso corto junto al resultado.
- No lances otra variación automática después de un resultado integrado. Si aun así se lanza, el servidor devuelve la caché y no hace llamadas externas durante 60 s.
- `variationAvailable` solo aparece en el preview local cuando hay clave de proveedor; no lo esperes en la respuesta de fallback.
- El resultado conserva `{ type: "update_tracks", thought, bpm, tracks }` con las cinco claves y `null` para "no cambies esta pista". Play y See code funcionan con ese resultado.
- Para desactivar el proveedor por completo: vaciar `OPENROUTER_API_KEY`; el preview sigue siendo el integrado.

## 6. Handoff a WorkBuddy

- Aviso exacto: `HOME_BUILTIN_NOTICE` (`Made with the built-in generator.`).
- `HomeResult.notice` debe rellenarse con ese texto cuando el `thought` empiece por él; el cuerpo visible puede quitar el prefijo.
- `HomeRequestPanel` ya admite `usedBuiltInGenerator` y `result.notice`; no hace falta un campo nuevo de API.
- El aviso debe seguir dejando visibles Play, Stop y See code; la respuesta es `update_tracks`, no un error.

## 7. Bloqueos que quedan

- **Canner:** no desplegado; no se puede afirmar que la ruta gratuita funcione allí. Desbloquea: quien controle el despliegue (Codex/CX-4) con Node/Netlify Functions y variables de entorno actualizadas.
- **Proveedor musical:** la ruta gratuita respondió a una petición JSON simple, pero el bucle de herramientas no produjo `update_tracks` válido en la prueba completa. Desbloquea: proveedor/modelo con tool calling fiable o implementar `response_format`/structured outputs (fase posterior).
- **Harness:** no integrado. Ver `docs/music-agent/DS-2-harness-evaluation.md`; el protocolo no tiene cancelación por turno, exige Node 24 y ~655 MB de dependencias, y Canner no está verificado.
- **Escucha:** la prueba mide validez y llamadas, no oído humano. Codex debe confirmar Play/See code y la escucha en CX-3.
