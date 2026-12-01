# Handoff WorkBuddy → Codex / Antigravity · Inicio y Garden

Entrega de WB-1 a WB-3. Revisión probada: `9250623` más el árbol de trabajo local sin commitear. No se han tocado `SonicInterface.tsx`, las rutas, `SynplantGarden.tsx`, `src/lib/synplant/` ni `src/lib/music-agent/`.

## Archivos entregados

| Archivo | Contenido |
|---|---|
| `src/components/homeGardenContracts.ts` | Tipos compartidos, datos de ejemplo, geometría radial y máquina de eventos. Sin React ni DOM. |
| `src/components/HomeRequestPanel.tsx` | Panel de Inicio: surco de disco, petición musical, conversación, resultado, aviso y acciones. |
| `src/components/HomeRequestPanel.module.css` | Estilos propios del panel. |
| `src/components/GardenRadialControl.tsx` | Control radial: semilla, 12 ramas, selección, radio, modo fino y gestos. |
| `src/components/GardenRadialControl.module.css` | Estilos propios del control. |
| `test_workbuddy_home_garden.ts` | 7 pruebas de contrato, geometría, aviso y orden de eventos. |

## Para Codex · montaje de Inicio

```tsx
import { HomeRequestPanel } from '@/components/HomeRequestPanel';
import {
  HOME_EXAMPLE_PROMPT, HOME_SAMPLE_MESSAGES, HOME_SAMPLE_RESULT,
  type HomeMusicResult, type HomeResult,
} from '@/components/homeGardenContracts';
import type { StudioChatMessage } from '@/components/StudioChatDock';
```

`HomeMusicResult` tiene exactamente la forma que ya usa `StudioPresentation`: `source` (obligatorio), `bpm`, `thought`, `body`, `label`, `id`, `prompt`, `notice` y `prepareAudio?: () => Promise<void> | void`. `HomeResult` es un alias. `HomeTake = HomeMusicResult & { prompt: string }` sigue siendo válido.

Props:

```ts
interface HomeRequestPanelProps {
  messages: StudioChatMessage[];
  draft: string;
  onDraftChange: (text: string) => void;
  onSubmitRequest: (prompt: string) => void;
  onPlay: (result: HomeResult) => void;
  onStop: (result: HomeResult) => void;
  onSeeCode: (source: string, result: HomeResult) => void;
  onRetry?: () => void;
  busy?: boolean;
  error?: string | null;
  result?: HomeResult | null;
  playing?: boolean;
  usedBuiltInGenerator?: boolean;
  examplePrompt?: string;   // por defecto "Make a dusty 90 BPM beat"
  inputId?: string;         // por defecto "home-music-request"
  className?: string;
}
```

Datos de ejemplo: `HOME_EXAMPLE_PROMPT`, `HOME_SAMPLE_MESSAGES`, `HOME_SAMPLE_RESULT` y `HOME_SOURCE_FIXTURE` (incluye línea vacía, comentario y espacios finales para la comprobación carácter por carácter).

Montaje:

1. Sustituir el bloque de presentación de `StudioPresentation` por `<HomeRequestPanel .../>` dentro del `<main className="wb-intro" data-testid="studio-presentation">`, pasando el chat existente como `messages`.
2. Conectar `onSubmitRequest` al envío único, `onPlay`/`onStop` a `prepareAudio` + `updateAudioLayer`, y `onSeeCode(source, result)` al editor de la sala correcta. El panel entrega `result.source` sin recortar ni reformatear; conserva saltos de línea y espacios finales.
3. `onDraftChange('')` se llama después de enviar. Los estados se derivan de `busy`, `error` y `result`; `usedBuiltInGenerator` muestra el aviso «Made with the built-in generator.» junto al resultado sin tapar Play ni See code.
4. El panel no crea `AudioContext`, no toca el transporte y no navega. Componer, enviar y navegar dejan el audio en reposo hasta `onPlay`.

