# 0240. El armazón de las pantallas sigue la estructura de GR8

Fecha: 26-dic-2026. Estado: vigente.

## Contexto

El ADR 0222 cambió colores, letra y medidas, pero las pantallas seguían armadas igual. El equipo pidió
la estructura de GR8 (MIT, ya citada en la imagen): marco, tarjetas, tablas y espacios.

## Decisión

- **Marco.** Barra lateral de 252 px con el espacio arriba, las secciones en grupos, las páginas
  publicadas y, abajo, Ajustes y la cuenta. Barra superior con la ruta, «Buscar o ir a» (Ctrl K) y
  «Nuevo». El contenido no pasa de 1160 px. En el teléfono, la barra
  de arriba lleva el espacio, el buscador y la cuenta. El encabezado va fuera de `<main>`, y lo que
  se queda arriba al desplazar (las pestañas fijas) se pone debajo de él (`--mx-sticky-top`).
- **Piezas comunes** en `apps/web/src/components`: `PageHeader`, `Panel`, `StatStrip`,
  `StatusChip` y `PageTile`. Una pantalla nueva se arma con ellas.
- **Buscador y «Nuevo»** ofrecen solo lo que el rol permite; la pantalla a la que llevan vuelve a
  revisar el permiso.
- **Color de una página.** Sale de su dirección y de la paleta de gráficos del tema: no se guarda.
- **Velo de un diálogo.** Oscurece con un filtro de brillo, sin color: con el color del texto, en
  modo oscuro aclaraba la pantalla.
- **Grilla de una página** (para los ejemplos y para lo que se agrega): cada fila suma las doce
  columnas y sus piezas tienen el mismo alto. Cifras de 3, 4 o 6 columnas, bajas; gráficos de 6 y 6
  o de 8 y 4; tablas de 12. No es una regla del documento: quien edita puede poner otra cosa.

## Consecuencias

No cambia ningún documento guardado ni la base. Las capturas de referencia de pantallas enteras
se vuelven a tomar en el Mac.

## Las pantallas que faltaban (28-dic-2026)

Entrar y las demás pantallas sin espacio, la cuenta, la conexión, la conexión nueva, el dataset y el
dataset nuevo seguían armadas como antes. Ahora usan las mismas piezas:

- **`PageHeader` dice a dónde se vuelve** (`back`) y lleva el ícono de lo que se mira (`icon`). La
  vuelta va siempre arriba del título, también en modelos y en el editor de páginas, que la
  escribían cada uno a su modo.
- **`FormPanel`** es la tarjeta de un formulario o de un ajuste. No es una región con nombre, como
  `Panel`: una conexión tiene siete, y ese nombre se confundía con el de los campos para quien usa
  un lector de pantalla.
- **La conexión** va en dos columnas desde 1280 px: a la izquierda sus datos, la prueba, el catálogo
  y los límites; a la derecha la caché, lo que reciben los agentes y eliminar.
- **Las pantallas sin espacio** ponen la tarjeta sobre el color de la barra lateral del tema.
- **Un solo botón.** `state-panel.tsx` tenía su propia copia de las clases de los botones; ahora son
  los de `@mixto/ui`, y se quita la diferencia al pasar el cursor por uno desactivado. El de peligro
  estaba copiado en cinco pantallas más; una regla de `ui-rules.test.ts` no deja volver a copiarlos.
- **El ancho que manda es el de la tarjeta, no el de la ventana**, cuando una pieza puede ir en una
  columna angosta: lo que reciben los agentes y la cabecera se reparten según el lugar que tienen.
- **Escribir no mueve la pantalla.** Con ancho, las acciones van siempre al lado del título, y el
  aviso del borrador guarda el lugar de su texto más largo (`reserve` de `StatusChip`).
