# Decisión de almacenamiento duradero para emparejamiento alojado (T05)

> **Estado:** decisión aprobada por el dueño — **Postgres serverless (Neon / Netlify DB)** con la política de retención basada en `HOSTED_PAIRING_DEFAULTS`. **No** se ha contratado ningún servicio, **no** se han creado bases de datos ni credenciales y **no** se ha desplegado en Netlify. La ruta `src/app/api/studio/v1/[...path]/route.ts` permanece apagada por defecto (`404 not_found`) y falla cerrado (`503 storage_unavailable`) en producción/serverless sin URL de base de datos o sin tablas migradas.

## 1. Requisitos del contrato `HostedPairingStore`

Cualquier backend duradero para funciones serverless de Netlify debe superar la suite `runHostedStoreConformance(createStore)` (`src/lib/studio/hosted/storeConformance.ts`) garantizando:

1. **Canje atómico de código de un solo uso (`redeemByCodeHash`):** si dos funciones concurrentes reciben el mismo `code`, solo **una** consume `pairCodeHash` y emite `clientTokenHash`; la otra recibe `401 invalid_pair_code`.
2. **CAS atómico de revisión y deduplicación (`updateSession`):** las escrituras concurrentes sobre una misma sesión (`submitDraft` vs. `syncBrowser` vs. `revokeSession`) se serializan o reintentan por `version` sin perder revisiones ni duplicar `requestId`.
3. **Revocación inmediata y borrado total:** al revocar, la sesión desaparece de forma inmediatamente visible en todas las invocaciones (sin ventanas de consistencia eventual que permitan seguir leyendo o entregando borradores).
4. **Expiración y purga (`pruneExpired`):** las sesiones caducadas por código, lease del navegador o TTL absoluto se eliminan y dejan de contar contra `maxActiveSessions`.
5. **Fallo cerrado ante corrupción:** datos malformados o fuera de esquema lanzan error `500`, nunca sobrescriben el estado con una sesión vacía.

---

## 2. Comparativa de candidatos utilizables desde Netlify Functions

Información verificada en documentación oficial de Netlify, Neon y Upstash (cuotas y costes sujetos a confirmación del dueño antes de aprovisionar).