La suite `tools/test-studio-view-browser.mjs` ya espera `#home-music-request`, `[aria-label="Music result"] pre` con la fuente exacta, el aviso de generador integrado y los botones Play/Stop/See code. El panel entrega esos selectores y textos. Si se conserva el markup anterior de `StudioPresentation`, habrá botones duplicados: retirarlo al montar el componente.

## Para Antigravity · montaje de Garden

```tsx
import { GardenRadialControl } from '@/components/GardenRadialControl';
import {
  GARDEN_BRANCH_LABELS, GARDEN_BRANCH_COUNT, GARDEN_INNER_RATIO, GARDEN_TRAVEL_RATIO,
  radiusFromPoint, type GardenGesture,
} from '@/components/homeGardenContracts';
```

```ts
interface GardenRadialControlProps {
  branch?: number;             // 0–11
  radius?: number;             // 0–1, rama seleccionada
  radii?: readonly number[];   // radio de las demás ramas
  branchLabels?: readonly string[];
  fine?: boolean;              // si se omite, Shift y la chip Fine son locales
  listening?: boolean;         // lo confirma el motor; solo cambia el acento visual
  disabled?: boolean;
  onGesture: (gesture: GardenGesture) => void;
  onSelect?: (branch: number) => void;
  onFineChange?: (fine: boolean) => void;
  onSeed?: () => void;
  id?: string;
  className?: string;
}
```

Ya no existe la prop `size`: el tamaño lo decide el contenedor, como el resto del instrumento.

`GardenGesture = { type: 'start' | 'move' | 'end' | 'cancel'; branch: number; radius: number; fine: boolean; pointer: 'mouse' | 'touch' | 'pen' | 'keyboard' }`. La geometría es la del `BranchMap`: rama 0 arriba, 12 ramas cada 30°, anillo interior 27/200 y recorrido 40/200. `radiusFromPoint` devuelve el mismo valor al volver al mismo radio y cero al volver a la semilla.

**Aspecto:** el control no trae paleta propia. Renderiza las clases del propio Studio (`garden-map`, `garden-spokes`, `garden-guide`, `garden-axis`, `garden-growth`, `garden-tip`, `garden-note`, `garden-map-seed`) que ya define `instruments.css`, así que hereda el fondo de rejilla, el verde salvia, el ámbar de selección, el círculo «Seed» con el brote y el tamaño de las notas del diseño existente. El módulo CSS propio solo contiene la chip **Fine** y el acento de audición. Por eso el montaje debe quedar dentro de `.instrument` y `.garden-grow`; fuera de ahí no hay variables ni estilos de jardín.

Gestos: el puntero se sigue en `window` durante todo el arrastre (sin `setPointerCapture`, porque el navegador lo libera de forma impredecible y eso cerraba el gesto al instante). Un `pointerdown` emite `start` con la rama y el radio del punto tocado; cada `pointermove` emite `move`; `pointerup` emite `end` con el radio final, también si se suelta fuera del control; `pointercancel` emite `cancel`; la pérdida de captura emite `end` para que el motor nunca quede sosteniendo una nota. La rama queda bloqueada mientras dura el arrastre. Teclado: flechas cambian de rama, `+`/`-` cambian el radio 0,05 (0,01 en modo fino), `PageUp`/`PageDown` 0,2, `Home`/`End` 0/1, `Escape` cancela. El modo fino se activa con Shift o con la chip **Fine**; `aria-pressed` lo indica. En ratón la chip permanece oculta hasta pasar por encima o enfocar el mapa, porque Shift ya cubre ese caso; en táctil, donde no hay Shift, está siempre visible. `gestureTransition` garantiza un solo `start` y un solo terminal (`end` o `cancel`); el control y las pruebas usan la misma función. Las notas conservan el círculo de 29 px del diseño y amplían su zona táctil a 44 px con un pseudo-elemento; en móvil el propio Studio ya las agranda a 44 px.

Sugerencia de montaje: sustituir el `BranchMap` interno por este control dentro de la vista Grow, pasar `listening` desde el estado de audición del motor y mapear `onGesture` a la evolución determinista. El control no genera audio; la audición sigue siendo responsabilidad de Antigravity.

