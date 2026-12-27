# 0177. Publicar corre el motor de forma sobre las columnas del dataset

Fecha: 2026-11-26. Estado: aceptada, revisada. Arreglo. Lo marcado como propuesta no lo
pedía el issue.

## Contexto

«Documento sólido» pide que ninguna página que no se pueda ver se publique. `validatePage` no
conoce las columnas (ADR 0163) y la revisión al publicar (ADR 0159) solo miraba que existieran y,
por la ranura, su tipo. Quedaban cuatro clases que el motor de forma (ADR 0160) rechaza y que se
publicaban: valores incompatibles en un filtro, el mismo campo pedido con dos tipos, un calculado
con el nombre de una columna, y el tipo de una columna que no sirve a una medida, un calculado o el
orden. Además, la revisión calculaba por su cuenta el tipo que sale de una forma (`outputType`), y
no decía lo mismo que el motor: daba `decimal` a una razón y a una participación, que el motor
entrega como `float`.

## Qué se decidió

**1. La revisión no tiene reglas de tipos: corre el motor.** `apps/web/src/server/page-shape-check.ts`
corre `shapeResult` sobre las columnas de la versión publicada del dataset, sin filas, con el idioma
y la zona del espacio. Lo que el motor rechaza no se publica. `outputType` se borró: los tipos que
miran las ranuras (`wrong_column_type`) son las columnas que entrega el motor. No lee datos y no
puede: solo importa `core` y `query`, y `connection-boundary.test.ts` lo comprueba al sumarlo a
quienes llaman a `shapeResult`.

Una forma con una columna que falta, que viene repetida o que no está medida no se corre: ya tiene
su problema (`unknown_column`, `ambiguous_column`, `dataset_not_measured`) y el motor diría lo
mismo otra vez. Sus problemas de tipo salen al arreglar la columna.

**2. La ruta la pone la revisión.** El motor se detiene en el primer problema y no dice dónde está.
Cuando rechaza, la revisión corre la forma por partes: cada filtro solo, cada medida sola, los
calculados de a uno más y cada orden solo. Si la forma entera falla y ninguna parte lo explica, sale
`shape_not_applicable` sobre la forma, con `params.problem`. **Publicar nunca queda en verde con el
motor en rojo.** Salen todos los filtros, medidas u órdenes que fallan; de los calculados, el
primero, porque los siguientes pueden depender de él. El motor no se tocó.

| Razón nueva                                                                       | Qué dice                                                                                          | Ruta, bajo `…/shape`                                                            |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `wrong_type`                                                                      | El tipo de la columna no sirve a la operación                                                     | `filters/<i>/value`, `measures/<i>/field`, `calculated/<i>/…`, `sort/<j>/field` |
| `invalid_value`                                                                   | El valor de un filtro no es del tipo de su columna                                                | `filters/<i>/value`                                                             |
| `duplicate_field`                                                                 | La forma entregaría dos campos con el mismo nombre                                                | `calculated/<i>/name`                                                           |
| `shape_not_applicable`                                                            | El motor rechaza y no se pudo ubicar                                                              | la forma                                                                        |
| `against_not_numeric`                                                             | La columna contra la que se compara no es número                                                  | `…/compare/against/field`                                                       |
| `nothing_to_compare`                                                              | No queda otra medida numérica que comparar                                                        | `…/compare`                                                                     |
| `range_param_missing`, `range_param_ambiguous`                                    | Contra otro período: el dataset no tiene un rango de fechas, o tiene varios y no se dice cuál     | `…/compare`                                                                     |
| `date_filter_not_comparable`                                                      | Contra otro período: un filtro sobre una fecha recortaría el otro período                         | `…/compare`                                                                     |
| `date_dimension_ambiguous`, `date_dimension_unproven`, `date_dimension_not_range` | Contra otro período: la fecha por la que agrupa no es, o no se sabe si es, la que filtra el rango | `…/compare`                                                                     |
| `no_common_value`                                                                 | Una variable filtra columnas sin valor en común                                                   | `filters/<i>/value` del primer filtro que no admite lo de los anteriores        |
| `review_incomplete`                                                               | La revisión no terminó dentro de sus topes, o al guardar el grupo no pudo revisar                 | `/widgets`                                                                      |

