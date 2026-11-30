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

**C1, edición multipista local:** con un Studio de desarrollo ya abierto en bucle local, ejecutar `node --import tsx tools/test-studio-audio-browser.mjs http://127.0.0.1:3000 --multi-patch`. En Chromium fresco, el chat preparó bajo y batería sin cambiar las pistas ni la revisión; Apply incrementó la revisión una vez y Undo restauró las cinco pistas en un solo paso. La CLI también preparó un lote en el snapshot exportado y Code lo importó para revisión sin iniciar el transporte. La prueba de MCP usa un cliente local por stdio, no un IDE real ni el relé alojado.

Usa una sesión desechable con cinco pistas de prueba. No ejecutes esto sobre una sesión musical activa. La prueba conjunta vive en `tools/test-studio-joined-bass.ts`, con pruebas en `test_studio_joined_bass.ts`:

```sh
node --import tsx --test test_studio_joined_bass.ts
```

La prueba incluida comprueba el recorrido por HTTP contra el broker local, con un navegador simulado que usa el registro real de comandos. Cuando estén los dos commits, invoca `runJoinedBassAcceptance({ client, browser })` por separado para HTTP y MCP, siempre sobre una sesión nueva. El adaptador `client` de Zocde lee la revisión, envía un borrador para el bajo y consulta `staged`; el adaptador `browser` comprueba que el borrador coincide con la propuesta y que todavía no se aplicó. Solo entonces pulsa **Apply draft** en el navegador emparejado con el servidor de Antigravity. Se comprueba desde ambos lados que el bajo es el único cambio y que la revisión subió una vez. **Undo** debe restaurar literalmente las cinco pistas y elevar la revisión otra vez. `staged` nunca cuenta como aplicado.

No pongas las credenciales de la sesión en el informe. Pasar la prueba local no acredita un despliegue ni una conexión a Netlify.

### Adaptadores para la prueba conjunta

`npm run test:studio-joined` valida los adaptadores con un broker de bucle local y controles de prueba. No usa una instancia pública ni acredita la nueva conexión.

Para integrar los dos entregables, arranca el servidor de Antigravity con un almacén desechable y el origen exacto de Studio permitido. Inicia Studio en desarrollo con `NEXT_PUBLIC_AETHER_QA_HOSTED_PAIRING_ORIGIN` apuntando al **origen, no a la ruta**, por ejemplo `http://127.0.0.1:43762`. Este ajuste solo acepta la dirección IPv4 de bucle local y solo en desarrollo. El panel de emparejamiento sigue requiriendo consentimiento y código de un solo uso, y en este modo solo comparte las cinco pistas y la revisión. La compilación de producción no usa el ajuste.

Usa `runJoinedBassTransports({ openFixture })` de `tools/test-studio-joined-transports.ts` para ejecutar **primero HTTP y después MCP**, cada uno con un proyecto desechable, un emparejamiento nuevo y un cierre que revoque su acceso. En `openFixture`, conecta el cliente de Zocde con `adaptJoinedBassHttp` o `adaptJoinedBassMcp` de `tools/studio-joined-client-adapters.ts`. Conecta `createJoinedBassBrowserAdapter(createJoinedCodeHarness(...))` al controlador local de Chromium: su puerto lee el DOM, hace clic nativo y observa las descargas de **Export snapshot**. No leas el estado interno de React ni escribas el proyecto desde el IDE. Si los dos lados todavía discrepan en el formato, corrige el contrato en su rama; el adaptador no debe convertir una forma antigua en un resultado válido.

Para repetir la ejecución real en Chromium, inicia el servidor de Antigravity y configura Studio con el mismo origen tal como se describe arriba. En PowerShell, desde la carpeta de Studio:

```powershell
$env:AETHER_QA_JOINED_RELAY_ORIGIN = 'http://127.0.0.1:43762'
$env:AETHER_QA_JOINED_CLIENTS_CHECKOUT = (Get-Location).Path
foreach ($transporte in @('http', 'mcp')) {
    $env:AETHER_QA_JOINED_TRANSPORT = $transporte
    node --import tsx tools/test-studio-audio-browser.mjs http://127.0.0.1:3000
}
```

