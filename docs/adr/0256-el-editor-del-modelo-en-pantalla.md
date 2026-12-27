# 0256. El editor del modelo en pantalla

## Contexto

La tarea 5 de F5a pide una pantalla para armar el modelo (datos, uniones, cortes, métricas y
calendario) sin saber programar, con sugerencias de unión que nunca se aplican solas.

## Decisión

1. El nombre interno de cada pieza sale del título que puso la persona y no cambia al cambiarlo: las
   páginas y las fórmulas la nombran así.
2. Las uniones se sugieren cuando dos tablas tienen una columna del mismo nombre y tipo y esa columna
   es la llave de la de llegada, o la de llegada es una lista sin fecha. Solo se agregan al elegirlas.
3. Una métrica se arma resumiendo una columna; la fórmula es la segunda opción. Lo que el formulario
   no muestra de una medida guardada (monedas de varias columnas, columna de otra tabla) se conserva.
4. Como tablas solo se ofrecen los datasets que después se podrán guardar: publicados, sobre
   conexiones que la persona ve enteras y sin filtro por quien pregunta.
5. No se quita una pieza que otra usa: la pantalla dice cuáles.
6. El calendario parte con la zona y el primer día del espacio, a la vista y cambiables; no queda
   nada fijo en el código.

## Lo que queda para después

Tasas de cambio, jerarquías, valores fijos para los parámetros de un dataset, llaves de varias
columnas, la marca de verificada y el historial de una métrica. Un modelo que ya los tenga los
conserva al editarlo.
