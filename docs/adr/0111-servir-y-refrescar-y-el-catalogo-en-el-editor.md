# 0111. Servir y refrescar lo vencido, el catálogo en el editor y la política por defecto de la conexión

Fecha: 2026-11-22. Estado: aceptada, revisada. Tarea 31 de F1 (N3). Lleva revisión
propia: toca `apps/web/src/server/query-run.ts` y `query-run-cache.ts` (el motor y la salida de
datos, `docs/plantillas/rutas-sensibles.md`). Lo marcado como propuesta no estaba pedido.

**Contratos aprobados por el equipo.** El 22-nov-2026 aprobó la promesa nueva de la caché, tal como se
la propuso (abajo, "La promesa"). Cambia la que dejó el [ADR 0041](0041-cache-de-resultados.md)
("nunca sirve un resultado vencido"), que aprueba el equipo. El equipo aprobó **solo** esa promesa. Las demás
decisiones de la propuesta las tomó el orquestador, no el equipo: la migración 0033 (con el cambio de que
el "a lo más un refresco pendiente por llave" lo cuide un índice único parcial en `query_job`, no un
marcador en la caché), el refresco por la cola de consultas largas, el rechazo en fuentes
`async_jobs` bajo serverless y la vara del catálogo del editor.

## Decisiones del equipo

- **22-nov-2026, la promesa.** La caché no entrega lo vencido, salvo a un dataset que lo pidió con
  "servir y refrescar": marcado, con un tope propio de 1 segundo a 7 días, con la misma llave, y
  recalculado en segundo plano de a uno por llave. Apagada por defecto. El tope de vida de la
  instalación sigue mandando. Una invalidación, una versión nueva o un cambio de permiso dejan de
  entregar lo vencido de inmediato.
- **22-nov-2026, el umbral de aviso (salió de la revisión).** En una conexión con umbral de aviso
  ([ADR 0090](0090-historial-de-ejecuciones-y-estimacion.md)), el refresco de lo vencido corre **sin
  pedir la confirmación**, igual que el precalentado: queda marcado en el historial
  (`read_unconfirmed`) y en la auditoría (`query_run.read_unconfirmed`), a nombre de quien recibió
  lo vencido. Al encender la opción en un dataset de una conexión con umbral, la pantalla avisa
  que los refrescos no piden confirmar (es/en). Quien ejecuta sigue teniendo que confirmar.

La tarea pedía tres cosas: el editor completa tablas y columnas con el catálogo de la conexión, la
conexión fija en pantalla su política de caché por defecto, y un dataset con "servir y refrescar"
entrega lo vencido marcado y lo refresca en segundo plano.

## La promesa

La caché no entrega lo vencido, **salvo a un dataset que encendió la opción**. Entonces lo entrega
marcado, dentro de un tope, con la misma llave del [ADR 0041](0041-cache-de-resultados.md), y lo
recalcula en segundo plano de a uno por llave. Cada frase, con su prueba:

1. **Qué se entrega y cómo va marcado.** Sin la opción, todo igual que antes (las pruebas
   no cambian). Con ella, si hay una entrada de la misma llave vencida pero dentro del tope, `runQuery`
   la entrega al momento, sin ir a la fuente ni esperar a nadie. La respuesta de la API sigue con
   `origin: "cache"`, con `ageSeconds` y `expiresAt` (ya pasado), y suma `stale: boolean` y
   `refresh: "started" | "pending" | "unavailable" | null` (propuesta). La unión de `origin` no
   cambia. En el editor, una franja "Resultado anterior" dice desde cuándo venció y qué pasó con el
   refresco. Solo la versión publicada. El precalentado (`cache: "fill"`), la cola de consultas
   largas, el borrador y el SQL suelto nunca reciben lo vencido.
