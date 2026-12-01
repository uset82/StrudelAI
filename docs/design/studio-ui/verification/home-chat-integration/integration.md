# Integración de Inicio, chat, Code y Synplant Garden

## Contratos integrados entre superficies

1. **Inicio → Chat → Code (`HomeRequestPanel` + `SonicInterface.tsx` + `homeCodeDrafts.ts`):**
   - `HomeRequestPanel` recibe el historial de la sala (`messages`), el borrador y los eventos `onSubmitRequest(prompt)`, `onPlay(result)`, `onStop(result)` y `onSeeCode(source, result)`.
   - Componer, enviar y navegar mantienen `0` `AudioContext`, `0` micrófonos y `0` workers hasta un gesto deliberado de `Play`.
   - `onSeeCode` abre `#studio=code` en la misma sala transfiriendo `result.source` carácter por carácter (incluyendo comentarios, líneas en blanco y espacios finales) y preserva por separado `Workspace draft` e `Incoming draft` aislados por sala.
   - Una edición manual en `Playlist` sobrevive a generación en Inicio, `See code` y revisión/aplicación en rack hasta pulsar explícitamente `Sync session to Playlist`.

2. **Cuota, fallback y ruta por defecto (`/api/agent` + `useSonicSocket.ts`):**
   - Ante un `429` o timeout del proveedor gratuito (`openrouter/free` → `particle-ai/particle-1:free`), el servidor corta inmediatamente la rotación de modelos, ejecuta **una sola** generación integrada con la misma petición y contexto, devuelve `{ type: "update_tracks", thought, bpm, tracks }` con el aviso `Made with the built-in generator.` y suprime `variationAvailable` (`0` llamadas externas posteriores).
   - `sendHomeRequest` mantiene una única llamada `POST /api/agent` sin programar variaciones ni desbloquear audio; cuando `OPENROUTER_API_KEY` está vacía usa directamente el generador integrado en ~46–54 ms, y cuando está definida ejerce la ruta gratuita con fallback inmediato en 429/timeout. Vuelta atrás documentada: vaciar `OPENROUTER_API_KEY` o `MUSIC_AGENT_PIPELINE=legacy`.

3. **Synplant Garden (`GardenRadialControl` + `SynplantGarden.tsx` + `src/lib/synplant/`):**
   - `SynplantGarden.tsx` monta `GardenRadialControl` de WorkBuddy conectando `start / move / end / cancel` (`branch: 0..11`, `radius: 0..1`, `fine`, `pointer`) a `evolveBranchGenome` (determinista, retorno exacto a la semilla en `0` y parámetros idénticos al volver al mismo radio) y a `GardenAuditionEngine` (`listening` confirmado por el motor).
   - Verificado sobre la compilación de producción integrada tanto en ratón (`1440×900`) como en emulación táctil (`390×844`), más el flujo completo de `Patches`, `Grow`, `DNA`, `Genopatch` (`plucked-bass-fixture.wav` + 4 propuestas en `C2`) y `Perform`.

## Estado de compilación y tipos

- Base de referencia: `9250623da4a5c4ef643efe6899ea5483c1a219b3` más el árbol integrado actual.
- `npm run lint` → **0 errores, 0 avisos**.
- `npx tsc --noEmit` → **0 errores** (`tsconfig.json` excluye `scratch/` para aislar sondas temporales no versionadas).
- `npm run build` → **OK** (8 rutas compiladas en Next.js 16.0.10).