## Verificación realizada

- `npx tsx --test test_workbuddy_home_garden.ts` → 7/7 pruebas pasan.
- `npx tsx --test test_studio_garden.ts` → 10/10 (motor de Antigravity, sin regresiones por el cambio de gestos).
- `npx eslint` sobre los cinco archivos nuevos → sin errores. `npm run lint` sobre el repositorio → 0 errores, 1 aviso en `src/lib/synplant/genome.ts` (Antigravity).
- `node node_modules/typescript/bin/tsc --noEmit` → 0 errores en todo el árbol integrado. Codex ya montó `HomeRequestPanel` en `SonicInterface.tsx` y la comprobación de tipos pasa con ese montaje.
- WorkBuddy renderizó los componentes y sus estilos en Chromium a 1440 × 900 y 390 × 844. El marco del emulador informó 392 × 849. Las mediciones dieron cero botones por debajo de 44 px y cero desbordamientos horizontales. [Inicio vacío](design/studio-ui/verification/workbuddy/captures/home-empty-1440.png) · [Resultado de escritorio](design/studio-ui/verification/workbuddy/captures/home-ready-1440.png) · [Resultado móvil](design/studio-ui/verification/workbuddy/captures/home-ready-390.png) · [Error de escritorio](design/studio-ui/verification/workbuddy/captures/home-error-1440.png) · [Error móvil](design/studio-ui/verification/workbuddy/captures/home-error-390.png) · [Garden de escritorio](design/studio-ui/verification/workbuddy/captures/garden-1440.png) · [Garden móvil](design/studio-ui/verification/workbuddy/captures/garden-390.png)

## Verificación interactiva en navegador real

La prueba aislada montó los componentes React y sus CSS con esbuild y reprodujo los gestos en Chromium mediante CDP. Pasaron las nueve comprobaciones. [Registro de los eventos](design/studio-ui/verification/workbuddy/interactive-events.json)

| Comprobación | Resultado |
|---|---|
| `Enter` envía la petición multilínea exacta | `prompt` idéntico, incluidos los saltos de línea |
| La fuente exacta y el aviso del generador integrado se renderizan | `s("bd sd")   \n// keep this comment\n\nnote("c2 ~ eb2")` literal, aviso visible junto al resultado |
| Play, See code y Stop entregan la fuente exacta | `source` idéntica al resultado seleccionado en los tres eventos |
| Play y See code sobreviven a un error recuperable | ambos siguen presentes con `[role="alert"]` visible |
| Arrastre de ratón | `start`, cinco `move` y `end`; radios 0,25 → 0,5 → 1 → 0,5 → 0 → 0,25, todos con `branch: 3`, `pointer: 'mouse'`, `fine: false` |
| Modo fino | `+` mueve el radio 0,01 con Fine y 0,05 sin Fine, a igual tecla |
| Soltar fuera del control | emite `end` con el radio limitado, nunca se queda abierto |
| Táctil emulado a 390 × 844 | `start`, dos `move` y `cancel`; nunca `end`; todos con `pointer: 'touch'` |
| Objetivos táctiles | 0 botones por debajo de 44 px a 390 × 844 |

