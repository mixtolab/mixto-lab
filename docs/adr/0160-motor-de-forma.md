# 0160. El motor de forma sobre resultados en caché

Fecha: 2026-11-26. Estado: aceptada, revisada. Tarea 6 de F2. Lo marcado como propuesta no
lo pedía el plan.

## Contexto

El porqué de F2 («Enlace de datos») pide que la forma se calcule en el servidor sobre el resultado
que ya está en la caché de F1: un dataset alimenta muchos widgets con una sola consulta a la
fuente. El documento de página (ADR 0151) ya dice cómo se nombra una forma, con una lista cerrada
de operaciones y sin SQL ni fórmulas. Faltaba decir qué hace cada una.

## Qué se decidió

**1. Dos piezas.**

- El motor, `shapeResult` en `packages/query/src/shape.ts` (y los valores en `shape-values.ts`),
  es puro: recibe columnas, filas y si venían cortadas, la forma y el contexto. No lee nada y no
  cambia lo que recibe. No suma dependencias.
- La entrada, `runShapedQuery` en `apps/web/src/server/query-shape.ts`, corre el dataset
  publicado con `runQuery` (origen `page`) y aplica cada forma sobre ese único resultado.

**2. El aislamiento no es del motor: es del camino.** La entrada no arma llaves, no lee la caché,
no recibe de quien llama un resultado ni su llave, y no guarda las formas. Los datos de cada pedido
son lo que `runQuery` le entregó a quien pide, con su permiso, su decisión de acceso y la llave del
ADR 0041 (espacio, conexión, estado de la conexión, dataset, versión y decisión). La zona y el
idioma se leen de la fila del espacio, después de `runQuery`.

**3. El orden.** Filtros; agrupar y agregar; calculados que no miran un acumulado; orden; límite y
resto; acumulados y lo que sale de ellos; y al final se entregan solo las columnas que usan las
ranuras, `compare.measure` y `keep` (propuesta: «al navegador solo viaja lo que cada widget
dibuja»).

**4. Filtros.**

- Un nulo no cumple ninguna comparación, tampoco `ne` ni `not_in`, como en SQL. Para eso están
  `is_null` y `not_null`.
- `between` incluye los dos extremos. Al revés no trae nada.
- Una fecha sola sobre un `datetime` compara el día entero: «hasta el 31» incluye todo el 31. Un
  instante (con `Z`) cae en el día que sea en la zona del espacio; una hora de reloj, en el suyo.
  Con fecha y hora completas se compara por el tiempo, y un instante no se compara con una hora de
  reloj (`invalid_value`).
- El texto es igual letra por letra. Para `gt` y `lt` manda el idioma del espacio.
- Una variable sin elegir (`null`, y como propuesta también el texto o la lista vacíos, el
  «vacío» de `visibleWhen`) no filtra. Una variable que no llegó es `unknown_variable`: nunca un
  filtro de menos.
- La lista de `in` y `not_in` que llega por variable admite hasta 10.000 valores
  (`SHAPE_LIST_MAX`, propuesta).

**5. Números exactos.** `integer` y `decimal` se suman como enteros grandes con escala, nunca como
número de JavaScript.

| Operación                               | Tipo que entrega                                                                                                |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `sum`                                   | El de la columna. Un `integer` que no cabe exacto viaja como texto                                              |
| `avg`                                   | `decimal` (o `float` desde `float`): hasta 12 decimales más que la columna, la mitad lejos del cero (propuesta) |
| `count`, `count_distinct`, `count_rows` | `integer`                                                                                                       |
| `min`, `max`                            | El de la columna: todo tipo con orden (`json` y `binary` no tienen)                                             |
| `ratio`, `share`                        | `float`. Entre exactos se divide una sola vez sobre los enteros: `0.3 / 0.1` da 3                               |
| `cumulative`                            | El de su campo                                                                                                  |

`float` se suma con compensación (Neumaier). Con divisor cero o nulo, `ratio` y `share` son nulos.
Como en SQL, la suma, el promedio, el mínimo y el máximo de ningún valor son nulos, y los conteos,
cero. Sin `groupBy`, un total sin filas es una fila; con `groupBy`, ninguna. El nulo es un grupo.
Para agrupar y contar distintos, `1.5` y `1.50` son el mismo valor, y dos JSON con las claves en
otro orden también. El texto no se normaliza.