| Criterio | 1. Postgres serverless (Netlify DB / Neon) | 2. Upstash Redis (HTTP/REST) | 3. Netlify Blobs (`consistency: 'strong'`) |
| --- | --- | --- | --- |
| **Dependencia npm** *(la añade Codex)* | `@neondatabase/serverless` (o `@netlify/neon` si se usa Netlify DB gestionado) | `@upstash/redis` | `@netlify/blobs` |
| **Variables de entorno** *(sin valores)* | `DATABASE_URL` (Neon directo) o `NETLIFY_DATABASE_URL` (Netlify DB) | `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | Automático dentro de Netlify Functions; opcional `AETHER_HOSTED_PAIRING_BLOBS_STORE` (fuera de Netlify requeriría `NETLIFY_SITE_ID` y `NETLIFY_AUTH_TOKEN`, nunca en repo) |
| **Atomicidad del canje de código (`redeemByCodeHash`)** | **ACID en una sola fila.** Tabla `hosted_pairing_sessions` con `session_id PK` e índice `UNIQUE` parcial sobre `pair_code_hash`. Con `Pool` (WebSocket): `BEGIN` + `SELECT ... WHERE pair_code_hash = $1 FOR UPDATE` + `UPDATE ... SET pair_code_hash = NULL, client_token_hash = $2, version = version + 1` + `COMMIT`. Con HTTP stateless (`neon()`): `SELECT` + `UPDATE ... WHERE session_id = $1 AND version = $2 AND pair_code_hash = $3 RETURNING *` (bucle CAS optimista). | **Script Lua indivisible (`EVAL` / `EVALSHA` vía REST).** Un solo script atómico lee y borra `code:<pairCodeHash>` (`GET` + `DEL`), carga `session:<id>`, comprueba expiración/hash y guarda el JSON actualizado con `version + 1` y TTL `PXAT`. | **Solo atómico por clave individual (`onlyIfMatch` / `onlyIfNew`).** No hay transacciones multiclave ni `delete` condicional. Para unir `code:<hash>` y `session:<id>` hace falta un protocolo en dos fases (reclamar `code:<hash>` con `onlyIfMatch: etag` → CAS en `session:<id>` con `onlyIfMatch` → borrar `code:<hash>`), más frágil ante fallos parciales. |
| **CAS de revisión (`updateSession`)** | **Nativo en SQL:** `SELECT ... FOR UPDATE` en transacción interactiva (WebSocket `Pool`) o `UPDATE ... SET version = version + 1, data = $2 WHERE session_id = $1 AND version = $3` con reintento acotado sobre HTTP (`neon()`). | **Nativo en Lua:** `redis.eval` lee `session:<id>`, verifica `version == expectedVersion` (o ejecuta la mutación en Lua/CAS) y actualiza atómicamente en un paso indivisible. | **Optimista por ETag:** `getWithMetadata(key, { type: 'json' })` + `setJSON(key, next, { onlyIfMatch: etag })` devuelve `{ modified: boolean, etag? }`; si `modified === false`, reintenta. Obligatorio `consistency: 'strong'` (por defecto la consistencia eventual propaga borrados/actualizaciones hasta en 60 s, incompatible con revocación inmediata). |
| **Purga / expiración** | Índice en `expires_at` / `last_browser_sync_at`; `DELETE FROM ... WHERE ...` en `pruneExpired` o antes de crear sesión. | **TTL nativo (`PXAT` / `EXPIREAT`)** en cada clave + índice ordenado opcional para `maxActiveSessions`. | **Sin TTL nativo ni índice secundario.** Requiere `list({ prefix })` + lectura/borrado manual, y no permite contar `maxActiveSessions` atómicamente sin un blob índice caliente. |
| **Limitador de tasa compartido (`HostedRateLimiter`)** | Posible en tabla auxiliar, aunque menos eficiente para ráfagas rápidas. | **Ideal:** el mismo Redis cubre tanto `HostedPairingStore` como `HostedRateLimiter` (ventana fija/deslizante con `INCR` + `PEXPIRE`). | Inadecuado para contadores de alta frecuencia por contención de ETag. |
| **Cuotas / costes a confirmar** | **Neon Free Tier:** sin tarjeta, compute hours con *scale-to-zero* (se pausa tras inactividad) y ramas por preview. **Netlify DB:** consume créditos del plan de Netlify por cómputo (CU), ancho de banda y almacenamiento; las *Deploy Previews* crean ramas aisladas efímeras. Confirmar límites exactos del plan activo. | **Free Tier:** ~500 000 comandos/mes, 256 MB, 10 GB transferencia, 1 BD. **Pay-As-You-Go:** \$0.20 / 100K comandos, \$0.25/GB mes (1 GB gratis). **Ojo con Lua:** Upstash factura cada `EVAL` como `1 + N` comandos (`1` por el script + `1` por cada `redis.call` interno); un polling de navegador cada 750 ms consume varios comandos por segundo activo. | Incluido en todos los planes de Netlify con pool compartido de créditos (plan Free: 300 créditos/mes con tope duro). Límite de 5 GB por blob y 2 KB de metadatos. Confirmar consumo de créditos con `consistency: 'strong'` bajo polling. |

---

## 3. Recomendación técnica

1. **Opción recomendada principal — Postgres serverless (Netlify DB / Neon con `@neondatabase/serverless`):**
   - Resuelve `redeemByCodeHash` y `updateSession` con **ACID real sobre una sola fila** (sin coordinación multiclave frágil), soporta `maxActiveSessions` y `pruneExpired` de forma exacta, escala a cero cuando nadie usa emparejamiento y encaja nativamente con *Deploy Previews* aisladas en Netlify DB.
   - Nota de driver verificada en documentación oficial de Neon: el modo HTTP stateless (`neon()`) soporta `sql.transaction([...])` estático pero **no** lógica condicional JavaScript a mitad de transacción; por tanto el adaptador puede usar **CAS optimista sobre HTTP** (`SELECT` → mutación en TS → `UPDATE ... WHERE session_id = $1 AND version = $2` con reintento acotado) para evitar sockets persistentes en serverless, o `Pool` WebSocket con `SELECT ... FOR UPDATE` si se prefiere bloqueo pesimista.
2. **Alternativa sólida — Upstash Redis (`@upstash/redis`):**
   - Excelente si también se quiere respaldar `HostedRateLimiter` en el mismo servicio y aprovechar TTL automático (`PXAT`).
   - Conviene presupuestar explícitamente el coste en comandos del polling del navegador (`owner/sync`) teniendo en cuenta el cálculo `1 + N` de los scripts Lua.
3. **No recomendada para v1 — Netlify Blobs (`@netlify/blobs`):**
   - Aunque `consistency: 'strong'` + `onlyIfMatch: etag` cubren CAS sobre una sola clave, la ausencia de transacciones multiclave, de `delete` condicional, de TTL nativo y de índices secundarios complica el canje atómico de un solo uso y la purga/capacidad global.

---

## 4. Política de retención propuesta *(pendiente de aprobación del dueño)*

Todos los parámetros siguientes son una propuesta inicial alineada con `HOSTED_PAIRING_DEFAULTS` y quedan **pendiente de aprobación del dueño** antes de aprovisionar cualquier almacén o habilitar una *preview*:

- **Código de emparejamiento de un solo uso (`pairTtlMs`):** **2 minutos**; se borra atómicamente en el instante del canje o al revocar *(pendiente de aprobación del dueño)*.
- **Lease de actividad del navegador (`browserLeaseMs`):** **30 segundos** sin heartbeat `owner/sync` expiran la sesión *(pendiente de aprobación del dueño)*.
- **TTL absoluto de sesión (`sessionTtlMs`):** **20 minutos** máximo aunque haya heartbeats *(pendiente de aprobación del dueño)*.
- **TTL de borrador en cola (`commandTtlMs`):** **30 segundos** para entrega y revisión; pasado el plazo pasa a `expired` y nunca se entrega al reconectar *(pendiente de aprobación del dueño)*.
- **Límite de borradores por sesión (`maxRequestsPerSession`):** **40** solicitudes por sesión *(pendiente de aprobación del dueño)*.
- **Capacidad máxima de sesiones activas (`maxActiveSessions`):** **128** sesiones concurrentes por entorno *(pendiente de aprobación del dueño)*.
- **Borrado físico de sesiones expiradas o revocadas:** eliminación inmediata al revocar y purga automática de expiradas en `<= 5 minutos` (vía TTL nativo o `pruneExpired` programado/lazy); **0 retención** de pistas Strudel tras revocación o expiración *(pendiente de aprobación del dueño)*.
- **Secretos y auditoría:** nunca se almacenan `ownerToken`, `clientToken` ni `code` en texto claro (solo hashes SHA-256). Los eventos de auditoría redactados (sin código fuente ni tokens) se retendrían como máximo **7 días** en logs de plataforma *(pendiente de aprobación del dueño)*.
- **Cuotas y presupuesto mensual:** confirmar tope duro de créditos/comandos (Free tier vs. tope mensual en USD) y separación estricta entre *Deploy Preview* y producción antes de crear cualquier recurso *(pendiente de aprobación del dueño)*.

---

## 5. Implementación completada (`postgresStore.ts`, `postgresMigrate.ts`, `nextRoute.ts`)

- `src/lib/studio/hosted/postgresStore.ts`: `PostgresHostedPairingStore` (interfaz SQL mínima `HostedSqlExecutor` compatible con Neon HTTP `@neondatabase/serverless` sin sockets ni transacciones interactivas y con `@electric-sql/pglite`), capacidad concurrente estricta mediante `slot_index` único en `[0, maxActiveSessions - 1]`, CAS optimista acotado en `redeemByCodeHash` y `updateSession`, y `PostgresHostedRateLimiter` con CTE atómica por ventana (cubo por cliente HMAC + tope global de respaldo) y purga automática acotada (`LIMIT 500`) de filas vencidas.
- `src/lib/studio/hosted/postgresMigrate.ts`: script idempotente `npx tsx src/lib/studio/hosted/postgresMigrate.ts` que lee `AETHER_HOSTED_PAIRING_DATABASE_URL` (o `NETLIFY_DATABASE_URL`) y nunca imprime la URL ni detalles de conexión.
- `src/lib/studio/hosted/nextRoute.ts`: conecta automáticamente `@neondatabase/serverless` cuando `AETHER_HOSTED_PAIRING=1` y existe URL de base de datos, deriva claves por cliente mediante HMAC-SHA256 de `x-nf-client-connection-ip` con `AETHER_HOSTED_PAIRING_RATE_KEY_SECRET` (sin guardar IPs en claro), y sin URL, sin secreto en producción/serverless o si falta la tabla (`42P01`) responde `503 storage_unavailable` redactado; sin flag sigue devolviendo `404 not_found`.
- **Pendiente de Codex:** añadir `@neondatabase/serverless` (dependencia de ejecución) y `@electric-sql/pglite` (devDependency para tests) en `package.json`/`package-lock.json`.
