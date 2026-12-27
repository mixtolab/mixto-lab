# 0243. La tabla resume lo que se ve y la página elige cómo se lee cada celda

Fecha: 27-dic-2026. Estado: vigente.

## Contexto

El equipo pidió tablas como las de GR8: filas en bloques con su subtotal, estados y avance dentro de la
celda y filtros livianos. Con el ADR 0241, al filtrar desaparecían los subtotales y el total seguía
siendo el de todo.

## Decisión

- **Con un filtro va también el total de lo filtrado** y los subtotales de cada bloque. Los calcula
  el navegador, pero solo donde da lo mismo que el total del servidor: sumas, conteos, mínimos y
  máximos. Para eso cada columna de un resultado dice de dónde sale (`WidgetColumn.agg`). En un
  promedio, un conteo de distintos o una columna tapada dice «—»; si las filas llegaron cortadas,
  no se calcula ninguno. El total de todo sigue al lado, como «Total sin filtrar».
- **Versión 3 del widget `table`**, con dos formas de celda que elige quien arma la página:
  `status` (color e icono por valor, en `marks`) y `progress` (barra y porcentaje contra la medida
  de comparación o contra `full`). Nada se decide por el nombre de la columna ni por sus valores.
  Contra una medida en otra moneda o unidad no hay avance (ADR 0223). Las versiones 1 y 2 quedan
  congeladas y se convierten sin cambiar nada.
- **Cada filtro es una ficha** que se abre al tocarla y dice lo puesto. Los selectores de las
  listas (`ListToolbar`) y el orden en el teléfono son botones con menú (`ChoiceMenu`), con un
  campo oculto para que la lista siga siendo un formulario.
- **`Popover` en `@mixto/ui`**, sobre `@radix-ui/react-popover`, de la misma familia que los menús
  que ya se usan.

## Consecuencias

La regla de qué se puede sumar vive en dos lados: el motor la dice en `agg` y la tabla la aplica
(`combineOf`). Una agregación nueva queda como «—» hasta que se agregue ahí: falta un total, pero
no sale uno mal calculado. Sin JavaScript, un selector de lista no se puede cambiar.

## Arreglos de la revisión (27-dic)

- Los números de las fichas de filtro se escriben con el formato del espacio, no con el del idioma
  (ADR 0229).
- Con un tope de filas sin fila del resto no hay total filtrado: las filas que llegan son solo las
  primeras.
- Un avance con una comparación elegida que no llega queda como valor: no se toma el 100 % de la
  columna.
