# 0052. Limpieza de subidas: trozos inmutables, análisis previo y espera tras fallas

Fecha: 2026-11-19. Estado: aceptada, revisada (frontera F1-1). Arreglo (pendientes del ADR 0040,
del ADR 0043 y del hallazgo de Codex en otro cambio). **Reemplaza lo que proponía el ADR 0040** en
"Lo que cuesta" ("se arregla tomando la fila de la subida mientras se guarda el trozo"): ese ADR no
se edita. Lo marcado como propuesta no estaba pedido por el plan.

## Qué pasaba

La limpieza de subidas vencidas (`sweepStaleUploads` en `apps/web/src/server/files.ts`) y la subida
por trozos tenían cuatro problemas entrelazados:

1. **Análisis previo de una carga (y vista previa).** La guarda de la revisión de la tarea 19 solo
   mira si la conexión tiene una fila `materialization` en `loading`. Antes de crear esa fila,
   `loadUpload` recorre el archivo entero para inferir tipos (y `previewUpload` también). Si una
   subida cumplía sus 24 horas durante esa lectura, la limpieza borraba sus trozos y su fila a
   mitad del recorrido.
2. **Claves fijas que se pisan y carreras en `putPart` / `completeUpload` / limpieza.** Los trozos
   se guardaban en claves fijas (`part-000000.bin`), que `FileStore.put` reemplaza al volver a
   escribir (`packages/platform/src/files/types.ts`). Un `putPart` lento o reintentado podía llegar
   al almacén después de que `completeUpload` dejara la subida `stored` con su huella `sha256`, y
   pisar los bytes del archivo ya guardado (reproducido sobre `main`: la huella recalculada dejaba
   de coincidir con `file_upload.sha256`). Además, un `putPart` concurrente con `completeUpload`
   podía mezclarse con el cálculo de huella, y uno concurrente con la limpieza o el descarte podía
   dejar trozos huérfanos en el almacén.
3. **No se pueden retener candados de Postgres durante E/S con el almacén.** Tomar la fila con
   `for update` o `for share` mientras se habla con el almacén (como sugería el ADR 0040) ocupa una
   conexión del pool (10 conexiones en `packages/db/src/client.ts`) por cada trozo en vuelo o por
   un cierre de varios gigabytes (`UPLOAD_MAX_MB` llega a 10 240), pudiendo agotar el pool y colgar
   el resto de la app. Y una marca temporal con clave fija tampoco cierra el problema 2: si un
   `putPart` lento dura más que la marca, igualmente pisa la clave fija después del cierre.
4. **Cola que no avanza.** `sweepStaleUploads` tomaba siempre las 200 subidas vencidas más viejas
   (`UPLOAD_SWEEP_BATCH`). Si esas fallaban una y otra vez al borrar sus trozos, las siguientes no
   se intentaban nunca y todas las fallas salían igual como `warn`.

## Decisión

**Dos invariantes centrales:**

1. **Trozos inmutables por tabla de manifiesto (`file_upload_part`).** Cada escritura de un trozo
   va a una clave nueva que nunca se sobreescribe (`uploads/<espacio>/<subida>/part-NNNNNN-<azar>.bin`).
   Una vez que una subida pasa a `stored`, ninguna fila de `file_upload_part` cambia: los bytes de
   un archivo guardado son inmutables para siempre.
2. **Ninguna transacción ni candado de Postgres queda abierto durante E/S con el almacén**
   (`deps.files.put`, `get`, `list`, `delete`). Toda coordinación ocurre mediante transacciones
   cortas sobre `file_upload`, `file_upload_part` y `file_upload_gc`.

La API HTTP (`PUT .../parts/<n>`, `POST .../complete`, `POST .../preview`, `POST .../load`,
`DELETE .../[uploadId]`) y sus respuestas no cambian.

### Esquema y conversión (`0026_file_upload_sweep.sql`)

Se agrega una migración nueva (`packages/db/drizzle/0026_file_upload_sweep.sql`, sin tocar ninguna
migración en `main`, ADR 0048):

- **`file_upload`:** suma `lease_until`, `lease_count` (protección de lectura), `discarding_at`
  (marca permanente de descarte), `claim_id`, `claim_until` (reclamo temporal de borrado fuera de
  transacción), `cleanup_attempts` y `cleanup_next_at` (espera tras fallas), más el índice parcial
  `file_upload_sweep_idx`, la unicidad `(workspace_id, id)` y las restricciones
  `file_upload_lease_check`, `file_upload_claim_check` y `file_upload_cleanup_check`.
- **`file_upload_part`:** clave primaria `(upload_id, part_index)`, `storage_key` único,
  `size_bytes`, clave foránea compuesta `(workspace_id, upload_id)` con borrado en cascada desde
  `file_upload`.
