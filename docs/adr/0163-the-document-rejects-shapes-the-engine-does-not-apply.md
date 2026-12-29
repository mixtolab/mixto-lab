# 0163. El documento de página rechaza las formas que el motor no aplica

Fecha: 2026-11-26. Estado: aceptada, revisada. Arreglo: corrige el contrato de la tarea 3
de F2 (ADR 0151, documento de página v1). Lo marcado como propuesta no lo pedía el issue. La
revisión sumó una cuarta forma y un segundo corpus a la prueba («Cambios de la revisión»).

## Contexto

«Documento sólido» pide que toda página guardada valide y se pueda ver. La revisión de la tarea 6
(ADR 0160, «Cambios de la revisión») encontró tres formas (`shape`) que `validatePage` aceptaba y
que el motor de forma rechaza con cualquier dataset:

1. `limit.rest: true` sin `groupBy` ni `measures`;
2. un `sort` por un calculado `cumulative`, o por un calculado que sale de uno;
3. sin `groupBy` ni `measures`, un calculado que nombra a otro declarado después, o a sí mismo.

Ninguna depende de las columnas del dataset, que el documento no conoce. Por eso el arreglo va en
`validatePage` y no en el motor ni en la revisión del guardado. La revisión encontró una cuarta de
la misma clase (sin `groupBy` ni `measures`, un calculado con el nombre del campo de un filtro), que
entra con las otras tres.

## Qué se decidió

**Las reglas van en las reglas cruzadas (`checkPage`), no en el esquema.** El esquema de la v1
(`pageV1Schema`) y su copia congelada (`packages/core/schemas/page.v1.json`) quedan como estaban.
Valen para la forma principal y para cada forma de `extra`.

| Forma                                                     | Ruta del problema                          | Razón                 | `params`                             |
| --------------------------------------------------------- | ------------------------------------------ | --------------------- | ------------------------------------ |
| `rest` sin `groupBy` ni `measures`                        | `…/shape/limit/rest`                       | `rest_needs_measures` | ninguno                              |
| Orden por un acumulado o por lo que sale de uno           | `…/shape/sort/<j>/field`                   | `sort_by_cumulative`  | `name`; con una variable, `variable` |
| Calculado que nombra a uno declarado después o a sí mismo | `…/shape/calculated/<i>/<clave del campo>` | `unknown_field`       | `name`                               |
| Calculado con el nombre del campo de un filtro (revisión) | `…/shape/calculated/<i>/name`              | `duplicate_name`      | `name`                               |

- **Dos razones nuevas** en `PAGE_PROBLEM_REASONS`: `rest_needs_measures` y `sort_by_cumulative`.
  Llevan el nombre con que el motor rechaza lo mismo, para que quien busque uno encuentre el otro.
- **La tercera usa `unknown_field`, que ya existía.** Con `groupBy` o `measures` el documento ya
  respondía así a un calculado que nombra a uno declarado después: el mismo error tiene la misma
  razón y la misma ruta en los dos casos. La clave del campo es `field`, `numerator` o
  `denominator`.
- **Orden por una variable de campo.** Basta que uno de sus candidatos sea un acumulado o salga de
  uno: la persona puede elegirlo. Es la misma regla que ya valía para un candidato que la forma no
  entrega. `params.name` es ese candidato.
- **Qué es «salir de un acumulado».** Un calculado `cumulative`, o uno que nombra (en `field`,
  `numerator` o `denominator`) a un calculado anterior que ya lo es. Es la misma cuenta que hace el
  motor (`afterOrder`).
- **La cuarta, de la revisión, usa `duplicate_name`, que ya existía.** Vale sin `groupBy` ni
  `measures`, como la tercera, y por la misma causa: ahí el campo de un filtro es una columna del
  dataset, y la salida trae todas las columnas. Un calculado con ese nombre no se puede aplicar con
  ningún dataset: si la columna existe, el motor da `duplicate_field`; si no existe, el filtro no
  tiene campo y da `unknown_field`. El problema va en el nombre del calculado, que es lo que se
  arregla. Con `groupBy` o `measures` sigue validando: la salida no trae las columnas del dataset.
