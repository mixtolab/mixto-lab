# 0228. Contrato del lenguaje de fórmulas

Fecha: 2026-12-26. Estado: **aprobado por el equipo** (26-dic-2026), en construcción. Es el contrato
de una sola vez de F3 tarea 23. Lo marcado como **propuesta** no estaba pedido. El equipo aprobó las
cuatro recomendaciones de su resumen: un vacío no cuenta como cero y se avisa; se escribe igual en
todos los países; `TOTAL` respeta filtros y permisos; y el campo opcional del conector. Lo que ya
estaba decidido (un solo lenguaje, estilo planilla, nombres de función en inglés, se guarda como
estructura, dividir por cero queda vacío) está en el registro interno, «Fórmulas».

## Contexto

Las métricas del modelo de datos (ADR 0225), las columnas calculadas, los campos de un widget, las
condiciones de formato, las alertas y las validaciones usan el mismo lenguaje. Si dos caminos
calculan distinto, la misma métrica da dos cifras. Por eso lo primero que fija este contrato es
**qué se calcula dónde**, y después cómo se escribe.

## Decisión

### 1. Lo que se escribe y lo que se guarda

La persona escribe `(SUM([venta]) - SUM([costo])) / SUM([venta])`. Se guarda la estructura; el
texto se vuelve a armar desde ella. Nunca se guarda ni se ejecuta el texto.

| Nodo      | Estructura                                                   | Se escribe                                             |
| --------- | ------------------------------------------------------------ | ------------------------------------------------------ |
| Valor     | `{ "kind": "value", "type": "decimal", "value": "1.19" }`    | `1.19`, `"web"`, `TRUE`                                |
| Columna   | `{ "kind": "column", "table": "ventas", "name": "importe" }` | `[ventas].[importe]`; sin tabla en un dataset o widget |
| Medida    | `{ "kind": "measure", "name": "venta" }`                     | `[venta]`                                              |
| Tabla     | `{ "kind": "table", "name": "ventas" }`                      | `[ventas]`, solo dentro de `COUNTROWS`                 |
| Variable  | `{ "kind": "variable", "name": "meta" }`                     | `@meta`; solo en widgets y condiciones de una página   |
| Operación | `{ "kind": "call", "fn": "divide", "args": [ … ] }`          | `a / b`, `ROUND(a, 2)`                                 |

- Leer lo que se escribe devuelve la misma estructura, siempre. Un `]` en un nombre se escribe `]]`,
  y una comilla en un texto, `""`.
- **El texto se escribe igual en todos los países** (propuesta): punto decimal y coma entre
  argumentos. Lo guardado no depende de eso; otra forma de escribir se puede sumar después.
- En un modelo, una columna lleva siempre su tabla y un nombre solo es una medida. En un dataset o un
  widget, un nombre solo es una **columna dentro de un resumen** (y en los cortes de `TOTAL`); fuera, es
  la medida que se llame así y, si no hay, la columna. Así `SUM([venta]) / [venta]` se lee de una sola
  forma aunque exista la medida `venta`. Donde la fórmula es **por fila** (columna calculada, validación,
  `where` y `columns` del punto 8) no hay medidas y un nombre es siempre columna. Dos columnas con el mismo nombre: `ambiguous_field`.
- Operadores, de menor a mayor: comparar (`=`, `<>`, `<`, `<=`, `>`, `>=`), unir texto (`&`), `+ -`,
  `* /`, el signo. `1 < 2 < 3` se rechaza. `AND`, `OR` y `NOT` son funciones.
- Topes (propuesta): 4.000 caracteres, 500 nodos, 100 niveles (una suma de 80 partes ya tiene 80).
  Una medida puede usar otras, y una columna calculada también, hasta 10 niveles, sin ciclos y hasta
  2.000 nodos ya desplegada: sin ese tope, diez medidas cortas que se nombran varias veces dejarían al
  servidor sin atender. Los topes se miran en la **estructura**, llegue por el editor o por la API: el de caracteres, en lo
  que esa estructura escribe, y el de niveles, en su altura (un paréntesis de más no es un nivel).
- Una pregunta pide a lo más 100 resúmenes distintos y 10 agrupaciones más por `TOTAL`, porque cada una
  es otra consulta (`too_large`, propuesta).

### 2. Cuatro niveles

Cada parte de una fórmula tiene un tipo y un nivel. Se revisan al guardar, con la ruta exacta de
lo que falla.