- **`file_upload_gc`** (propuesta): cola acotada de recolección de objetos (`kind = 'object'`) y
  carpetas puntuales (`kind = 'folder'`) con `run_after`, `claim_id`/`claim_until` y `attempts`.
  No tiene clave foránea a `file_upload` a propósito (debe sobrevivir al borrado de la subida), sí
  la tiene a `workspace` en cascada.
- **Conversión de subidas ya guardadas:** la misma migración llena `file_upload_part` para toda
  subida existente con `status = 'stored'` usando sus claves actuales (`part-NNNNNN.bin`) y el
  tamaño exacto de cada trozo (`part_size` y el resto en el último trozo).

### 1. Subida por trozos inmutables (`putPart`) y cierre atómico (`completeUpload`)

- **`putPart`:** valida sin candados que la subida esté abierta y el tamaño/índice calcen, anota la
  clave nueva en `file_upload_gc` (`kind = 'object'`, `run_after = now + UPLOAD_ORPHAN_GRACE_MS`,
  15 minutos) y escribe el objeto con `deps.files.put(key, body)` **fuera de transacción**. Luego,
  en una **transacción corta** (`for update` sobre `file_upload`):
  - comprueba que la subida siga existiendo, `discarding_at is null` y `status = 'uploading'`;
  - consume su reserva en `file_upload_gc` (`delete ... where claim_id is null returning id`): si
    la reserva ya venció y la recolección pudo haber borrado la clave, rechaza con `conflict`
    (`part_expired`) para no apuntar nunca a un objeto borrado;
  - anota `(upload_id, part_index) -> key` en `file_upload_part`; si reemplazó una clave previa del
    mismo índice, deja la clave vieja en `file_upload_gc` con `run_after = now`.
  - Fuera de transacción borra inmediatamente su propio objeto si fue rechazada (y responde
    `not_found` o `conflict`/`upload_complete`), o el objeto reemplazado si confirmó. Si el borrado
    inmediato falla o el proceso muere, la entrada en `file_upload_gc` lo recoge después.
- **`completeUpload`:** en una **transacción corta 1** lee la lista vigente de `file_upload_part`
  y comprueba que estén todos los trozos con su tamaño exacto. Calcula `sha256` leyendo exactamente
  esas claves inmutables **fuera de transacción** (si algún objeto fue reemplazado y borrado entre
  medio, reconsulta y responde `conflict`/`upload_changed`). En una **transacción corta 2**
  (`for update` sobre `file_upload`) vuelve a leer `file_upload_part` y pasa a `stored` solo si la
  subida sigue abierta y la lista de trozos es idéntica a la usada para calcular la huella; si
  cambió, responde `conflict` (`upload_changed`) para que el cliente reintente. Al confirmar
  `stored`, programa una entrada `folder` en `file_upload_gc` para `now + UPLOAD_ORPHAN_GRACE_MS`.

### 2. Limpieza, descarte y recolección de huérfanos sin listar todo `uploads/`

- **Limpieza y descarte (`sweepStaleUploads`, `discardUpload`, `deleteUpload`):** en una
  **transacción corta 1** marcan `discarding_at = coalesce(discarding_at, now)` y un reclamo
  temporal `claim_id`/`claim_until` (10 min; la limpieza solo sobre filas vencidas o ya marcadas
  `discarding_at`). Desde ese instante `putPart`, `completeUpload`, `previewUpload` y `loadUpload`
  rechazan con `not_found`, y `listFiles` oculta la fila de `pending`. Fuera de transacción borran
  tanto las claves conocidas en `file_upload_part` como todo lo que aparezca al listar la carpeta
  `uploads/<espacio>/<subida>/`. En una **transacción corta 2** borran la fila (cascada a
  `file_upload_part`), anotan auditoría (`file_upload.expired` o `file_upload.deleted`) y programan
  una entrada `folder` en `file_upload_gc` para `now + UPLOAD_ORPHAN_GRACE_MS`. Si el proceso muere
  a medio camino, `claim_until` vence y la pasada siguiente de `sweepStaleUploads` retoma desde
  `discarding_at`.
