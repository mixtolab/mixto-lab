# 0183. La ruta de datos en lote

Fecha: 2026-11-27. Estado: aceptada, revisada. Tarea 8 de F2. Toca el motor
(`query-run.ts`) y la entrada de formas: lleva revisión propia. Lo marcado como propuesta no lo
pedía el plan.

## Contexto

El visor (ADR 0166) pide los datos de todos los widgets de una página en una sola petición
(`POST /api/w/[slug]/pages/[pageId]/data`) y dibuja cada uno apenas llega su parte. La puerta
(`openPageData`, `servePageData`) ya estaba; faltaba quien la sirviera. El plan pide que diez
widgets que piden lo mismo sean una consulta y un pedido en el grupo de hilos (ADR 0175), también
con dos instancias de la app, que un widget que falla no tire a los demás y que una persona con una
página pesada no deje sin datos a otra.

Al probarlo con una persona que solo ve páginas apareció lo que faltaba en el motor: `runQuery`
autorizaba solo con `query.edit` (ADR 0031, paso 3, que ya dejaba anotado «las páginas (F2) suman
la suya con `page.view`»). Sin eso, quien solo mira recibía `forbidden` en cada widget.

## Qué se decidió

**1. Una junta por dataset y parámetros, una llamada al motor por junta** (`server/page-data.ts`).
Los widgets se juntan por el dataset que nombran y los valores ya resueltos de sus parámetros
(`canonical`, un texto con las claves ordenadas). Cada junta es una llamada a `runShapedQuery`: una
consulta a la fuente (o una lectura de la caché) y un solo pedido en el `ShapeRunner` con todas sus
formas, con quien pide como dueño. Dos widgets con la misma forma la piden una vez (la llave de la
forma también es `canonical`).

**2. Entre instancias la une la caché de resultados, no una memoria propia.** Dos peticiones
iguales llegan a `runQuery` con la misma llave (ADR 0041): una gana el reclamo y va a la fuente; la
otra espera lo que deje. Aquí no hay ningún mapa de «lo que está en curso», que valdría solo dentro
de un proceso. Por eso la unión entre instancias pide la caché del dataset encendida: sin ella cada
petición va a la fuente, que es lo que pide quien la apaga. Dentro de una petición, la junta une
igual, con caché o sin ella.

**3. Quien solo ve la página corre sus datasets por ella** (`authorize` en `query-run.ts`).
`QueryRunRequest.page` nombra la página publicada desde la que se mira. Con ella, a quien no tiene
`query.edit` le alcanza `page.view` sobre esa página si, a la vez:

- el objetivo es la **versión publicada** de un dataset (un borrador pide además ser su editor en
  `resolveDataset`, así que queda doblemente cerrado);
- la **versión publicada** de la página, en ese espacio, declara el dataset
  (`page_version.dataset_ids`, la misma columna que «dónde se usa un dataset»). Lo que declara un
  borrador de la página no cuenta.

El motor lo comprueba en la misma llamada: no lo cree de quien llama. El acceso por fila y columna
de la persona vale igual (ADR 0032), y el mensaje de la fuente sigue yendo solo a quien tiene
`query.edit` (`canSeeSource`, sin cambios). La ruta pasa siempre la página; quien tiene `query.edit`
sigue autorizado como antes.

**Declarar un dataset en una página pide poder leerlo** (segunda ronda, `pages.ts`). Con lo de
arriba, declarar un dataset es darle sus datos a quien vea la página: alguien con `page.edit` y sin
`query.edit` podía armar una página que declarara cualquier dataset del espacio, publicarla y leerlo
por ella. Por eso crear, guardar y publicar (también volver a una versión vieja) piden `query.edit`
sobre cada dataset que declara la versión, lo mismo que el motor pide para correrlo. Al guardar se
mira el documento revisado; al publicar, la columna guardada `page_version.dataset_ids`, que es la
que lee el motor (una sola función la arma, `declaredDatasetIds`). Se comprueba en el servicio,
dentro de su transacción y con quien pide recién leído de la base: la interfaz no decide nada. La
declaración de permisos de las rutas (`app/api/permisos.ts`) lo dice para publicar, `page.edit` y
`query.edit` juntos, porque la versión de su receta declara un dataset. Hoy
ningún rol de fábrica tiene `page.edit` sin `query.edit`; los roles a medida llegan en F4, y la
prueba fabrica uno.