2. **Hasta cuánto.** Un número de segundos por dataset, de 1 a 604.800 (7 días) (propuesta). Apagada
   por defecto; al encenderla la pantalla propone 1 hora. Pasado `vence + N` la petición va por el
   camino normal y espera. El tope de vida de la instalación (`QUERY_CACHE_MAX_AGE_HOURS`) sigue
   siendo absoluto: nada se entrega con más edad, tampoco vencido. **Por qué hay tope y no "sin
   tope":** si el refresco falla siempre (fuente caída, permiso perdido), "sin tope" serviría datos
   de cualquier edad para siempre y sin que nadie lo note; el tope obliga a decir cuánta edad se
   tolera y devuelve el error real cuando pasa. Con una política `manual` o sin caché, la opción no
   hace nada.
3. **Nunca algo ajeno.** Lo vencido se busca con la misma llave: la huella con la decisión de acceso,
   la conexión y su estado, el dataset y su versión, los límites, las generaciones. No hay una llave
   aparte ni "la última entrada del dataset". La decisión de acceso y `query.edit` se toman en cada
   pedido, antes de buscar.
4. **Quién refresca, y cuántos a la vez.** Una consulta de la cola de consultas largas
   ([ADR 0034](0034-cancelacion-cola-y-concurrencia.md)), a nombre de quien recibió lo vencido, con sus
   mismos valores y los **mismos límites** con que corrió (el tiempo va en la llave). Es durable:
   sirve en serverless. La decisión de acceso se toma de nuevo al correr.
   - **A lo más un refresco pendiente por llave, en todas las instancias:** lo cuida la base, con un
     índice único parcial sobre `query_job.refresh_key` mientras el trabajo está en cola o corriendo.
     Un segundo que choca se responde `pending`. No hay un marcador aparte en la caché.
   - **A lo más un cálculo de la llave a la vez:** el trabajo toma, al correr, el mismo reclamo con
     dueño del [ADR 0075](0075-reclamo-de-la-cache-con-dueno.md) que usa `serve`
     (`ResultCache.refresh`). Si otro calcula (otro refresco o un lector que ya no podía recibir lo
     vencido), no calcula ni espera, y termina bien: no puede trabar el lugar de la conexión que ya
     tiene. Un lector que pasó el tope y calcula en línea espera a ese mismo reclamo.
   - **A lo más `QUERY_QUEUE_MAX` refrescos pendientes por conexión** (revisión): contados e
     insertados bajo el candado de la fila de la conexión. Pasado el tope la respuesta es
     `refresh: "unavailable"` y lo vencido se sigue entregando. Y en la cola, lo que pidió una
     persona se toma antes que cualquier refresco.
   - **A lo más un refresco por llave por minuto** (`REFRESH_COOLDOWN_MS`, propuesta): después de
     que termina uno, sea como sea, no se lanza otro de la misma llave hasta pasado el minuto. Es un
     límite de frecuencia, no de seguridad: sin él, una fuente caída recibiría un intento por cada
     lector. Si se equivoca, se refresca un poco antes o un poco después; nunca se pierde ni se
     daña nada. Mientras tanto la respuesta dice `refresh: "unavailable"` y se sigue entregando lo
     vencido.
   - Qué más lo limita: el lugar por conexión (`query_slot`, ADR 0034). El refresco entra como una
     consulta larga más; no se salta el tope de la conexión.
5. **Si falla, tarda o muere.** Falla: no se guarda nada, queda como ejecución fallida en el
   historial y lo vencido se sigue entregando hasta su tope. Tarda más que su plazo: se corta por
   tiempo, igual que fallar. Muere a la mitad: la cola cierra el trabajo (queda fallido como
   interrumpido), el reclamo vence solo en 15 segundos, y el siguiente lector que reciba lo vencido,
   pasado el minuto, lanza otro. La entrada vieja queda como estaba hasta que `store` guarde una
   nueva. Todo lo que guarda pasa por `store` ([ADR 0109](0109-la-cache-fecha-al-empezar-en-un-solo-lugar.md)):
   fechado al empezar, sin guardar lo que ya venció.
6. **Invalidar, versión, permiso.** Una invalidación a mano (tarea 19), una versión nueva, mover el
   dataset, cambiar la conexión o sus secretos, los límites, los valores, el permiso o la política de
   acceso cambian la llave: lo vencido de la llave anterior no se entrega. Apagar la opción, o poner
   "sin caché", deja de entregarlo en el pedido siguiente (la opción de hoy decide). Encenderla no
   revive nada: la entrada solo vive más si se guardó con la opción encendida.