- **Lo que no cambia.** `rest: true` con `groupBy` y sin `measures` sigue validando: el motor lo
  aplica y no agrega la fila del resto.

### Qué quiere decir «sin conocer las columnas»

Al documento le toca lo que falla aunque al dataset no le falte nada. Sobre un dataset así,
`validatePage` acepta una forma si y solo si el motor la aplica: esa es la regla que fija la prueba.

«No le falta nada» deja afuera esto, y solo esto. Cada fila dice quién lo revisa:

| Lo que queda afuera                                                                   | Problema del motor                  | Quién lo revisa                                       |
| ------------------------------------------------------------------------------------- | ----------------------------------- | ----------------------------------------------------- |
| Una columna que el dataset no tiene                                                   | `unknown_field`                     | El publicar: `unknown_column` (ADR 0159)              |
| Una columna que el dataset trae dos veces                                             | `ambiguous_field`                   | El publicar: `ambiguous_column` (ADR 0159)            |
| Un valor de filtro que ningún tipo acepta, o dos usos de un campo con tipos distintos | `invalid_value`                     | Nadie todavía: otro cambio                            |
| Una columna cuyo tipo no sirve al uso que le da una medida, un calculado o el orden   | `wrong_type`                        | Nadie, y otro cambio no lo nombra (ver la revisión)   |
| Sin `groupBy` ni `measures`, un calculado con el nombre de una columna del dataset    | `duplicate_field`                   | Nadie todavía: otro cambio                            |
| Una columna que esa persona no puede ver                                              | `field_masked`                      | El motor, al mirar: depende de quién pide (ADR 0032)  |
| El valor que trae una variable al mirar la página, o una variable que no llega        | `invalid_value`, `unknown_variable` | Quien resuelve las variables (tareas 6 y 8, ADR 0151) |
| Un resultado cortado                                                                  | `truncated_input`                   | El motor, al mirar (ADR 0160)                         |

Las dos primeras ya se revisan. Las tres últimas no son del documento: dependen de quién mira y de
con qué valores. Las tres del medio dependen del dataset y hoy no las revisa nadie al publicar. De
la última de esas tres, al documento le toca la parte que se ve sin el dataset: el calculado que
se llama como un campo que la misma forma filtra (la cuarta forma).

Dentro de lo que sí cubre, la prueba mira la forma, las ranuras y la medida de `compare`. No mira
los campos que el motor recibe en `keep` (el punto elegido y las opciones del widget), que arma
quien llama al motor y no la forma.

### La prueba que ata el documento con el motor

`packages/query/src/shape-page.test.ts`. `core` no importa a nadie, así que la prueba vive donde se
ven los dos.

- **El corpus no se elige a mano.** Es el producto de las alternativas de cada parte de la forma
  (filtros, `groupBy`, medidas, calculados, orden y límite), armadas desde las listas cerradas de
  `core`: cada operación de filtro, cada agregación y cada operación de calculado. Los calculados
  van sueltos, encadenados, hacia adelante, sobre sí mismos, repetidos y sobre una columna de
  agrupación.
- **Los resultados.** Un dataset inventado con una columna de cada tipo que el corpus usa, con
  filas y sin ellas, y el mismo con una columna más por cada nombre de calculado. El segundo
  muestra que la tercera forma no se arregla con que el dataset traiga esa columna.
- **Lo que afirma.** Para cada forma, `validatePage` la acepta si y solo si el motor la aplica
  sobre alguno de esos resultados, con cada elección posible de las variables de campo. Vale en los
  dos sentidos: una regla nueva del motor sin su par en el documento da rojo, y una regla nueva del
  documento que el motor no tiene, también.
