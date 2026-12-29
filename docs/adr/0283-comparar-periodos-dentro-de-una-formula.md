# 0283. Comparar períodos dentro de una fórmula de un widget

Fecha: 2026-12-28. Estado: propuesta, sin revisar. Tarea 23 de F3, tercera parte del
[ADR 0274](0274-formulas-en-un-widget.md). Lleva `COMPARED` y `CHANGE` del
[ADR 0228](0228-contrato-del-lenguaje-de-formulas.md) a los widgets que leen un dataset, con la comparación del
[ADR 0162](0162-comparacion-de-periodo.md).

## Contexto

El contrato ya está aprobado: `COMPARED` y `CHANGE` usan el período con que el widget ya se compara (`compare`), y
agregarlas no cambia lo que se guarda. Hasta ahora la página no se dejaba guardar con ellas. En un modelo de datos ya
se calculan ([ADR 0255](0255-comparar-periodos-en-el-modelo.md)).

La comparación de siempre calcula la forma en cada período y después empareja las filas. Una fórmula con `COMPARED`
necesita la cifra del otro período **antes**: para ordenar por la variación, quedarse con los primeros, llenar la fila
del resto y acumular.

## Decisión

### Lo que se guarda

Nada nuevo. La revisión de la página cambia así:

- Se aceptan `COMPARED` y `CHANGE` si el widget (o la forma de `extra` que las usa) se compara con otro período: uno
  fijo, una regla guardada o el alternador de comparación.
- Sin comparación, o comparado con otra medida, siguen rechazadas (`formula_not_in_widget`, `what: "comparison"`): la
  cifra nunca saldría.

### Cómo se calcula

- **El otro período se cuenta con sus propias filas**, con los mismos filtros, cortes y medidas de la forma, en el
  mismo motor de forma. Cada resumen que va dentro de `COMPARED` se calcula ahí, exacto, igual que en el período de la
  pregunta. La cuenta final la hace la misma fórmula (`compileFinal`).
- **Cada grupo lee el de su pareja**, con la misma regla que empareja las filas de la comparación de siempre: las
  mismas claves y, para la fecha, la que dice la regla (un día, un mes, un calendario propio).
- **Sin pareja** (el 29 de febrero contra un año sin él) va vacía. **Con pareja y sin filas** (una tienda que antes no
  vendía), cada resumen es el de ninguna fila: contar da cero y sumar va vacío. Es lo que hace el modelo.
- **La fila del resto** lee, en el otro período, las filas de todo lo que no es pareja de un grupo que quedó a la
  vista: las de los grupos cortados y las de los que solo hubo antes. Es lo mismo que ya hace la comparación de
  siempre con el resto.
- **Se ordena, se corta y se acumula** por una fórmula con `CHANGE` como por cualquier otra. Una que lo usa no se
  compara otra vez: trae solo su columna, y el otro período ni la calcula.
- **Que la serie sea por días** (ADR 0162, el día que la hora cambia a la medianoche) se decide sobre todos los grupos
  de los dos períodos, antes de cortar: lo que da una fórmula no depende del límite. En un widget con una de estas
  fórmulas, la comparación de siempre usa esa misma decisión. Sin ellas, nada cambia.
- **La fuente no resume nada de esto.** Comparar ya pide todas las filas de los dos períodos (`comparison_truncated`
  si no caben). Si el resultado no cabe y el widget no se compara, la fórmula llega vacía sin pedirle nada a la fuente.

### Sin un período con que comparar

Con el alternador en «sin comparar», la cifra llega vacía y el widget lo dice (`comparison_required`, con texto en es y
en). Las demás cifras se calculan igual.

### Permisos

Los mismos que la comparación de siempre: el otro período sale de la misma consulta con el acceso de quien mira, y una
fórmula que nombra una columna sensible llega vacía y marcada en los dos.

## Lo que se supone, y qué pasa si falla

- **Las dos consultas leen la fuente en momentos distintos**, como en el ADR 0162. Si entran filas entre una y otra, la
  variación las cuenta en un lado. No se guarda ni se pierde nada.
- **`TOTAL` y `COMPARED` no se anidan**: el lenguaje lo rechaza en los dos sentidos (`wrong_level`). El motor igual
  cuenta una agrupación del otro período con menos cortes por su propia llave, por si el lenguaje lo abre después.
- **El aviso de filas a medias (`empty_operands`) habla de las filas de la respuesta**: lo que quedó a medias en el otro
  período no se cuenta ahí. El de grupos sí mira los dos, como dice el ADR 0228.

## Pruebas

- `compare-formulas.test.ts`: casos a mano (la regla con el 29 de febrero, los filtros de la forma en el otro período,
  una tienda nueva, el resto, el orden por la variación, el acumulado, el calendario propio, un widget cuya única cifra es una variación, y sin otro período), y
  cien formas al azar donde `COMPARED(x)` y `CHANGE(x)` dan lo mismo que la comparación de siempre de una columna `x`.
  Romper a propósito la regla de la pareja o el resto hace fallar entre dos y tres de ellas.
- `query-compare.test.ts`: contra Postgres, el total y las tiendas dan lo mismo que el SQL escrito a mano, y con el
  alternador apagado llegan vacías con su aviso.
- `page-document.test.ts`: la página se acepta con un período, una regla o el alternador, y se rechaza contra otra medida.

## Alternativas descartadas

- **Calcular la forma entera en el otro período y leer de sus filas.** Con un `AVERAGE` adentro, la cifra pasaría por
  su texto y perdería la división exacta; y la fila del resto no se puede armar desde las filas ya cortadas.
- **Que la fuente resuma el otro período.** Comparar ya necesita todas las filas, y sería un segundo camino que probar.
- **Rechazar la página si el widget se compara con el alternador.** Quien mira puede elegir no comparar: la cifra va
  vacía y se dice, como en el modelo.
