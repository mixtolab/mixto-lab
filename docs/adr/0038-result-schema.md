# 0038. Esquema del resultado, ajustes por columna y aviso de cambio

Fecha: 2026-11-18. Estado: propuesta del constructor. Tarea 14 de F1. Lo marcado como propuesta
no estaba pedido.

Lo pedido: guardar el esquema del resultado, dejar ajustar cada columna y avisar cuando el
esquema cambia. Queda terminada cuando cambiar una columna en la fuente marca el dataset y
nombra la columna. Además, el ADR 0028 pidió decidir qué pasa con nombres de columna vacíos o de
más de 300 caracteres, y que los ajustes (etiqueta, formato, dimensión o medida) entren como una
versión 2 de `dataset-definition` con su conversión.

## Decisión

- **`dataset-definition` pasa a la versión 2** (ADR 0005). Cada columna sigue con su `name` y su
  `type` (los de la fuente) y suma: `label` (etiqueta, vacía = se muestra el nombre), `format`
  (`number`, `percent`, `currency`, `date`, `datetime` o vacío = según el tipo), `decimals` (de 0
  a 10, o vacío) y `role` (`dimension` o `measure`). La conversión de la 1 a la 2 deja las
  columnas sin ajustes, con el rol que da el tipo: los números son medidas y todo lo demás,
  dimensiones. Los parámetros no cambian. La copia congelada de la versión 1 sigue intacta, y
  hay ejemplos de las dos versiones y el par convertido (`v1-with-columns` y su par en la 2).
- **El formato solo dice la forma.** La moneda, el idioma y la zona horaria salen de la
  configuración del espacio cuando F2 muestra el valor; nada va fijo aquí. Un formato que no
  calza con el tipo (moneda en un texto) no se ofrece, y si el tipo cambia de modo que ya no
  calza, el formato se quita al volver a medir.
  _Nota (2026-11-26):_ quien escribe el valor es la función de formato del ADR 0164.
- **Medir conserva los ajustes.** Al ejecutar el borrador, las columnas medidas reemplazan a las
  de la definición, pero cada columna que sigue (mismo nombre, y el mismo lugar entre las que se
  llaman igual) conserva su etiqueta, decimales, formato y rol (`mergeMeasuredColumns`).
- **Nombres vacíos o demasiado largos** (lo que dejó abierto el ADR 0028): una fuente puede dar
  una columna sin nombre, o con uno de más de 300 caracteres, y el esquema guardado exige entre
  1 y 300. Antes, el editor no guardaba nada de ese resultado. Ahora se corrige al medir
  (`normalizeResultColumns`):
  - un nombre vacío, o solo de espacios, pasa a `column_<posición>`, con la posición desde 1. Las
    filas van por posición, así que es la misma columna mientras no cambie de lugar;
  - un nombre de más de 300 caracteres se corta en 300, sin partir un carácter de dos unidades;
  - los demás nombres no se tocan (ni espacios ni mayúsculas): el nombre es la identidad de la
    columna al avisar un cambio;
  - dos columnas con el mismo nombre se guardan las dos, y se distinguen por su aparición;
  - más de 1.000 columnas no se guardan (como antes): la definición conserva las que tenía;
  - el editor avisa cuántas se renombraron. El resultado que se muestra en la grilla no se
    cambia.
    Que el nombre guardado sea el corregido es lo que evita una falsa alarma: la versión publicada
    y la fuente se comparan con la misma regla.
- **Aviso de cambio de esquema.** Cada vez que se ejecuta la versión **publicada** de un
  dataset, las columnas que entregó la fuente (corregidas con la regla de arriba) se comparan con
  las que esa versión guardó (`compareResultSchemas`, pura, en `core`). Cuenta lo que rompe a
  quien consume las columnas, y cada cambio nombra su columna:
  - `removed`: falta una columna que la versión tenía;
  - `added`: hay una columna nueva;
  - `retyped`: sigue, con otro tipo (con el tipo de antes y el de ahora);
  - `moved`: sigue, en otro lugar entre las que no cambiaron (las filas van por posición).
    Un renombre en la fuente sale como `removed` y `added`: no se adivina. Los ajustes de quien
    edita (etiqueta, formato, rol) no cuentan.
