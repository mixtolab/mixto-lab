# 0162. La comparación de período y sus dos reglas de alineado

Fecha: 2026-11-26. Estado: aceptada, revisada. Tarea 7 de F2. Lo marcado como propuesta no
lo pedía el plan.

## Contexto

El porqué de F2 («Enlace de datos») pide que el motor pida el mismo dataset con el rango desplazado,
alinee las dos series y entregue valor, comparación y variación. La regla la define quien arma la
página (respuesta 4 del equipo): un desplazamiento, un calendario propio, o una consulta que ya trae la
columna de comparación. El documento de página ya la nombra (ADR 0151, `compare`) y el motor de
forma ya agrupa y mide (ADR 0160).

## Las dos reglas de alineado

Alinear es decir con qué fecha se compara cada fecha. Hay dos reglas:

1. **Desplazamiento** (`shift`): tantos días, semanas, meses o años atrás.
2. **Calendario propio** (`calendar`): un dataset de la persona dice, fecha por fecha, con cuál se
   compara.

La tercera forma del porqué, una columna que la consulta ya trae (`compare.against.kind =
"measure"`), no alinea fechas: ni se desplaza ni se consulta de nuevo.

**Por qué estas dos y no otras.**

- **No por posición** (el primer punto con el primero, el segundo con el segundo). Con un día sin
  datos en cualquiera de las dos series, todo lo que sigue queda corrido y parece correcto. Las
  filas se emparejan por llave: las dimensiones iguales y la fecha pasada por la regla.
- **No «misma fecha» y «mismo día de la semana» como dos reglas hechas** (el valor por defecto de la
  pregunta 4, antes de la respuesta del equipo). Las dos son desplazamientos que la persona elige: un
  año atrás es la misma fecha; 52 semanas atrás, el mismo día de la semana. Traerlas hechas sería una
  regla del producto.
- **Ningún calendario ni feriado de fábrica.** Un calendario comercial o un feriado móvil solo lo
  sabe quien lo usa: va como datos suyos.

`previous_period` y `previous_year` del documento son desplazamientos. `previous_year` es un año.
`previous_period` (propuesta): si el rango son meses enteros, retrocede tantos meses como tiene (mes,
trimestre o año anterior, como `resolveRangePreset` con `previous`); si no, tantos días como dura. Un
rango de 28 días que justo es un febrero entero cuenta como un mes: se compara con enero entero.

## Cada fecha con su pareja

La tabla se comprueba en `compare.test.ts` (con el motor de forma de verdad), en
`compare-dates.test.ts` y, para los cambios de hora, en una zona del norte y una del sur.

| Caso                                     | Desplazamiento                              | Calendario                                                                        |
| ---------------------------------------- | ------------------------------------------- | --------------------------------------------------------------------------------- |
| 29 de febrero contra un año sin él       | Sin pareja (`no_counterpart`)               | La que diga; sin fila, error                                                      |
| 29 a 31 de marzo contra un febrero de 28 | Sin pareja. No se repite el 28              | Dos fechas contra la misma es error                                               |
| Una semana que cruza el año              | Aritmética de días                          | La que diga                                                                       |
| El mes en curso (rango del mes entero)   | Contra el mes anterior entero; `inProgress` | La que diga, para el rango entero: uno que llega solo hasta hoy es `missing_date` |
| Un día sin datos en el actual            | El punto sale en `comparisonOnly`           | Igual                                                                             |
| Un día sin datos en el anterior          | `no_comparison`                             | Igual                                                                             |

- **Sin pareja es `null`, nunca «la más parecida»** (propuesta): recortar al 28 contaría ese día
  varias veces.
