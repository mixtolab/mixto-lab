# 0223. Cada columna dice su moneda o su unidad

Fecha: 2026-12-26. Estado: en PR. Aprobado por el equipo.

## Contexto

Con el ADR 0229 el país de números y fechas se elige en el espacio, pero la moneda seguía siendo
una sola para todo el espacio y un número no podía decir en qué se mide. Un dataset con montos en
dólares en un espacio en pesos se escribía mal, y un año salía `2.026`.

## Decisión

La definición del dataset pasa a la versión 4. Cada columna suma:

- `currency`: la moneda de un monto (ISO 4217). Solo con el formato de moneda. Vacía, la del
  espacio.
- `unit`: texto libre de hasta 16 caracteres (`kg`, `km`, `cajas`). Solo con el formato de número;
  va después del número, con un espacio duro.
- El formato `plain`: número sin separador de miles, para años y códigos. No se abrevia.

La conversión desde la 3 deja `currency` y `unit` vacíos: nada cambia hasta que alguien los elija.
Los dos viajan con la misma regla que el formato (ADR 0166): los conservan una suma, un promedio,
un mínimo, un máximo y su acumulado. Todo se escribe con la función única (ADR 0164), así que vale
igual en tablas, cifras y gráficos.

La unidad es texto y no una lista: el producto no sabe qué mide cada quien. Por eso no se traduce
ni se convierte entre unidades.

## Lo que no se mezcla

Dos columnas que dicen estar en cosas distintas (dólares y pesos, kilos y cajas) no se suman, no se
restan ni se dividen entre sí. La regla es una sola (`sameMagnitude`): un monto sin moneda es de la
del espacio, y una columna que no dice en qué está no contradice a ninguna.

- La variación frente a otra medida dice "Sin comparación".
- Una meta en otra moneda o unidad se muestra con la suya y se dice por qué no hay avance; tampoco se
  dibuja en la misma escala, ni un rango.
- En un gráfico de series, las que no van juntas no se apilan; un eje que las junta no nombra ninguna
  moneda ni unidad, y cada serie dice la suya en el aviso.
- Las barras al 100 % con medidas distintas no se dibujan: se dice por qué.

No mira lo que la persona escribe a mano en las opciones de un widget (una meta fija, una línea de
referencia): se entiende en la unidad del valor.

## Lo que no hace

No convierte montos entre monedas: la moneda dice en qué está el dato, no en qué se quiere ver.
No adivina moneda ni unidad a partir del nombre de la columna.