## Cómo está hecho

- **`@mixto/platform`** (`result-cache.ts`): `ServeRequest.staleMs` (tolerancia: entregar lo vencido
  es una decisión explícita de quien llama, como pide el ADR 0109), `ServedResult.origin: "stale"`,
  `keepStaleMs` (cuánto más vive en el adaptador lo que se guarda), y `refresh()`, que toma el
  reclamo con dueño y reutiliza `leader`. La suite `testing/result-cache-stale.ts` corre contra la
  caché en memoria, en Postgres y en Redis, con el reloj de la prueba.
  - **El punto 1 del [ADR 0109](0109-la-cache-fecha-al-empezar-en-un-solo-lugar.md) no cambia**
    (revisión; el PR lo había cambiado a "lo que le queda más `keepStaleMs`"). La entrada vive en
    el adaptador lo que le queda a su política, con la opción o sin ella. Quien guarda con
    `keepStaleMs` deja además **una copia en otra clave** (`qstale/…`), que vive `keepStaleMs` más
    y que solo lee quien pidió lo vencido. El porqué está en "Cambios de la revisión". La suite
    de otro cambio pasa tal cual. Lo que nace vencido sigue sin guardarse.
  - Quien guarda para otros sin recibir lo vencido (el precalentado) pasa `keepStaleMs` sin
    `staleMs`: guarda para quien sí lo entrega, pero él calcula (hubo un error al construirlo que
    entregaba lo vencido al precalentado; la prueba del precalentado lo ata).
- **Migración 0033** (`0033_cache_stale_and_refresh`): `dataset.cache_stale_seconds` (entero, de 1 a
  604.800, vacío = nunca) y `query_job.refresh_key` con el índice único parcial
  `query_job_refresh_pending_idx` y el índice de mirada `query_job_refresh_idx`. Columnas llanas: no
  cambia ningún documento guardado. Ninguna fila existente cambia.
- **La solicitud sellada de la cola sube de la forma 3 a la 4** (`QUERY_JOB_REQUEST_VERSION`): lleva
  `refresh: { key, keyLimits }` si es un refresco. Una forma 3 se lee como "no es un refresco", y la
  forma 3 no admite el campo. La prueba de `query-jobs.test.ts` que fijaba la versión en 3 cambió a 4.
- **El refresco guarda bajo la llave de quien recibió lo vencido.** Los límites de contenido (filas,
  bytes del resultado y bytes leídos) del trabajo tienen que ser los mismos que los de la llave; el
  tiempo no cuenta, porque un corte por tiempo es un error, nunca un resultado a medias. Si la
  instalación cambió esos límites entre pedirlo y correrlo, no se guarda nada (`limits_changed`).
- **Una fuente que lanza trabajos (`async_jobs`) en serverless:** la cola mira la caché en la llamada
  que lanza el trabajo y nunca guarda (ADR 0041, integración con la tarea 11). Ahí el refresco
  cobraría en la fuente sin refrescar nada. La opción se rechaza al encenderla (`stale_not_available`)
  y `runQuery` no entrega lo vencido, aunque la columna esté puesta. En modo servidor sí vale.
- **Quien refresca:** `QueryRunDeps.refresh` (la app lo arma con `submitRefreshJob`). Sin él, ningún
  dataset entrega lo vencido.

## El catálogo en el editor

Una ruta de solo lectura, `GET /api/w/[slug]/connections/[id]/catalog/hints`, lee la foto
**guardada** del catálogo (nunca va a la fuente) y devuelve tablas que calzan con lo escrito y las
columnas de las tablas que la consulta ya nombra. Hoy el catálogo pide `connection.manage`; el
editor lo necesita con `query.edit`, así que **exige `query.edit` y ver toda la conexión**
(`hasFullConnectionAccess`, la misma vara del borrador y de publicar). Una conexión con una regla
de fila o una clase de columna protegida no da nombres de tablas ni de columnas a quien no la ve
entera, ni en la respuesta ni en el error. No hay permiso nuevo (el contrato del ADR 0006 no
cambia). El autocompletado (tablas tras `FROM`/`JOIN`, columnas por alias o por las tablas
nombradas) es una función pura en `lib/sql-autocomplete.ts`.