- **El rango que se pide** (`shiftRange`). En meses y años, un extremo que no existe se acerca hacia
  adentro. Si el rango son meses enteros, se compara con meses enteros: febrero contra los 31 días de
  enero. Toda pareja cae dentro del rango pedido (lo comprueba una prueba sobre más de 10.000
  parejas). Al revés no: puede haber fechas pedidas que no son pareja de ninguna. Cuentan en el total
  de la comparación (es el período anterior entero) y en la serie salen en `comparisonOnly`. Por eso
  **el total de la comparación puede no ser la suma de la serie alineada**.
- **El mes en curso no se recorta** a los días transcurridos (propuesta): sería una regla del
  producto. Sale `periods.inProgress` para que la pantalla lo diga. Quien quiera «hasta hoy contra
  hasta el mismo día» elige un rango que termine hoy.
- **Calendario.** Las parejas tienen que ser anteriores a su fecha y a lo más 36.600 días atrás
  (propuesta: es lo que significa «fuera de rango»). La comparación es **exactamente** el conjunto de
  parejas. Si no es un tramo seguido, las filas de origen se filtran por la fecha antes de la forma,
  así totales y participaciones salen solo de ellas; si el resultado no trae esa fecha (un total), es
  `calendar_not_contiguous` y no un total con días de más.

## Cambios de hora

Una fecha sola es aritmética de días. Un `datetime` se compara por **el reloj de la zona del
espacio**: las 09:00 con las 09:00. La hora que se repite al atrasar son dos puntos, primera con
primera y segunda con segunda; la que no existe al adelantar no tiene pareja. Si **todos** los puntos
de los dos lados son el primer instante de su día, la serie es por día y solo cuenta la fecha: así un
día que empieza a la 01:00 se compara con uno que empieza a las 00:00. La zona llega de la
configuración del espacio. Supuesto: ninguna zona cambia dos veces en una misma hora (el adelanto se
pregunta en los bordes de cada hora). Si fallara, los puntos de esa hora se leerían con el reloj
equivocado.

### En qué zona corta los días la fuente

El rango viaja como fechas y los días los corta la consulta de cada dataset. Si devuelve instantes,
la serie se alinea con el reloj de la zona del espacio, y eso solo es correcto si la consulta cortó
los días en esa misma zona. No es lo que pasa por defecto: el conector de Postgres abre la sesión con
`TimeZone=UTC` (`packages/connector-postgres/src/connection.ts`), así que un `timestamptz` filtrado
sin más se filtra por día UTC.

Se midió con una fuente de un dato por hora que entrega el día UTC pedido, en una zona atrasada y con
el cambio de hora entre los dos períodos: la tolerancia de «un punto antes del rango» aceptaba la
víspera, y una hora salía `no_comparison` aunque la fuente la tenía (cae fuera de la ventana UTC del
rango desplazado). Tolerar además un día después, para las zonas adelantadas, repetía el defecto.
Limitar la serie a columnas `date` sacaba la comparación por hora y los cambios de hora que pide la
tarea. Por eso (propuesta):

- una columna `date` y una hora **sin** zona siguen igual: antes del rango puede caer un tramo;
- un **instante** antes del rango solo vale si es el principio de su día en la zona del espacio (un
  tramo cortado en ella), y uno solo; después del rango, ninguno;
- si el instante que sobra es del día de al lado, la razón es `date_dimension_other_zone`: la
  consulta tiene que cortar los días en la zona del espacio, o devolver la fecha como `date` o como
  hora sin zona. Más lejos, es `date_dimension_outside_range`.

Los totales sin fecha en el resultado no se miran: son sobre los días de la fuente, los mismos en los
dos períodos. **Supuesto:** la comprobación ve la zona de la fuente por las horas que entrega. Si una
fuente corta en otra zona y en los bordes de ese pedido no tiene ningún dato, pasa; con un cambio de
hora entre los períodos, una hora del borde puede salir `no_comparison`. No se pierden ni se cambian
datos, y no se empareja nada que no corresponda.

## Valor, comparación y variación