| Nivel    | Qué es                                     | Ejemplo                       | Dónde se calcula                  |
| -------- | ------------------------------------------ | ----------------------------- | --------------------------------- |
| `value`  | Lo mismo siempre                           | `1.19`                        | Donde haga falta                  |
| `row`    | Un valor por fila                          | `[venta] - [costo]`           | En la fuente, la copia o el motor |
| `total`  | Un valor por grupo                         | `SUM([venta]) / SUM([costo])` | Ver el punto 3                    |
| `result` | Depende de las demás filas de la respuesta | `RUNNING([venta])`            | En el servidor                    |

- `row` y `total` no se mezclan (`[venta] / SUM([venta])` se rechaza y sugiere `TOTAL`). Un resumen no
  va dentro de otro.
- Una medida y la métrica del modelo son `total` o `result`. Una columna calculada y una validación
  por fila son `row`. Una condición es de tipo sí/no.
- Nada se convierte solo entre texto, número y fecha. Entero y decimal sí se mezclan.
- `TOTAL`, `COMPARED` y `CHANGE` piden un `total`. `RUNNING` acepta también un `result` (propuesta de la
  construcción): una página guardada puede tener hoy el acumulado de una participación o de otro
  acumulado, y sin eso no pasaría sola a fórmula (tarea 27).

### 3. Qué se calcula dónde

**La fuente solo hace las cuentas por fila y los resúmenes (sumar, contar, mínimo, máximo). Todo lo
que viene después, entre totales, lo hace siempre el servidor de Mixto Lab, con un solo código.**

`(SUM(a) - SUM(b)) / SUM(a)` pide a la fuente dos sumas por grupo; la resta y la división son del
servidor. `AVERAGE` pide suma y conteo. Un resumen repetido se pide una vez. Así las divisiones, los
redondeos y las condiciones entre totales no dependen de cada motor, y el conector traduce poco.

- Es el camino del ADR 0226 (agrupado en la fuente), que entrega esos resúmenes por grupo.
- Ordenar o limitar por un resumen solo puede hacerse en la fuente. Por una medida compuesta se
  hace en el servidor, con todos los grupos a la vista. Si los grupos pasan el tope, se rechaza
  (`too_many_groups`): nunca se entregan «los 10 primeros» de una parte.
- El cálculo del servidor es puro y corre también en el navegador, como pide la validación de F4b
  tarea 3. Manda el servidor.

### 4. Los números

1. **Sumar, restar y multiplicar enteros y decimales es exacto.** Si no cabe, la fuente falla y se
   informa: nunca un número recortado.
2. **Dividir por fila da un número aproximado** (`float`, 15 cifras), en todos los motores igual.
   `1 / 2` es 0,5 aunque las dos columnas sean enteras. **Entre totales, la cuenta entera va exacta y
   se redondea una vez al final**, como `ratio` hoy (ADR 0160).
   Un `AVERAGE` solo se entrega como hoy (`decimal`, mismo ADR).
3. **`ROUND` vuelve a exacto**: la mitad se aleja del cero, y un aproximado se toma por sus 15 cifras.
   `ROUND(5.35 / 2, 2)` da 2,68. **Las 15 cifras valen también para `FLOOR`, `CEILING`, las
   comparaciones, `IN`, `COUNTUNIQUE` y toda cantidad que recibe una función (`LEFT`, `RIGHT`, `MID`, `DATEADD`, `DATE`)**: sin eso, por fila `FLOOR(0.3 / 0.1)` da 2 y entre totales 3.
4. Dividir por cero queda vacío. El cero es uno solo (`0` y `-0`).
5. **Mismo resultado** quiere decir: igual en lo exacto; en lo aproximado, diferencia de a lo más
   1e-9 de lo sumado. Sumar aproximados depende del orden de las filas en cualquier motor, y
   redondear esa suma puede mover su última cifra: `ROUND(SUM([venta] / 1.19), 0)` puede diferir en 1.
   `SUM(ROUND([venta] / 1.19, 2))` y `SUM([venta]) / 1.19` no dependen del orden; la ayuda lo dice.