## La política por defecto de la conexión

La ruta existía (ADR 0041). Ahora la pantalla de la conexión la muestra: cuál rige hoy y de dónde
sale, y el formulario para fijarla o quitarla. Es el mismo formulario del dataset, extraído
(`components/cache/policy-fields.tsx`). Sin migración.

## Qué se supone, y qué pasa si falla

- **Se supone que la caché es compartida entre instancias** (Postgres o Redis) para que el reclamo
  del refresco las ordene. Con `CACHE_DRIVER=memory` hay una sola instancia, que ya exige la
  configuración. Si falla, dos instancias calcularían lo mismo: una consulta de más.
- **Con la cola de refrescos de la conexión llena, la respuesta es `refresh: "unavailable"`**, como
  decía la propuesta. El PR no lo había construido (`submitRefreshJob` no miraba la cola); lo
  construyó la revisión: ver "Cambios de la revisión", punto 3. Mientras tanto se sigue
  entregando lo vencido hasta su tope.
- **La cola junta un trabajo por llave distinta:** con valores de parámetros o límites distintos
  hay una llave (y un refresco) por cada uno, hasta el tope de refrescos pendientes de la conexión.
- **El reloj de la app no retrocede**, como en el ADR 0109. Si lo hiciera, la fecha de lo guardado
  sería la de ahora y a lo más se vuelve a calcular. Desde la revisión esto vale también con la
  opción encendida: un reloj atrasado o que retrocede ya no hace pasar lo vencido por vigente.
- **Un refresco puede esperar mucho en la cola** (revisión). Como lo que pide una persona se toma
  primero, con consultas largas llegando sin parar un refresco puede no tomarse por un buen rato.
  Mientras espera, los lectores reciben `pending` y el refresco ocupa uno de los lugares del tope
  de su conexión. No se pierde nada: lo vencido se sigue entregando hasta su tope y, pasado, el
  lector calcula por el camino directo, sin la cola.
- **Se supone que el candado de la fila de la conexión se suelta en 250 ms** cuando un refresco va
  a contarse. Si no (otro reparte lugares o cambia la conexión justo entonces), el refresco no se
  encola, la respuesta es `unavailable`, y el siguiente lector lo vuelve a pedir. No se pierde nada.
- **Un refresco que ya lanzó su trabajo en la fuente en otra llamada** (`ticket`) no guarda en la
  caché (`cache: "off"`, ADR 0041): solo puede pasar en modo servidor tras reiniciar el proceso. Lo
  calculado se descarta; no se pierde ni se daña nada.
- **Un refresco en vuelo cuando se invalida** guarda bajo la llave anterior: nadie la ve. Un
  refresco que todavía está en cola cuando se invalida corre después, lee las generaciones nuevas y
  guarda lo nuevo, que es lo correcto.

## Cómo se prueba

- `platform/src/testing/result-cache-stale.ts` (27 casos por adaptador desde la revisión, con el reloj de la prueba):
  memoria, Postgres y Redis. Sin `staleMs` lo vencido nunca se entrega; con él, marcado, sin calcular
  ni reclamar, hasta `vence + staleMs` (también cuando el adaptador guarda la entrada más tiempo: el
  borde es de quien lee), dentro del tope de vida; lo guardado vive `keepStaleMs` más y lo que nace
  vencido no se guarda; `refresh` calcula una vez, no espera, suelta su reclamo, no guarda si falla
  ni lo que venció mientras calculaba, y un reclamo de un proceso muerto vence solo.
- `apps/web/src/server/query-cache-stale.test.ts` (43 casos desde la revisión, **con los tres
  adaptadores**: Postgres con una base por instancia, memoria con una caché compartida y Redis; 129
  en total): cada frase de
  la promesa, con dos "procesos" (dos grupos de conexiones) y la cola de verdad. Incluye el
  refresco en vuelo cuando se invalida (con la fuente retenida), el que tarda más que su plazo, la
  fuente con trabajos en modo servidor y la ruta con su esquema estricto.