Por cada medida: `{ value, comparison, variation: { delta, ratio, status } }`. `delta` es
`valor - comparación`, exacto en `integer` y `decimal` (la aritmética del ADR 0160). `ratio` es
`delta / |comparación|` (propuesta: el valor absoluto, para que el signo sea el del cambio). **Con
comparación cero o nula, `ratio` es `null` y `status` dice por qué**; nunca `Infinity` ni `NaN`.

| `status`                                                                  | `delta`         | `ratio` |
| ------------------------------------------------------------------------- | --------------- | ------- |
| `ok`                                                                      | número          | número  |
| `zero_base`                                                               | el valor        | `null`  |
| `no_comparison`, `no_value`, `no_counterpart`, `not_comparable`, `masked` | `null`          | `null`  |
| `too_large` (solo con flotantes o cocientes que no caben)                 | número o `null` | `null`  |

Sobre una fila del resto (`limit.rest`), la comparación son las filas del otro período que no son de
los grupos que quedaron. Una participación, un acumulado y lo que sale de ellos no se pueden sacar de
esas filas: `not_comparable`.

## Lo que no se compara

Son errores `validation_failed` o `forbidden` con `details.reason = "comparison_not_applicable"` y
`details.problems`, cada uno `{ path, reason, params }` como en el documento (ADR 0151, punto 4). La
ruta es la de `compare` en el documento. Los del calendario cuelgan de `<ruta>/against/calendar`, y
los de sus filas siguen hasta la celda: `.../rows/3/<columna>` o `.../dates/<fecha>`.

- Reglas: `rule_not_found`, `rule_not_in_page`, `unknown_variable`, `invalid_value`.
- Rango: `range_param_missing`, `range_param_ambiguous`, `range_param_unknown`, `range_not_chosen`,
  `comparison_range_rejected` (el dataset no admite el rango desplazado) y `range_param_not_applied`
  (la consulta del dataset no aplica el rango: ver «Cambios de la revisión»).
- Calendario: `calendar_not_found`, `calendar_forbidden`, `calendar_failed`,
  `calendar_column_missing`, `calendar_wrong_type`, `calendar_masked`, `calendar_truncated`,
  `calendar_not_contiguous`, y de sus filas `invalid_date`, `missing_value`, `duplicate_date`,
  `missing_date`, `out_of_range` (lista con el tope del documento, 100).
- Resultado: `nothing_to_compare`, `against_not_numeric`, `duplicate_key`, `comparison_truncated`,
  `date_filter_not_comparable` (un filtro de la forma sobre una fecha recortaría el otro período),
  `date_dimension_ambiguous`, `date_dimension_outside_range`, `date_dimension_other_zone`.
- Entre las dos consultas: `dataset_changed`, `access_changed`.

Una variable de comparación que pide una regla solo puede nombrar **una que la página ya nombra**
(propuesta): así la dirección web no suma reglas ni calendarios, y se sabe de antemano qué datasets
usa la página.

## Las reglas guardadas

- Tabla `comparison_rule` (migración 0039): espacio, nombre único en el espacio, el documento
  `comparison-rule` v1 con su versión de esquema, y `revision`.
- Rutas: `GET` y `POST /api/w/[slug]/comparison-rules`; `GET`, `PATCH` y `DELETE` en
  `/comparison-rules/[ruleId]`. **Todo pide `page.edit`** (propuesta: las reglas son de quien arma
  páginas; quien mira no las lee, el servidor las aplica por él). Cada cambio queda en la auditoría.
- El **nombre no cambia**: las páginas la nombran con él (propuesta). Cambiar pide `baseRevision`
  (409 `stale_rule`). Un cambio rige desde ya en las páginas publicadas que la nombran.
- Borrar una regla que usa la versión publicada o la última de una página pide confirmar. Tope: 500
  por espacio.
- Guardar una de calendario pide que su dataset esté publicado en el espacio y traiga las dos
  columnas como fechas. El calendario no es clave foránea: borrar su dataset se permite, y la regla
  queda con su error.