- **El segundo corpus, de la revisión: formas generadas, con nombres que chocan.** El producto
  cruza las operaciones, pero sus nombres se eligieron para no chocar. El segundo corpus son 8.000
  formas que salen de una semilla fija (las mismas en cada corrida), con todos los nombres sacados
  de un pozo de seis: una columna de agrupación se repite, una medida se llama como una columna, un
  calculado como el campo de un filtro, una ranura nombra dos veces lo mismo. Traen además lo que
  el producto deja fijo: variables de campo en las ranuras, el mismo campo dos veces en el orden,
  la comparación contra una columna de agrupación, un widget sin forma y filtros con una variable
  sin elegir o con una lista. Con nombres que chocan no hay un dataset «al que no le falta nada»
  que se pueda fijar de antemano, así que cada forma se prueba con todos: un dataset por cada
  subconjunto de los nombres que menciona, con columnas numéricas. `validatePage` la acepta si y
  solo si el motor la aplica sobre alguno, elija lo que elija la persona. La prueba exige además
  que al menos una de cada cuatro valga, que al menos una de cada cuatro no, y que entre las que
  valen haya 20 o más de cada clase de la lista `KINDS_OF_ACCEPTED`.
- **Los problemas del motor, clasificados.** Una tabla dice de cada `ShapeProblem` si puede darse
  sobre un dataset completo (y entonces el documento lo tiene que decir antes) o si sale de afuera.
  Un problema nuevo del motor no compila hasta que esté en la tabla. La prueba exige que el corpus
  provoque todos los del primer grupo y ninguno del segundo.

## Lo que se supone, y qué pasa si falla

- **Que no hay páginas guardadas en ningún lado.** No existe ninguna instalación real, y las tablas
  de páginas entraron a main el mismo día (tarea 5). Por eso se ajusta la v1 sin subir de
  versión y sin conversión: no hay documento que convertir. Si fallara, una página guardada con
  alguna de las tres formas dejaría de validar. Esa página ya hoy no se puede ver, porque el motor
  la rechaza. No se pierde ni se cambia nada: el documento queda guardado como llegó y se puede
  leer; lo que no se puede es volver a publicarlo ni guardar otra versión igual, y la respuesta
  dice la ruta y la razón. Se arregla editando la forma.
- **Que una regla nueva del motor se nota en el corpus.** El producto cruza todas las alternativas
  de las listas cerradas, con los bordes de `limit.count`, y el segundo corpus cruza los nombres y
  las partes que el producto deja fijas. Una regla que solo se dispare con un valor que ninguno de
  los dos usa (una lista de más de tres elementos, un `count` en particular, un nombre escrito de
  cierta manera) no daría rojo. Si pasara, la página validaría y no se podría ver: el motor la
  rechaza con su razón, sin tocar nada guardado. Quien sume una regla así al motor suma su
  alternativa al corpus, y si es una clase nueva de forma, su fila a `KINDS_OF_ACCEPTED`.
- **Que las columnas numéricas le sirven a cada uso del segundo corpus.** Sus datasets traen solo
  columnas `float`, y sus filtros, valores numéricos. Una regla del motor que dependa del tipo no se
  nota ahí: los tipos son del publicar.
- **Que el dataset de la prueba le sirve a cada uso del corpus.** Si una regla nueva del motor
  sobre tipos lo rompe, la prueba da rojo con un problema «de afuera», y ahí se ajusta el corpus.

## Propuestas: lo que el issue no pedía

- **La prueba afirma los dos sentidos**, no solo el que pide el issue. Así el documento tampoco
  puede rechazar una forma que el motor aplica sin que alguien lo decida.
- **Los textos de las razones nuevas.** Hoy ninguna razón del documento de página tiene clave de
  idioma: el ADR 0151 se las deja al editor (tarea 22 y F3). Para cuando lleguen:

  | Razón                 | es                                                                                             | en                                                                                |
  | --------------------- | ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
  | `rest_needs_measures` | «Lo demás» solo se puede juntar en una fila si la forma agrupa o tiene medidas.                | "The rest" can only be merged into one row when the shape groups or has measures. |
  | `sort_by_cumulative`  | No se puede ordenar por {name}: es un acumulado, y el acumulado se calcula después de ordenar. | Cannot sort by {name}: it is a running total, which is computed after sorting.    |

## Para las tareas que siguen

