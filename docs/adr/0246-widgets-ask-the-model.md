# 0246. Los widgets preguntan al modelo

Fecha: 2026-12-27. Estado: propuesto. Construye F5a tarea 6 sobre los ADR 0225, 0237 y 0239. Cambia
el documento de página (versión 2), que es un contrato: está marcado como **propuesta** hasta que se
apruebe.

## Contexto

Una métrica es una medida de un modelo publicado. La misma métrica tiene que dar la misma cifra en un
widget, al explorar y en una respuesta, y los widgets que ya existen tienen que quedar igual.

## Decisión

1. **Una sola puerta.** `askDataModel` responde una pregunta sobre lo publicado de un modelo. La usan
   la ruta `POST /api/w/[slug]/models/[modelId]/query` y los datos de una página. Cada sentencia del
   motor corre por `runQuery`, como cualquier consulta: límites de la conexión, turno, historial y
   confirmación de lectura. La sentencia ya lleva las políticas escritas dentro; no se vuelven a
   aplicar. Con una política de por medio, el mensaje de la fuente va solo a quien ve toda la
   conexión.
2. **El documento de página, versión 2.** La página declara `models` (alias → id), como `datasets`
   (siempre presente, vacío si no hay: los cambios sobre la página, ADR 0257, lo piden así), y
   un widget puede tener `modelData` en vez de `data`: medidas, cortes (`by`), filtros (con valor
   fijo o de una variable), relaciones, moneda, orden, tope y ranuras. `data` no cambia: la
   conversión desde la 1 solo agrega `models: {}`.
3. **Quién ve qué.** Preguntar directo pide `query.edit` en cada dataset del modelo. Por una página
   publicada que declara el modelo basta `page.view`, como con sus datasets (ADR 0183). En los dos
   casos se aplica la política de cada dataset a quien pregunta. Quien guarda o publica una página
   con un modelo tiene que poder leer cada dataset de lo publicado del modelo.
4. **Publicar una página revisa la pregunta** contra lo publicado del modelo: que exista, que tenga
   versión publicada y que nombre medidas, dimensiones y niveles que tiene. Un modelo que usa una
   página publicada no se borra.
5. **Lo que la cifra tiene de particular se dice en el widget** (filas sin moneda, tasas que faltan,
   permisos que recortan). Viajan solo los códigos.
6. **En el editor, un modelo es una fuente más.** La galería ofrece los modelos publicados junto a
   los datasets; en cada ranura se eligen métricas y cortes, y las fechas, cada cuánto. No se elige
   cómo sumar. Se ofrece solo a los tipos que piden métricas y les basta un resultado.
7. **Cada tabla del modelo arma su consulta.** Dos tablas pueden leer el mismo dataset con valores
   distintos de un parámetro; el motor ahora pide la consulta por tabla y no solo por dataset.

8. **La respuesta dice cómo se escribe cada columna.** El formato y los decimales son los del
   modelo y, en lo que el modelo no dice, los de la columna del dataset (una suma, un promedio, un
   mínimo, un máximo o un corte). El widget los copia, igual que con un dataset.

9. **Un widget todavía no compara períodos.** Una métrica con `COMPARED` o `CHANGE` (ADR 0255) no
   se ofrece en el editor, y publicar una página que la nombra la rechaza: saldría vacía.

## Lo que se supone

- **Publicar el modelo autoriza sus cambios.** Si se publica otra versión del modelo, las páginas
  muestran la definición nueva sin publicarse de nuevo, también si la medida pasa a leer otro dataset.
  Publicar un modelo ya pide acceso completo a sus conexiones. Si lo nuevo ya no tiene algo que un
  widget pide, ese widget muestra un error y los demás siguen.

## Las reglas de comparación guardadas

Una pregunta a un modelo puede comparar con una regla con nombre del espacio (ADR 0162 y 0255). La
lee quien responde, y el calendario propio de la regla se lee con los permisos de quien pregunta,
por el mismo camino que en la comparación de un dataset. Los widgets todavía no piden comparar: hoy
solo llega por la ruta de preguntas.

## Lo que queda pendiente

- **Sin caché.** Lo de un modelo va a la fuente en cada apertura. Guardarlo pide una llave con la
  decisión de acceso de todos los datasets que entran y sus versiones.
- **Varias monedas en un widget.** Sin moneda elegida, una medida con varias llega en varias columnas
  y el widget no la dibuja: hay que elegir una en su enlace.
- Comparar períodos (tarea 4), formas adicionales (totales aparte) y elegir la medida con una
  variable.
- Desde el editor todavía no se ponen filtros, orden ni tope en un widget de un modelo: se escriben
  en el código de la página.