- **El calendario es un dataset en uso** (`pageDatasetsInUse` en `@mixto/core`): lo miran publicar
  (`broken_comparison_calendar`, que toma la regla y sus datasets con `for share`) y «dónde se usa»
  de un dataset, que suma la regla (`comparison_rule`) y las páginas que la nombran. La consulta que
  busca esas páginas repite en SQL los lugares de `pageComparisonRuleNames`; una prueba compara las
  dos.
- Dos cambios a la vez: crear toma la fila del espacio (`for no key update`) para contar el tope;
  cambiar y borrar, la de la regla; guardar un calendario toma su dataset con `for share`. Las
  esperas las corta el plazo de sentencia del pool (ADR 0088).

## La entrada en la app

`runComparedQuery` (`apps/web/src/server/query-compare.ts`).

- Todo sale de `runQuery` con el actor de quien pide: lo actual, el otro período y el calendario.
  **El calendario puede estar en otra conexión del mismo espacio** (decisión del orquestador,
  2026-11-26): lo nombra a propósito quien define la regla, y se lee con el acceso de quien mira. De
  otro espacio no existe (`calendar_not_found`). El otro período sale del mismo dataset.
- Si el acceso de quien mira le esconde filas o columnas del calendario y con lo que ve no se puede
  alinear, la respuesta es `calendar_forbidden`, no «faltan fechas».
- **Lo negado queda en el registro de seguridad** (ADR 0122). Un `forbidden` que sale como aviso no
  pasa por `handleApi`: la entrada lo anota, una línea por razón y por pedido. Quien la llama le
  pasa el registro (`securityLog`, obligatorio) y los datos de la petición (`requestInfo`).
- El rango se resuelve una vez, con el mismo instante, y viaja fijo en las dos consultas.
- Si las dos consultas no corrieron sobre la misma versión y conexión (se lee de `query_run`), o la
  decisión de acceso de quien pide es otra al terminar, no se compara. Supuesto: el acceso no cambia
  y vuelve a cambiar en medio de un pedido; si pasara, la variación mezclaría dos alcances que la
  persona tuvo, y el pedido siguiente ya sale bien.
- Una comparación que falla no deja sin datos actuales a su forma, y nunca se reemplaza por otra.
- **Cuántas consultas.** La de lo actual, una por cada rango distinto que haya que desplazar y una
  por cada calendario distinto. Un pedido admite hasta 2.200 formas (`SHAPED_RESULTS_MAX`: 200
  widgets por 11 resultados), así que ese es el tope de rangos distintos. Van de a una, cada una con
  los plazos del motor, y quien deja de esperar corta las que faltan (`signal`). La lista de
  consultas recordadas vive lo que dura el pedido.
- **`request.limits` rige para todas, el calendario incluido** (propuesta). Solo puede bajar límites:
  es lo que quien pide está dispuesto a gastar en el pedido. Si con ellos el calendario llega
  cortado, la respuesta es `calendar_truncated`, nunca un alineado a medias. La tarea 8 no debe bajar
  `maxRows` pensando en lo que dibuja un widget: cortaría también las filas de las que salen las
  formas.

## Supuestos

- **La única dimensión de fecha del resultado es la fecha que el rango filtra.** El documento no
  dice cuál es. Se comprueba lo que se puede: ningún punto después del final del rango y a lo más uno
  antes del principio (la semana o el mes ya empezado), en los dos períodos (con instantes, lo de «En qué zona corta los días la fuente»). Si otra fecha (el alta
  de quien compra, con el rango sobre la compra) cupiera entera en esos límites, se desplazaría como
  si fuera la del rango y la comparación emparejaría filas que no corresponden. No se pierden ni se
  cambian datos. Cerrarlo pide que el documento nombre la fecha (versión 2). Por la misma
  comprobación, una consulta que trae a propósito más fechas que su rango no se puede comparar por
  serie.
- Las columnas medida de una forma que no agrupa son las que la versión publicada marca como medida.