**Si después le quitan ese permiso a quien publicó, la página sigue entregando lo que publicó.**
La publicación es de la página, no de quien la hizo: quien administra cierra el acceso
despublicando o cambiando la página, o con el acceso por fila y columna, que vale siempre para quien
mira. La otra opción, volver a mirar al correr el permiso de quien publicó, haría que una página
dejara de andar para todos cuando esa persona se va del espacio, que es el caso común, y además
pide saber quién publicó la versión vigente: `page` no lo guarda (está solo en la auditoría, que no
es para decidir) y guardarlo pide una migración. Con los roles de fábrica, perder `query.edit` es
perder también `page.edit`, así que esa persona ya no puede volver a publicar nada.

**4. La respuesta por partes** (`route.ts`). NDJSON (`encodePart`), una línea por widget apenas su
junta termina, en el orden en que terminan. Mientras no sale nada, una línea vacía cada **15 s**: el
visor corta a los 120 s sin ningún byte (ADR 0166) y una consulta puede esperar su turno más que
eso. Quién corta: la señal de la petición (quien se va de la página) y el `cancel` del cuerpo cortan
las consultas y los hilos; el intervalo se limpia al terminar por cualquier camino.

**5. Cuántas juntas a la vez.** A lo más `QUERY_MAX_PER_PERSON` (6 de fábrica): el mismo tope de
consultas por persona, así una página con muchos datasets no se rechaza a sí misma llenando la cola
de su conexión. Las que esperan son a lo más las juntas de la página (una por widget como mucho,
`PAGE_MAX_WIDGETS`), así que esa lista tiene tope.

**6. Un widget que falla no tira a los demás.** El error de una junta (la fuente, el permiso) es de
sus widgets; el de una forma, de su widget. Un widget dibuja todas sus formas o ninguna: si falla
una adicional, sale con error entero (una fila de totales que falta engañaría). `forbidden` sale
como parte dentro de un 200 y queda en el registro de seguridad.

**7. El formato de cada columna** (ADR 0166, «Formato (tarea 8)»). `runQuery` le avisa a quien
lo pide con `onColumnSettings` (no en su respuesta; ver «Cambios de la revisión») el `format` y los
`decimals` de cada columna del resultado que los tiene en la versión publicada que corrió, solo de
las columnas que vienen en el resultado (una oculta no se nombra). `runShapedQuery` los devuelve
como `columnSettings`. La ruta los pasa a cada `WidgetColumn` cuando la columna conserva el significado
(`columnFormats`): la columna misma (sin agrupar, en `groupBy` o en `keep`), su suma, promedio,
mínimo o máximo, y el acumulado de una de esas. Un conteo, una participación o una razón no.

**8. Las variables.** Mientras la tarea 10 no estaba, la ruta rechazaba `variables` no vacías
(`variables_not_supported`) y daba forma con los valores por defecto. Desde la tercera ronda, con la
tarea 10 en main, la ruta usa los valores de la vista y rechaza la variable que la página no
declara o el valor que no calza, diciendo cuál: ver el ADR 0185. Una fecha relativa se resuelve una
vez, con el día de hoy en la zona del espacio, y la misma viaja a la forma y al parámetro.

**9. La comparación de período no se entrega.** `WidgetData` (`packages/widgets/src/view.ts`) tiene
`main` y `extra` y ningún lugar para lo comparado, y ningún tipo instalado la admite: una forma con
`compare` sale sin comparación. Para que llegue hace falta sumar ese lugar al contrato de widget
(ruta sensible, `packages/widgets/src/`), que `page-data.ts` llame a `runComparedQuery` (y se sume
a `COMPARED_CALLERS` con su prueba de filas y columnas) y un widget que la dibuje: le toca a la
primera tarea que dibuje una comparación, la 12 (indicadores) o la 14 (series y comparación).

**10. El refresco de lo vencido se autoriza como la lectura: por la página** (segunda ronda).
Quien solo ve recibía lo vencido por la página, pero su refresco se pedía sin ella: `enqueue`
autorizaba con `query.edit`, fallaba, y salía `unavailable` sin trabajo; lo vencido no se
refrescaba nunca. Ahora el motor, cuando autorizó por la página, le pasa la página al refresco
(`RefreshInput.page`), `enqueue` la usa al revisar (`checkRunRequest`) y la guarda en la solicitud
sellada, que sube a la **forma 5** (`QUERY_JOB_REQUEST_VERSION`; una de la forma 4 se lee sin
página, lo más cerrado). Al correr, la cola se la vuelve a dar al motor, que comprueba otra vez con
la página de ese momento: si su versión publicada ya no declara el dataset, el trabajo termina
`forbidden` sin ir a la fuente ni guardar. Una instancia vieja no toma un trabajo de la forma 5
(toma solo las formas que sabe leer, ADR 0034), así que durante un despliegue con instancias mezcladas
no se pierde ni se lee mal nada: espera a una nueva. La ruta de consultas largas no acepta `page`:
solo la pone el refresco.