- **Recolección acotada de objetos sin dueño (`file_upload_gc`, punto 5, propuesta):** nunca se
  lista la raíz `uploads/` entera (no escala con miles de subidas). En cada vuelta de
  `sweepStaleUploads` se procesan hasta 200 entradas vencidas de `file_upload_gc`:
  - `kind = 'object'`: borra la clave exacta si no está referenciada en `file_upload_part`. Recoge
    cualquier `putPart` que haya muerto entre `files.put` y su transacción de anotación, o antes de
    borrar un objeto reemplazado/rechazado.
  - `kind = 'folder'`: lista únicamente la carpeta `uploads/<espacio>/<subida>/` de esa subida
    cerrada o borrada y elimina cualquier objeto cuya clave no esté en `file_upload_part` (todos,
    si la subida fue borrada). Recoge incluso objetos sin fila alguna en la base (por ejemplo un
    fallo al registrar `object` o restos de un `putPart` tardío).
  - **Qué supone y qué pasa si el supuesto falla:** la recolección supone que ningún `putPart`
    individual de 4 MB tarda más que `UPLOAD_ORPHAN_GRACE_MS` (15 minutos) en completar su llamada
    `files.put` **y a la vez** muere justo después de escribir antes de ejecutar su borrado
    inmediato (`deleteGcObjectNow`). Si un `putPart` tarda más de 15 minutos y sobrevive, su
    transacción corta ve que su reserva venció o que la subida ya cerró/se borró y borra su propio
    objeto inmediatamente (no deja huérfano ni corrompe `file_upload_part`). Solo la doble falla
    simultánea (escritura > 15 min + caída del proceso en el milisegundo posterior a `files.put`)
    dejaría un objeto sin referencia en `uploads/<espacio>/<subida>/`, recuperable únicamente con
    una auditoría manual de prefijos en el almacén de archivos.

### 3. Protección de vista previa y carga (`previewUpload` y `loadUpload`)

- Ambas llaman a `holdStoredUpload` en una transacción corta: rechazan limpio con `not_found` si
  `discarding_at` ya está puesto, toman la marca compartida (`lease_count + 1`,
  `lease_until = now + MATERIALIZATION_MAX_LOAD_MS`, 50 min) y leen las claves vigentes desde
  `file_upload_part` (nunca claves fijas).
- Mientras leen trozos, `renewUploadHold` (propuesta) renueva `lease_until` si se cruza la mitad
  del plazo; en `finally`, `releaseUploadHold` descuenta `lease_count` (y vacía `lease_until` en
  cero). Si el proceso muere, la marca vence sola al cumplirse `lease_until`.
- Todo lo que lee o borra trozos (`previewUpload`, `loadUpload`, `completeUpload`, `discardUpload`,
  `deleteUpload`, `linkUpload`, `sweepStaleUploads` y `removeConnectionFiles`) pasa por
  `file_upload_part` (y listado de la carpeta puntual al borrar).

### 4. Cola que avanza y registro de fallas repetidas

- Si falla el borrado en `sweepStaleUploads`, se suelta `claim_id`/`claim_until` (manteniendo
  `discarding_at`), se incrementa `cleanup_attempts` y se fija `cleanup_next_at = now + espera` con
  espera exponencial de 2h a 24h (`UPLOAD_CLEANUP_BACKOFF_BASE_MS` a `UPLOAD_CLEANUP_BACKOFF_MAX_MS`,
  propuesta), por encima de la cadencia horaria (`every 1h`).
- La consulta ordena por `cleanup_next_at asc nulls first, created_at asc, id asc`: las subidas que
  nunca fallaron pasan siempre primero, incluso cuando venció la espera de un lote roto.
- Desde el tercer fallo seguido (`UPLOAD_CLEANUP_ERROR_THRESHOLD`, propuesta), el registro sube de
  `warn` (`file_upload.cleanup_failed`) a `error` (`file_upload.cleanup_failed_repeatedly`).
  `file_upload_gc` aplica la misma espera exponencial y el mismo escalado (`file_upload.gc_failed` /
  `file_upload.gc_failed_repeatedly`).
- Propuesta: `apps/web/src/server/tick.ts` pasa `now` y `signal` de la cola a `sweepStaleUploads`.

## Lo que cuesta

- Dos tablas pequeñas (`file_upload_part` y `file_upload_gc`) y dos transacciones cortas por
  operación (`putPart`, `completeUpload`, `discardUpload`, `sweepStaleUploads`) en lugar de una
  clave fija; cada transacción dura milisegundos y nunca retiene conexiones del pool durante E/S.
- Una subida cuyos trozos fallan siempre al borrarse permanece marcada `discarding_at` en
  `file_upload` reintentándose una vez al día con nivel `error` hasta que se arregle el almacén.

## Para las tareas que siguen

- **Archivos: lotes acotados y delimitador y otro cambio (comprobar texto al completar):**
  `completeUpload` lee los trozos inmutables de `file_upload_part` fuera de transacción y confirma
  `stored` solo si el manifiesto no cambió; cualquier comprobación al completar lee esos
  mismos objetos sin retener candados en Postgres y con garantía de inmutabilidad.
- **No se tocó el ADR 0040, ningún contrato aprobado por el equipo ni ninguna ruta sensible**
  (`docs/templates/sensitive-routes.md`).