## Costo, medido

`pnpm exec tsx packages/query/src/measure/compare-measure.ts America/Santiago` (100.000 filas por
lado, Node 24.22.3, mediana de 5, máquina de desarrollo). «Dos formas» es aplicar la forma a cada
resultado, que se haría igual; «Comparar» las incluye.

| Caso                              | Dos formas | Comparar |
| --------------------------------- | ---------- | -------- |
| total                             | 21 ms      | 19 ms    |
| un grupo por fila (día y tienda)  | 120 ms     | 281 ms   |
| 200 grupos, 10 primeros con resto | 40 ms      | 59 ms    |
| un instante distinto por fila     | 116 ms     | 589 ms   |

La máquina estaba cargada por otros trabajos: sirven las proporciones más que las cifras. Leer
instantes es lo caro, y por eso el adelanto de la zona se pregunta a `Intl` una vez por hora y no
una vez por instante. Es trabajo sincrónico, como el motor de forma. No se midió con más de
100.000 filas.

## Para las tareas que siguen

- **Tarea 21 (editor).** La pantalla para crear y editar reglas va ahí: aquí solo hay API (decisión
  del orquestador, 2026-11-26). También traduce con claves es y en las razones de arriba y
  `broken_comparison_calendar`.
- **Tarea 8 (ruta en lote).** Llama a `runComparedQuery` con la página publicada: la forma, `compare`
  con su ruta y `pageRules` (`pageComparisonRuleNames`) salen de ella, nunca de la petición. Para el
  permiso y las referencias, los datasets son `pageDatasetsInUse`. Hoy `runQuery` pide `query.edit`:
  quien solo mira todavía no puede pedir nada de esto.
- **Tarea 26 (contexto para agentes).** Los datasets en uso salen de `pageDatasetsInUse`.
- **Usos de un dataset sin nombre.** A quien no puede ver de dónde sale un uso le llega con
  `name` vacío (páginas, ADR 0159, y ahora reglas), y el aviso de cambio de esquema une los nombres
  tal cual. Hoy no pasa: todo rol de fábrica con `query.edit` tiene `page.edit`. Los roles a medida
  de F4 tienen que decir «otros usos» en vez de un nombre vacío.
- **Tareas 9 y 12 a 15.** Cada `status` y cada razón tienen que verse como estados; `forbidden` es el
  de sin permiso. `comparisonOnly` son los huecos de la serie actual.
- **Tarea 17 (alternador).** Con el documento v1, un alternador solo ofrece las reglas que la página
  ya nombra en un widget o en un valor por defecto. Para ofrecer varias, el documento necesita la
  lista de opciones de la variable.
- **Quien escribe un dataset con `timestamptz`** y quiere su serie comparada corta los días en la
  zona del espacio. Que el motor le pase esa zona a la consulta, en vez de escribirla a mano, es una
  mejora posible.
- **Versión 2 del documento.** Nombrar la dimensión de fecha de una comparación.
- Un total contra un calendario con parejas salteadas necesitaría que la forma pueda filtrar por una
  lista de fechas antes de agrupar.

## Cambios de la revisión

Revisó: Opus 5.5, alto (2026-11-26).

### Un rango que no llega a la fuente daba un 0 % falso (grave, de la fase)

La comparación pedía el otro período cambiando el valor del parámetro de rango, pero nada probaba
que ese valor llegara a la consulta. Si no llega, las dos consultas son la misma y la variación sale
`0`, `status: "ok"`: un número falso sin aviso. Se provocó con dos datasets de ventas inventadas, con
el total de marzo contra febrero (salía 257 contra 257):

1. la consulta declara el rango y no lo nombra (lo nombra solo en un comentario);
2. la consulta lo nombra en un bloque opcional `[[ ... ]]` junto a otro parámetro que quedó vacío:
   el bloque entero queda fuera, y el rango con él.