**11. En una conexión con umbral de aviso (ADR 0090), publicar la página es la confirmación**
(segunda ronda). Quien mira una página no tiene cómo confirmar, y antes sus widgets salían con
error. Ahora lo que corre por una página publicada que declara el dataset (`viaPage` en
`authorize`, también para quien tiene `query.edit`) no pregunta: corre como el precalentado y el
refresco (`unattended`), y queda marcado en el historial (`readUnconfirmed`) y en la auditoría
(`query_run.read_unconfirmed`, con `origin: "page"` y el `pageId`), a nombre de quien miró. Lo que
no cambia: fuera de la página quien ejecuta sigue confirmando, una página que no declara el dataset
no hace de confirmación, y el tope de bytes leídos (`maxBytesRead`) sigue cortando: el umbral es un
aviso, el tope es el límite.

El orquestador recomendaba además que, si el costo cambia mucho después de publicar, la página lo
dijera en vez de fallar. Eso no entra aquí, y es a propósito: para saber que «cambió mucho» hace
falta guardar al publicar lo que se estimó (con qué valores de las variables, por dataset), y eso
pide una migración, que esta tarea no puede sumar; y para decirlo hace falta un lugar en el
protocolo del visor y en la pantalla. Mientras tanto, cada lectura sobre el umbral queda en la
auditoría con su página, y el tope de bytes sigue siendo el freno. Ver «Para las tareas que
siguen».

## Supuestos, y qué pasa si fallan

- **La página se republica entre que se abre la petición y corre una junta.** La puerta comprobó la
  versión al abrir; el motor mira la publicada al correr. Si la nueva ya no declara el dataset, esa
  junta sale `forbidden` (nunca entrega de más) y la siguiente petición recibe el `409` de versión.
- **El grupo de hilos se reparte por persona** (ADR 0175, segunda y cuarta ronda). La ruta no
  suma ningún camino que lo salte: todo lo que da forma pasa por `runShapedQuery`
  (`connection-boundary.test.ts` lo exige). Si dos pestañas de la misma persona piden a la vez, son
  sus propios pedidos y se turnan entre sí como cualquier pedido de esa persona.

## Cómo se prueba

`apps/web/src/server/page-data.test.ts` (19 pruebas desde la segunda ronda; `pnpm --filter
@mixto/web exec vitest run src/server/page-data.test.ts`):

- diez widgets sobre un dataset: una consulta en la fuente y un pedido en el grupo de hilos (con
  cuatro formas distintas); con dos instancias a la vez, una consulta;
- un dataset y una forma que fallan no tiran al resto; la junta rápida sale antes que la lenta;
- **dos personas por el grupo de hilos:** Ana abre una página de 24 widgets pesados sobre 100.000
  filas (dos datasets, dos pedidos, con los valores de fábrica de la talla chica: un hilo); con el
  hilo ocupado por ella, la página chica de Beto sale entera antes que la de Ana;
- quien solo ve: corre por la página publicada que declara el dataset; sin página, con una que no
  lo declara, con una que no existe, con un id malformado, con el borrador del dataset, con lo que
  declara solo un borrador de la página o desde otro espacio, `forbidden`;
- el acceso por fila vale por la ruta: Beto ve solo el norte;
- el formato llega en la columna de la suma y no en la del conteo;
- quien pierde el permiso después de abrir la petición recibe `forbidden` en cada widget, sin
  consulta a la fuente, y queda anotado una vez por junta (`registerDenied` es obligatorio en el
  proveedor: ningún llamador puede dejar un 403 sin anotar);
- **segunda ronda:** quien edita páginas y no consultas (un rol a medida que la prueba fabrica) no
  crea, no guarda ni publica una versión que declara un dataset, tampoco volviendo a una vieja, y
  nada corre por esa página; si a quien publicó le quitan `query.edit`, la página sigue
  entregando; en una conexión con umbral, quien solo ve recibe sus datos y la lectura queda marcada
  con la página, y una página que no declara el dataset no hace de confirmación; el acceso por
  columna vale por la ruta (una sensible llega vacía y marcada, una oculta no llega y lo que la
  nombra sale con error, sin ningún valor suyo).

`apps/web/src/server/query-cache-stale.test.ts`, con los tres adaptadores (Postgres, memoria y
Redis): quien solo ve recibe lo vencido por la página, su refresco queda en la cola a su nombre y
el siguiente lector lo recibe vigente; si antes de correr la página se publica sin el dataset, el
trabajo termina `forbidden`, sin ir a la fuente ni guardar. `query-jobs.test.ts`: la forma 5 con
su página, la 4 leída sin ella, y la 4 no admite el campo.