El informe distingue `joined` (flujo desde lectura de instantánea hasta Undo), `bassRead` (operación dedicada de lectura del bajo) y `disconnect` (revocación confirmada por el navegador). Una incompatibilidad en cualquiera de los tres produce código de salida distinto de cero.

El harness crea un bajo no vacío en Code antes de emparejar, sin iniciar la reproducción. Con los commits de cierre, añade `$env:AETHER_QA_ASSERT_HOSTED_APPLIED = '1'` para la comprobación estricta de MCP: la herramienta debe devolver `false` después de `staged`, `true` después de que se publique el bajo aprobado y antes de Undo. Esto no añade un campo `applied` al recibo HTTP v1. Para repetir la prueba de la ruta del mismo origen, activa la ruta con `AETHER_HOSTED_PAIRING=1` y los orígenes autorizados según la entrega del servidor, y usa el origen exacto de Studio como `AETHER_QA_JOINED_RELAY_ORIGIN`.

Resultado de la ronda 3 con servidor `d526a6d` y cliente `3cf8b5a`, integrados en `93bfae3`: **HTTP pasó** y **MCP pasó** en sesiones separadas de Chromium contra el servidor local real. La lectura dedicada del bajo coincidió con la instantánea. `staged` dejó intactas las cinco pistas y la revisión; **Apply** cambió solo el bajo (`1 → 2`), **Undo** restauró las cinco pistas (`2 → 3`) y la revocación se confirmó en ambos recorridos. Es la aceptación por revisión y fuente, no por el indicador derivado MCP: en `3cf8b5a` ese indicador aún devuelve `false` tras Apply. Queda repetir con los commits de cierre para comprobar ese indicador y la ruta del mismo origen. No se probaron auriculares físicos, Netlify ni IDE reales.

### Ronda 3, parte A: ruta del mismo origen

En desarrollo, arranca Studio en `http://127.0.0.1:3000` con `AETHER_HOSTED_PAIRING=1` y `AETHER_HOSTED_PAIRING_ORIGINS=http://127.0.0.1:3000`. No configures `NEXT_PUBLIC_AETHER_QA_HOSTED_PAIRING_ORIGIN` ni arranques el broker separado para esta prueba. Para aislar sesiones, puedes apuntar `AETHER_HOSTED_PAIRING_STORE_PATH` a un archivo de pruebas nuevo fuera del repositorio.

En otra terminal, desde la carpeta integrada, ejecuta:

```powershell
$env:AETHER_QA_JOINED_TRANSPORT = 'http'
$env:AETHER_QA_JOINED_RELAY_ORIGIN = ''  # Usar el mismo origen de Studio.
$env:AETHER_QA_JOINED_CLIENTS_CHECKOUT = (Get-Location).Path
node --import tsx tools/test-studio-audio-browser.mjs http://127.0.0.1:3000
```

Con el servidor `00ee1f1` integrado en `808fb28` y el cliente HTTP `3cf8b5a`, Chromium confirmó `pairingRoute: "same_origin"`, lectura del bajo, Apply y Undo (`1 → 2 → 3`) y revocación. El arnés comprueba los POST del navegador a `pair/start`, `sync` y `revoke` y bloquea las rutas de proveedor. El indicador `applied` de MCP se reserva para la parte B.

Con `AETHER_HOSTED_PAIRING=0`, `capabilities` respondió `disabled`, `POST /api/studio/v1/pair/start` devolvió `404 not_found` y no se creó el almacén de pruebas. El broker local siguió funcionando: `AETHER_QA_PAIRING=1` en `tools/test-studio-mixer-browser.mjs` verificó revisión, Apply, Undo y revocación sin arrancar audio.

### Ronda 3, parte B: HTTP y MCP estrictos

Con Studio iniciado en el modo del mismo origen anterior, repite la aceptación con un perfil y una sesión nuevos por transporte. El arnés usa `redeem` en HTTP y `hosted_pair_redeem` en MCP; verifica que el canje devuelve solo metadatos, sin mostrar la credencial en la respuesta de la herramienta. Comprueba `applied:false` después de recibir `staged` y `applied:true` tras publicar el bajo aprobado, antes de Undo. En HTTP se consulta el indicador derivado del cliente; el recibo v1 no contiene ese campo.