- `catalog-hints.test.ts`, `sql-autocomplete-catalog.test.ts`, `catalog-hints-client.test.ts`: el
  catálogo del editor, con la base (un editor con una regla de fila o una clase de columna no recibe
  ni un nombre, ni en la respuesta ni en el error) y sin ella (el autocompletado).
- `schema.test.ts` y `migration-0033.test.ts`: las dos restricciones, el índice único y la migración
  sobre una base con datos.
- Recorridos: `editor-catalogo-y-cache-conexion.spec.ts`, `servir-y-refrescar.spec.ts` y
  `servir-y-refrescar-serverless.spec.ts`.

**Las defensas quitadas de a una** (sin dejarlas en el repo): 20 cambios. Los 20 hacen fallar alguna
prueba. Tres sobrevivieron la primera vez y se arreglaron con una prueba nueva cada uno: el borde
de lo que acepta quien lee lo tapaba el plazo de la entrada en el adaptador; el plazo restante del
trabajo coincide con el del lector en la primera corrida, así que usar otra llave no se notaba; y lo
que guarda la cola lo tapaba lo que había dejado el precalentado.

| Defensa quitada                                              | Pruebas que fallan |
| ------------------------------------------------------------ | ------------------ |
| No entregar lo vencido                                       | 21                 |
| El tope de vida sobre lo vencido                             | 1                  |
| El borde de lo que acepta quien lee (`<=`)                   | 3                  |
| Que lo guardado viva `staleMs` más                           | 21                 |
| No guardar lo que nace vencido                               | 3                  |
| El refresco calcula aunque otro tenga el reclamo             | 6                  |
| El refresco acepta lo vencido al mirar de nuevo              | 21                 |
| El refresco no suelta su reclamo                             | 30                 |
| `serve` no guarda para quien entrega vencido (`keepStaleMs`) | 18                 |
| Entregar sin quien refresque                                 | 3                  |
| Entregar de una fuente con trabajos en serverless            | 3                  |
| El precalentado recibe lo vencido                            | 6                  |
| El refresco guarda con los límites del trabajo (otra llave)  | 3                  |
| Sin la revisión de límites cambiados                         | 3                  |
| Sin el enfriamiento de un minuto                             | 3                  |
| Sin el índice único al encolar                               | 1                  |
| No marcar lo vencido (`stale`)                               | 66                 |
| El refresco no guarda para quien entrega vencido             | 3                  |
| La cola no guarda para quien entrega vencido                 | 3                  |
| Encender la opción en una fuente sin refresco que guarde     | 3                  |

Del catálogo: sin pedir ver toda la conexión caen 2 pruebas; sin `query.edit`, 1.

## Propuestas (no estaban pedidas)

`stale` y `refresh` en la respuesta; el tope de 1 segundo a 7 días; el enfriamiento de un minuto;
`ResultCache.refresh`; `keepStaleMs`; la forma 4 de la solicitud de la cola; el índice de mirada
`query_job_refresh_idx`; la ruta `GET .../catalog/hints`; el formulario compartido de la política.

## Para las tareas que siguen

- Quien agregue otro camino que guarde (un refresco programado de F4, por ejemplo) pasa por `store`
  y, si guarda para quien entrega lo vencido, pasa `keepStaleMs` de la política del dataset.
- **F2 (páginas):** una página que lea un dataset con la opción recibe `stale: true` y su
  `refresh`; tiene que mostrarlo (la franja del editor es la referencia).
- **Entregar lo vencido a un precalentado** está prohibido por prueba: no lo cambien sin decidirlo.
- La tarea 21 (medición): medir el costo de los refrescos con muchos datasets vencidos a la vez.

## Cambios de la revisión

Revisión propia del 22-nov-2026 (Fable 5.2, esfuerzo alto), sobre otro cambio. Cuatro hallazgos
graves, los cuatro arreglados con una prueba que falla sin el arreglo. Codex no revisó este PR
(su revisión falló por cupo): no había hilos que mirar.