**6. Las medidas que no se suman.** El total de un campo es la medida calculada sobre todas las
filas que pasaron el filtro, nunca la suma de las filas de la salida. De ahí salen:

- `share`: el valor sobre ese total, de antes del límite. Con un conteo distinto o un promedio,
  las participaciones no suman 1. El total de una razón es la razón de los totales, y el de un
  acumulado, el total de su campo: `share` de un acumulado es la curva de Pareto.
- La fila del resto: cada medida se calcula desde las filas del resultado de los grupos que
  quedaron fuera. Sus columnas de agrupación van en `null`, y `restRow` dice cuál es (un grupo
  real también puede ser `null`). Su nombre lo pone la pantalla. Sin medidas no hay fila.
- `cumulative`, en cambio, es lo que dice su nombre: la suma corrida de las filas como quedaron.
  Sobre un promedio o un conteo distinto suma esos números.

**7. Orden.** El nulo va al final en los dos sentidos (propuesta). El texto se ordena con el idioma
del espacio, y los códigos desempatan. Un `datetime` se ordena por el tiempo: como texto, `…00.5Z`
quedaría antes que `…00Z`. Con grupos, un empate se desempata por las columnas de agrupación, de
menor a mayor (propuesta), para que los N primeros no dependan del orden en que entregó la fuente.
Sin grupos, lo empatado queda como venía. Sin `sort`, el orden es el del resultado, y `limit` toma
los primeros.

**8. Lo que no se calcula.** Cada caso es un error con su razón (`validation_failed`, con
`details.reason = "shape_not_applicable"` y `details.problem`), sin valores de datos:

| `problem`             | Cuándo                                                                                                       |
| --------------------- | ------------------------------------------------------------------------------------------------------------ |
| `unknown_field`       | El campo no está. Una columna oculta da lo mismo que una que no existe                                       |
| `ambiguous_field`     | El resultado trae dos columnas con ese nombre y la forma lo nombra                                           |
| `duplicate_field`     | La salida tendría dos campos con el mismo nombre                                                             |
| `wrong_type`          | `sum` de un texto, orden o filtro de comparar sobre `json`, y así                                            |
| `field_masked`        | Un filtro sobre una columna que llega vacía por permisos: daría cero filas y un total falso                  |
| `unknown_variable`    | Falta una variable que la forma nombra                                                                       |
| `invalid_value`       | El valor de un filtro o de una variable no es de su tipo, o el selector de métrica pide un campo no ofrecido |
| `rest_needs_measures` | `limit.rest` sin `groupBy` ni `measures`                                                                     |
| `sort_by_cumulative`  | `sort` por un acumulado, o por algo que sale de él: el acumulado depende del orden                           |
| `truncated_input`     | El resultado venía cortado y la forma agrupa, agrega, ordena, limita o calcula una participación             |

- **Cortado.** Un total, un orden o los N primeros sobre una parte de las filas parecen completos
  y no lo son, así que no se calculan (propuesta). Los filtros, las razones y el acumulado sin
  orden sí, y la salida lleva `truncated: true`.
- **Columnas vacías por permisos** (ADR 0032). Toda medida o calculado que sale de una llega nulo
  y con `masked`, también `count`: «0» sería un dato falso.
- **Selector de métrica.** El motor recibe lo elegido y los candidatos de la variable, y solo
  admite un candidato. Así una dirección web no pone en una ranura otra columna del resultado.
- En la entrada, una forma que falla no deja sin datos a las demás. Cualquier otro error sí sale.

**9. Topes y esperas.**

- Un pedido admite hasta `SHAPED_RESULTS_MAX` formas (`PAGE_MAX_WIDGETS` por 1 más
  `PAGE_MAX_EXTRA_RESULTS`: 2.200).
- El motor es sincrónico y no espera nada. Lo acotan las filas del resultado, que el motor de
  consultas corta en `QUERY_MAX_ROWS` y `QUERY_MAX_RESULT_MB`, y las operaciones que el esquema
  deja nombrar (50 filtros, 10 agrupaciones, 50 medidas, 50 calculados, 10 órdenes).
