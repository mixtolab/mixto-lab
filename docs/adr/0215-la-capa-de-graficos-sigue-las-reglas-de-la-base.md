# 0215. La capa de gráficos sigue las reglas de la base

Fecha: 2026-11-30. Estado: aceptada. Aplica las «Reglas de los
gráficos» del [ADR 0198](0198-rediseno-de-la-pagina-y-sus-widgets.md) con las medidas del
[ADR 0214](0214-las-escalas-de-la-base-nueva.md).

## Qué pasaba

Los gráficos ya tomaban del tema sus colores y su letra, pero su forma era la de fábrica de la
librería: un punto en cada valor, barras anchas de punta recta, el relleno casi opaco, y rótulos que
se pisaban en una celda angosta. Las reglas de la base existían como dibujo y como medida
(`chartScale`), no en la capa.

## Decisión

Todo va en `packages/charts`, así vale para cada widget y para el gráfico declarativo sin que
ninguno escriba estilo. Lo que un tema de la librería no puede decir se resuelve en una etapa que
corre después de que ella reparte los colores, como ya se hacía con el color de las líneas.

### La línea

- 2 px, con uniones y extremos redondos.
- **De sus puntos solo se ve el último**, con un anillo del color del fondo. Un tema le habla a la
  serie entera, no a un punto: lo hace la etapa `line-end.ts`.
- Los demás puntos **siguen estando**, transparentes. Así se pueden elegir con un clic o un toque
  (ADR 0205) y aparecen bajo el cursor. Quitarlos habría dejado sin efecto el clic sobre un punto.
- Cada serie tiene su final: una línea y su proyección muestran uno cada una.

### El relleno bajo una línea

Va al 10 %, y **solo en la línea que lo pidió**. No va en el tema: para la librería, que el tema
traiga el relleno es pedirlo, y todas las líneas salían con él; en el combinado tapaba las barras y
recibía el clic. Lo encontró el recorrido del clic. Lo aclara una etapa, en la serie que trae
relleno.

### Las barras

- 24 px de ancho como máximo.
- Las de una misma categoría van pegadas. **El aire entre ellas, y entre las partes de una pila, es
  su borde**, de 1 px y del color del fondo: dos bordes vecinos dan los 2 px de la base.
- **La punta va redondeada en 4 y la base, recta sobre el eje.** Un tema no sabe hacia dónde crece
  una barra: lo hace la etapa `bar-shape.ts`, que redondea arriba o a la derecha.
- Una barra apilada no lleva punta: sus partes van una sobre otra.

### Los rótulos

- El rótulo de una **línea de referencia** va sobre su comienzo, no sobre su final. Al final es
  donde terminan las series y van sus marcas (un récord, el último valor): ahí se pisaban.
- El nombre de una **banda** va dentro de ella, arriba. El de fábrica va encima, fuera de la
  grilla, y el borde del lienzo lo cortaba.

### La leyenda

La de los widgets, que va en HTML, lleva la muestra redonda.

### El aviso

Deja pasar el toque (ya estaba, ADR 0213): va dibujado sobre los puntos y podía tapar uno.

## El combinado de dos ejes: una excepción escrita

La base dice «un solo eje vertical por gráfico». El widget combinado (barras y línea), que ya está
en main, tiene dos. Había dos caminos:

1. **Cambiar el widget** a dos gráficos uno sobre otro, con el mismo eje de categorías. Es lo más
   fiel a la regla. Quita algo que ya se usa y obliga a convertir cada página guardada que tenga un
   combinado.
2. **Escribir una excepción** acotada.

Se toma el segundo, con estas condiciones:

- Vale **solo en el combinado**, y solo cuando sus dos medidas tienen **unidades distintas** (un
  monto y un porcentaje). Dos medidas de la misma unidad van en un solo eje.
- **La grilla es la del primer eje.** El segundo no dibuja la suya: dos grillas no coinciden y no
  se sabe a cuál mirar.
- Cada serie lleva su nombre en la leyenda, y el aviso dice el valor de cada una con su formato.

Lo que se supone: que quien arma un combinado quiere ver las dos medidas en el mismo lugar más de
lo que le importa el riesgo de leer un cruce de líneas que no significa nada. Si el equipo prefiere el
primer camino, es una tarea aparte con su conversión de documentos; nada de lo de aquí la estorba.

La condición de las unidades distintas **no está en el código**: hoy el widget acepta dos ejes con
cualquier par de medidas. Queda para la tarea de los indicadores y los widgets contra su pieza.

## Lo que la librería no alcanza, o no se hizo

| Regla de la base                                    | Qué pasa                                                                                                               | Qué se hace                                |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| El último valor escrito al lado del punto final     | No se hizo. La librería lo ofrece, pero con varias series los valores se pisan y hay que guardarles lugar a la derecha | Queda abierto; el valor se lee en el aviso |
| Rótulo al final de la línea en vez de leyenda       | No se hizo, por lo mismo                                                                                               | Sigue la leyenda, con muestra redonda      |
| Barra segmentada en vez de torta o dona             | La capa dibuja la torta y hay un widget de dona en main                                                                | Es del widget, no de la capa: otro cambio  |
| La punta redondeada de una barra con valor negativo | La etapa redondea siempre hacia arriba o a la derecha                                                                  | No se probó con valores negativos          |
| El aire de 2 px entre barras                        | Es el borde de la barra, así que la barra mide 2 px menos de lo que dice                                               | Aceptado                                   |

## Lo que se midió

- Las 558 pruebas de la capa pasan, con las nuevas: el punto final de cada serie, el relleno solo
  donde se pidió, la punta según hacia dónde crece la barra, y el clic sobre un punto que no se ve.
- Con un tema absurdo, todo lo dibujado sigue saliendo del tema, también el anillo del punto final.
- Los 196 recorridos pasan, incluidos los del clic en escritorio y en teléfono.

## Lo que no se probó

- Barras con valores negativos, y líneas con huecos en el medio.
- Cada tipo de gráfico de la capa en una captura: se miraron la línea, las barras y el combinado
  (`docs/marca/rediseno/aplicado/728/`). La torta, el embudo, el radar, el árbol y los demás
  heredan el estilo, pero no se miraron uno por uno.
- El gráfico declarativo (tarea 16), que no está en main.