`params.name` es el campo; en un filtro van además `actual` (el tipo de la columna) y `variable`.
Los nombres son los del motor, como en el ADR 0163. La tabla `REASONS` obliga a clasificar un
problema nuevo del motor: sin eso no compila.

**3. Las variables de campo** se prueban con cada candidato: la persona puede elegir cualquiera. No
se cruzan entre sí, porque el motor revisa cada campo elegido por su cuenta.

**4. Un filtro por una variable se rechaza si ningún valor de su tipo sirve** (propuesta). El valor
llega al mirar. La revisión prueba con una lista corta de valores de cada tipo de variable y le
pregunta al motor: si alguno pasa, el filtro vale. Así una variable booleana sobre una columna
decimal, o cualquier variable sobre una columna `json`, no se publica; una de texto sobre un número
o una fecha, sí. Sin elegir, ese filtro no se aplica y la página se vería, pero el filtro no podría
servir nunca.

**Con un valor por defecto escrito se prueba ese** (propuesta): es el que ve quien abre la página.
Vale para texto, opción, número, sí o no, granularidad y lista. Los de fecha son relativos y se
prueban con una fecha cualquiera.

**5. Una fila inventada, solo para `datetime`.** Un `datetime` llega como instante (con `Z`) o como
hora de reloj, y el motor solo los distingue al leer una fila (`invalid_value`). Sin filas,
`gte "…T00:00:00Z"` más `lt "…T00:00:00"` sobre el mismo campo se publicaba. Por eso cada filtro
sobre un `datetime` se corre además con una fila de cada forma, y los filtros de una misma
columna tienen que admitir una misma en toda la página: en cualquier widget o resultado, y por el id
del dataset, no por su alias (revisión). Quien decide si un filtro admite una fila sigue siendo el motor.

**6. La comparación contra otra medida.** Si una forma compara así, la revisión corre además
`compareMeasure`, también sin filas, con cada candidato de las variables de campo y con lo que
viaja además de las ranuras (el punto elegido y las opciones, ADR 0160): la comparación cuenta como
medida cada columna que viaja, así que sin eso rechazaría una página que se ve. La comparación
**contra otro período** no se revisa así: ver «Lo que queda sin revisar».

**7. Una variable, un valor.** Una variable es una sola en toda la página. Cada filtro que la usa
dice qué valores de prueba admite su columna, y tiene que quedar alguno que admitan todos, sean del
mismo widget o de dos. La lista de valores depende solo de la variable; por eso las listas de prueba
tienen dos elementos, que es lo que pide `between` y que `in` admite. No se mira `visibleWhen`: dos
widgets que nunca se ven a la vez con columnas sin valor en común tampoco se publican, porque la
variable conserva su valor al pasar de uno a otro.

**8. La revisión corre en el grupo de hilos de las formas** (ADR 0175). Los datos de cada widget se
revisan con `ShapeRunner.review`: los mismos hilos que las formas, el mismo reparto por persona (a
nombre de quien guarda o publica), una parte por widget con turno entre una y otra, el plazo de cada
parte (`SHAPE_STEP_MS`, 30 s), el plazo total del pedido (`SHAPE_DEADLINE_MS`, 60 s), la espera del
primer turno (`SHAPE_WAIT_MS`, 15 s) y los topes de la cola. Al hilo van la página, lo que la base
dice de lo que nombra y las ranuras de cada tipo: **ninguna fila**. En el proceso quedan
`validatePage`, `validatePageWidgets`, leer la base, lo que no mira datos (`checkPageOutline`) y el
cruce final.

- **Una revisión que no termina no vale.** Pasado un tope (`time`, `memory` o `rows`), sale
  `review_incomplete` y la página no es publicable. Guardar la guarda igual, como cualquier página
  con algo pendiente.