- Entre una forma y la siguiente la entrada le devuelve el turno al proceso y mira la señal de
  quien pide: si dejó de esperar, no calcula el resto. Una forma ya empezada no se corta.
- No hay caché de formas ni lista en memoria que sobreviva al pedido. La memoria de números leídos
  de una columna y la del día de cada instante viven lo que dura una forma y tienen a lo más una
  entrada por fila.

## Costo, medido

`pnpm exec tsx packages/query/src/measure/shape-measure.ts Etc/GMT+3` (100.000 filas y 8
columnas, el tope de filas de fábrica; 8,8 MiB en JSON; Node 24.22.3, en la máquina de
desarrollo). Mediana de 5 corridas. La última columna es el mismo comando con `1000000` al final.

| Caso                                      | 100.000 filas | 1.000.000 filas |
| ----------------------------------------- | ------------- | --------------- |
| Sin forma (solo escoger columnas)         | 11 ms         | 154 ms          |
| Total: suma, promedio y distintos         | 17 ms         | 204 ms          |
| 200 grupos, orden y 10 primeros con resto | 50 ms         | 669 ms          |
| Un grupo por fila, con razón y orden      | 169 ms        | 2.279 ms        |
| Orden por dos textos                      | 138 ms        | 2.185 ms        |
| Filtro por día sobre instantes            | 271 ms        | 2.934 ms        |
| 50 filtros decimales que pasan todo       | 522 ms        | 5.258 ms        |
| 50 sumas decimales por 200 grupos         | 66 ms         | 787 ms          |
| 50 conteos distintos de texto             | 311 ms        | 2.976 ms        |

La tabla no tiene el peor caso: está en «Cambios de la revisión». El tiempo crece con las filas.
Más de 1.000.000 de filas no se midió, tampoco un resultado de 50 MiB ni decimales de cientos de
dígitos. Ninguna prueba mide tiempos: dependen de la máquina.

## Consecuencias y supuestos

- **El supuesto de los topes de fábrica no alcanza** (revisión, abajo): con esos topes, una forma
  que el documento v1 acepta tiene al proceso ocupado casi 4 s. Lo que se pierde es tiempo de
  respuesta de todo el proceso; los números no cambian.
- Cada pedido de formas es una ejecución del historial, no una por forma.
- El orden de texto depende de los datos de idioma de Node (`Intl.Collator`): otra versión de Node
  podría ordenar distinto dos textos muy parecidos.

## Para las tareas que siguen

- **Tarea 8 (ruta en lote).** Juntar las formas por dataset y parámetros y llamar a
  `runShapedQuery` una vez por cada junta. La forma, las ranuras y `keep` salen de la **página
  publicada**, nunca de la petición del navegador; del navegador solo llegan valores de variables.
  Resolver ahí los valores por defecto y relativos (un rango llega como `[desde, hasta]`),
  revisar cada valor contra el tipo de su variable, y pasar en `fields` los candidatos de la
  página. En `keep` van los campos del punto elegido (`set_variable.from`, `open_page.pass`) y los
  que nombran las opciones del widget (ADR 0157). `visibleWhen` por grupo se cumple ahí.
- **Tarea 7 (comparación).** El resultado desplazado es otra llamada, con otros parámetros; su
  forma es la misma. `compare.measure` ya viaja.
- **Tareas 9 y 12 a 15.** `restRow` dice cuál es la fila del resto y la pantalla la nombra con sus
  claves es y en. `truncated`, `masked` y `shape_not_applicable` tienen que verse como estados del
  catálogo.
- **Tarea 5 o 9.** Al guardar o publicar se pueden revisar contra las columnas del dataset los
  campos y tipos que el documento no conoce, y avisar de `rest_needs_measures` y
  `sort_by_cumulative` antes de que alguien abra la página.
- **Tareas 28 y 33** (nivel, tendencia y tramos) entran como pasos de este mismo orden, con la
  versión 2 del documento.
- Si se suben los topes, mover el motor a un hilo aparte (`worker_threads`) es la salida; el motor
  es puro y se puede mover sin cambiarlo.
