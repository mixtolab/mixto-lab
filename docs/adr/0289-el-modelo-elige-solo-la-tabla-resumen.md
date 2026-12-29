# 0289. El modelo elige solo la tabla resumen, y lee datasets que leen de otros

Fecha: 2026-12-28. Estado: propuesta. Resto de la tarea 7 de F5a. Sigue a los ADR
[0272](0272-los-modelos-leen-las-copias-guardadas.md) (el modelo lee copias) y
[0275](0275-datasets-que-leen-de-otros.md) (datasets encadenados y `summaryOf`). Las elecciones de aquí las tomó
Claude con el valor recomendado; ninguna es una aprobación del equipo.

## Contexto

La tarea 4 de F4 dejó declarar que un dataset resume a otro: por qué columnas agrupa (una fecha, además, cortada por
día, semana, mes, trimestre, año u hora) y qué cuenta trae cada columna (suma, menor, mayor, conteo). Faltaba que el
modelo lo usara sin que nadie lo pida, y que un modelo pudiera tener como tabla un dataset que lee de otros.

La condición del plan: «usa el resumen solo si responde la consulta y está al día; la respuesta dice cuál usó». Lo
que no puede pasar: una cifra distinta de la que da el detalle, un resumen atrasado que pase por vigente, o que alguien
vea por el resumen o por un encadenado filas que en el detalle no vería.

## Decisión

**1. Un dataset encadenado es una tabla más, y se lee solo de su copia.** Su consulta corre en el almacén con su propia
credencial (ADR 0275, punto 3), y el motor no la tiene: lee su copia, como las demás en el lugar de las copias. Sin
copia que valga, responde `needs_saved_copy` y lo nombra. Lo ve entero quien ve enteros todos sus orígenes
(`sourcesSight`); a quien no, la tabla le llega **cerrada**: cuenta como una política que no deja pasar ninguna fila, y
la medida sale como `restricted`. La política propia del encadenado se aplica además, como siempre.

**2. El servidor ofrece un resumen solo si está al día por construcción,** sin plazos. Se ofrece cuando:

- es un dataset encadenado que lee solo del detalle, y su `summaryOf` nombra a ese detalle;
- tiene una copia que vale, y esa copia salió de la copia del detalle que el modelo va a leer ahora
  (`dataset_copy.inputs` es exactamente esa copia). Si el detalle se refresca, el resumen queda atrás y deja de
  ofrecerse hasta que se refresque él;
- quien pregunta ve el detalle entero, y la política propia del resumen no le quita nada;
- tiene menos filas que la copia del detalle.

**3. El motor lo usa por grupo de sentencia, solo si da lo mismo.** Para cada grupo de medidas sobre una tabla:

- la tabla es de filas y no hay comparación con otro período;
- cada medida sale de las cuentas: la suma de sumas, la suma de conteos, el menor de los menores, el promedio como suma
  entre conteo. Un conteo distinto solo sobre una columna por la que el resumen agrupa tal cual, o de otra tabla. Sin
  conversión de moneda ni fórmulas. La suma exacta sale de una suma exacta;
- cada corte y cada filtro sobre una columna del detalle calza: una columna agrupada tal cual sirve para todo; una fecha
  cortada sirve para niveles que se arman con sus períodos (el mes arma trimestres y años si el año parte igual) en la
  misma zona, y para filtros que caen en bordes de período. Las llaves de las relaciones, la vigencia y el calendario
  necesitan la columna tal cual;
- entre los que calzan, el de menos filas; a igualdad, por su identificador.

Si algo no calza a mitad de armar la sentencia, se arma con el detalle antes de correr nada.

**4. La respuesta dice cuál usó:** `summaries: [{ id, name, tables }]`. A quien no puede abrir el resumen se le entrega
la cifra y la tabla, con el nombre y el identificador vacíos.

**5. Usarlo no pide permiso sobre el resumen.** Solo trae datos del detalle que quien pregunta ya ve enteros, y la base
de datos lo hace cumplir con la credencial del resumen (ADR 0275).

## Dónde vive

- `packages/query/src/model/summary.ts` decide si un resumen responde; `source.ts` lo lee en lugar del detalle;
  `fact-query.ts` arma las cuentas y vuelve al detalle si no calza.
- `packages/query/src/model/fact.ts`: una tabla cerrada limita como una política sin filas.
- `apps/web/src/server/model-query.ts` arma los lugares de los encadenados y los resúmenes que se ofrecen;
  `data-models.ts` y `model-datasets.ts` aceptan datasets sin conexión.
- No hay migración. El contrato del modelo no cambia; la respuesta de la ruta suma `summaries`.

## Supuestos, y qué pasa si fallan

- **La declaración `summaryOf` dice la verdad.** Si alguien declara una suma que no lo es, el modelo da esa cifra mal.
  No se pierde ni se corrompe nada: la cifra sale de la consulta que escribió quien declaró. **Propuesta:** comprobarla
  al refrescar, sumando el detalle por los mismos grupos, queda para otra tarea.
- **El resumen y el detalle se calculan en el mismo almacén.** Si un día el resumen está en otro lugar, no se ofrece:
  el motor exige que esté donde va la pregunta.

## Límites que se aceptan

- Los conteos distintos y lo que no se suma salen del detalle (lo pide el plan).
- Con una fecha y hora del detalle cortada por día, la comprobación de si la columna trae instantes o fechas locales
  se hace igual en el detalle, para que el mensaje sea el mismo con resumen y sin él.
- Un resumen sobre otro resumen no se usa: tiene que leer directo del detalle.

## Alternativas descartadas

- **Al día por plazo** (el resumen vale si es más nuevo que el detalle por menos de N minutos): depende de un plazo y
  de que dos refrescos no se crucen.
- **Pedir permiso sobre el resumen:** dejaría sin la cifra rápida a quien ve todo el detalle y no tiene por qué ver el
  resumen; no protege nada que el detalle no proteja ya.