- **Si no hay lugar** (cola llena, 15 s sin hilo, memoria de filas llena) **o el hilo no arranca**,
  crear y guardar guardan igual, con `review_incomplete` y `params: { limit: "unavailable", cause }`
  (`cause` es la razón del grupo, o `shape_worker_failed`): guardar no se niega por falta de
  recursos (ADR 0159, punto 2). Validar y publicar responden `rate_limited` con la razón del grupo,
  o `internal`; no cambian nada y se reintentan. Publicar revisa siempre de nuevo: lo guardado así
  se publica cuando el grupo puede revisarlo. Ronda 3 (propuesta): que validar responda el error y
  no `review_incomplete`, porque es una pregunta que se puede repetir.
- **Cortar la petición corta la revisión** (ADR 0175). Las cuatro rutas le pasan `request.signal`;
  quien se va suelta su lugar en el grupo, la llamada termina en `cancelled` y no guarda ni publica
  nada. Un corte nunca se vuelve `review_incomplete`.
- **Pesa en `SHAPE_ROWS_MB`** lo que ocupa copiar su trabajo al hilo (`v8.serialize`), junto con
  las filas de los pedidos de datos.

**9. La revisión corre sin transacción ni candados.** Esperar un hilo dentro de una transacción
tendría las filas de la página y de sus datasets tomadas hasta más de un minuto. Crear y guardar
revisan antes de su transacción: lo que dice la revisión es un aviso. Publicar revisa antes y,
dentro de la transacción, con la página, sus reglas y sus datasets tomados, **vuelve a leer lo que
la página nombra y solo publica si es exactamente lo que revisó**. La versión es inmutable y los
tipos de widget son los del proceso, así que con los mismos hechos la revisión da lo mismo. Si
cambió, revisa de nuevo, hasta `PUBLISH_REVIEW_ATTEMPTS` (3) veces; después responde 409
`page_references_changed` sin cambiar nada. Los grupos y las páginas de destino no se toman con
candado, como antes.

## La prueba que ata la revisión con el motor

`apps/web/src/server/page-shape-check.test.ts`. Las formas salen de las listas cerradas de `core`:
una columna de cada tipo de `DATASET_COLUMN_TYPES`, cada agregación, cada operación de calculado y
de filtro, y cada tipo de variable que un filtro admite. Para cada una que `validatePage` acepta,
afirma que **la revisión la marca si y solo si el motor la rechaza con filas**, que ningún rechazo
queda sin ubicar y que cada uno sale con una ruta de la tabla. El motor se corre ahí con filas de
cada tipo (un dataset con instantes y otro con horas de reloj) y con valores propios para las
variables, distintos de los de la revisión.

**Qué regla nueva da rojo y cuál no.** Una regla de tipos que el motor vea sin filas la hereda la
revisión sola: la prueba queda verde y está bien, porque publicar ya la conoce. Dan rojo las que no
puede heredar: una que solo salte con filas, una que la revisión no sepa ubicar, y un
`ShapeProblem` nuevo, que no compila. Las mutaciones están en la bitácora.

## Lo que se supone, y qué pasa si falla

Salvo donde dice otra cosa, lo que falla es una página publicada con un widget que muestra su error
al mirarla. No se pierde ni se cambia nada guardado.

- **Que una regla que solo salte con filas se note en las filas de la prueba.** Son pocas y fijas
  (con los extremos de cada tipo ordenable). Una que dependa de un valor que no está no se nota.
- **Que la lista de valores de prueba de las variables alcance.** Si falta una forma de valor, el
  error va al otro lado: se rechaza publicar un filtro que un valor sí haría servir. La prueba lo
  busca con su propia lista, por cada tipo de columna.
- **Que el dataset no cambie después de publicar.** Una versión nueva del dataset puede cambiar un
  tipo (ADR 0159, «Tarea 8»): lo responde la ruta de datos.
- **Que la plataforma tenga hilos.** Sin ellos, publicar una página con widgets de datos falla con
  `internal`, como las formas (ADR 0175). No se publica nada sin revisar.
- **Que el empaquetador lleve el hilo a la app armada.** Ver «La app armada».

## Costo, medido