**Las pruebas de main sobre el código del PR.** Se puso la versión de main de cada archivo de
prueba que el PR cambió sobre el código del PR. Fallan cuatro, las cuatro declaradas en el PR y a
propósito: `query-jobs-access.test.ts` "la consulta guardada lleva la versión de su forma" y
`query-jobs.test.ts` "la forma 3 de la consulta guardada lleva lo aceptado; la 2 se lee sin
confirmación" (esperaban la forma 3; es la 4), y `schema.test.ts` "se pueden correr de nuevo sin
efecto" y "varias instancias pueden migrar a la vez sobre una base vacía" (esperaban 27
migraciones; son 28). Las de `datasets-ui`, `dataset-client` y las dos de la caché de resultados
pasan enteras con la versión de main.

### 1. El reloj: lo vencido salía como vigente y sin marca (grave, de la fase)

Con la opción, la entrada vivía en el adaptador su política **más** el tope de lo vencido. El borde
entre vigente y vencido quedaba entonces solo en la comparación que hace cada proceso con su propio
reloj. Antes de esta tarea ese borde lo cuidaba además el plazo de la entrada en el adaptador, que
cuenta el servicio de caché igual para todas las instancias (ADR 0075 y 0097).

Reproducción: un adaptador con su reloj, quien guarda con ese reloj y quien lee con el reloj dos
minutos atrasado. Se guarda con `keepStaleMs`, pasa la política, y quien lee **sin** `staleMs`
recibe `origin: "cache"` con lo vencido. Lo mismo guardado sin `keepStaleMs` (lo de main) es un
fallo de caché. En la app: una instancia atrasada entregaba lo vencido como vigente a un dataset
que acababa de apagar la opción, a la cola de consultas largas y al "ya está vigente" del
precalentado; con la opción encendida lo entregaba sin marca. Rompe las frases 1 y 2 de la promesa.
La suite de lo vencido no lo veía porque arma el adaptador y la caché con un solo reloj.

Arreglo (`result-cache.ts`), sin tocar el contrato de `Cache` ni migrar nada:

- La entrada de siempre vuelve a vivir lo que le queda a su política, con la opción o sin ella.
  Quien no pidió lo vencido lee solo esa clave, así que no encuentra nada pasado de su política,
  tenga la hora que tenga su proceso. Para quien no usa la opción todo es como en main.
- Quien guarda con `keepStaleMs` deja además una copia en otra clave (`qstale/<espacio>/<llave>`),
  con el mismo sobre, que vive la política más `keepStaleMs` y nunca más que el tope de vida.
  Solo la lee quien pasó `staleMs`. Los dos bordes los cuenta el servicio.
- El reloj del proceso vuelve a medir, con la política y el tope de hoy, y solo acorta: una copia
  que ese reloj todavía no da por vencida no se entrega, ni como vigente ni como vencida (ese
  proceso calcula).
- Guardar sin `keepStaleMs` borra la copia anterior: si no, tras apagar y encender la opción se
  entregaría algo más viejo que lo último que se calculó.
- Un resultado grande usa un solo archivo para las dos claves; la limpieza de archivos no lo borra
  mientras viva alguna, y `evict` borra las dos.

Qué se supone: si cambia la política o el tope **después** de guardar, el borde nuevo lo mide el
reloj del proceso, como pasa en main con cualquier cambio de política. Cuesta: un resultado chico
guardado con la opción ocupa dos entradas, y cada guardado hace una operación más en la caché.

Pruebas (en la suite compartida, con los tres adaptadores y el reloj de la prueba): un proceso
atrasado no recibe lo vencido como vigente; con `staleMs` no lo recibe sin marca; no lo recibe
pasado su tope; bajar el tope de vida después de guardar corta lo vencido; la copia no vive más que
el tope de vida; guardar sin `keepStaleMs` borra la copia; el archivo de un resultado grande. Y en
la app, una instancia atrasada con la opción, tras apagarla, por la cola y por el precalentado.

### 2. El refresco nunca corría sobre el umbral de aviso (grave, de la fase)

