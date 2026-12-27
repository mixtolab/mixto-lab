# 0264. Una cifra dice cuánto cambió, contra qué y cómo viene

Fecha: 2026-12-27. Estado: propuesta. Cierra lo que el ADR 0183 dejó abierto para los widgets de una
página.

## Contexto

Los indicadores, el gráfico de líneas y la tabla mostraban la cifra sola. La página ya podía
declarar `data.compare`, pero el resultado de esa comparación no llegaba a ningún widget ni se
podía elegir al agregarlo.

## Decisión

- **Quién la calcula**: el servidor, con la misma consulta comparada de la API (ADR 0162). Cada
  widget recibe su comparación en `WidgetResult.comparison`: por cada fila suya, el valor con que se
  compara cada campo, o que falló. Un fallo se escribe en el widget; nunca se muestra un 100 % ni
  una cifra inventada.
- **Solo ese valor viaja**: la variación de cada celda y los puntos que solo están en el otro período
  no se entregan, porque nadie los muestra. Con ellos, 95.000 filas y 27 medidas eran 270 MB para el
  navegador; sin ellos, unos 47 MB (sin comparar, 24 MB).
- **Dónde se calcula**: en el hilo de formas (ADR 0175), no en el hilo del proceso. La entrada de la
  comparación solo pide las filas y planea; el hilo da forma y alinea. Medido con 95.000 filas por
  período y 27 medidas, el proceso queda sin atender 0,02 s, igual que sin comparar.
- **Comparar nunca quita una cifra**: las filas del período actual pesan en el tope de la talla como
  siempre. Las del otro período van de sobra (`WorkerPool.spare`): entran solo si caben, no cuentan
  para rechazar a nadie, ni a su dueño, y son lo primero que se suelta cuando otro pedido necesita el
  lugar. Si la comparación mata al hilo, la forma se vuelve a pedir sin comparar. En todos los casos
  la cifra llega y el widget dice que no se pudo comparar.
- **Contra qué**: el widget dice las fechas del otro período y, si el actual todavía no termina, que
  va en curso. No se recorta el otro período (ADR 0162), así que sin decirlo una parte se leería como
  una caída. El rótulo de la línea comparada dice contra qué es de verdad (período anterior, año
  anterior, otra medida). Un tramo suelto o un calendario propio se dicen por sus fechas, y con las
  fechas apagadas dice «(comparación)». En líneas, sin la línea comparada no hay aviso de fechas:
  no habría nada comparado a la vista.
- **Nada queda obligado**: cada decisión de presentación de la comparación es una opción del widget,
  con un valor inicial. Regla del equipo (27-dic): lo decide quien arma la página.
  - `judgeOpenPeriod` (inicial: no): marcar «mejor» o «peor» aunque el período no haya cerrado.
    Apagado, la variación va en gris, porque faltan días y una venta pareja se vería como mala.
  - `showComparedValue` (inicial: sí): decir el valor con que se compara.
  - `showPeriods` (inicial: sí): decir las fechas y si el período va en curso.
  - `showCompared` (líneas, inicial: sí): dibujar la línea de la comparación.
  - `goodWhen` por indicador o columna y `accent` por minitendencia.
- **Cómo se elige**: al agregar un widget que compara, la galería ofrece el período anterior (valor
  inicial), el año anterior o nada, y debajo las opciones que el tipo pide preguntar (`askOnAdd` en
  su contrato: `compare` y `trend`, con el camino de cada opción). La galería no nombra ninguna:
  saca cada control del esquema (sí o no, o lista cerrada) y sus nombres de `optionLabels` y
  `valueLabels`. Las de una lista (`lista.*.clave`) se preguntan una vez por cada medida elegida.
  El documento solo escribe lo que se cambió. El registro rechaza un tipo que pida preguntar algo que
  no se puede (`unaskable_option`).
  - Supuesto: los elementos de esa lista van en el orden de los campos de la primera ranura del tipo,
    como en los indicadores y la tabla. Un tipo que no lo cumpla vería el ajuste en otro elemento; no
    se pierde ningún dato.
  - Cambiar un widget ya puesto se hace hoy en el código de la página. El panel es la tarea 5 de F3.
- **Indicadores** (versión 3): la variación contra el otro período y la minitendencia de cada uno.
- **Líneas** (versión 2): área suave por defecto y la línea del período anterior, apagada y sin
  puntos, con el color de su serie.
- **Tabla** (versión 4): barra en la primera medida sin forma pedida, la variación al lado de cada
  cifra comparada y el total cuando hay grupos.
- **Las páginas guardadas no cambian de aspecto**: la conversión deja la barra y el área apagadas en
  lo que ya existía. Lo nuevo parte encendido solo en lo que se agrega. La excepción es la línea de la
  minitendencia, que pasa del gris al color del acento.

## Límites

- Con el período en curso se compara contra el otro período completo. Cortarlo «al mismo día», como
  opción de quien arma la página, es otro pendiente.
- Comparar necesita que las filas del período quepan en el tope de la instalación
  (`QUERY_MAX_ROWS`). Si no caben, la cifra se calcula en la fuente como siempre y el widget dice
  que no se pudo comparar.
- Con las métricas de un modelo (ADR 0246) todavía no se compara.
- Con una regla de calendario propio, quien solo ve la página no recibe la comparación: el dataset del
  calendario no está entre los que la versión publicada declara. La cifra llega igual.
- La línea del período anterior solo tiene puntos donde hay un valor actual, y la tabla no lista lo
  que solo existió antes: el motor lo calcula (`comparisonOnly`) y a la página no llega.
- Con muchas filas o muchos pedidos a la vez, una comparación puede quedar sin lugar aunque su cifra
  salga. Cuál se queda sin ella depende del orden de llegada.
- El total no dice su variación: se compara fila por fila.
- El total aparece solo con grupos. Sin ellos no hay cómo saber qué columnas se pueden sumar.
- La barra va en una sola columna. Las demás se eligen en los ajustes de cada columna.
