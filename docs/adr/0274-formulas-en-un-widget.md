# 0274. Una fórmula escrita en un widget

Fecha: 2026-12-27. Estado: aprobada (el equipo, 27-dic-2026 22:58 UTC). Tarea 23 de F3. Conecta el lenguaje de fórmulas ([ADR 0228](0228-contrato-del-lenguaje-de-formulas.md))
con los widgets que leen un dataset sin modelo de datos ([ADR 0151](0151-documento-de-pagina-v1.md),
[ADR 0160](0160-motor-de-forma.md)).

## Contexto

Un widget sin modelo solo tiene tres cuentas fijas: razón, participación y acumulado. Un margen
(`(SUM([venta]) - SUM([costo])) / SUM([venta])`) no se puede escribir. El lenguaje ya existe y se calcula igual en el
servidor y en la fuente, pero ningún widget lo llama.

## Decisión

### 1. Lo que se guarda (contrato)

1. **Una cuarta clase de campo calculado**, al lado de las tres que hay:

   ```json
   { "name": "margen", "op": "formula", "formula": { "kind": "call", "fn": "divide", "args": ["…"] } }
   ```

   Se guarda la estructura del ADR 0228, no el texto. El campo se usa en las ranuras, el orden y las opciones como cualquier
   otro.
2. **`showFormula`, opcional**: si quien mira el widget puede ver la fórmula. Sin él, se ve. Lo decide quien arma la
   página, fórmula por fórmula. No es un permiso: solo dice qué se dibuja.
3. **La página pasa a la versión 3.** Solo se agrega algo opcional: ninguna página guardada cambia ni se ve distinta, y la
   conversión no toca nada. La versión sube porque lo pide el ADR 0151.

### 2. Qué puede nombrar

- **Una columna del dataset**, dentro de un resumen o en un corte de `TOTAL`. Si el widget no agrupa ni resume, la fórmula
  va fila por fila (`[precio] * [cantidad]`) y las columnas se nombran sueltas.
- **Una medida u otro calculado del mismo widget**, declarado antes. Vale lo mismo que vale en su columna.
- **Una variable de la página de un solo valor** (`@meta`). Sin nada elegido es un vacío, y la respuesta lo avisa
  con `empty_variable` y su nombre.
- **`TOTAL`** respeta los filtros del widget y los permisos. **`RUNNING`** sigue el orden final de las filas, y no se puede
  ordenar por él.
- **`COMPARED` y `CHANGE`** usan el período con que el widget ya se compara (`compare`). Van en la tercera parte. Hasta
  entonces la página no se deja guardar y dice por qué. Agregarlas después no cambia el contrato.

### 3. Permisos

Los del ADR 0228, punto 10, sin excepción:

- Con una columna **sensible** sin permiso en cualquier parte de la fórmula, también en una condición o a través
  de otra medida, el campo llega vacío y marcado, **sin calcularse**. No se puede ordenar por él para adivinarla.
- Con una columna **oculta**, la fórmula responde como si la columna no existiera, y su texto no viaja: nombraría la columna.
- La política de fila va primero, en los dos caminos.

### 4. Los dos caminos dan la misma cifra

- **El resultado cabe en la caché**: el motor de forma calcula los resúmenes sobre las filas que ya recibió.
- **No cabe**: los resúmenes los hace la fuente y la cuenta final, el servidor (ADR 0226). Si la fuente no sabe calcular
  algo, el widget dice por qué. Nunca muestra una cifra hecha con una parte de las filas.
- La fila del resto y los totales se calculan desde sus filas, no sumando lo que se ve.

### 5. Lo que ve quien mira

El widget dice qué fórmula usa cada campo, escrita como en el editor, salvo que quien armó la página la
apague. También dice si algo quedó vacío por faltarle una parte (`empty_operands`).

## Cómo se calcula, en detalle

- **La fila del resto** existe también si el widget solo tiene fórmulas. Se calcula desde todas las filas que quedaron
  fuera del tope.
- **Participación de una fórmula**: divide por lo que vale la fórmula sobre todas las filas, no por la suma de lo que se ve.
  Sin agrupar, por la suma de sus filas.
- **Ordenar en la fuente** por una fórmula solo se puede si la fórmula es un resumen suelto o una medida con otro nombre.
  Por una cuenta entre totales, la fuente entrega todos los grupos y el servidor ordena; si no caben, el widget lo dice.
- **Los datos cambian entre una consulta y la siguiente**: si un grupo aparece en una y no en la otra, falla con
  `source_changed` y se puede reintentar. No se mezclan dos momentos.