El refresco se encolaba sin `confirmRead` y con el origen del lector. En una conexión con umbral de
aviso, si la estimación lo alcanzaba, terminaba siempre en `read_confirmation_required`: no
guardaba nada, y los lectores recibían `refresh: "started"` una vez por minuto hasta pasar el tope.
La condición de terminada dice "lo refresca en segundo plano". El equipo decidió que corra sin
confirmar, como el precalentado (arriba, "Decisiones del equipo"). Es una línea en el motor
(`unattended` también con `cache: "refresh"`), `stale.unconfirmedReads` en la ficha del dataset y el
aviso en la pantalla (`StaleWarnings`, `staleNotices`). Probado con una fuente que corre entera y
con una que lanza trabajos en modo servidor (ahí la confirmación la pide quien conduce la sesión),
y el aviso, con un recorrido: no está con la opción apagada ni sin umbral, y aparece al marcarla.

### 3. La cola: los refrescos demoraban a las personas y no tenían tope (grave, de mantenimiento)

La cola toma lo pendiente por orden de llegada, sin mirar de quién es ni de qué conexión, y una
consulta entera por llamada de tareas. Reproducido: con seis llaves vencidas leídas por una
persona, la consulta larga de otra, **en otra conexión**, terminó en la séptima llamada. En main
pasa lo mismo con seis consultas largas pedidas a mano (es de la tarea 24); lo nuevo era llegar ahí
solo leyendo. Y la propuesta aprobada decía que con la cola llena la respuesta sería `unavailable`:
no estaba construido.

- **Prioridad** (`claim`): en cada familia, lo que pidió una persona se toma antes que los
  refrescos. Un refresco no tiene a nadie esperando.
- **Tope** (`enqueue`): una conexión admite a lo más `QUERY_QUEUE_MAX` refrescos en cola o
  corriendo (al menos uno; con cero la opción entregaría lo vencido sin refrescarlo nunca). Contar e
  insertar van en una transacción, bajo el candado de la fila de la conexión (`for no key update`,
  el mismo del reparto de lugares, ADR 0034), con 250 ms de espera como máximo. Sin variable de
  entorno nueva y sin migración. Pasado el tope: `refresh: "unavailable"`.

Con dos procesos de verdad, 16 lecturas a la vez de 16 llaves y un tope de 3: tres rondas, tres
trabajos en cada una. Sin el candado, la misma corrida dejó 10.

Queda como está, por diseño: un refresco que corre ocupa un lugar de su conexión como cualquier
consulta larga, y los refrescos de una persona demoran los de otra (que sigue recibiendo lo
vencido, marcado).

### 4. La forma 3 corrida por la cola (prueba que faltaba)

La conversión 3 → 4 solo se probaba sobre `readStoredRequest`, con un objeto armado a mano. Ahora
hay una fila con `request_version = 3` y el cuerpo sellado como lo escribía el `submitQueryJob` de
main, corrida por la cola: corre con lo aceptado, deja su resultado y no es un refresco.

### Lo que se comprobó y no falló

- **Con procesos de verdad:** diez lecturas a la vez en dos procesos dejan un solo trabajo (uno
  `started`, nueve `pending`). Con `kill -9` al proceso que refrescaba, a mitad de la consulta: los
  lectores reciben `pending` hasta que vence su toma, la llamada de tareas cierra el trabajo como
  interrumpido, el reclamo de la caché vence solo a los 15 segundos, y el refresco siguiente
  calcula. La llave no queda trabada.
- **Mientras el refresco espera en la cola:** si quien recibió lo vencido pierde `query.edit` o
  sale del espacio, o el dataset se borra, el trabajo falla sin tocar la fuente. Si se publica una
  versión nueva, corre el texto viejo y guarda bajo la llave de la versión vieja: la nueva no lo
  recibe.
- **La llave:** el refresco arma su llave al correr, con la decisión de acceso de ese momento; lo
  único que trae de afuera son los límites, sellados, y los de contenido se comparan.
- **La migración 0033**, el catálogo del editor (ruta, autocompletado y error), los textos es/en y
  los colores: sin hallazgos.

### Las defensas rotas a propósito

