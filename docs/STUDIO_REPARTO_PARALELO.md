# Reparto del trabajo: Antigravity, Qoder y Codex

**Base común publicada:** `ccc6294` en `origin/codex/browser-audio-pipeline`. Cada colaborador arranca desde ese commit en **su propio checkout**. No cambies de rama en la carpeta de otro colaborador: la de Codex tiene cambios locales de la beta de audio y notas ajenas sin commit. Este reparto no requiere subirlos primero.

La primera entrega conjunta es pequeña y comprobable: **un IDE autorizado lee el bajo, propone un cambio y el músico lo revisa en el navegador**. No incluye reproducción remota. Antigravity y Zocde pueden empezar en paralelo. Pasa a cada uno su encargo y el contrato común de abajo.

## Contrato común para trabajar en paralelo

Este es el contrato propuesto para el primer corte, **no una API ya desplegada**. Los nombres de herramientas, cargas y respuestas deben conservar la semántica del broker local (`src/lib/studio/pairing-http.ts` y `pairing.ts`). Para los clientes, prefijo propuesto: `/api/studio/v1`.

| Operación | Contrato mínimo |
| --- | --- |
| Leer | `GET /sessions/{sessionId}/project` con permiso `read`. Devuelve la instantánea autorizada y su revisión. |
| Proponer | `POST /sessions/{sessionId}/drafts` con permiso `draft`. Ejemplo: `{"requestId":"bass-01","trackId":"bass","baseRevision":3,"source":"note(\"e2 g2\").s(\"triangle\")"}`. Devuelve `pending`; no cambia el bajo ni el transporte. |
| Consultar | `GET /sessions/{sessionId}/requests/{requestId}`. El navegador puede confirmar `staged` o `rejected`; una solicitud caducada puede ser `expired`. **`staged` no significa `applied`**. Tras la aprobación manual, se verifica la nueva revisión con otra lectura. |

Usar el sobre `{ok:true,result:…}` / `{ok:false,error:{code,message}}`. Ambas ramas deben probar el mismo ejemplo: revisión 3, reintento idéntico sin duplicado, mismo ID con otro contenido → `409 request_conflict`, revisión antigua con un ID nuevo → `409 revision_conflict`. Añadir `401` para credencial inválida/revocada y `403` para permiso insuficiente. No poner tokens en ejemplos, URLs ni logs. Si algún lado necesita cambiar el contrato, comunicarlo antes de modificarlo unilateralmente.

## Encargo para Antigravity — servidor y sesiones (T05)

> Trabaja desde `ccc6294` en una rama separada, sugerida `codex/antigravity-hosted-pairing`. Implementa el lado servidor del contrato: emparejamiento de un solo uso, separación entre navegador propietario y cliente IDE, permisos `read`/`draft`, caducidad, revocación y recepción del acuse del navegador. Entrega el manejador HTTP y la interfaz de almacenamiento en archivos nuevos bajo `src/lib/studio/hosted/`, con pruebas propias. Mantén intacto el broker local. No publiques rutas activas por defecto.

**Entrega verificable:** probar con dos proyectos que una sesión no lee ni modifica la otra. Reiniciar el servicio sobre el mismo almacén de prueba y comprobar que se conservan la revisión y la deduplicación. Un almacén en memoria no acredita esta prueba; una base local de pruebas tampoco acredita durabilidad en Netlify. Devuelve el commit o parche, el comando de prueba y qué falta para conectar un almacén real. No contratar servicios, crear credenciales ni desplegar.

## Encargo para Zocde — clientes y compatibilidad IDE (T06)

> Trabaja desde `ccc6294` en otra rama, sugerida `codex/zocde-hosted-clients`. Implementa el cliente HTTP y el adaptador MCP para leer el bajo, proponer el borrador y consultar su estado. Usa archivos nuevos bajo `tools/studio-hosted/`, pruebas propias y ejemplos de configuración sin secretos. Arranca con un transporte simulado e inyectable que implemente el contrato común: no esperes a que exista el servidor de Antigravity. Reutiliza los esquemas del proyecto y no dupliques el broker ni cambies el CLI/MCP local.

**Entrega verificable:** ejecutar la misma propuesta desde un cliente HTTP sin MCP y desde el SDK MCP; comprobar igualdad de resultados y distinguir falta de permiso, conflicto, expiración y servidor desconectado. Si el transporte usa credenciales, enviarlas solo al origen HTTPS configurado, nunca tras una redirección. Entrega instrucciones reproducibles para dos IDE y una tabla que distinga **probado contra simulador**, **probado contra servidor** y **probado en el IDE real**. Una configuración escrita no es una prueba ejecutada. Devuelve commit o parche y comandos de prueba.