- **Los ceros que agrega la base.** MySQL y MariaDB entregan un exacto relleno con ceros, al menos hasta los decimales que
  promete el conector (`exactNumbers.decimals`): 30 en MySQL, y en MariaDB 30 o los 38 que guarda, según la cuenta. Se quitan
  solo si llegan a esa cantidad o la pasan: con menos, son los decimales de la columna. Quitar ceros del final nunca cambia la cifra.
- **Publicar revisa la fórmula contra las columnas de verdad.** Cada problema dice en qué fórmula está y qué tiene
  (`formula_<razón>`), con su texto en es y en.
- **Lo que viaja a la pantalla** es el texto de la fórmula, no su estructura. Se arma después de calcular, así que si una
  fórmula nombra una columna oculta para quien mira, el widget falla antes y el texto no sale. Llega cerrado bajo
  «Cómo se calcula».
- **Una variable sin elegir** se dice por su etiqueta: «Falta elegir: Meta del mes».
- **La moneda y la unidad** de la cifra salen de las columnas que usa la fórmula. `SUM([monto]) * 2` es dinero;
  `[venta] / TOTAL([venta])` no. El rótulo y los decimales los elige quien arma el widget: ninguna columna los presta. Si la
  fórmula divide y nadie los eligió, se escriben como los de un promedio (ADR 0261).
- **Comparar un widget** que usa una fórmula la calcula en los dos períodos, cada uno con sus filas, y compara las dos cifras.
- **La copia que guarda la caché** de una fórmula calculada en la fuente depende también del tipo de cada columna: si una
  cambia de tipo, no sirve la copia de antes.
- **Un agente con «solo cifras resumidas» no recibe fórmulas.** Ese nivel entrega una cifra solo si detrás hay un mínimo de
  filas (ADR 0271), y se sabe contando las del grupo. Una fórmula rompe esa cuenta: `SUM(IF([parcela] = "X", [kilos], 0))` sale de
  un grupo de mil filas y dice el valor de una sola, y `TOTAL` lo repite en todos los grupos. También la delata que la cuenta
  falle o no. Por eso se rechaza antes de calcularla (`agent_output_formula`) y se le dice qué pedir en su lugar: las sumas,
  los promedios y los conteos, con los que hace la cuenta. El motor tampoco acepta una fórmula junto con un mínimo de filas,
  venga de donde venga. Un agente que recibe filas sí las usa, con los permisos de quien pregunta.
  **Propuesta para después**: abrir las que solo combinan resúmenes sin condición de su propio grupo
  (`(SUM([venta]) - SUM([costo])) / SUM([venta])`), con cada resumen contado contra el mínimo antes de calcular. No dicen más que
  esas mismas cifras sueltas, que el agente ya recibe. Lo que lleva una condición dentro del resumen, `TOTAL` o `RUNNING` seguiría
  cerrado.

## Lo que queda conocido

- **Un dataset con política de fila sobre una columna oculta, publicado sin sus columnas guardadas**: en una tabla que no cabe,
  la fórmula falla con `access_policy_not_applicable`, porque no se sabe el tipo de la columna. Falla cerrado. Se arregla
  publicándolo con sus columnas.
- **Una columna `FLOAT` de MySQL o MariaDB** guarda 1,1 como 1,10000002384. Resumida en la fuente se suma lo guardado, y
  en el servidor lo que muestra la base al leerla. Pasa igual con las sumas de siempre (ADR 0226), sin fórmulas.
- **Con cuántos decimales se escribe una cuenta exacta de MySQL o MariaDB, si nadie los eligió.** La cifra es la misma, pero
  resumida en la base puede salir `57468` y en el servidor `57468.0000`: al quitar el relleno no se sabe cuántos ceros eran de la
  columna. Se fija eligiendo los decimales del campo.

## Partes

1. El documento, la revisión y el motor (`core` y `query`).
2. Las rutas de la app y el texto de la fórmula en el widget.
3. `COMPARED` y `CHANGE`, en el PR que sigue ([ADR 0283](0283-comparar-periodos-dentro-de-una-formula.md)).
4. El editor con ayuda es la tarea 27.

## Alternativas descartadas

- **Una lista aparte de fórmulas** en la forma. Obligaría a repetir las reglas de nombres, de orden y de
  ranuras que los calculados ya tienen, y a decidir quién va primero.
- **Guardar el texto.** El ADR 0228 ya lo descartó: habría que leerlo cada vez y un cambio en la escritura rompería páginas.
- **Quitar razón, participación y acumulado.** Siguen valiendo: cambiarlas tocaría páginas guardadas que nadie pidió cambiar.