- Empujar la forma hasta la fuente sigue siendo posible: el enlace es declarativo.

> **Nota del 2026-11-26 (ADR 0162, tarea 7).** `runShapedQuery` no compara. Del `compare` de una
> forma solo usa la columna de `compare.measure`, que viaja; no devuelve ninguna comparación ni
> avisa que no la hizo. Un resultado que pide comparación pasa por `runComparedQuery`, que está en la
> misma lista de superficies que leen datos (`connection-boundary.test.ts`), y `shapeResult` se llama
> en la app desde las dos entradas, no solo desde `query-shape.ts`.

## Cambios de la revisión

Revisó Opus 5.5 con esfuerzo alto, el 2026-11-26. Tres graves: uno de mantenimiento, arreglado; otro
de mantenimiento, abierto, porque pide una decisión de diseño; y uno de la fase, abierto, porque
cambia el contrato de la tarea 3. Los números del motor coinciden con los calculados
a mano por la revisión (sumas exactas con enteros que no caben en un número, promedio, conteo
distinto, mínimo y máximo, participación de un promedio que no suma 1, fila del resto, nulos al
final, empates, `ne` y `not_in` con nulos, bordes de `between`, y el día de un instante en
`America/Santiago` en los dos cambios de hora de 2026).

### Grave arreglado (de mantenimiento): la entrada dejaba pasar una superficie sin su prueba

`connection-boundary.test.ts` pide que cada superficie que lee datos llame a `runQuery`, esté en
`ENGINE_CALLERS` y traiga su prueba de filas y columnas. `runShapedQuery` llama a `runQuery` por
dentro: la ruta de la tarea 8, que la va a llamar, no aparecía en ninguna lista. Ahora hay una
lista propia, `SHAPED_CALLERS` (vacía), y `shapeResult` solo se llama desde `server/query-shape.ts`.
Con un archivo de prueba que llama a `runShapedQuery`, la prueba nueva da rojo; sin ella, verde.

### Grave abierto (de mantenimiento): una forma que el documento acepta deja al proceso sin atender

**Nota del 27-dic-2026:** ya está arreglado: las formas corren en hilos aparte
([ADR 0175](0175-las-formas-corren-en-hilos.md)). Lo que sigue describe cómo era entonces.

El supuesto de arriba («topes del orden de los de fábrica») no alcanza. Con los topes de fábrica
(100.000 filas, bajo los 50 MiB) y una forma que `validatePage` acepta, el caso «peor caso» que la
revisión sumó a `shape-measure.ts` (50 filtros por día, un grupo por fila, 50 conteos distintos y 50
participaciones, orden por tres campos) tarda **3.798 ms** de mediana. El resto de la tabla se midió
con un arnés de la revisión que no quedó en el repo: el mismo bucle de la entrada (una forma,
`await setImmediate()`, la siguiente) con un temporizador de 10 ms que anota cuánto esperó, sobre
100.000 filas de seis textos (13,5 MiB) y una forma parecida, con orden por siete campos:

| Lo medido (Node 24.22.3, máquina de desarrollo)                          | Resultado |
| ------------------------------------------------------------------------ | --------- |
| Una forma, en el hilo del proceso                                        | 4.778 ms  |
| De eso, las 50 participaciones (una división exacta por fila y campo)    | ~3.600 ms |
| Tres formas en el bucle de la entrada: lo más que esperó otro trabajo    | 9.403 ms  |
| Doce formas comunes (período sobre un `datetime`, agrupar, sumar, orden) | 3.905 ms  |
| Copiar las filas a otro hilo (`structuredClone`)                         | 71 ms     |

- **Devolver el turno entre formas no basta**: dentro de una forma no se atiende nada, y entre la
  primera y la segunda tampoco corren los temporizadores (con dos bloques de 500 ms y
  `await setImmediate()` entre ellos, un temporizador de 10 ms esperó 1.003 ms).
- **El caso común sí llega a Velocidad.** Con filas de grano por hora, doce formas de período
  (agrupar por tienda, sumar y ordenar) tardan 190 ms filtrando por una `date` y 291 ms por un
  `datetime`. Los 3,9 s de la tabla son con un segundo distinto por fila, el peor caso para la
  memoria de días. Por eso el grave es de mantenimiento: lo que falla es el peor caso, que deja al
  proceso sin atender, y su arreglo cambia la entrada, no el motor que usan las tareas 7, 8 y 28.