- **Quien cambie el motor de forma** corre `shape-page.test.ts`. Si agrega un rechazo que no
  depende de las columnas, lo agrega también a `checkPage`, con su razón y su caso en
  `page-document.test.ts`.
- **Quien cambie `checkPage`** en lo que toca a la forma, lo mismo al revés.
- **Tarea 22 y F3 (el editor).** Las dos razones nuevas piden su clave es y en, como las demás.
- **La revisión al publicar (`page-references.ts`, ADR 0159).** Lo que depende de las columnas sigue
  siendo suyo, y le faltan las dos filas del medio de la tabla de arriba. Una idea: correr el
  motor sobre las columnas reales y cero filas, y así no escribir sus reglas en un segundo lugar.

## Cambios de la revisión

Revisó Fable 5.2 con esfuerzo alto, el 2026-11-26, sobre `42286c5`. Dos graves, los dos de la fase y
los dos arreglados en el PR de la revisión; un tercero, de la fase, queda abierto porque no es de
estos archivos.

### Grave arreglado (de la fase): una cuarta forma validaba y el motor no la aplica con ningún dataset

Sin `groupBy` ni `measures`, un calculado con el nombre del campo de un filtro de la misma forma:

```json
{
  "filters": [{ "field": "monto", "op": "not_null" }],
  "calculated": [{ "name": "monto", "op": "share", "field": "peso" }]
}
```

`validatePage` la aceptaba. El motor la rechaza siempre: con la columna `monto` da
`duplicate_field`, y sin ella, `unknown_field` (medido con datasets de `peso`, de `monto`, de los
dos y vacío). Es de la misma familia que la tercera forma: un nombre que la forma usa como columna
del dataset y además declara como calculado. El arreglo cubría ese choque en los campos de los
calculados y no en los de los filtros. Como se ve sin conocer las columnas, va en `validatePage` y
no en otro cambio.

Arreglo: la cuarta fila de la tabla de «Qué se decidió». Tres casos nuevos en `CASES`
(`page-document.test.ts`): en la forma principal, con un filtro por variable y en una forma
adicional. Sin la regla fallan los 3 (medido), y la prueba que ata da rojo con 33 formas generadas.
La regla automática que lo ataja desde ahora es el segundo corpus de `shape-page.test.ts`.

Por qué no lo atajó la prueba que ata: su corpus elegía los nombres de los calculados para que no
fueran columnas («Ninguno es una columna del dataset»), y mandaba todo choque de nombres a otro cambio.

### Grave arreglado (de la fase): la prueba que ata no ataba las reglas que no estaban en su corpus

El issue pide una prueba con la que «una regla nueva del motor no puede volver a abrir el hueco».
Con el corpus del PR, estas mutaciones dejaban la prueba en verde. Se corrieron sobre copias del
motor, del documento y de la prueba, y todas usan un problema que el motor ya tiene, para probar el
corpus y no la guarda de tipos:

| Mutación                                                                   | Con el corpus del PR | Con el segundo corpus |
| -------------------------------------------------------------------------- | -------------------- | --------------------- |
| Motor: no se ordena dos veces por el mismo campo                           | verde                | rojo                  |
| Motor: una ranura no nombra dos veces un campo                             | verde                | rojo                  |
| Motor: no se mide una columna de agrupación                                | verde                | rojo                  |
| Motor: una variable de campo en una ranura no elige un acumulado           | verde                | rojo                  |
| Motor: la comparación no va contra una columna de agrupación               | verde                | rojo                  |
| Motor: una forma con medidas no lleva un filtro con la variable sin elegir | no se corrió         | rojo                  |
| Motor: sin forma no hay comparación contra una medida                      | no se corrió         | rojo                  |
| Documento: se quita `duplicate_name` de un `groupBy` repetido              | verde                | rojo                  |
| Documento: se quita `duplicate_name` de una medida repetida                | verde                | rojo                  |
| Documento: no se revisan las variables de campo de las ranuras             | verde                | rojo                  |
| Control, motor: un acumulado pide orden                                    | rojo                 | rojo                  |
| Control, documento: se quita `duplicate_name` de un calculado repetido     | rojo                 | rojo                  |