- **Dónde se guarda.** Columna nueva `dataset.schema_change` (migración 0018), un documento
  `dataset-schema-change` con su `schemaVersion` (ADR 0005, con copia congelada y ejemplo): la
  versión con que se comparó, cuándo se vio por primera vez y la lista de cambios. Repetir la
  misma ejecución no cambia nada ni repite la auditoría. Cuando la fuente vuelve a calzar, la
  marca se quita. El aviso vale solo mientras la versión con que se comparó sea la publicada:
  al publicar otra, se ignora hasta que esa se ejecute. La acción `dataset.schema_changed` queda
  en la auditoría cuando el aviso aparece o cambia.
- **Solo la publicada marca.** Un borrador cambia sus columnas cuando quien edita cambia la
  consulta, y eso no es un cambio de la fuente. Ejecutar el borrador no marca nada.
- **Sin versión de referencia no hay aviso.** Si la versión publicada no guardó columnas
  (nunca se midió), no hay con qué comparar.
- **Quién lo ve.** Hoy, quien edita el dataset: el resumen del dataset trae `schemaChange`, y el
  editor muestra un aviso con cada columna y, si algo consume el dataset, qué es (la lista de
  usos que ya existía; hoy está vacía y las páginas de F2 la llenan). No hace falta ejecutar nada
  más: el aviso queda guardado y se ve al abrir el dataset.
- **Comparar versiones** suma `columns.adjusted`: las columnas con otra etiqueta, formato,
  decimales o rol, con el nombre de cada campo.

## Propuestas (no estaban pedidas)

- **El campo `decimals`** y el formato `percent`. El plan dice "etiqueta, tipo común, formato
  (número, moneda, porcentaje, fecha) y dimensión o medida"; los decimales son lo mínimo para que
  "número" y "moneda" digan algo.
- **No hay "tipo común" ajustable.** El tipo es el que mide el motor; cambiarlo a mano
  dejaría un esquema que no calza con las filas. Si F2 lo necesita, es una conversión al
  mostrar, no un cambio del tipo guardado.
- **La auditoría** `dataset.schema_changed`.
- **La regla de nombres** de arriba (el plan pedía decidirla).
- **El aviso en el resumen del dataset** y no en una tabla aparte: es un documento por dataset,
  se reemplaza entero y no tiene historia.

## Lo que cuesta

- El aviso aparece cuando alguien ejecuta la versión publicada. Mientras nadie la ejecute, la
  fuente puede haber cambiado sin que se sepa. La caché (tarea 10) debe conservar las columnas
  que entregó la fuente para que una respuesta guardada no esconda el cambio; y el precalentado
  (tarea 19) es el que puede ejecutarla sin que nadie la pida.
- Un renombre se ve como una columna que falta y otra nueva.
- Las columnas de una versión anterior a la 14 parten sin ajustes; el borrador de quien edita
  las completa al medir de nuevo, y la versión vieja no se reescribe (una versión no cambia
  nunca).
- Cambiar el formato de una columna con la versión ya publicada exige guardar y publicar una
  versión nueva, como cualquier otro cambio.

## Para las tareas que siguen

- **Tarea 10 (caché).** Lo que se guarda en la caché lleva sus columnas. Una respuesta de la
  caché debe pasar por `observeResultSchema` con las columnas que guardó, o el aviso no se
  actualizaría con respuestas guardadas.
- **Tarea 19 (precalentado).** Ejecutar la versión publicada por su cuenta, sin que alguien la
  pida, es lo que detecta el cambio antes de que lo vea un lector.
- **F2 (páginas).** Lee `label`, `format`, `decimals` y `role` de las columnas de la versión
  publicada para ofrecer columnas válidas a cada widget y mostrar sus valores. Aporta su
  `DatasetUsageProvider`: con él, el aviso ya lista las páginas afectadas. Mostrar el aviso a
  quien solo mira una página es decisión de F2 (hoy el aviso es de quien edita).