**Arreglo.** Se prueba con la compilación que de verdad corre (el dialecto de la conexión o el del
almacén, y los bloques resueltos con sus valores), no leyendo el texto aparte:

- `prepareQuery` (`packages/query/src/compile.ts`) devuelve `applied`: los parámetros que entraron al
  texto final. Lo decide el mismo recorrido que escribe el texto.
- `runQuery` (`apps/web/src/server/query-run.ts`) admite `requireParameters`, solo para quien llama
  dentro del servidor: la ruta de consultas no lo toma (su cuerpo es estricto y una prueba lo mira).
  Si alguno no entró, `validation_failed` con `parameter_not_applied`, **antes** de la llave de la
  caché: tampoco se sirve lo guardado de esa misma consulta (probado con la caché caliente).
- `runComparedQuery` lo pide en la consulta del otro período y lo devuelve como
  `range_param_not_applied`, con la ruta de `compare`. Lo actual llega igual.

Como las demás razones de este ADR, `range_param_not_applied` todavía no tiene texto en es y en:
ninguna pantalla muestra comparaciones. Las traduce la tarea que las dibuje (9, 12 a 15 y 21).

Supuesto: si el valor del rango entra al texto, filtra. Una consulta que lo nombra sin filtrar con él
(`select {{periodo.from}} as desde, ...`) pasa la guarda; no se puede saber leyendo el texto.

### El primer abierto: otra fecha que cabe en el rango

**(a) No se puede negar con el documento v1.** Para negar «cuando no se puede probar que es la fecha
del rango» hace falta algo que la nombre, y nada lo hace: el parámetro `date_range` del dataset dice
nombre, valor por defecto y `maxDays`; la variable `date_range` de la página, nombre y valor por
defecto; y el texto de la consulta sabe qué parámetros usa, no qué columna del resultado es la fecha
que filtran. Con eso, «no se puede probar» es siempre cierto y negarlo sería negar toda serie. La
guarda de arriba no lo cierra: prueba que el rango llega a la fuente, no por qué columna filtra (la
compra) ni que sea la que la forma agrupa (el alta). Sigue valiendo lo de «Supuestos».

**(b) Lo que lo cierra (propuesta para el equipo: cambia un contrato aprobado).** Que el dataset diga qué
columna de su resultado lleva la fecha del rango:

- **Campo:** en la definición del dataset, el parámetro `date_range` suma `column: string | null`, el
  nombre de la columna del resultado que trae la fecha que el rango filtra (o el tramo que sale de
  ella: la semana, el mes). Va en el dataset y no en la página porque lo sabe quien escribe la
  consulta, y lo heredan todas las páginas.
- **Conversión:** la versión nueva de la definición pone `column: null` en cada `date_range` que
  existe. Con `null`, una forma con una dimensión de fecha no se compara (`date_dimension_unproven`,
  con su ruta); un total sí, porque la guarda de esta revisión ya prueba que el rango llega. Con un
  nombre, la dimensión de fecha tiene que ser esa columna. Publicar una versión revisa que la columna
  exista y sea `date` o `datetime`.
- La otra salida, `compare.dateField` en el documento de página v2, deja la respuesta a cada página y
  la repite en cada una.

### El segundo abierto: una fuente que corta los días en otra zona

Es un defecto de la fuente, no de la comparación: la consulta filtra por día UTC (la sesión del
conector está en UTC) y la serie se lee en la zona del espacio. Cuando la fuente trae horas del día
de al lado, la comparación lo dice (`date_dimension_other_zone`, con su ruta). Cuando en los bordes
no trae nada, no se nota: con un cambio de hora entre los períodos, una hora del borde sale
`no_comparison`, que dice «sin dato» aunque la fuente lo tenga en otra ventana. Nunca empareja lo que
no corresponde ni da un número falso. Todavía no hay texto que la persona vea (ninguna pantalla
dibuja comparaciones). Lo correcto está en la consulta: cortar los días con `{{workspace.timezone}}`.