Las tres del documento son las más claras: son reglas que el motor ya tiene y que no dependen de
las columnas, y su par en `validatePage` se podía borrar sin que la prueba lo notara.

Arreglo: el segundo corpus («La prueba que ata el documento con el motor»). No reemplaza al
producto, que sigue cruzando cada operación de las listas cerradas.

Además, `engineProblems` decía que el motor aplica una forma si, para cada elección de la persona,
había algún dataset que servía. Lo correcto es al revés: tiene que haber un dataset que sirva con
cada elección, porque una página se ve sobre un dataset. Con los dos corpus da lo mismo; quedó de
la forma correcta.

### Grave que quedó abierto: el tipo de una columna no lo revisaba nadie, y otro cambio no lo nombraba

**Nota del 27-dic-2026:** ya está cerrado: al publicar se revisan las columnas reales. Ver la nota del final.
Lo que sigue describe cómo era entonces.

La tabla de «Qué quiere decir sin conocer las columnas» mandaba a otro cambio todo `wrong_type`. Otro cambio
(cuerpo y comentario) nombra los valores de un filtro, dos usos de un mismo campo y el calculado con
nombre de columna; no nombra el tipo de la columna que usa una medida, un calculado o el orden.
Medido con `validatePage`, `validatePageWidgets` y `checkPageReferences` (ADR 0159) sobre un dataset
con `venta` decimal, `tienda` de texto y `fecha`:

- `avg` sobre `tienda`: ningún problema en las tres, y el motor da `wrong_type`;
- `share` del `min` de `fecha`: lo mismo;
- sin `groupBy` ni `measures`, `share` sobre `tienda`: lo mismo.

Con `sum` sobre `tienda` el publicar sí avisa, pero por el tipo de la ranura (`wrong_column_type`)
y solo si la medida va a una ranura numérica. No se corrió, se leyó en `filterTest`: un filtro sobre
una columna `json` o `binary`, y un filtro que compara una columna con una variable de otro tipo
(una decimal con una variable `boolean`).

Depende de las columnas, así que no es de `validatePage`: es del publicar, como lo demás de otro cambio.
No se arregló aquí porque `apps/web/src/server/page-references.ts` no es de este arreglo. La tabla
quedó corregida. Falta que otro cambio lo nombre, o un issue propio. La idea del final de este ADR
(correr el motor sobre las columnas reales y cero filas) cubre la clase entera.

### Menores

- **K6b. El ejemplo del calculado con nombre de columna no es el que dice.** El cuerpo del PR
  («Queda abierto») y el comentario de otro cambio dicen que
  `calculated: [{ name: "monto", op: "cumulative", field: "monto" }]` pasa `validatePage`. No
  pasa: da `unknown_field` en `…/calculated/0/field`, por la tercera regla (se nombra a sí mismo).
  El caso que sí pasa y que el motor rechaza con `duplicate_field` es un calculado con el nombre
  de una columna que no nombra: `{ name: "tienda", op: "share", field: "venta" }` (medido). Lo
  habría atajado la regla de la plantilla sobre K6a y K6b: un ejemplo escrito en el PR se corre
  antes de escribirlo.
- **K6b. El cuerpo del PR afirma sin salvedad que una regla nueva del motor da rojo.** El ADR sí
  traía la salvedad («Lo que se supone»); el PR, no. Con el corpus del PR, cinco reglas nuevas
  daban verde (la tabla de arriba).

### Lo que se comprobó y está bien

- **Las cifras del PR.** Quitando una guarda a la vez, en `page-document.test.ts` fallan 2, 5 y 4
  casos, y `shape-page.test.ts` da rojo con cada una. Los 12 casos nuevos son 12.
- **La compuerta.** Las dos declaraciones se sostienen: la prueba de razones de main falla con el
  código del PR porque hay dos razones más, y el caso con agregación es una guarda de lo que ya
  había. La revisión no la corrió.