- **F5 (capa semántica).** `role` es el punto de partida de métricas y dimensiones.
- **Cualquier cambio al esquema de una columna** exige una versión 3 de `dataset-definition`, su
  conversión y su prueba, como esta.

## Cómo se prueba

- `dataset-schema.test.ts` en `core`: normalizar nombres (vacío, solo espacios, 300 y 450
  caracteres, un emoji en el corte, repetidos, más de 1.000 columnas), conservar ajustes al
  medir, y comparar esquemas (quitada, nueva, renombrada, tipo, lugar, repetidas, ajustes).
- `datasets.test.ts` en `core`: la conversión de la 1 a la 2, y comparar ajustes. Las pruebas de
  contrato de documentos con las copias congeladas de las versiones 1 y 2 de
  `dataset-definition` y la 1 de `dataset-schema-change`, y sus ejemplos.
- `dataset-schema.test.ts` en `apps/web`, con la base de verdad y una fuente cuyas tablas
  cambian a mitad de la prueba: cambiar una columna marca el dataset y la nombra, tipo y lugar,
  repetir no duplica, volver a calzar lo quita, el borrador no marca, publicar otra versión
  oculta el aviso, y nombres vacíos o largos no dan falsa alarma.
- `e2e/esquema.spec.ts`: ajustar columnas, medir de nuevo sin perderlos, publicar, cambiar la
  columna en una fuente Postgres de verdad y ver el aviso con el nombre de la columna.

## Cambios de la revisión

Revisión a ciegas en otra sesión (2026-11-18), con el modelo revisor del plan. Había dos
variantes de la tarea; esta es la elegida. La condición se cumple y no tenía fallas graves.

Arreglado, cada uno con una prueba que falla con el código de antes:

- **Un aviso escrito por una versión más nueva de la app se pisaba.** Leerlo fallaba, se tomaba
  como vacío y la ejecución siguiente lo reemplazaba o lo borraba. Ahora no se toca (ADR 0005),
  igual que un borrador.
- **Marcar el dataset cambiaba su fecha de modificación**, como si alguien lo hubiera editado.
  Ahora la marca no la mueve.
- **Mover una columna nombraba a todas las que quedaron corridas.** Con mil columnas, mover la
  última al principio daba mil avisos, y todos iban a la auditoría y al resumen. Ahora se
  quedan quietas las de la secuencia más larga que conserva el orden, y se nombran solo las
  demás (dos columnas que cambian de lugar entre sí dan un aviso, no dos).
- **Los decimales quedaban guardados sin formato de número** cuando, al volver a medir, el tipo
  cambiaba y el formato se quitaba. Ahora se van con él.
- **La ruta aceptaba ajustes que la pantalla no ofrece**: moneda en un texto, o decimales sin
  formato de número. `checkDatasetDefinition` los rechaza al guardar una versión
  (`format_mismatch`, `decimals_without_number`).
- **La base no exigía la versión de esquema del aviso.** La migración 0018 suma
  `dataset_schema_change_check`, como la que ya tienen las definiciones. Se editó en su lugar
  porque no llegó a `main`.
- Cada ejecución de la publicada tomaba el candado del dataset aunque no hubiera nada que
  escribir. Ahora mira primero sin candado y solo lo toma para escribir.

Comprobado sin cambios: un dataset guardado antes de esta tarea (versión publicada y borrador
en la versión 1 del documento) se abre sin cambios, compara idéntico y no da falsa alarma; el
aviso, la auditoría y el registro llevan solo nombres y tipos de columnas, nunca valores; ver
el aviso pide `query.edit`, como todo el dataset.

Decidido: el plan nombra "tipo común" entre los ajustes por columna. Se deja fuera, como
propone este ADR: el tipo lo mide el motor, y si quien edita lo cambiara, el aviso lo tomaría
por un cambio de la fuente en cada ejecución. Si F2 necesita mostrar un número como texto, es
una conversión al mostrar.

## Nota del 26-nov-2026 (ADR 0176)

La versión 3 de `dataset-definition` ya existe: suma la columna de cada rango de fechas. Un cambio
al esquema de una columna va ahora en la versión 4, con su conversión desde la 3.