```powershell
$origin = 'http://127.0.0.1:3000'
$env:AETHER_QA_JOINED_RELAY_ORIGIN = ''
$env:AETHER_QA_JOINED_CLIENTS_CHECKOUT = (Get-Location).Path
$env:AETHER_QA_ASSERT_HOSTED_APPLIED = '1'
foreach ($transporte in @('http', 'mcp')) {
    $env:AETHER_QA_JOINED_TRANSPORT = $transporte
    node --import tsx tools/test-studio-audio-browser.mjs $origin
    if ($LASTEXITCODE -ne 0) { throw "Falló la aceptación de $transporte" }
}
$env:STUDIO_HOSTED_LIVE_URL = $origin
$env:STUDIO_HOSTED_LIVE_ORIGIN = $origin
node --test tools/studio-hosted/tests/live.test.mjs
```

Resultado con servidor `00ee1f1` y cliente `11988b2`, integrados en `d6c6343`: HTTP pasó en Chromium por el mismo origen, con lectura dedicada del bajo, `staged` sin cambios, Apply solo al bajo, Undo de las cinco pistas (`1 → 2 → 3`) y revocación. La suite en vivo obtuvo 4/4. MCP se emparejó con `hosted_pair_redeem` sin devolver la credencial y pasó la lectura del bajo; en modo estricto **falló en `publish_apply`**: devolvió `false` antes de Apply, pero siguió devolviendo `false` después de publicar la revisión 2 con la pista correcta.

En una sesión nueva, el flujo MCP normal (`AETHER_QA_ASSERT_HOSTED_APPLIED=0`) confirmó Apply, Undo de las cinco pistas y revocación. Eso confirma la edición, no el indicador `applied`.

**Resultado final:** la corrección `9f70255` (merge `077764f`) compara la fuente normalizada, incluidos pares generados por el parser de Studio. Por ejemplo, Code almacena `note("e2 g2").s("triangle")` como `expr:note(m("e2 g2")).s("triangle")`. En Chromium HTTP y MCP dieron `[false,true]` en sesiones nuevas, Apply cambió solo el bajo, Undo restauró las cinco pistas (`1 → 2 → 3`) y se confirmó la revocación en ambos recorridos. La suite en vivo del mismo origen pasó 4/4.

### Postgres: comprobación local de la build de producción

Ejecuta `npm run build` y después `npm run test:studio-hosted-production`. La prueba inicia dos instancias temporales de Next en loopback con las variables de base de datos vacías: comprueba `404 not_found` con el flag apagado y `503 storage_unavailable` con el flag encendido. También verifica el estado anunciado por `/api/studio/capabilities` y que las trazas y los artefactos de producción no incluyan PGlite.

Esta prueba no ejecuta migraciones ni conecta con Neon o Netlify. `enabled` en discovery indica que el flag está activo, no que el almacén esté listo. La suite `npm run test:studio-hosted-pairing` cubre el almacén con PGlite y el límite por cliente de `650c00f`; falta validarlo con Neon real.

Con el emparejamiento alojado habilitado en producción, la ruta responde `503 storage_unavailable` si falta `AETHER_HOSTED_PAIRING_RATE_KEY_SECRET` o si es demasiado corta.

### Ronda 4: transporte remoto autorizado

En **Code → Connect an IDE**, el permiso **Allow playback control** viene apagado y se vuelve a pedir al crear cada sesión. El músico desbloquea el audio con **Start audio** en Studio; ni emparejar ni recibir un comando desbloquean el motor. Tanto Play/Stop locales como Start/Stop remotos usan el mismo registro del transporte. Un Stop local puede desarmar el transporte aunque el contexto esté suspendido.

Un acuse `scheduled` no prueba que haya sonado. El navegador solo entrega la acción al transporte tras una respuesta aceptada para ese comando y vuelve a verificar el plazo durante la preparación de audio. Sin contexto activo, el navegador rechaza la orden y no la reintenta al desbloquear. La lista de acciones muestra hora y resultado sin credenciales. Desconectar quita autoridad al instante en el navegador; la revocación en el servidor se confirma por separado. Volver al Hub desmonta el panel y revoca la sesión de Code.

Para repetir contra un servidor v1.1 real del mismo origen, arranca Studio en desarrollo como en parte A, mantén bloqueadas conexiones a proveedores y ejecuta:

```powershell
$env:AETHER_QA_PERFORM = '1'
node --import tsx tools/test-studio-audio-browser.mjs http://127.0.0.1:3000
```

La aceptación usa una sesión desechable, genera una pista de bajo local y mide el máster de Chromium. No acredita una salida de auriculares física, un IDE real ni un despliegue en Netlify.

Con `AETHER_QA_PERFORM=local`, el mismo arnés aísla Play y Stop locales sin emparejar. Chromium midió un pico del máster de `−120 dBFS` antes de Play, `−16.49 dBFS` con el bajo reproduciéndose y `−120 dBFS` tras Stop. También comprobó la transición de estado visible. El reloj de Strudel tiene prioridad sobre `window.scheduler`, el planificador de tareas nativo del navegador.

**Ruta real del mismo origen:** `4ffa414` (merge `bf43f5c`). La casilla inicial quedó desmarcada; un cliente sin `perform` recibió `403 insufficient_scope`. Con permiso, el audio bloqueado dio `user_action_required` y siguió mudo tras el desbloqueo. Start produjo `−16.49 dBFS` y Stop volvió a `−120 dBFS`; también se midieron `−120 dBFS` al reconectar después del TTL y tras revocar con Start en cola. Las cinco pistas y la revisión 1 quedaron intactas.

Sobre esa misma integración, la regresión v1 repitió HTTP y MCP estrictos en sesiones nuevas con `[false,true]`, Undo y revocación. La suite en vivo v1 pasó 4/4 y la publicación de discovery/OpenAPI se comprobó por HTTP local (7/7).

**Endurecimiento previo a preview (cerrado localmente en `f76d97a`, merge `91d9807`):** `src/lib/studio/hosted/README.md` documenta explícitamente `401 unauthorized` tras revocar la sesión frente a `200` con `commandAckResult.accepted: false` para un acuse inválido o tardío en una sesión aún autorizada; todas las búsquedas por ID en `service.ts` y `fileStore.ts` usan `Object.hasOwn` (claves de prototipo como `toString`/`constructor` no colisionan, cubierto en `test_studio_hosted_v12.ts`); y los callbacks de mutación y lecturas reevalúan `this.now()` para rechazar sesiones o comandos vencidos durante escrituras lentas en Postgres/PGlite. La validación con Neon real en la nube sigue siendo una puerta del dueño.

### Ronda 5: DJ y carriles del navegador

**Batería de la rama integradora antes de recibir los hashes externos:** Studio 122 OK + 1 omitida; joined 41/41 (incluye el DJ con simulador); clientes alojados 55 OK + 4 omitidas sin URL live; pairing 37 OK + 1 omitida (PGlite no prueba dos procesos). Pasaron también calidad musical, medición PCM a 44,1/48 kHz, routing, validador 64/64, lint y build. Repetir la batería tras las fusiones. No se probó Neon, preview pública, IDE real, ni hardware de audio.

En una segunda ejecución de Chromium se verificó además la secuencia de comandos del chat, incluido el aviso de cancelación y la indicación para exportar desde el panel, sin llamadas al modelo. Se repitieron el fundido de 16 s, aislamiento digital y Stop sin rearranque.

La prueba nativa (`e2514e2`, arnés `16b924a`) midió en Chromium un fundido de 16 s, «Extended» en A y «Drama» en B. Los picos de A/B fueron −34/−120 dBFS antes del fundido, −3,1/−14,4 durante el solape y −120/−2,8 después. El WAV estéreo a 48 kHz tenía señal en las tres ventanas. En una toma separada el cue tuvo señal y el máximo absoluto del máster PCM16 fue **0**. Tras Stop a mitad de otro fundido, 91 observaciones hasta después del fin previsto dieron un máximo de −120 dBFS y ningún nuevo arranque. El selector de auriculares era simulado; el WAV y el grafo de audio no.

Para repetir la mezcla en un Studio local: `node tools/test-studio-dj-set-browser.mjs http://127.0.0.1:3000 --perform`. Desde el chat: `/dj list` → `/dj load demo` → abrir DJ y **Load planned decks** → `/dj grids`. Marca los dos primeros tiempos verificados con `/dj grid A <segundos>` y `/dj grid B <segundos>`, aprobando cada borrador con **Apply deck edits**; el cero de la prueba solo es un marcador de fixture. Usa `/dj cue B`; si aún no existe cue 1, revisa y aprueba su posición, y repite el comando para prepararlo. Arma la grabación con el botón local. Sigue con `/dj play A`, `/dj preview`, `/dj perform` y `/dj stop`. Detén la grabación y descarga WAV, hoja de cues y proyecto JSON. El proyecto guarda referencias y créditos, no grabaciones; un fichero local requiere volver a vincularlo.