- **La versión.** Al leer una página guardada solo se aplica el esquema (`pageDocument.parse` en
  `readDocument`, `apps/web/src/server/pages.ts`), y las cuatro reglas están en las reglas
  cruzadas: una página guardada con alguna de las formas se sigue leyendo. Al guardar otra versión
  o al publicar, la respuesta es `invalid_page` con la ruta y la razón. En el repo, ninguna página
  de ejemplo trae alguna de las cuatro formas: las de `fixtures/page/` validan.
- **El costo.** Medido con dos páginas de unos 620 KB, antes de sumar la cuarta regla: 20 widgets
  con 11 formas (220 formas) y 200 widgets con una. Cada forma lleva 50 calculados en cadena y 10
  órdenes por una variable de 50 candidatos. La mediana de 7 corridas de `validatePage` fue de
  25 ms con el arreglo y 23 ms con main en la primera, y de 24 ms y 23 ms en la segunda. Con un
  acumulado al inicio de cada cadena, 15 ms: cada orden da su problema (2.200 y 2.000) y se
  devuelven 101. Las comprobaciones nuevas recorren una vez los calculados y los candidatos, y la
  cuarta regla, una vez los filtros: el costo sigue siendo lineal. Otro cambio (juntar problemas del
  esquema) no cambia con este arreglo.
- **La guarda de tipos.** Con un miembro más en `ShapeProblem`, el typecheck de `@mixto/query`
  falla en la tabla `ENGINE_PROBLEMS`: los archivos de prueba sí entran al typecheck.
- **`unknown_field`.** En la tercera forma quiere decir lo mismo que en el resto del documento: el
  campo que se nombra no existe en ese punto. Nadie fuera de `core` decide por esa razón.

### Observaciones

- Las dos razones nuevas no tienen texto en es ni en en. El issue lo pedía, pero hoy ninguna razón
  del documento de página tiene clave de idioma ni hay pantalla que las muestre (ADR 0151). Los
  textos propuestos quedan en este ADR para la tarea 22.
- En la tercera forma, un calculado que se llama como la columna que acumula
  (`{ name: "monto", op: "cumulative", field: "monto" }`) recibe `unknown_field` en su `field`.
  Es cierto con cualquier dataset, pero a la persona le serviría más leer que el nombre choca.
- La prueba que ata compara si cada lado acepta o rechaza, no con qué razón. Una forma que el
  documento rechaza por una razón y el motor por otra no distingue cuál de las dos reglas falta.

## Aprobado

**Aprobado con los cambios de la revisión.** Fable 5.2 con esfuerzo alto, el 2026-11-26. Es la
revisión propia que aprueba el resumen de un contrato en F2 (el registro interno, «Contratos aprobados
por el equipo»).

Lo que se aprueba, como cambio al contrato de la tarea 3 (ADR 0151, documento de página v1), sin
subir la versión del esquema:

1. Las cuatro filas de la tabla de «Qué se decidió»: las tres del issue y la cuarta de la revisión.
2. Dos razones nuevas en `PAGE_PROBLEM_REASONS`: `rest_needs_measures` y `sort_by_cumulative`.
   `unknown_field` y `duplicate_name` suman un caso cada una, con el sentido que ya tenían.
3. El esquema de la v1 y su copia congelada (`packages/core/schemas/page.v1.json`) no cambian. Un
   documento que antes validaba y ahora no es uno que el motor no aplica con ningún dataset.
4. El supuesto de «Lo que se supone»: no hay páginas guardadas, así que no hay conversión. Si
   fallara, no se pierde ni se cambia nada guardado.

Lo que tendría que cambiar para que el contrato quede entero no es de este arreglo: el tipo de las
columnas al publicar («Grave abierto», arriba) y lo demás de otro cambio.

## Nota del 2026-11-26: lo que quedaba al publicar

Las tres filas de la tabla que decían «Nadie todavía» o «Nadie», y el «Grave abierto», las revisa
ahora el publicar (ADR 0177), corriendo el motor sobre las columnas reales, como proponía «Para las
tareas que siguen».
