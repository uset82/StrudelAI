# DS-1 · Línea base del chat musical

**Comando:** `npx tsx tools/music-agent-baseline.ts`
**Artefacto:** `docs/evidence/DS-1-baseline.json`
**Antes de los arreglos:** `docs/evidence/DS-1-baseline-before-fixes.json`
**Revisión:** árbol de trabajo sobre `9250623` (sin commit propio).
**Fecha:** 2026-12-01.

## Casos y resultado actual

| Caso | Prompt | Resultado | Validez | Latencia |
|---|---|---|---|---|
| `create-boom-bap-96` | Boom bap a 96 BPM con batería, bajo upright, Rhodes y vinilo | `update_tracks`, cinco claves; batería/bajo/FX audibles; melodía y voz en `silence` como espacio vocal intencional | válida | 46 ms |
| `edit-bass-bar-four` | Cambiar solo el cuarto compás del bajo | `update_tracks` con **solo el bajo**; drums/melody/voice/fx a `null` (preservar) | válida | 6 ms |
| `explain-strudel-pattern` | Explicar `s("bd sd").fast(2)` | `chat` con explicación; no sustituye pistas | N/A | 2 ms |
| `repair-invalid-pattern` | Corregir `note("c4" .s("sine")` | `update_tracks` con el patrón corregido; el resto se preserva | válida por pista | 2 ms |

Antes de los cambios, los casos 2–4 generaban una disposición nueva (o un beat de rock) en lugar de editar solo el bajo, responder o reparar. Los dos JSON conservan la comparación.

## Criterios del plan 05

- **Tempo y cinco pistas:** el caso boom bap devuelve 96 BPM y las claves `drums`, `bass`, `melody`, `voice`, `fx`; los silencios son explícitos, no claves ausentes.
- **Validez:** `validateGeneratedTracks` en el caso de creación y `validateStrudelCode` en la reparación. No hay incidencias en el estado actual.
- **Pistas intactas:** la edición del bajo usa `null` para las otras cuatro y el artefacto lo marca como `unchanged: true`.
- **Tiempo de respuesta:** 2–46 ms en local; no incluye proveedor.
- **Coste:** 0 llamadas externas en los cuatro casos; la ruta de preview es el generador integrado.
- **Escucha:** se generaron muestras WAV reales con el grafo Web Audio local (sección siguiente). La revisión de oído humana sigue pendiente y corresponde a CX-3; no se presenta como escucha completada.

## Audio capturado

```powershell
# Servidor local en 3100 y Chromium/Edge:
node tools/ds1-audio-capture.mjs http://127.0.0.1:3100
```

Artefactos: `docs/evidence/DS-1-audio/` (WAV por rol y `measurements.json`). Niveles medidos (RMS del máster):

| Caso | Máster RMS | Detalle |
|---|---|---|
| `create-boom-bap-96` | -20.1 dBFS | bombo -24.6, bajo -21.6; melodía/voz son silencio intencional |
| `edit-bass-bar-four` | -20.7 dBFS | mezcla del fixture con el bajo editado; bombo -25.3, bajo -22.1 |
| `repair-invalid-pattern` | -19.8 dBFS | melodía reparada `note("c4").s("sine")` a -19.8 dBFS |

**Hallazgo de audio:** la primera reparación (`note("c4".s("sine"))`) validaba pero no sonaba; se corrigió el reparador para devolver `note("c4").s("sine")`. Esta es la razón por la que el audio se capturó, no solo la validez estática.

## Handoff a Codex

Repetir el comando y comparar el JSON con `docs/evidence/DS-1-baseline-before-fixes.json`. Los prompts y contextos están completos en el JSON; no hay valores de `.env.local` ni cabeceras. Para la escucha, usar los `effectiveTracks` del artefacto.