- **Camino propuesto**, para decidir antes de que la tarea 8 exponga la entrada a una ruta: la
  forma corre fuera del hilo del proceso, en un grupo fijo de `worker_threads` con tope de memoria
  (`resourceLimits`), que se termina si quien pide deja de esperar. Copiar las filas al hilo cuesta
  71 ms con 13,5 MiB, una vez por dataset. Aparte, el motor puede bajar su costo por fila donde se
  midió: el filtro por día, comparando el instante contra los bordes del día en la zona, calculados
  una vez por filtro; y la división exacta de `share` y `ratio`. Un tope de filas propio de la
  forma sería un parche: con los topes de fábrica ya se llega a casi 4 s.
- **La memoria de la salida tampoco tiene tope** (menor, abierto): diez formas de tabla sin `limit`
  sobre un resultado de 100.000 filas (6,8 MiB en JSON) suman 84 MiB de memoria; un pedido admite
  2.200 formas.

### Grave abierto (de la fase): el documento acepta formas que el motor no puede aplicar

**Nota del 27-dic-2026:** ya está cerrado: al publicar se revisan las columnas reales
([ADR 0177](0177-publicar-corre-el-motor-de-forma-sobre-las-columnas.md)).

«Documento sólido» pide que toda página guardada valide; estas validan y no se pueden ver. Las tres
se reconocen sin conocer las columnas del dataset, así que el arreglo va en `validatePage`
(`packages/core/src/page-document.ts`), con ruta y razón, y no en el motor:

- `limit.rest: true` sin `groupBy` ni `measures` (`…/shape/limit/rest`);
- un `sort` por un `cumulative`, o por un calculado que sale de él (`…/shape/sort/<j>/field`);
- sin `groupBy` ni `measures`, un calculado que nombra otro calculado declarado después o a sí mismo
  (`…/shape/calculated/<i>/…`): el motor da `unknown_field` o `duplicate_field`. Este no estaba en
  «Queda abierto» del PR.

Es el contrato aprobado de la tarea 3 (ADR 0151): lo decide el equipo. Las tablas de páginas entraron a
main con la tarea 5 el mismo día: si al ajustarlo ya hay páginas guardadas con alguna de las
tres formas, ajustar la v1 pide su conversión con prueba; si no hay, no.

### Pruebas que suma la revisión (pasan)

- `query-shape.test.ts`: un resultado cortado que sale de la caché sigue sin total; dos pedidos a
  la vez sobre el mismo dataset van una vez a la fuente; dos personas con políticas distintas, a la
  vez y con la caché vacía, reciben cada una lo suyo.
- `shape-measure.ts` suma el peor caso a su tabla.
- La prueba del cambio de hora (`shape.test.ts`), que el PR no había probado sin su guarda: con el
  día calculado con un desfase fijo dan rojo ella y «los bordes del calendario no rompen el
  filtro».

> **Nota del 2026-11-26 (ADR 0175, arreglo).** El «grave abierto» de arriba se arregló: las
> formas corren en un grupo fijo de `worker_threads` con tope de memoria y de tiempo, y el filtro
> por día y la división de `share` y `ratio` cuestan menos por fila. Lo que dice «Topes y esperas»
> sobre devolverle el turno al proceso entre una forma y la siguiente ya no es así: ahora el
> proceso no calcula ninguna. El resultado de cada forma es el mismo.

> **Nota del 2026-11-26 (ADR 0177).** `shapeResult` tiene un tercer llamador en la app,
> `server/page-shape-check.ts`: al publicar lo corre sobre las columnas de un dataset, sin filas
> leídas, para preguntarle qué rechaza.

## Nota del 2026-11-27 (ADR 0189, arreglo)

El motor trabaja por dentro con una tabla por columnas, sin copiar las filas de origen y soltando
cada columna después de su último lector. Lo que entrega no cambió; el peor caso tarda 1,5 s en vez
de 2,2 en su hilo de 384 MiB y necesita 200 MiB en vez de 312 (ADR 0189).