La revisión corre al validar, al guardar y al publicar. Cifras de
`pnpm exec tsx apps/web/src/server/measure/page-review-measure.ts` (mediana de 5 corridas, Node
24.22.3, máquina de desarrollo de 12 núcleos, con carga de otros trabajos: `sysctl -n vm.loadavg`
daba 2 en el último minuto y 9 en los últimos 15). 1.000 columnas es el tope de un dataset. «Total»
es la revisión entera; «en el proceso», lo que de ella queda en el hilo del proceso (lo que no mira
datos, pesar el trabajo, las dos copias entre hilos y el cruce final). No incluye `validatePage`,
`validatePageWidgets` ni las lecturas a la base, que ya estaban.

| Página, con 1.000 columnas                                   | Total    | En el proceso |
| ------------------------------------------------------------ | -------- | ------------- |
| Corriente: 20 widgets con una suma                           | 2 ms     | 1 ms          |
| 200 widgets con 11 formas simples (2.200)                    | 299 ms   | 4 ms          |
| 2.200 formas ordenadas por una variable de campo de 50       | 5.942 ms | 5 ms          |
| 220 formas con 50 filtros por variable de texto (`datetime`) | 1.792 ms | 24 ms         |
| 220 formas que fallan en el calculado 50                     | 697 ms   | 6 ms          |
| 220 formas que fallan en el orden 10, tras 49 calculados     | 853 ms   | 7 ms          |

Una página que compara contra otro período (ronda 3) suma por cada candidato de las variables de
campo una corrida de `pickRangeParam` y `comparePeriod` sin filas. Su costo lo midió la revisión: ver
«Cambios de la revisión».

El peor caso medido, 6 s, corre en un hilo del grupo: el proceso sigue atendiendo, y quien pide
datos de otra persona recibe el hilo entre un widget y otro (después de `SHAPE_SLICE_MS`, 1 s).
Mientras tanto ocupa uno de los hilos de la talla. El arranque de un hilo no está en las cifras. No
se midieron otras combinaciones. Cada filtro se prueba contra su sola columna; un filtro por
variable se prueba con todos los valores de prueba de su tipo, porque hace falta saber cuáles
admite.

## La app armada

Las rutas de páginas son las primeras que arrancan un hilo del grupo. Los recorridos corren sobre la
salida `standalone`, la que se despliega (`apps/web/e2e/serve.ts`), y los del visor publican una
página con widgets de datos: `~/.mixto/e2e-con-turno.sh visor.spec.ts visor-telefono.spec.ts`, sobre
un armado con `MIXTO_BUILD_TEST_WIDGETS=1`, dio 8 de 8. No se probó en un proveedor sin servidor de
verdad.

## Lo que queda sin revisar

Desde la ronda 3, la comparación **contra otro período** (`previous_period`, `previous_year`, un
desplazamiento, una regla o una variable de comparación) también corre su motor sin filas:
`pickRangeParam` elige el rango con los parámetros de la versión publicada y `comparePeriod` se corre
con los dos lados vacíos y un plan de prueba (`PROBE_RANGE`). Así salen las siete reglas de columnas
de la tabla. Dos propuestas que el plan no fijaba: una variable de comparación cuenta como elegida
(todo valor suyo es otro período), y un filtro por una variable sobre una fecha cuenta con un valor
elegido, como lo haría quien mira, así que no se publica.

Quedan sin revisar porque dependen de las filas, de lo que elige quien mira o de la fuente:
`range_not_chosen` (el rango sin valor al mirar), `range_param_not_applied` (la consulta no aplica el
rango), `comparison_range_rejected` (la fuente no admite el rango desplazado),
`date_dimension_outside_range` y `date_dimension_other_zone` (las fechas que llegan),
`duplicate_key`, `comparison_truncated` y `calendar_not_contiguous` (el calendario de la regla salta
fechas). Cuando una falla, el widget muestra sus datos actuales y el error de la comparación (ADR
0162).

## Queda abierto

Nada de lo que traía este cambio: los dos defectos de la primera vuelta (guardar dependía del grupo
y cortar no cortaba el hilo) se arreglaron en la ronda 3, con su prueba.

## Para las tareas que siguen