## Encargo para Codex — beta e integración (T01–T04, T07–T11)

- Guía para reproducir las capturas, verificar auriculares físicos y repetir la aceptación del bajo: [Pruebas de escucha DJ e integración](STUDIO_BETA_LISTENING_AND_HANDOFF.md).
- Mientras los otros dos trabajan: conservar los avances locales, cerrar las comprobaciones pendientes de la beta y registrar por separado medición de audio y escucha humana. La edición `hi → rock → último compás del bajo` y el WAV de ocho compases ya pasaron en Chromium; repetirlos si cambia la ruta de audio. La salida física de auriculares sigue pendiente de una persona con el equipo.
- Codex es el único que modifica los puntos compartidos de integración: registro de comandos, descubrimiento/OpenAPI, entradas del CLI/MCP existentes, panel de emparejamiento, `package.json`/lockfile y plan general. Si otra rama necesita una dependencia o una modificación ahí, que indique exactamente cuál.
- Integrar primero el servidor, luego ejecutar las pruebas de Zocde **contra ese servidor**. Conectar el panel del navegador y comprobar que la aprobación cambia solo el bajo, una vez, y que `undo` lo revierte. Después migrar los controles restantes de T07 por espacio; no dar acceso remoto implícito al micrófono, ejecución de SSNN, archivos ni exportación.
- Para cerrar T05/T06 faltan la prueba en una *preview* con dos IDE reales y un cliente HTTP, revocación y reinicio en el entorno alojado. Antes de aprovisionar o desplegar, acordar con Carlos almacenamiento, cuotas y retención. `main` y producción quedan fuera de este reparto.

## Siguiente ronda: conectar las dos primeras entregas

Las ramas de servidor (`codex/antigravity-hosted-pairing`) y cliente (`codex/zocde-hosted-clients`) tienen ya sus primeras entregas. Cada agente sigue en su propia rama; no necesita volver a crearla ni esperar a que se fusione la otra.

