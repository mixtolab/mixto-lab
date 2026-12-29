# 0204. Lo que dice la etiqueta de una marca: el valor, la parte o el nombre

Fecha: 2026-11-29. Estado: propuesto, en otro cambio. Tarea 15 de F2. No toca rutas sensibles.

## Qué faltaba

Dos widgets de la tarea 15 escriben en cada marca algo que no es su valor. El árbol de
rectángulos (ADR 0193) tiene la opción `labels`: debajo del nombre va el valor, la parte del total
o nada. Las barras al 100 % escriben en cada tramo su parte de la barra. La capa (ADR 0194)
escribía siempre el valor, y una opción no puede traer un formateador.

La primera forma de esta decisión fue `tileLabel`, solo para el árbol, y las barras al 100 %
quedaron pasando la parte como si fuera el valor: el aviso decía «Web 25,0 %» y el valor real no
salía en ningún lugar. Eso es un parche, y el mismo PR lo tenía en un widget y lo evitaba en otro.

## Decisión

Una sola declaración de la capa para lo que dice la etiqueta de una marca, y una para dibujar una
pila en partes. El dato de la opción es **siempre el valor**: la capa calcula la parte y el aviso
dice el valor.

- `series[i].labelShows: "value"` (o nada): en un árbol y en unas barras, el valor con la forma de
  la serie.
- `series[i].labelShows: "share"`: en un árbol y en barras con `stack`, la parte de la marca en su
  todo.
- `series[i].labelShows: "name"`: en un árbol, solo el nombre.
- `series[i].shareStack: true`: en todas las barras de una pila, cada barra hasta el 100 %.

- **Cada módulo dice cuál es su todo.** Qué acepta cada uno está en una tabla
  (`LABEL_SHOWS_BY_TYPE`, en `option.ts`); el todo de cada uno, en dos ramas escritas a mano en
  `value-format.ts` (`stackTotals` para las barras, `tileText` para el árbol). Un rectángulo es
  parte de la raíz del árbol (el primer paso de `treePathInfo`, que la librería suma de las ramas),
  no de su grupo; un tramo de una barra apilada es parte de su pila en esa categoría: la suma de
  lo que ponen sus tramos, sin la base de una cascada (`spacer`), que no es un tramo. La torta y el
  embudo, que vienen en otro cambio de la tarea, suman su rama en `value-format.ts` y su fila en la
  tabla. Una barra no dice solo su nombre:
  su único nombre es la categoría, que ya está en el eje.
- **Una sola regla para escribir una parte** (`packages/charts/src/share.ts`): porcentaje con un
  decimal (ADR 0173), y una parte que no es el todo nunca se lee «100,0 %» (99,96 % se lee
  «99,9 %»). La usa la capa en el lienzo y la usan los widgets fuera de él (`write.share` de
  `@mixto/widgets-kit/numbers`, la lista de la dona): el mismo número se lee igual en los dos.
- **`shareStack`**: la capa cambia el dato dibujado por su parte de la pila, y el aviso, la
  etiqueta «valor» y el resumen para lector de pantalla siguen con el valor de la opción (también
  con el gráfico acercado: el resumen lee el lugar del dato en la serie entera). La declaran todas
  las series de la pila o ninguna, con números que no son negativos, sueltos o con su fila
  (`{ value, row }`, ADR 0205). No convive con `spacer` ni con una marca que calcule la librería
  (`type: "average"`): la calcularía sobre las partes dibujadas. El valor de una serie de esa pila
  se escribe con su `valueFormat` o como número, nunca con la forma del eje, que va en partes. **El
  eje es del widget:** que vaya de 0 a 1 y en porcentaje lo pone quien arma la opción
  (`widget-percent-bars/src/chart.ts`); la capa no lo cambia.
- **Lo que no se puede repartir no pasa, en toda la pila**: si una serie de una pila dice `share`
  o la pila va en partes, cada dato de cada serie de la pila (salvo la base) es un número que no es
  negativo. Un texto («60») o un par contaban cero en el todo y su compañera decía un «100,0 %»
  falso; lo negativo no compone. En un árbol, lo mismo con cada nodo.
- **Sin todo que repartir no hay parte, y no se dice otra cosa en su lugar**: un tramo de una pila
  en cero no lleva etiqueta, y un rectángulo sin parte dice solo su nombre.
- **Es la única declaración que no es un sí o un no**, porque son tres cosas distintas.
  `checkChartOption` la rechaza donde el módulo no la acepta; `declared.ts` les quita las dos a la
  librería.

## Cómo se comprueba

`packages/charts/src/declared.test.ts`: el árbol dice las cuatro partes contra la raíz y ninguna
contra su grupo (Costa es 0,3 del total y 0,6 de su grupo); las barras al 100 % dicen la parte de
su barra (cada barra tiene otro todo, así que contra la serie o contra todas no da lo mismo),
dibujan la parte y el aviso dice el valor; ninguna de las dos declaraciones le llega a la
librería; y las formas de declararlas mal. `exact-values.test.ts`, con la función de verdad: un
decimal («33,3 %») y 99,96 % que se lee «99,9 %». Las variantes entran a las pruebas de valores
escritos y de dibujo (`testing/variants.ts`). «Las pilas que dicen partes» (`declared.test.ts`)
prueba lo de la segunda revisión del contrato: la compañera que no se reparte, lo negativo, la
base que no compone, el todo en cero, la forma del eje, la marca calculada, `{ value: "3" }` sin
`labelShows` y el resumen con el gráfico acercado. Comprobé que dan rojo sin su arreglo las de la
compañera, la base, el todo en cero, la forma del eje, la marca calculada y el resumen acercado.

## Qué se supone, y qué pasa si falla

- **Que la raíz lleva el total.** El widget da cada grupo con la suma de sus partes. Si una opción
  diera a un grupo un valor distinto de la suma, la parte sale de ese valor: se ve, no se
  corrompe nada.
- **Que el aviso por eje le pasa a la serie el lugar del dato** (`valueFormatter(valor, lugar)`,
  como hace la librería desde la versión 5.5). Si dejara de hacerlo, el aviso de unas barras al
  100 % diría la parte; la prueba del aviso cae.