Lo que da rojo sin cada guarda: con el dueño del pedido fijo para todos (`"todos"` en vez de
`actor.userId` en `query-shape.ts`), la prueba de dos personas y la del pedido en la fuente fallan;
sin la rama de `page.view` del motor fallan cuatro (la de dos personas, que usa a un lector, y tres
de «quien solo ve»); mirando cualquier versión de la página en vez de la publicada falla la del
borrador. Segunda ronda: sin `assertReadsDatasets` en `pages.ts` falla la de quien edita páginas y
no consultas; sin `|| viaPage` en el umbral falla la de la conexión con umbral; sin la página en
el pedido del refresco fallan las dos de `query-cache-stale` en los tres adaptadores (6), y sin la
página en la solicitud que corre la cola, la primera en los tres (3).

Los recorridos `visor-por-partes.spec.ts` y `visor-por-partes-telefono.spec.ts` (`apps/web/e2e/`, lo común en `visor-por-partes.ts`): un lector abre una
página con dos datasets, uno retenido en la fuente por un candado que toma la prueba; el rápido se
dibuja mientras el lento sigue cargando, en una sola petición, y el lento aparece al soltar el
candado. La barrera es el candado, no una espera.

## Para las tareas que siguen

- **Tarea 10 (variables):** hecho en la tercera ronda de esta tarea (ADR 0185).
- **La comparación:** ver el punto 9.
- **F4 (roles a medida y permisos por objeto):** el punto 3 pide `query.edit` sobre cada dataset al
  declararlo; cuando el permiso sea por objeto, esa misma llamada ya pregunta por ese dataset. Lo
  que queda por decidir ahí es qué pasa con las páginas ya publicadas cuando un dataset se cierra a
  un grupo después: hoy siguen entregando a quien las ve (con su acceso por fila y columna).
- **Propuesta (umbral, punto 11):** guardar al publicar lo que estimó cada dataset de la página
  con los valores por defecto, y que una parte diga «esta lectura cuesta mucho más que al publicar»
  cuando la estimación de hoy lo pase por un factor; pide una migración y un campo en el protocolo
  del visor.
- **Propuesta:** las juntas ya listas salen en el orden en que terminan; si un día se quisiera
  priorizar lo que está en pantalla, el visor ya pide solo lo cercano (ADR 0166) y bastaría con
  ordenar `waiting` por la posición del primer widget de cada junta.

## Cambios de la revisión (27-nov-2026)

Revisó: Opus, esfuerzo alto. PR de revisión sobre `claude/f2-t8`.

- **Grave, arreglado: `columnSettings` en la respuesta de `runQuery` rompía dos caminos que ya
  andaban.** `/queries/run` responde lo que devuelve `runQuery` con `runResultSchema`, que es
  estricto: con un dataset publicado que tiene formato o decimales en una columna, la ruta lanzaba
  `unrecognized_keys` en cada ejecución (un 500 en el editor). La cola de consultas largas guardaba
  el campo en el resultado y después no lo podía leer (`storedResultSchema`, también estricto):
  `unreadable_result`. El PR suponía que el esquema lo descartaba. Ahora el ajuste no va en
  `QueryRunResponse`: `runQuery` lo entrega por `QueryRunRequest.onColumnSettings` (como
  `onAccess`), solo al correr la versión publicada, y `runShapedQuery` lo devuelve aparte. La
  respuesta de `runQuery` y el resultado guardado quedan como en main; nada guardado cambia de
  forma (este campo no llegó a main, así que no hay archivos que convertir).
- **La regla que lo ataja:** en `page-data.test.ts`, `SameKeys<QueryRunResponse, z.input<typeof
  runResultSchema>>` tiene que ser `true`, o `pnpm typecheck` da rojo: un campo nuevo en la
  respuesta del motor pide sumarlo al esquema de la ruta en el mismo cambio. Las pruebas «con un
  dataset que tiene formato, la respuesta pasa por el esquema de `/queries/run`» (`page-data.test.ts`)
  y «el resultado de un dataset con formato en sus columnas se puede leer» (`query-jobs.test.ts`)
  dan rojo con el código de antes de la revisión.
- **Lo que dejó la revisión, arreglado en la segunda ronda:** la escalada de quien tiene
  `page.edit` y no `query.edit` (punto 3); el refresco de lo vencido de quien solo ve (punto 10);
  la conexión con umbral de aviso (punto 11); y la prueba de columnas que pide
  `connection-boundary.test.ts` para `page-data.ts`, que ahora está.
