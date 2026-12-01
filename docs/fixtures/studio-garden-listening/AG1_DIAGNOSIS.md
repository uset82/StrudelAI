# AG-1 · Diagnóstico base de Synplant Garden (Check 09)

- **Commit base reproducido:** `9250623` (`src/components/SynplantGarden.tsx`, `src/lib/synplant/genome.ts`)
- **Fecha de captura:** 2026-12-01
- **Pista / Rama / Nota de prueba:** `Bass`, rama `3` (`D#`), arrastre radial `0.15 → 0.25 → 0.50 → 1.00 (pausa) → 0.50 (soltar)` seguido de retorno `0.50 → 0.95 → 0.50` y comprobación aislada de `Apply branch`.
- **Artefactos grabados:**
  - Vídeo + audio escritorio (ratón, `1440×900`, Chromium headless): [ag1-baseline-mouse.mp4](ag1-baseline-mouse.mp4) · [ag1-baseline-mouse.wav](ag1-baseline-mouse.wav)
  - Vídeo + audio móvil (táctil emulado CDP `390×844`, `Input.dispatchTouchEvent`): [ag1-baseline-touch.mp4](ag1-baseline-touch.mp4) · [ag1-baseline-touch.wav](ag1-baseline-touch.wav)
  - Medición estructurada paso a paso: [ag1-baseline-diagnosis.json](ag1-baseline-diagnosis.json)

## 1. Qué falla y qué funciona (aislamiento de causas)

| Acción evaluada | Escritorio (ratón) | Móvil (táctil emulado) | Diagnóstico |
|---|---|---|---|
| **Desbloqueo de audio en Grow** | **FALLA** (`0` `AudioContext`, `0` `resume()`) | **FALLA** (`0` `AudioContext`, `0` `resume()`) | `SynplantGarden.tsx` no crea ni desbloquea ningún grafo de audio al interactuar con `BranchMap`. |
| **Escucha al pulsar, arrastrar y sostener** | **FALLA** (`peak = 0`, `-91.0 dB`, `-70.0 LUFS`, `silent: true`) | **FALLA** (`peak = 0`, `-91.0 dB`, `-70.0 LUFS`, `silent: true`) | Confirmado por `look_at_audio.py`: silencio digital total durante todo el gesto. |
| **Arrastre continuo durante el movimiento** | **FALLA** (`Branch growth` queda congelado en `0.45` en `0.25`, `0.50` y `1.00`; solo cambia al soltar) | **FALLA** (congelado en `0.45` durante el arrastre; solo aplica en `pointerUp`) | `BranchMap` (`SynplantGarden.tsx#L254-L260`) solo actualiza estado visual `setDrag(...)` en `onPointerMove` y solo invoca `onGrowth(...)` en `onPointerUp`. Además, en táctil a `390×844`, iniciar un toque en `r = 0` puede caer sobre el botón `Seed` (44 px) y navegar a `DNA`. |
| **Repetibilidad al volver al mismo radio (`0.50`)** | **FALLA** (`matched: false`: notas cambiaron de `~ g2 bb2 bb2 c1` a `~ g2 bb1 ~ c1 ~`) | **FALLA** (`matched: false`: sintetizador mutó de `sawtooth` a `triangle`) | `evolveGenome()` (`src/lib/synplant/genome.ts#L166-L186`) ignora la identidad de rama y llama a `mutateGenome()` con `Math.random()`. |
| **Apply branch (aplicar a pista seleccionada)** | **FUNCIONA** (`D# branch applied`, `bass` actualizado, transporte detenido) | **FUNCIONA** (`D# branch applied`, `bass` actualizado, transporte detenido) | `onApplyPattern(activeTrack, genomeToPattern(...))` actualiza correctamente el patrón de `bass` sin arrancar el transporte. |

## 2. Contraste con referencias oficiales y abiertas

1. **Sonic Charge Synplant & User Guide (pp. 4–5)** (`https://soniccharge.com/synplant`, `https://cdn.soniccharge.com/public/Synplant%20User%20Guide.pdf#page=4`):
   - El **Seed** central representa el sonido base y el anillo exterior de **12 ramas** corresponde a las 12 notas cromáticas (`C..B`).
   - Al pulsar y arrastrar una rama hacia fuera desde la semilla, Synplant dispara inmediatamente la nota de audición y hace evolucionar el timbre en tiempo real mientras se sostiene o pausa el arrastre; al acercar la rama a radio `0` se recupera exactamente el timbre de la semilla, y al volver a una misma longitud en la misma rama se recupera el mismo sonido.
   - Mantener pulsado **Shift** activa el **ajuste fino** (mayor resolución de movimiento sobre el mismo desplazamiento del puntero).
   - El manual no publica una curva numérica fija para la sensibilidad fina.
2. **EvoSynth** (`https://github.com/yeeking/evosynth`):
   - Implementa síntesis evolutiva interactiva directamente en el navegador mediante nodos nativos de la **Web Audio API** (`AudioContext`, osciladores, modulación y filtros) evaluados bajo demanda sin necesidad de arrancar un secuenciador global.

## 3. Sensibilidad y decisiones de diseño para StrudelAI (AG-2)

- **Contrato radial compartido (`src/components/homeGardenContracts.ts` + `GardenRadialControl.tsx`):** cuatro eventos (`start`, `move`, `end`, `cancel`) con `branch` (`0..11`), `radius` (`0..1`), `fine` (`boolean`) y `pointer` (`mouse | touch | pen | keyboard`).
- **Sensibilidad normal vs ajuste fino:**
  - Modo normal: relación `1:1` sobre el recorrido radial (`GARDEN_TRAVEL_RATIO = 40 / 200`).
  - Modo fino (`Shift` sostenido en escritorio o botón `Fine` en táctil/ratón): factor **`0.25×` (relación 4:1)** sobre el desplazamiento del puntero — idéntico a `radiusDeltaFromPixels(..., fine: true)` en `homeGardenContracts.ts` — y paso de teclado **`0.01` vs `0.05`** (`5:1` en `+`/`-`, `0.05` vs `0.20` en `PageUp`/`PageDown`).
- **Evolución determinista:** `evolveBranchGenome(parent, branch, growth)` sin `Math.random()`, con retorno exacto al `parent` en `growth = 0` y parámetros idénticos al volver a cualquier radio (`0 → 0.25 → 0.5 → 1 → 0.5 → 0`).
- **Audición Web Audio aislada:** motor perezoso en `src/lib/synplant/auditionEngine.ts` (0 `AudioContext` en frío al navegar a Garden), nota sostenida continua durante `start`/`move`/pausa con morphing suave de filtro, FM, detune y formante sin clics, y corte a silencio digital al soltar (`end`), cancelar (`cancel` / pérdida de captura / `Escape`) o abandonar Garden. El transporte principal y las 5 pistas permanecen intactos hasta pulsar `Apply`.
