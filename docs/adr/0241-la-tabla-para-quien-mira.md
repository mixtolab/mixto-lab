# 0241. Buscar, filtrar y elegir en la tabla es de quien mira

Fecha: 27-dic-2026. Estado: vigente. El total con filtro y la forma de los filtros cambian en el 0243.

## Contexto

El equipo pidió tablas como las de GR8. La tabla del ADR 0191 solo ordenaba y escondía columnas.

## Decisión

- **Versión 2 del widget `table`**, con `search`, `columnFilters` y `selectable`, de fábrica
  encendidas. La versión 1 queda congelada y se convierte sin cambiar nada.
- **Todo pasa en el navegador**, sobre las filas que ya llegaron: no se guarda nada ni se pide nada
  al servidor, y no cambia lo que alguien puede ver.
- **Cómo se filtra sale del tipo de la columna**: hasta 30 valores distintos, una lista; texto con
  más, lo que contiene; números, desde y hasta (un porcentaje, en puntos); fechas, desde y hasta.
  El buscador no distingue tildes ni mayúsculas y lee los valores tal como están escritos.
- **El total y los subtotales vienen del servidor** y son de todas las filas. Con un filtro puesto,
  los subtotales se esconden y el total dice «Total sin filtrar»: un total que no suma lo que se ve
  y no lo avisa engaña.
- **Elegir filas** vale mientras las filas sean las mismas; si llegan otras, se suelta. No exporta
  ni suma: la exportación es otra tarea de F2.
- **En una celda de la grilla** la zona de filas usa el alto que sobra y en filas enteras, con la
  utilidad `max-h-whole-rows`. Termina en el borde de la tarjeta cuando lleva total.
- **Listas de la app.** `ListToolbar` junta el buscador y los selectores en una barra que filtra
  mientras se escribe; lo elegido va en la dirección.
- **Barras**: el ancho máximo pasa de 24 a 40 px. Reemplaza esa medida del ADR 0198.
- **Nombres del eje de categorías**: si enteros no se pisan con el de al lado, se escriben todos.
  Si se pisan y hay 44 px o más por categoría, el largo se corta con «…». Si no, decide la
  librería, y también cuando el eje es de fechas: una fecha cortada no dice nada.

## Consecuencias

El buscador escribe cada fila una vez y la guarda: con 100.000 filas la primera letra tarda más
que las siguientes. Si una página no quiere estas herramientas, las apaga en el widget.