6. **Tope de cifras** (propuesta): un número exacto llega hasta 1.000 cifras en el servidor
   (`number_too_large`). La fuente puede tener un tope menor, pero falla: nunca recorta. Un conector
   declara una operación solo si da el valor exacto o falla. Hay motores que al multiplicar bajan los
   decimales sin avisar ([SQL Server](https://learn.microsoft.com/en-us/sql/t-sql/data-types/precision-scale-and-length-transact-sql)):
   esos no la declaran, o su plantilla lo detecta. La conformidad prueba escalas y tamaños grandes.

### 5. Los vacíos

1. Una cuenta con un vacío da vacío. Los resúmenes saltan los vacíos; la suma de nada es vacía y el
   conteo de nada es cero (ADR 0160).
2. Comparar con un vacío da **vacío**, ni sí ni no. `AND`, `OR` y `NOT` lo respetan: `NOT` de vacío es
   vacío, `OR` con una parte cierta es cierto y `AND` con una falsa es falso. Una condición vacía no se
   cumple: `IF` toma el otro camino y un resumen salta esa fila.
3. **Se avisa** (propuesta): si una cuenta por fila quedó vacía porque faltaba una de sus partes y
   otra no, la respuesta trae `empty_operands` con cuántas filas y qué columna. Cuenta también la fila
   cuya **condición** quedó sin saber, en `IF` y `CASE` o al final de un resumen. Entre totales, dice en
   cuántos grupos. Lo que `IFEMPTY` o `ISEMPTY` ya atienden no se avisa. Es un aviso más de los del
   ADR 0225.
4. Contar el vacío como cero se escribe: `IFEMPTY([devuelto], 0)`. El editor lo ofrece junto al aviso.
5. Una variable de página sin elegir es un vacío, y la respuesta lo dice con `empty_variable` y su
   nombre. En un filtro (ADR 0160) no filtra; en una fórmula, «todas» se escribe:
   `OR(ISEMPTY(@region), [region] = @region)`. Solo se usan variables de un valor; las de lista y de
   rango siguen siendo de los filtros.

En el ejemplo del ensayo, `SUM([venta] - [devuelto])` da 650 y `SUM([venta]) - SUM([devuelto])`, 1.150: la
primera deja fuera las ventas sin devolución. Sin el aviso, nadie lo nota.

### 6. El catálogo, versión 1

Es un registro. Cada función declara nombre, argumentos con tipo y nivel, lo que entrega, su cálculo
en el servidor, sus casos de prueba y las claves de su ayuda (es y en). Sumar una función no toca el
editor ni el compilador. **El significado de una función publicada no cambia**: si hace falta otro,
va con otro nombre.

| Familia     | Funciones                                                                                                   |
| ----------- | ----------------------------------------------------------------------------------------------------------- |
| Condición   | `IF`, `CASE`, `IFEMPTY`, `ISEMPTY`, `IN`, `AND`, `OR`, `NOT`                                                |
| Número      | `ABS`, `ROUND`, `FLOOR`, `CEILING`                                                                          |
| Texto       | `&`, `LEN`, `LEFT`, `RIGHT`, `MID`, `TRIM`, `UPPER`, `LOWER`, `CONTAINS`, `STARTSWITH`, `REPLACE`           |
| Fecha       | `DATE`, `YEAR`, `QUARTER`, `MONTH`, `DAY`, `WEEKDAY`, `HOUR`, `PERIODSTART`, `DATEADD`, `DATEDIFF`, `TODAY` |
| Resumen     | `SUM`, `AVERAGE`, `COUNT`, `COUNTUNIQUE`, `COUNTROWS`, `MIN`, `MAX`                                         |
| De contexto | `TOTAL`, `RUNNING`, `COMPARED`, `CHANGE`                                                                    |

- **Todo resumen acepta una condición** como segundo argumento (propuesta):
  `SUM([venta], [canal] = "web")`. Reemplaza a una familia de funciones con «IF» en el nombre.
- `TOTAL([venta])` es la medida sin cortes; `TOTAL([venta], [region])` conserva ese corte. Se calcula de
  nuevo desde el detalle, no sumando filas, y **respeta siempre los filtros y los permisos** de quien
  pregunta.
- `COMPARED` es el valor del período de comparación de la pregunta (ADR 0162), y `CHANGE`, su
  variación **con la cuenta de ese ADR**: `(valor - comparación) / |comparación|`, vacía con base cero.
  `RUNNING` es la suma corrida del ADR 0160. Ranking, media móvil y acumulados del año son la tarea 31.
- **Texto.** Se compara letra por letra. Largo y cortes cuentan caracteres (puntos de código): un emoji
  mide 1. `TRIM` quita solo el espacio común de las orillas. En `LEFT`, `RIGHT` y `MID` una cantidad
  cero o negativa da un texto sin letras, una con decimales se corta, y `MID` parte en 1. Buscar un
  texto sin letras: `REPLACE` no cambia nada; `CONTAINS` y `STARTSWITH` se cumplen.
- **El texto no tiene orden en una fórmula**: `<`, `>`, `MIN` y `MAX` sobre texto se rechazan
  (`wrong_type`). El orden depende del idioma del espacio (ADR 0160) y cada fuente ordena a su modo.
  Las medidas `min` y `max` sobre texto que ya existen (ADR 0151, 0225) siguen como son: no pasan a
  fórmula.
- **Tope de texto** (propuesta): 100.000 caracteres. El largo que va a resultar se calcula **antes** de
  armarlo, en el servidor y en la fuente; ahí la fila que lo pasa se cuenta en la misma consulta y,
  si hay alguna, no se entrega nada (`text_too_long`). Hay motores que devuelven vacío con un aviso.
- **Fechas.** Una fecha fija se escribe `DATE(2026, 1, 31)`; una que no existe es vacía. `YEAR`,
  `QUARTER`, `MONTH` y `PERIODSTART` son **de calendario**; las del año fiscal van con otro nombre
  (tarea 31). `WEEKDAY` es 1 el primer día de la semana configurada. `DATEDIFF` cuenta los comienzos
  de período cruzados: del 31 de enero al 1 de febrero hay un mes. `DATEADD` recorta al fin de mes: 31
  de enero más un mes es el último de febrero. De una fecha con hora se toma su día en la zona
  configurada (`HOUR` toma ahí la hora), y las que entregan una fecha la dan sin hora. Una hora local y un instante no se comparan
  (`date_type_mismatch`, ADR 0225 punto 3.8).
- La zona y el primer día de la semana salen del modelo o del espacio, nunca
  de la fórmula. `TODAY` se resuelve una vez por pregunta en esa zona y entra en la llave de la caché.

### 7. Dentro del modelo de datos

1. **Las columnas de un resumen** tienen que verse desde una sola tabla, por relaciones de muchos a
   uno: `SUM([ventas].[unidades] * [productos].[costo])` se calcula por fila de ventas. Si ninguna
   tabla llega a las demás, `many_to_many`. Si hay varios caminos rige el ADR 0225, punto 3.3: vale el
   de por defecto, otro se pide en la pregunta, y solo si ninguno lo es se rechaza (`ambiguous_path`).
2. **Dos tablas de hechos** se juntan entre totales: `[venta] / [presupuesto]`. Cada una se agrega
   sola y rigen sus reglas de detalle; si una no está disponible en ese corte, la métrica tampoco.
3. **Fotos.** Cómo se junta en el tiempo lo declara la medida en el modelo, no la fórmula. Vale para
   los resúmenes que esa fórmula hace sobre la tabla de fotos. Una medida que usa a otra hereda lo que
   la otra declaró: `[venta] / [stock promedio]`. Lo que suma fotos de varios días se rechaza igual que en
   el ADR 0225, punto 3.7 (`not_additive_over_time`): `RUNNING([stock])` por fecha, y
   `[stock] / TOTAL([stock])` cuando el corte que quita `TOTAL` es la fecha.
4. **Moneda y unidad se revisan como un tipo más.** Sumar, restar y comparar pide la misma; dos
   distintas dan `mixed_units`. Una sin declarar no bloquea. Monto por número sigue siendo monto;
   monto entre monto de la misma moneda es un número; monto por monto se rechaza.
5. **Conversión.** Se convierte el resultado de cada fila antes de resumirlo. Si la moneda cambia
   por fila, dos columnas en monedas distintas no se restan dentro del resumen, sino entre totales.
   Juntar ese monto con un número fijo se rechaza al comparar, sumar, restar y en las ramas de `IF`,
   `CASE` e `IFEMPTY`, porque no se sabe en qué moneda está el número. **El cero sí se puede**: es cero en
   toda moneda (`[monto] > 0`, `IFEMPTY([devuelto], 0)`). Sin moneda elegida, `TOTAL` y `RUNNING` van por
   moneda.
6. **Permisos.** Rige el punto 10, y además los permisos que siguen las relaciones (ADR 0225, punto 4).
7. Una métrica del modelo no usa variables de página: vale lo mismo en todas partes.
8. Renombrar una medida cambia las fórmulas que la usan en la misma versión. Borrar una en uso se
   rechaza y dice dónde.

### 8. La consulta sin SQL

La otra mitad de la tarea 23 usa las mismas fórmulas. El constructor de consultas (F3 tareas 24 y
25) la escribe, el compilador del modelo la genera y el emisor la recibe:

```json
{
  "from": { "table": { "connection": "…", "path": ["…"] } },
  "joins": [{ "to": { "…": "…" }, "on": [{ "left": "…", "right": "…" }], "as": "productos" }],
  "columns": [{ "name": "margen", "formula": { "…": "…" } }],
  "where": { "…": "…" },
  "groupBy": ["…"],
  "measures": [{ "name": "venta", "formula": { "…": "…" } }],
  "sort": [],
  "limit": null
}
```

`from` es una tabla del catálogo o un dataset publicado. En su fuente, la consulta del dataset va como
subconsulta; en el almacén se lee su copia, nunca su texto (ADR 0225, punto 5). `where` y
`columns` son fórmulas por fila; `measures`, de total. Un filtro puede ser un parámetro del dataset.
Los nombres se revisan contra el catálogo y los escribe el dialecto; los valores viajan como
parámetros. Es la forma mínima: el detalle de pantalla (aviso de unión que multiplica filas, ver SQL,
convertir a SQL) es de las tareas 24 y 25 y no cambia esta estructura.

**Lo derivado hereda el acceso.** Al leer un dataset, en `from` o en `joins`, sus políticas de fila y
sus clases de columna se aplican adentro, antes de unir, con la decisión de **quien pregunta** en ese
momento, y su `accessKey` entra en la llave de la caché. Una columna nueva toma la clase de las que
usa. La comparación es la exacta del ADR 0032, como pide el ADR 0225, punto 5: una fuente que no la tenga
no aplica la política ahí. Si no se puede aplicar, no corre (`access_policy_not_applicable`). **Un
dataset que hereda políticas no se guarda como copia**: al refrescar nadie pregunta, y el resultado
agrupado ya no trae la columna que filtra. Se calcula al preguntar, sobre las copias de sus orígenes. Leer una tabla directo es como
el SQL libre: escribirlo, probarlo y publicarlo pide acceso completo a la conexión (ADR 0032).
Convertir a SQL algo que hereda políticas pide lo mismo, porque el texto ya no las lleva.

### 9. Qué declara un conector

Un campo opcional más en `SqlDialect` (ADR 0022), junto a `grouping` del ADR 0226: **`formulas`**, un
mapa de operación a plantilla de texto, con huecos numerados: `"divide": "({0} / nullif({1}, 0))"`.

- Son datos, no código, y las escribe el conector, nunca una persona. Los valores de la fórmula van
  siempre como parámetros ligados.
- El catálogo se apoya en pocas operaciones básicas (cuentas, comparar, elegir, convertir, redondear,
  partes de fecha y texto). El conector traduce esas, no cada función.
- Lo que un conector no declara no se calcula en su fuente: va por la copia o por el servidor, y si
  no se puede, se dice (`needs_saved_copy`). Un conector sin el campo sigue funcionando como hoy.
- Declara también su barrera para la política de fila (punto 10.3).
- **La suite de conformidad corre fórmulas al azar** contra el servidor en cada conector que lo
  declare, y no es opcional: en el ensayo, plantillas que se veían bien fallaron.

### 10. Permisos y seguridad

**Vale en toda superficie**: modelo, dataset, widget, consulta sin SQL, condición y alerta.

1. **Una fórmula no muestra nada que sus columnas no muestren.** Toma la clase más estricta de todas las
   columnas que nombra, también las de sus condiciones y las que le llegan por otras medidas o columnas
   calculadas. Se decide sobre la **estructura**, antes de compilar, no por el nombre del resultado:
   si no, `[sueldo] * 1` saldría con otro nombre y sin clase.
2. Con una columna oculta, para quien pregunta esa columna no existe (`unknown_name`). Con una sensible
   sin permiso, el resultado llega vacío y con `masked`, **sin calcularlo**: `IFEMPTY(SUM([sueldo]), 0)`
   no da 0 ni `ISEMPTY([sueldo])` cuenta filas. Un filtro que la nombra se rechaza (`field_masked`, ADR 0160).
3. **La política de fila va primero.** Ninguna fórmula, filtro ni resumen de la persona se calcula sobre
   una fila que la política esconde. No basta con escribirlos en consultas anidadas: el motor puede
   juntarlas y evaluar primero el filtro de la persona, y un error («el número no cabe») delata
   una fila ajena. El dialecto declara su barrera y la conformidad la prueba con una fila escondida
   que hace fallar la cuenta. Hacen falta las dos cosas, la barrera y la comparación exacta del ADR 0032:
   con solo la barrera, una fuente que ignora mayúsculas abre filas de más. Sin alguna, un dataset con
   política va por la copia o se niega.
4. El mensaje de la fuente se trata como en el ADR 0032. Los errores de Mixto Lab llevan ruta y código,
   nunca un valor de los datos.
5. No hay código, bucles, red ni lectura de otro dataset. Solo existen las funciones del catálogo y las
   columnas del esquema. La cuenta del servidor corre en los hilos con tope de memoria y de tiempo
   del ADR 0175.

Códigos: `syntax`, `unknown_name`, `ambiguous_field`, `unknown_function`, `wrong_arguments`, `wrong_type`,
`not_constant`, `not_allowed`, `mixed_levels`, `wrong_level`, `nested_summary`, `cycle`, `too_large`,
`number_too_large`, `text_too_long`, `too_many_groups`, `mixed_units`, `not_additive_over_time`,
`date_type_mismatch`, `access_policy_not_applicable`.

## Dónde va el código

- `packages/core`: estructura con su esquema, leer y escribir texto, revisión de tipos y niveles,
  catálogo y cálculo, con entrada propia como `./format`. La aritmética exacta de
  `packages/query/src/shape-values.ts` se muda ahí; el motor de forma la usa desde `core`.
- `packages/query`: separar una fórmula en resúmenes y cuenta final, y escribir el SQL.
- Cada conector: sus plantillas.
- Lo guardado pasa solo (tarea 27): `ratio` a `[a] / [b]`, `share` a `[a] / TOTAL([a])` y `cumulative` a
  `RUNNING([a])`, con las mismas cifras.

## Qué se probó (26-dic-2026, ensayo desechable)

Fórmulas al azar sobre filas inventadas con vacíos, ceros, tildes, mayúsculas y espacios al final,
en Postgres 16, DuckDB 2.0 y MariaDB 10.11, contra el cálculo del servidor. Lo escribió la
misma sesión: no reemplaza la batería del producto. Está en la carpeta del proyecto,
`cubo/ensayo-formulas`.

| Prueba                                                               | Resultado                                                                                                            |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| 1.000 fórmulas por fila en los tres motores (2,4 millones de celdas) | Iguales. En una, DuckDB avisó que el número no cabía                                                                 |
| 963 medidas, con corte y sin corte, en los tres (20.223 grupos)      | Iguales sus resúmenes. La cuenta final es un solo código: se revisó a mano en un ejemplo chico                       |
| Escribir y volver a leer                                             | Igual en las 1.000 por fila y en todas las medidas                                                                   |
| Primera corrida, con las plantillas escritas de buena fe             | 8 diferencias: decimales perdidos sin aviso en un `IF` (DuckDB); `0` y `-0` como dos valores y un redondeo (MariaDB) |
| A propósito: usar la división propia de MariaDB                      | 45 diferencias: `1/3` da 0,3333                                                                                      |
| A propósito: comparar texto como viene en MariaDB                    | 177 diferencias: junta «Web» con «web»                                                                               |
| A propósito: dividir enteros como viene en Postgres                  | 6 diferencias: `1/2` da 0                                                                                            |
| A propósito: no cuidar el divisor cero en Postgres                   | 54 consultas fallan                                                                                                  |

## Supuestos y lo no probado

- El ensayo cubre las cuentas, `IF`, `IFEMPTY`, `ISEMPTY`, `ROUND`, `ABS`, `&`, `LEN`, año, mes, día,
  inicio de mes y los resúmenes con condición. **No** cubre el resto del catálogo, `TOTAL`, `RUNNING`,
  `COMPARED`, zonas horarias, monedas ni relaciones. Las reglas del punto 7 están razonadas, no medidas.
- No se probó el conector de análisis en la nube ni el de API. Se supone que admiten las mismas
  operaciones; la que no, no se declara y va por la copia. Nunca da otra cifra.
- `UPPER` y `LOWER` pueden variar entre motores en letras poco comunes. El conector que no pase los casos
  no las declara.
- No se midió velocidad.
- Las reglas que sumó la revisión en frío (barrera de la política, 15 cifras al comparar, topes de cifras
  y de texto, herencia de permisos) no están en el ensayo. Cada una lleva su prueba al construir.

## Fuera de la versión 1

Funciones propias, bucles, conversión de texto a número o fecha, medianas y percentiles, resumir un
resumen, y quitar un filtro de la página desde una fórmula. Elegir otra relación dentro de una medida
sería una propiedad de la medida en el modelo, no del lenguaje.

## Cambios de la revisión en frío (26-dic-2026)

Diecisiete observaciones, todas aceptadas; ninguna cambia lo que el equipo aprobó. Lo grave: los permisos
valían solo dentro de un modelo (ahora punto 10), un error de la fuente delataba filas escondidas
(10.3), lo derivado de un dataset perdía sus políticas (8), los caminos entre tablas contradecían el
ADR 0225 (7.1), y había cuentas que daban otra cifra por fila que entre totales (4.3). Lo demás
define casos que estaban sin escribir: textos, fechas, `CHANGE`, vacíos en condiciones, monedas y topes.
Una respuesta es distinta de la propuesta: el texto no se ordena de ninguna forma, en vez de elegir una.

## Contratos que toca

ADR 0022 (campo opcional en el dialecto), 0223 (moneda y unidad de cada columna), 0032 (la clase de una fórmula y la herencia en lo derivado), 0151 (los calculados pasan a fórmula, tarea 27), 0160
(aritmética compartida), 0225 (llena `measures` y suma el aviso `empty_operands`), 0226 (recibe los
resúmenes que pide una fórmula).

## Nota de construcción: la parte de `core`

`packages/core/src/formula`, con entrada propia `@mixto/core/formula`. Lo que este ADR no decía:

- **El aviso de los vacíos es otra fórmula.** `emptyOperands` arma, desde la fórmula de la persona, una
  de sí o no que nunca queda vacía. Contar dónde se cumple es un `COUNTROWS` más: la fuente y el servidor
  lo calculan por el mismo camino que lo demás y no hay dos códigos que puedan discrepar. Una parte que
  quedó vacía por dividir por cero también avisa.
- **Desplegada, una fórmula conserva el tope de 100 niveles**, además del de 2.000 nodos. Los dos se miran
  mientras se despliega, no al final.
- **Lo que calcula el servidor no sabe de dónde vienen los datos.** Quien llama dice cómo se lee cada
  columna o resumen, y si la división es por fila (aproximada) o entre totales (exacta).
- `random-formulas.ts` hace las fórmulas al azar con semilla que usará la conformidad de cada conector.
- Cada función del catálogo tiene que traer sus casos: una prueba falla si se suma una sin ellos.
- **El aviso mira los datos de una cuenta larga de una vez**, no en cada signo: así crece con la fórmula
  y no con su cuadrado. Avisa en lo mismo, y en un caso más: si una parte dividió
  por cero y las demás también quedaron vacías. Un valor fijo de la fórmula que da vacío (`DATE(2026, 2, 30)`) no es un dato que
  falte y no avisa. Donde hay condiciones una dentro de otra sí repite partes; el servidor calcula cada
  parte repetida una vez por fila, y al escribir el SQL habrá que nombrarla una sola vez.
- **El esquema acepta solo lo que se puede escribir y volver a leer igual.** Por eso revisa también que un
  signo lleve sus dos lados y que lo escrito quepa en el tope.
- **Un corte de `TOTAL` por una columna calculada no se despliega**: nombra la columna por la que está
  cortada la respuesta. `expandFormula` entrega aparte todo lo que la fórmula usa, con las columnas de esa
  definición incluidas, y de ahí sale su clase de acceso.
- **Calcular pide la revisión hecha**, porque el tipo decide: un instante y una hora de reloj viajan como
  texto, y compararlos se rechaza también con `=`, `<>` e `IN`.
- **Un empate en la cifra 15 va a la cifra par**, como lo escribe toda fuente: `12345678901234.25` se
  toma como `12345678901234.2`. La primera versión lo alejaba del cero, y cada fuente habría tenido que
  corregirlo a mano. `ROUND` no cambia: ahí la mitad se aleja del cero.
- Medido en el contenedor de desarrollo (Node 24): `([a] - [b]) / [a]` por 100.000 grupos, 0,2 s; un `IF`
  con `ROUND` por 1.000.000 de filas, 1,9 s; `MONTH` de un instante por 100.000 filas, 0,8 s. Una suma de
  99 columnas por 100.000 filas, 3,3 s, y su aviso, 2,1 s.

## Nota de construcción: el SQL y la cuenta final

- **Dónde quedó.** Lo que escribe el SQL está en `packages/connectors` (`formula-sql.ts`) y no en
  `packages/query`: la suite de conformidad vive ahí y tiene que probar lo mismo que se usa. Separar
  los resúmenes de la cuenta final está en `core` (`plan.ts`), porque no escribe SQL. `packages/query`
  arma la consulta (`formula-source.ts`) y la entrega a `compilePushdown` (ADR 0226). Los dos tienen
  entrada propia (`@mixto/connectors/formula` y `@mixto/query/formula`): así un hilo que arma un gráfico
  no carga también el catálogo de las fórmulas (1,2 MiB por hilo).
- **La política de fila va adentro y después una barrera.** La fuente filtra las filas permitidas antes
  de calcular nada: una fila escondida que haría fallar una cuenta no la hace fallar. Una columna
  tapada no se escribe en la consulta, y una escondida responde como si no existiera, también cuando una
  columna calculada se llama igual. Antes de escribir nada se comprueba, con la puerta de siempre
  (`openAccessGate`), que la política se pueda aplicar a las columnas que la fuente de verdad entrega: si
  no, no hay consulta, para nadie. Comparar un texto con un número fallaría mostrando el valor de una
  fila escondida. La barrera es una operación más del dialecto (`barrier`), y la conformidad comprueba que
  de verdad detiene.
- **Las operaciones son 43 plantillas con huecos numerados** (`FORMULA_OPERATIONS`). Siete son
  obligatorias; lo que use una operación que falta responde `formula_not_in_source`. Declararlas pide
  declarar también `grouping`.
- **Una parte repetida se nombra una vez** (`once`). Aun así hay un tope: lo que pase de cinco veces los
  nodos de la fórmula más grande responde `formula_not_in_source` y no llega a la fuente.
- **Una zona escrita como desfase (`+05:30`) no se manda a la fuente**: Postgres la lee al revés.
- **Un instante que cae fuera de los años 0001 a 9999 en su zona queda vacío** en las funciones de
  fecha, en la fuente y en el servidor.
- **`CHANGE` avisa de los vacíos de los dos grupos**, el propio y el de comparación.
- **Monedas y unidades distintas no se juntan** (punto 7.4, con lo que cada columna dice según el ADR
  0223). La revisión las sigue como un tipo más: sumar, restar, comparar, las ramas de una condición e
  `IFEMPTY` piden la misma, o responde `mixed_units` con el lugar. Un monto por otro se rechaza, y entre
  montos solo se divide si son de la misma moneda. Precio por cantidad y monto entre cantidad siguen en su
  moneda. **Se siguen los dos lados de una división**: algo por dólar no se suma ni se compara con algo por
  euro, ni con un monto, aunque nadie haya dicho en qué está lo de arriba. Lo que está arriba y abajo se
  va al multiplicar o dividir. Lo de abajo no se muestra como si fuera la cifra. Entre dos unidades sí se
  multiplica y se divide (kilos por caja), y el resultado no se muestra en ninguna (propuesta); dólares por
  kilo y dólares por caja no se juntan, pero un precio declarado solo en dólares sí se compara con dólares
  por kilo. Lo que no dice en qué está no contradice a nadie. Quien revisa una fórmula está obligado por el
  tipo a decir en qué está cada columna, y de una medida, la de su fórmula entera con sus dos lados. La moneda que cambia por fila (punto 7.5) va con el modelo.
- **Una sola aritmética**: la de `shape-values.ts` pasó a `@mixto/core/exact` y la usan los gráficos y las
  fórmulas.
- **La conformidad suma `formulas`** (con ella son 28): los casos de cada operación y fórmulas al azar,
  comparados con el servidor. Se salta si el conector no las declara. El arnés dice con `formulasPath`
  dónde quedó su tabla de prueba. Las zonas horarias en que prueba se buscan por lo que hacen (cambio de
  hora, medias horas, un día saltado) entre las que puede elegir una persona: no hay ninguna escrita.
- Las declaran Postgres y el almacén de copias. **BigQuery todavía no**: aquí no hay una base suya
  contra la cual probarlas, y una plantilla sin probar es justo lo que este ADR prohíbe. MySQL
  las declara desde el [ADR 0266](0266-las-formulas-en-mysql.md), que agrega al contrato hasta dónde guarda una
  fuente un número exacto. MariaDB también, desde el [ADR 0270](0270-las-formulas-en-mariadb.md).

Dos diferencias entre la fuente y el servidor, que no dan otra cifra sino un error:

- Un texto que pasa el tope hace fallar la consulta en la fuente, y la persona ve el error general de la
  fuente; en el servidor el error dice `text_too_long`.
- Una cuenta aproximada que se sale de lo que cabe en un aproximado queda vacía en el servidor y hace
  fallar la consulta en Postgres.

Probado contra Postgres 16: más de 60.000 fórmulas al azar en cuatro zonas horarias, sin ninguna
diferencia; y al romper cada plantilla a propósito, la suite lo nota.

Falta, para que no se pierda:

- Las plantillas de los otros conectores de referencia y la forma de la consulta sin SQL (punto 8).
- Un widget que lee un modelo ya las usa. Los que leen un dataset sin modelo, en el
  [ADR 0274](0274-formulas-en-un-widget.md).
- Medido sobre cinco millones de filas, y acelerado, en el
  [ADR 0265](0265-las-tablas-grandes-usan-el-indice-de-la-fecha.md). Queda propuesto que un resumen no se lea con cursor.
- La cuenta de `COMPARED` y `CHANGE` en los widgets. En el modelo ya se hace
  ([ADR 0255](0255-comparar-periodos-en-el-modelo.md)).
- Con el modelo de datos ya se guarda y se revisa una medida por fórmula
  ([ADR 0250](0250-el-modelo-de-datos-version-2.md)), y el motor la calcula con la conversión y las fotos
  ([ADR 0251](0251-el-motor-calcula-las-medidas-por-formula.md)). `RUNNING` está en el
  [ADR 0254](0254-el-acumulado-dentro-de-una-formula.md).
- La ayuda de cada función (es y en), con el editor que la muestra (tarea 27).