Sobre el código del PR, 15, de a una: entregar lo vencido sin `staleMs`; sin tope propio; sin mirar
el tope de vida en lo vencido; lo vencido sin marca; el precalentado lo recibe; apagar la opción no
corta; entregar sin quien refresque; encolar sin el índice único; sin la mirada previa; el refresco
calcula con el reclamo de otro; el refresco corre como una consulta larga común; guarda con los
límites del trabajo; encender en serverless con una fuente de trabajos; el catálogo sin ver toda la
conexión; el catálogo sin `query.edit`. Catorce dieron rojo. **Sobrevivió una:** dejar de mirar el
tope de vida en lo vencido no hacía fallar nada, porque el plazo de la entrada en el adaptador lo
tapaba. Ahora tiene su prueba (bajar el tope de vida después de guardar).

Sobre los arreglos, todas con rojo: en la caché, no mirar en la copia el tope de vida, el tope
propio o si este reloj la da por vencida; que la entrada viva `keepStaleMs` más; no borrar la copia
anterior; que la limpieza no mire la copia; que `evict` no la borre; que la copia viva sin tope de
vida. En la cola, quitar el orden nuevo; no contar; contar sin el candado; correr el tope en uno;
contar los de toda la instalación. En el umbral, volver a pedir la confirmación; que la ficha no
diga que hay umbral; que el aviso salga con la opción apagada, o sin umbral; que la pantalla no lo
muestre; y que el formulario no le diga al aviso que la opción está encendida (rojo en el
recorrido).

Las reproducciones con procesos de verdad se corrieron a mano y no quedaron en el repo: lanzan
procesos con `tsx` y esperan 15 segundos reales a que venza un reclamo. Lo que afirman lo cuidan
las pruebas con dos grupos de conexiones.

### Menores (no se arreglan aquí)

1. El refresco corre igual si entre pedirlo y correrlo se apagó la opción o se publicó otra versión:
   una consulta de más a la fuente, que no le sirve a nadie.
2. El historial no distingue un refresco de una ejecución de la persona (lleva su origen), ni marca
   que una entrega fue de lo vencido.
3. Una consulta larga con los mismos límites que un lector comparte su llave pero no toma el
   reclamo (ADR 0041): puede calcular a la par de un refresco. "A lo más un cálculo por llave" vale
   entre lectores y refrescos.
4. En `result-cache-stale.ts`, "el lector espera al refresco" usa una espera real de 30 ms: con la
   máquina cargada pasa sin haber probado la espera.
5. En la app ninguna prueba cuida el tope propio del lector (lo tapa el plazo de la copia en el
   adaptador); lo cuida la suite de `platform`.
6. Los recorridos esperan 1,3 segundos reales a que venza una política de un segundo. Es un mínimo,
   no un plazo: no falla por lentitud.
7. Con la cola de refrescos de una conexión llena, cada lectura vencida de una llave sin refresco
   vuelve a revisar el pedido, sellarlo y tomar el candado de la conexión para recibir
   `unavailable`. Y un refresco que espera mucho en la cola (ver "Qué se supone") no tiene plazo
   propio mientras nadie lo toma.
8. Cambiar la política de un dataset no invalida lo guardado: alargarla da por vigente lo que con
   la anterior ya había vencido (era así antes de esta tarea).
9. Los refrescos de una persona demoran los de otra, y un refresco que corre ocupa un lugar de su
   conexión. Medirlo en la tarea 24.

Las suites, después de la revisión: la de lo vencido en `platform` tiene 27 casos por adaptador (eran 20), y
la de la app, 43 por adaptador (129 con los tres).

Lo que el PR dejó en "Queda abierto": el tope con la cola llena quedó construido; las comillas del
autocompletado y lo que no lee (comas en `FROM`, subconsultas, CTE) es menor; mostrar `stale` en
las páginas es de F2; medir el costo de los refrescos es de la tarea 21; y el refresco que ya había
lanzado su trabajo en la fuente y descarta lo calculado es menor.

## Nota del 27-nov-2026 (ADR 0183)

El refresco de lo vencido que recibió quien solo ve una página se autoriza por esa página, como su
lectura: la página viaja en la solicitud de la cola, que sube a la forma 5 (`page`; la 4 se lee
sin página, lo más cerrado), y el motor vuelve a comprobar al correr que la versión publicada de la
página declara el dataset. Antes salía `unavailable` y nadie lo refrescaba.
