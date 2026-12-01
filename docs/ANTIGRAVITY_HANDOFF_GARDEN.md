# Handoff Antigravity → Codex / WorkBuddy · Synplant Garden (AG-1 a AG-3)

Entrega de **AG-1**, **AG-2** y **AG-3** sobre el árbol local partiendo del commit base `9250623`.
Se han respetado estrictamente las fronteras de propiedad: no se han modificado `SonicInterface.tsx`, rutas, `useSonicSocket.ts`, `src/lib/music-agent/`, ni los componentes entregados por WorkBuddy (`GardenRadialControl.tsx`, `HomeRequestPanel.tsx`, `homeGardenContracts.ts`).

## 1. Archivos entregados / actualizados por Antigravity

| Archivo | Propósito |
|---|---|
| `src/lib/synplant/genome.ts` | Semillas deterministas (`seededGenome`), evolución continua y repetible por rama (`evolveBranchGenome`), cálculo de corte en Hz (`genomeCutoffHz`), sensibilidad fina `4:1` sin saltos (`stepBranchRadius`) y exportación Strudel alineada con el sonido (`genomeToPattern`). |
| `src/lib/synplant/auditionEngine.ts` | Sintetizador Web Audio aislado y perezoso (`GardenAuditionEngine`): 0 `AudioContext` en frío, nota sostenida con morphing libre de clics durante `start`/`move`/pausa, corte a silencio digital en `end`/`cancel`/salida del espacio, audición puntual para teclado/DNA/favoritos/Genopatch y recuperación ante bloqueo (`retryUnlock`). |
| `src/lib/synplant/genopatch.ts` | Extracción de envolvente de ataque (`attackMs`), decaimiento (`decayMs`), carácter pulsado (`pluckiness`), fundamental por autocorrelación (`estimatedPitchHz` / `estimatedNote`), generación determinista de 4 propuestas (`Strand A..D`) y sintetizador de fixture de bajo pulsado (`synthesizePluckedBassSamples`). |
| `src/components/SynplantGarden.tsx` | Montaje de `GardenRadialControl` de WorkBuddy (`listening` confirmado por el motor, eventos `start/move/end/cancel`), entrada de semilla reproducible, cero CLS en cabecera durante audición, corte automático al ocultar `.wb-pane` / `blur` / `Escape`, alerta con `Retry audio`, favoritos persistentes, DNA con `Audition DNA`, Perform y Genopatch con comparación nivelada en la misma nota y `Plant in Grow` separado de `Apply to track`. |
| `test_studio_garden.ts` | 10 pruebas unitarias (recetas portables existentes + evolución determinista `0 → 0.25 → 0.5 → 1 → 0.5 → 0`, modo fino `4:1`, motor perezoso y Genopatch de bajo pulsado). |
| `tools/test-studio-garden-browser.mjs` | Suite end-to-end en Chromium con tap PCM directo sobre `AudioContext.destination`: verifica 0 `AudioContext` en frío, `Patches`, arrastre audible en ratón y táctil emulado, cambio de timbre, silencio tras soltar/cancelar/salir, modo fino, teclado, favoritos tras recarga, DNA, Perform, archivo inválido, Genopatch completo y `Retry audio`. Soporta `--save-evidence <dir>`. |
| `docs/fixtures/studio-garden-listening/` | Diagnóstico AG-1 (`AG1_DIAGNOSIS.md`, JSON, WAV y MP4 de fallo base), fixture `plucked-bass-fixture.wav`, grabaciones WAV + MP4 de AG-2/AG-3, formas de onda/espectrogramas (`looks/`) y `ag2-ag3-measurements.json`. |

## 2. Receta exacta para que Codex repita la escucha