**IDE, resultados verificados contra el servidor v1.2 real (`00d0b94` y `39f57f6`).** El navegador (`adcb2a8`) probó primero con relé simulado los permisos, revisión antes de cargar, TTL, acuse antes de ejecutar y estado terminal al terminar o cancelar. Sobre la integración completa (`A1–A3` `4de9146`, `D4` `e686d9f`, `C4–C6` `1900d90`, `ef37da0`, `C1b` `00d0b94` y `C3` `39f57f6`), se verificaron en perfiles frescos de Chromium contra el servidor Next.js real del mismo origen (`AETHER_HOSTED_PAIRING=1`):

- **Carriles, multipista y rango (`tools/test-studio-hosted-v12-browser.mjs`):** con `http`, `mcp` (stdio, 12 herramientas) y `hosted-mcp` (`/api/studio/v1/mcp`, 13 herramientas) pasaron `409 <lane>_unavailable` sin compartir, lectura y propuesta `pending → staged → Apply → Undo` en `arrangement`, `ssnn`, `voice` y `mixer`, borrador multipista alojado `C1b` (`applied: false → true → false`, cinco pistas restauradas), borrador de rango alojado `A4/C12/D9` (`409 range_conflict`, `422 invalid_draft` con `diagnostics` etiquetados con `trackId`, `staged → Apply → Undo` byte-exacto con `applied: false → true → false`), cero workers de SSNN / micrófono / desbloqueo de audio / llamadas a modelo, y revocación inmediata (`401 unauthorized` en HTTP/stdio MCP y `404 mcp_session_not_found` en Streamable HTTP). En modo `--mock-diagnostics`, Chromium verificó recibos `rejected` con `diagnostics` acotados para pista individual, multipista (`trackId`) y rango (`trackId: "bass"`), y la suite en vivo `tools/studio-hosted/tests/live.test.mjs` pasó `5/5` contra el servidor real del mismo origen.
- **Escenario DJ conjunto (`tools/fixtures/joined-dj-demo.json`):** `node --import tsx tools/test-studio-audio-browser.mjs http://127.0.0.1:3188 --joined-dj` pasó en sesiones separadas de Chromium para `http`, `AETHER_QA_JOINED_DJ_TRANSPORT=mcp` y `AETHER_QA_JOINED_DJ_TRANSPORT=hosted-mcp`: propuesta pendiente, las dos asignaciones aprobadas localmente, `play` A tras desbloquear DJ audio, un único fundido de 8 compases `scheduled → completed` (`crossfader === 1`), `stop`, cinco pistas de Strudel intactas y revocación confirmada.
- **Telemetría del mixer (`ef37da0`):** verificado en `test_studio_hosted_v12.ts` sobre archivo y PGlite que los cambios de `mixer.levels` en la misma revisión no disparan `409 revision_conflict`, mientras que mutar controles reales (`bpm`, etc.) sin subir `mixer.revision` sigue rechazándose con `409`. Siguen aparte Neon en la nube, preview de Netlify, IDE gráfico real y firma humana con auriculares físicos.

**Pendiente del dueño, por orden:**

1. En una preview separada, aplicar los interruptores y la vuelta atrás de `docs/STUDIO_SWITCHES.md` de Qoder tras su integración. Ejecutar la comprobación previa de Antigravity; solo avanzar si pasa y el origen coincide exactamente. Nunca pegar credenciales en la salida de las pruebas.
2. Con dos IDE reales y sesiones nuevas, conceder lectura/borradores, comprobar que no hay reproducción implícita y probar por separado el permiso de ejecución después de desbloquear el audio. Comprobar también revocación y rechazo sin permiso.
3. Hacer la [prueba de auriculares físicos](#comprobar-los-auriculares-reales), escuchar la transición completa y el WAV exportado. Anotar navegador, dispositivo, clics, saturación y si se oye la preescucha. Solo el músico firma esta prueba.
