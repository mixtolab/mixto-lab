# 0261. Una cifra que sale de una división se escribe corta

Fecha: 2026-12-27. Estado: propuesta. Precisa el ADR 0164 en los promedios y las razones.

## Contexto

Sin decimales elegidos, un número se escribe con los que traiga (ADR 0164). Un promedio de una
columna entera trae los de la división: `15.189,660119047619` en la fila, la tarjeta y la tabla,
partido en dos o tres renglones. Lo mismo una razón o una participación calculadas. Y el «vs …» de
una variación, con una cifra larga, se salía de la columna de su indicador.

## Decisión (propuesta)

- La columna de un resultado dice si su cifra sale de una división (`WidgetColumn.divided`): un
  promedio, una razón, una participación y el acumulado de una de ellas. Lo sabe el servidor por la
  forma que se pidió (`dividedColumns`), no por el nombre ni por los valores.
- Sin decimales elegidos, esa cifra va con a lo más dos; si no llega a uno, con tres cifras
  significativas, para que un valor chico no se lea cero. En un porcentaje se mide lo que se lee.
  Un monto usa los de su moneda, como antes.
- Quien elige decimales, en el dataset o en el widget, manda.
- Se aplica en `resolveFormat`, por donde pasan todos los widgets y los gráficos (`short`).
- En un gráfico, lo corto es el dato (punto, etiqueta, aviso). Lo que se lee sobre una escala
  (marcas, puntero, líneas y la escala de color) lleva las cifras que la escala pide: cortas, dos
  marcas cercanas dirían lo mismo.
- Las celdas parten una palabra larga (`break-words`), y el «vs …» de una variación puede
  achicarse.

## Lo que queda igual

Una columna que la fuente ya entrega calculada (un `avg()` escrito en la consulta del dataset) es un
dato: se escribe con lo que traiga, y sus decimales se eligen en el dataset. El motor no puede saber
que salió de una división.