- **Antigravity:** prepara un arranque local de pruebas del manejador HTTP real con el almacén temporal y documenta cómo iniciar el emparejamiento, sincronizar el navegador y revocar. No actives las rutas en Netlify en este paso.
- **Zocde:** ajusta cliente HTTP, MCP y simulador al contrato del servidor: `tracks.bass` es texto, los códigos son `request_conflict`, `revision_conflict`, `unauthorized` y `insufficient_scope`, y los estados de propuesta son `pending`, `staged`, `rejected` y `expired`. Confirma la aplicación leyendo la nueva revisión, no buscando un estado `applied`. Empieza contra el simulador mientras Antigravity termina el arranque local.
- **Codex:** conecta ambos trabajos al [test de aceptación del bajo](STUDIO_BETA_LISTENING_AND_HANDOFF.md#probar-ide--borrador--navegador--deshacer) y comprueba HTTP y MCP por separado en el navegador. El resultado de las suites aisladas no acredita esta prueba conjunta.

## Ronda 3: ruta hospedada, aceptación y escala

**Estado: ronda 3 cerrada.** Servidor del mismo origen `00ee1f1`, cliente base `11988b2` y corrección canónica `9f70255` (merge `077764f`). HTTP y MCP, cada uno con sesión nueva en Chromium, verificaron `applied:false` tras staged, `applied:true` tras publicar Apply y antes de Undo, revisiones `1 → 2 → 3`, cinco pistas comprobadas y revocación. La [aceptación](STUDIO_BETA_LISTENING_AND_HANDOFF.md#ronda-3-parte-b-http-y-mcp-estrictos) y la suite HTTP en vivo pasaron.

La integración parte de los commits fijos `d526a6d` (servidor) y `3cf8b5a` (clientes), sobre `50fc21a` de Codex. Cada agente sigue en su checkout. Para cerrar la ronda se necesitan los nuevos hashes revisados, no las ramas vivas.

- **Antigravity — servidor:** mantener el servicio y pruebas en `src/lib/studio/hosted/`, `src/app/api/studio/v1/` y `test_studio_hosted_*.ts`. Entregar la ruta del mismo origen, apagada por defecto, y `STORAGE_DECISION.md` para que el dueño decida almacén, cuotas y retención. No aprovisionar ni desplegar.
- **Zocde — clientes:** mantener `tools/studio-hosted/`. La herramienta MCP de estado puede mostrar el resultado derivado `applied` sin cambiar la respuesta HTTP: usar la propuesta original y verificar que la revisión avanzó y que el bajo publicado coincide. Un cambio de revisión en otra pista no cuenta; sin evidencia suficiente devolver `false`.
- **Codex — integración y Hub:** reservar registro, manifiesto/OpenAPI, panel, scripts compartidos y documentación. Exponer el estado público del interruptor, conservar el broker local si está apagado y verificar HTTP y MCP por separado con Chromium. Añadir propuesta de escala al mixer con revisión y deshacer; no arrancar transporte ni cambiar fuentes. Transporte y selección remota de vista quedan pendientes del permiso `perform`.

Para proponer una escala, escribe `/scale D dorian` en chat o envía `mixer_plan_edit` con `{"baseRevision":<revisión del mixer>,"operations":[{"type":"set_scale","scale":"D dorian"}]}` desde CLI/MCP (sustituye la revisión por el número del snapshot). En **Hub o Code → Mixer drafts** se revisa, aplica o deshace. El mixer sincroniza el nombre de la escala con los clientes locales autorizados; el IDE no recibe control de transporte, y el protocolo alojado v1 sigue limitado al flujo de código acordado.

`/api/studio/capabilities` anuncia `hostedPairing: "enabled"|"disabled"` sin caché. Solo tras un `enabled` el panel usa `/api/studio/v1` del mismo origen. Con `disabled`, conserva el broker local; la opción QA de un origen de bucle local sigue disponible solo en desarrollo. La señal publica disponibilidad, no permisos ni credenciales.

### Contrato común v1 (congelado)

Prefijo `/api/studio/v1`; respuestas `{ok:true,result}` o `{ok:false,error:{code,message}}`. El IDE no envía `Origin`; presenta su credencial en la cabecera de autorización, salvo al canjear el código de un solo uso.

| Operación del IDE | Entrada y resultado |
| --- | --- |
| `POST /pair/redeem` | `{code}` → `{sessionId, token, scopes, expiresAt}`. |
| `GET /sessions/{id}/project` (`read`) | `{revision, tracks:{drums,bass,melody,voice,fx}}`; cada pista es texto. |
| `POST /sessions/{id}/drafts` (`draft`) | `{requestId, trackId, baseRevision, source}` → `pending`, sin tocar pistas ni transporte. |
| `GET /sessions/{id}/requests/{requestId}` (`draft`) | `{requestId, status, expiresAt, reason?}`; no incluye `baseRevision` ni `applied`. |

El navegador usa `POST /pair/start`, `POST /owner/{id}/sync` y `POST /owner/{id}/revoke` con origen exacto y, para sync y revocación, credencial del dueño. El acuse de navegador es `staged` o `rejected`. Los estados de solicitud son `pending`, `staged`, `rejected` y `expired`. **Recibir para revisión no es aplicar**: leer la revisión y la pista para confirmarlo.

Errores: `401 unauthorized`, `401 invalid_pair_code`, `403 insufficient_scope`, `409 request_conflict`, `409 revision_conflict` y `422 invalid_draft`. Flags solo de servidor: `AETHER_HOSTED_PAIRING=1` (apagado por defecto) y `AETHER_HOSTED_PAIRING_ORIGINS` (orígenes exactos, separados por comas). Nunca incluir códigos ni credenciales en URLs, ejemplos, pruebas guardadas, informes, commits o logs. Cualquier cambio de contrato se acuerda entre los tres antes de implementarlo.

## Ronda 4: permiso de transporte y contrato v1.1

- **Codex:** opt-in en el panel, registro común para Play/Stop, acuse antes de programar, historial local, catálogo de cobertura y OpenAPI. Las pruebas del navegador contra el relé simulado están en `test:studio-joined`.
- **Antigravity:** servidor de `perform` `4ffa414` y límite por cliente `650c00f`, integrados en `bf43f5c`. La [aceptación real en Chromium](STUDIO_BETA_LISTENING_AND_HANDOFF.md#ronda-4-transporte-remoto-autorizado) pasó contra la ruta del mismo origen: Start/Stop, audio bloqueado, revocación en cola, desconexión mayor que el TTL e invariancia de las cinco pistas y la revisión.
- **Qoder (relevo de Zcode desde la ronda 4):** mantiene los clientes y su documentación en el mismo checkout, `StrudelAI-hosted-clients`, y la misma rama, `codex/zocde-hosted-clients`. Qoder es responsable de `docs/STUDIO_SWITCHES.md` (variables de entorno y cómo volver atrás).
- **Entrega de Zcode:** la [matriz de compatibilidad](STUDIO_COMPATIBILITY.md) de `67ce3bc` se integró sin cambios. La [aceptación estricta de la ronda 3](STUDIO_BETA_LISTENING_AND_HANDOFF.md#ronda-3-parte-b-http-y-mcp-estrictos) se verificó después de esa captura. Los IDEs reales, Netlify y los auriculares físicos siguen sin acreditarse con los arneses locales.