- **Tarea 8 (ruta de datos), `keep`.** Al mirar, lo que viaja además de las ranuras se arma con la
  misma regla que usa la revisión (`widgetFields` y `outputNames` en `page-references.ts`). Si se
  arma de otra forma, la comparación puede decir una cosa al publicar y otra al mirar.
- **Quien cambie el motor de forma** corre `page-shape-check.test.ts`. Un rechazo nuevo que pueda
  darse en una parte de la forma que hoy no se aísla (`groupBy`, `limit`) sale sin ubicar y la
  prueba lo marca: se le agrega su paso en `locate`.
- **Un tipo de variable nuevo** no compila hasta tener sus valores de prueba (`variableCandidates`).
- **Tarea 8 (ruta de datos).** Al resolver las variables, un valor que no sirva a su columna sigue
  siendo `invalid_value` del motor: la revisión solo asegura que algún valor sirve.
- **Tarea 22 y F3.** Las razones nuevas, y `page_references_changed`, piden su clave es y en, como las demás de
  `PAGE_REFERENCE_REASONS`.

## Cambios de la revisión (2026-11-27)

Revisó: Opus, esfuerzo alto.

- **La forma de fila de un `datetime` se cruza en toda la página.** La revisión pedía una misma
  forma (instante u hora de reloj) solo a los filtros de un mismo resultado. Dos widgets sobre el
  mismo dataset, uno con `gte "…T10:00:00Z"` y otro con `gte "…T10:00:00"`, se publicaban, y con
  cualquier fila del dataset uno de los dos mostraba `invalid_value`: es el caso 2 de otro cambio («el
  mismo campo con tipos incompatibles») repartido en dos lugares. Ahora `checkShape` entrega los
  filtros sobre un `datetime` con las formas que admiten (`rowForms`), `checkData` les suma el id del
  dataset y `assembleReferences` los cruza (`rowFormProblems`), como a las variables con
  `no_common_value`: el problema es `invalid_value` en el primer filtro que no admite lo que admiten
  los anteriores. Vale entre widgets, entre dos alias del mismo dataset, entre el resultado
  principal y uno extra, y con un filtro por variable de valor escrito. Dos datasets distintos no se
  cruzan: cada uno entrega su forma.
- **La prueba que ata suma páginas con dos lectores** (`page-shape-check.test.ts`, «en toda la
  página, una columna `datetime` entrega una sola forma de fila»): publicar marca la página si y
  solo si el motor, con las filas de un mismo dataset, rechaza algún resultado. Sin el arreglo, 2
  pruebas en rojo.
- **El costo de revisar contra otro período, medido.** Con 1.000 columnas, un rango de fechas y
  `previous_period`. Cifras de
  `pnpm exec tsx apps/web/src/server/measure/page-review-period-measure.ts pesado` (y `plano`,
  `liviano`), una corrida en el turno con `vm.loadavg` en 2,4; otra, con 5,2, dio lo mismo con un 5 %
  de diferencia.

  `pesado`: cada resultado con 50 filtros por variable, 50 medidas, 50 calculados y 10 órdenes por
  una variable de campo de 50, agrupando por la fecha del rango.
  `plano`: lo mismo sin agrupar ni medir. `liviano`: solo el orden por la variable y la comparación.

  | Página                                                   | Total     | La parte más larga |
  | -------------------------------------------------------- | --------- | ------------------ |
  | 1 widget pesado y 10 extra                               | 228 ms    | 210 ms             |
  | Widgets pesados hasta el tope de 1 MiB (11)              | 2.229 ms  | 210 ms             |
  | Lo mismo sin agrupar ni medir (15 widgets)               | 3.385 ms  | 211 ms             |
  | 200 widgets y 10 extra, ordenados por una variable de 50 | 18.783 ms | 90 ms              |

  Cabe en los topes: la parte más larga queda lejos de los 30 s (y de los 15 s de espera del primer
  turno de otra persona), y el total, en un tercio de los 60 s. El último caso es tres veces el peor
  sin comparar (5,9 s): con varias personas pidiendo hilos a la vez, su tiempo de reloj crece con los
  turnos que cede, y puede pasar los 60 s; entonces guarda con `review_incomplete` y no publica hasta
  que haya lugar.