1. **Arrancar servidor local:** `PORT=3000 npm run dev` (`http://127.0.0.1:3000`).
2. **Recorrido Grow (AG-2):**
   - Abrir `#studio=garden` → pestaña **Grow** → pista **Bass**.
   - Escribir `subsoil` en `Garden seed name` y pulsar **Plant seed** (profundidad `Wild`).
   - En la rama **3 (`D#` / nota `D#2`, eje horizontal derecho 3 en punto)** arrastrar sin soltar:
     `0.00 → 0.25 → 0.50 → 1.00 (pausa 350 ms) → 0.50 → 0.00` y soltar.
   - **Qué comprobar:**
     - Señal audible sostenida antes de soltar (`~ -14.9 LUFS`, pico `-3.2 dBFS`, sin clipping).
     - Apertura progresiva del timbre (`LPF 988 Hz` en `0.00` → `1692 Hz` en `0.25` → `2907 Hz` / centroide `1343 Hz` en `0.50` → `7327 Hz` con modulación FM triangle en `1.00`).
     - Retorno exacto a los mismos parámetros en `0.50` y recuperación íntegra de la semilla `subsoil` en `0.00`.
     - Silencio digital (`-120 dBFS`, `peak = 0`) inmediatamente después de soltar, cancelar (`Escape` / `pointercancel`) o cambiar a `Code`.
     - Transporte principal detenido (`IDLE`) y las 5 pistas sin cambios hasta pulsar **Apply branch**.
3. **Recorrido Genopatch (AG-3):**
   - En pista **Bass**, abrir **Genopatch** e importar `docs/fixtures/studio-garden-listening/plucked-bass-fixture.wav` (`C2`, `65.41 Hz`, `0.72 s`, `-16.9 LUFS`, `-1.6 dBFS` true-peak).
   - Pulsar **Audition Original** (`-16.1 LUFS`, ataque `2.31 ms`) y comparar en nota de prueba **`C2`** las cuatro propuestas:
     - **Strand A · Matched pluck:** `-20.4 LUFS`, ataque `7.00 ms`, centroide `1272.9 Hz` (`sawtooth`).
     - **Strand B · Warm wood body:** `-23.9 LUFS`, ataque `7.79 ms`, centroide `145.0 Hz` (`triangle`).
     - **Strand C · Bright resonant bite:** `-23.8 LUFS`, ataque `4.56 ms`, centroide `2080.9 Hz` (`sawtooth` resonante).
     - **Strand D · Harmonic FM pluck:** `-19.4 LUFS`, ataque `2.75 ms`, centroide `1943.3 Hz` (`square` FM).
   - Pulsar **Plant in Grow** en `Strand C` → abre `Grow` con `Strand C` como semilla **sin alterar ninguna pista de la sesión**.
   - Pulsar **Apply branch** (o **Apply to Bass**) → actualiza **únicamente** la pista `bass`.

## 3. Declaración de entorno y emulación

- **Audio registrado:** captura PCM real en punto flotante a `48 kHz` conectada directamente a `AudioContext.destination` dentro de Chromium real (`msedge.exe` / Chromium headless), verificada con `scripts/look_at_audio.py` (EBU R128 + espectrogramas) e inspección directa de audio.
- **Ratón escritorio (`1440×900`):** eventos reales de puntero CDP (`Input.dispatchMouseEvent`) en Chromium headless → [ag2-grow-drag-mouse.wav](fixtures/studio-garden-listening/ag2-grow-drag-mouse.wav) · [ag2-grow-drag-mouse.mp4](fixtures/studio-garden-listening/ag2-grow-drag-mouse.mp4).
- **Pantalla táctil (`390×844`):** **emulación táctil** de Chromium CDP (`Emulation.setDeviceMetricsOverride` móvil + `Emulation.setTouchEmulationEnabled` + `Input.dispatchTouchEvent`) → [ag2-grow-drag-touch-emulated.wav](fixtures/studio-garden-listening/ag2-grow-drag-touch-emulated.wav) · [ag2-grow-drag-touch-emulated.mp4](fixtures/studio-garden-listening/ag2-grow-drag-touch-emulated.mp4). No se usó teléfono físico externo.

## 4. Comandos verificados

```bash
npx tsx --test test_studio_garden.ts
npx tsx --test test_workbuddy_home_garden.ts
node tools/test-studio-garden-browser.mjs http://127.0.0.1:3000
python .agents/skills/audio-listening/scripts/look_at_audio.py docs/fixtures/studio-garden-listening/ag2-grow-drag-mouse.wav docs/fixtures/studio-garden-listening/ag2-grow-drag-touch-emulated.wav docs/fixtures/studio-garden-listening/ag3-genopatch-original.wav docs/fixtures/studio-garden-listening/ag3-genopatch-strand-a.wav docs/fixtures/studio-garden-listening/ag3-genopatch-strand-b.wav docs/fixtures/studio-garden-listening/ag3-genopatch-strand-c.wav docs/fixtures/studio-garden-listening/ag3-genopatch-strand-d.wav --outdir docs/fixtures/studio-garden-listening/looks --json
```