### El costo

La tabla de «Costo, medido» se reproduce con el mismo arnés (Node 24.22.3, carga de 9 a 11): 18,
283, 55 y 592 ms en la columna «Comparar».

Las consultas a la fuente se contaron con una prueba temporal de la entrada contra Postgres de
verdad, que no quedó en el repositorio: 40 formas con desplazamientos de 1 a 40 días hicieron 41
consultas, de a una, en 640 ms sobre una tabla de nueve filas. Es una más por rango distinto (la
lista recordada va por `[parámetro, desde, hasta]`), sin tope propio: el único es
`SHAPED_RESULTS_MAX`, así que un pedido puede hacer 2.201 consultas. Lo que dura lo acota solo el
plazo de cada una (hasta 2.201 veces el plazo de la conexión) y la señal de quien deja de esperar.
No se cuelga, porque cada consulta tiene su plazo y la señal corta las que faltan, pero a la fuente
no la protege nada propio de la comparación. Queda como menor de la revisión: un tope de rangos
distintos por pedido, con su razón en cada forma que lo pase.

## Al juntar la tarea 11 (función de formato, ADR 0164)

La regla del formato único (`scripts/check-format.mjs`) entró a main después de esta tarea y dio
rojo con `compare-times.ts`, que usa `Intl.DateTimeFormat` para leer el adelanto de una zona, no
para escribir texto. El ADR 0164 pone ese uso (la aritmética de zonas de `query`) entre las
excepciones que se declaran, y así se declaró. Lo que no cierra: ya son cuatro archivos que leen
la zona cada uno a su manera (`dates.ts`, `cache-expiry.ts`, `query-run-prune.ts` y este). Va a
un lector único en `@mixto/core` en otro cambio, que borra las cuatro excepciones.

## Nota del 26-nov-2026: la fecha del rango (ADR 0176)

El primer abierto de la revisión se cerró con la propuesta (b): la definición del dataset pasó a la
versión 3 y su parámetro `date_range` dice `column`. Con `null`, una forma con dimensión de fecha
se niega con `date_dimension_unproven`; con un nombre, la dimensión tiene que ser esa columna
(`date_dimension_not_range`). El supuesto «La única dimensión de fecha del resultado es la fecha
que el rango filtra» ya no se supone: lo dice el dataset. Detalle en el ADR 0176.

## Nota del 2026-11-27: la regla que llega por la dirección (tarea 10, ADR 0178)

Un valor de variable que nombra una regla que la página no nombra ya no llega al motor desde la
dirección web, la preferencia ni la petición de datos: `parseVariableValue` lo rechaza, la variable
vale lo de la página y, si venía en la dirección, se dice. `rule_not_in_page` sigue en el motor
para quien lo llame con otros valores.

## Nota del 2026-11-27 (ADR 0177, arreglo)

Desde el ADR 0177, publicar una página corre también `pickRangeParam` y `comparePeriod` sin filas
sobre las columnas y los parámetros de la versión publicada del dataset: `range_param_missing`,
`range_param_ambiguous`, `date_filter_not_comparable` y los tres `date_dimension_*` de columnas ya no
llegan a quien mira una página recién publicada. Las demás razones siguen saliendo solo al mirar.

## Nota del 27-nov-2026: el lector de zonas de core (ADR 0187)

`compare-times.ts` ya no arma su `Intl.DateTimeFormat`: lee la zona con `zoneClock` de `@mixto/core`
en su forma para series, que pregunta el adelanto en los bordes de cada hora y los recuerda mientras
el lector vive, como antes. Un instante del 0001-01-01 o del 9999-12-31 que en la zona cae dentro
del calendario se lee; antes daba `date_out_of_range` porque preguntaba por el día anterior. El
costo de «un instante distinto por fila» quedó igual o menor, también con una serie revuelta
de más de 10.000 horas (ADR 0187, «Cómo se comprueba» y «Cambios de la revisión»).