Las grabaciones de WorkBuddy documentan los eventos del componente visual. El vídeo del ratón tiene 20 fotogramas y muestra el indicador «Auditioning». El vídeo táctil tiene 12 fotogramas a 390 × 844. [Vídeo del ratón](design/studio-ui/verification/workbuddy/garden-pointer-drag.mp4) · [Vídeo táctil emulado](design/studio-ui/verification/workbuddy/garden-touch-drag.mp4) · [Fotograma de la rama D#](design/studio-ui/verification/workbuddy/garden-pointer-drag-poster.png) · [Captura táctil](design/studio-ui/verification/workbuddy/interactive-garden-touch-390.png) · [Captura del error recuperable](design/studio-ui/verification/workbuddy/interactive-home-error-1440.png)

## Corrección de gestos (2026-12-01)

El control usaba `setPointerCapture` y cerraba la captura perdida con `cancel`. En Chromium el navegador libera la captura justo después de establecerla, así que **cada arrastre terminaba en `cancel` al instante** y el motor nunca sostenía la nota durante el movimiento. Ahora el gesto se sigue en `window` durante toda su vida, la rama se bloquea mientras dura y solo existe un terminal (`end` o `cancel`). Verificado con las comprobaciones de arrastre, liberación fuera y táctil.

## Corrección visual (2026-12-01, segunda pasada)

La primera versión del control traía su propia paleta: fondo `#12171d`, nodos de 44 px y un pie con lectura y botón Fine. Visto junto al Studio real parecía otro producto, más oscuro y más pobre que el jardín que ya existía. El error fue montar el componente en una página suelta y juzgarlo ahí en vez de dentro de la vista Grow.

Lo que se cambió:

- El control ya no define colores. Renderiza las clases del propio Studio de `instruments.css` (`garden-map`, `garden-spokes`, `garden-guide`, `garden-axis`, `garden-growth`, `garden-tip`, `garden-note`, `garden-map-seed`), de modo que hereda el fondo de rejilla `#263138`, las guías salvia, el ámbar `#e8bd84` de la rama seleccionada y el círculo «Seed» con el brote. No hay una segunda paleta que mantener sincronizada.
- La semilla vuelve a ser el botón `Seed` con el icono `Sprout`, y las notas recuperan el círculo de 8,5 % del diseño, no los nodos de 44 px.
- El pie con lectura y la insignia «Auditioning» desaparecen: la lectura ya la da la fila «Selected branch» y el crecimiento lo muestra la barra «Branch growth» que el jardín ya tenía.
- La chip **Fine** queda en la esquina vacía del cuadro: oculta en ratón hasta pasar por encima o enfocar (Shift ya cubre el ajuste fino), siempre visible en táctil.
- El mapa se limita a `min(100%, 460px)`: `garden-map` se dimensiona con `100cqh`, que no resuelve dentro del contenedor `inline-size` que usa la vista Grow, y sin tope el mapa ocupaba todo el panel.

La comparación se hace ahora con las hojas de estilo reales del Studio cargadas y el mismo DOM que monta `SynplantGarden` (`.instrument` → `.garden-grow` → `.garden-map-well`), a 1440 × 900 y 390 × 844. El color del panel, del borde y del trazo seleccionado coinciden con los del jardín existente. [Vista de escritorio](design/studio-ui/verification/workbuddy/studio-garden-1440.png) · [Vista móvil](design/studio-ui/verification/workbuddy/studio-garden-390.png)

## Verificación integrada

- **Inicio y Code.** El candidato local `dbc1e00` pasó `node tools/test-studio-view-browser.mjs http://127.0.0.1:3119` en Chrome. Con respuestas musicales de prueba, **See code** conservó el texto exacto. **Review tracks in rack** y **Apply all tracks** conservaron el clip editado a mano. **Sync session to Playlist** lo reemplazó al pulsarlo. [Dos borradores](design/studio-ui/verification/home-chat-code/code-two-drafts.png) · [Revisión del rack](design/studio-ui/verification/home-chat-code/code-generated-rack-review.png) · [Playlist tras sincronizar](design/studio-ui/verification/home-chat-code/arrange-explicit-sync.png)
- **Audio de Garden.** Antigravity registró el sonido del motor al mantener y mover una rama con el ratón y con tacto emulado. Las mediciones muestran señal durante el gesto y su caída al finalizar la audición. [Grabación con ratón](fixtures/studio-garden-listening/ag2-grow-drag-mouse.wav) · [Grabación con tacto emulado](fixtures/studio-garden-listening/ag2-grow-drag-touch-emulated.wav) · [Mediciones de Antigravity](fixtures/studio-garden-listening/ag2-ag3-measurements.json) · [Comprobación integrada](design/studio-ui/verification/home-chat-integration/garden-held.json)

Codex registra la aceptación del conjunto y el estado de publicación en el [plan interno](STRUDELAI_HOME_CHAT_GARDEN_PLAN.md).
