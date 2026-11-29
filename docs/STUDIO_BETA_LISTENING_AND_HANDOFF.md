# Pruebas de escucha DJ e integración del bajo

## Escuchar la mezcla demo

La toma usa **Extended** en A y **Drama** en B, ambos de Tricks & Traps (CC0). Studio graba su propio máster durante un fundido aprobado de ocho compases. El WAV permite evaluar el cruce; las marcas de prueba no certifican los primeros tiempos musicales de los temas. La descripción de las fuentes y el crédito quedan en [el manifiesto de las pistas](../public/dj-demo/README.md) y la hoja de cues.

La [toma de referencia compartida](fixtures/studio-dj-listening/README.md) incluye el WAV, la hoja de cues, el WAV de control y las mediciones.

Para repetir la toma, inicia Studio local con `npm run dev`. En otra terminal, con Node 22+ y un navegador Chromium instalado:

```sh
node tools/test-studio-dj-browser.mjs http://127.0.0.1:3000 --save-listening
```

El comando prueba el DJ sin llamadas a proveedores y crea una carpeta nueva `scratch/studio-dj-listening-*` solo si la prueba pasa. No pisa tomas anteriores. El comando normal `studio test browser dj-audio` no conserva archivos.

- `demo-mix.wav`: toma estéreo de A a B. Empieza a volumen bajo y escucha el principio, el cruce y el tramo final.
- `demo-cue-sheet.json`: fuentes, créditos, marcas de reproducción y posiciones del fader.
- `cue-only-master.wav`: control separado con los decks en pausa. Se detectó el tono en la preescucha **simulada**, pero el archivo del máster debe sonar en silencio.
- `measurements.json`: duración, puntos de escucha y medidas del navegador. `physicalHeadphonesVerified: false` queda sin cambiar: la comprobación física es aparte.

## Comprobar los auriculares reales

Necesitas dos salidas que el sistema reconozca como dispositivos distintos, por ejemplo altavoces como salida predeterminada y auriculares USB como segunda salida. Empieza a volumen bajo, con los altavoces conectados y audibles: silenciarlos invalidaría la comparación. Abre `/dj` en `localhost` o HTTPS.

1. Pulsa **Load demo decks**. Deja A y B en pausa y para los pads. En **Headphone cue**, pulsa **Choose headphones** y elige la segunda salida.
2. Pulsa **Start recording** y espera a que aparezca **Stop recording**. Pulsa **Test cue**. El pitido debe sonar **solo en los auriculares**, no por los altavoces. **DJ peak** debe mostrar `Silent`. Marca **I hear the test only in my headphones** solo si lo verificaste.
3. Deja A en pausa y pon el crossfader totalmente del lado A. Reproduce **Drama** en B, pulsa **Cue B** y espera unos segundos. Debes oír Drama en los auriculares, sin señal en los altavoces ni en **DJ peak**.
4. Pulsa **Turn cue off** y lleva el crossfader a B: ahora Drama debe salir por los altavoces. Pulsa **Stop recording**, descarga el WAV y reprodúcelo con la preescucha apagada. El primer tramo no debe contener el pitido ni Drama; el último debe contener Drama. Es el control de que sí grabaste el máster correcto.

Anota navegador, sistema, tipo de salida y tres resultados: **pitido solo en auriculares**, **Drama solo en auriculares antes de mover el fader**, y **WAV silencioso al inicio / audible al final**. Si el navegador no ofrece una segunda salida, deja el resultado como **no disponible**. Si hay fuga, conserva ese WAV y su hoja de cues e indica en qué paso apareció. Esta prueba no se declara aprobada hasta hacerla físicamente.

## Probar IDE → borrador → navegador → deshacer

Usa una sesión desechable con cinco pistas de prueba. No ejecutes esto sobre una sesión musical activa. La prueba conjunta vive en `tools/test-studio-joined-bass.ts`, con pruebas en `test_studio_joined_bass.ts`:

```sh
node --import tsx --test test_studio_joined_bass.ts
```

La prueba incluida comprueba el recorrido por HTTP contra el broker local, con un navegador simulado que usa el registro real de comandos. Cuando estén los dos commits, invoca `runJoinedBassAcceptance({ client, browser })` por separado para HTTP y MCP, siempre sobre una sesión nueva. El adaptador `client` de Zocde lee la revisión, envía un borrador para el bajo y consulta `staged`; el adaptador `browser` comprueba que el borrador coincide con la propuesta y que todavía no se aplicó. Solo entonces pulsa **Apply draft** en el navegador emparejado con el servidor de Antigravity. Se comprueba desde ambos lados que el bajo es el único cambio y que la revisión subió una vez. **Undo** debe restaurar literalmente las cinco pistas y elevar la revisión otra vez. `staged` nunca cuenta como aplicado.

No pongas las credenciales de la sesión en el informe. El resultado contra el servidor hospedado queda **pendiente** hasta recibir e integrar ambos cambios; pasar la prueba local no lo sustituye.
