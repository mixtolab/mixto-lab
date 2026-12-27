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
