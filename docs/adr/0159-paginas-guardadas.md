# 0159. Páginas guardadas: versiones, publicación y referencias

Fecha: 2026-11-26. Estado: en main, sin revisar. Tarea 5 de F2.

## Contexto

El documento de página (ADR 0151) y el contrato de widget (ADR 0157) dejaron a esta tarea guardar
la página, revisar al publicar lo que el documento no puede ver y decidir qué pasa con un tipo no
instalado. El modelo de datos de F2 pide `page` y `page_version`, «borrador y publicada como en los
datasets».

## Qué se decidió

**1. Dos tablas (migración 0038).** `page` (espacio, nombre, dirección corta única en el espacio,
carpeta, versión publicada) y `page_version` (número, versión de esquema, documento, datasets que
declara, autor, nota). Una versión no cambia: un disparador rechaza `UPDATE`, `DELETE` directo y
`TRUNCATE`, como en `dataset_version`.

- **El borrador es la última versión mientras no sea la publicada** (propuesta). Cada guardado
  agrega una versión. Los datasets tienen además un borrador por persona; el modelo de F2 no trae
  esa tabla y su lista de rutas no tiene «guardar borrador», así que no se agregó.
- **El documento se guarda como llegó**, en su versión de esquema y con cada widget en la versión
  de su tipo. Se convierte al leerlo. Guardar lo convertido ataría lo guardado a los tipos
  instalados ese día, y una conversión con una falla quedaría escrita en una versión que no se puede
  corregir. La lectura entrega el documento en la versión de esquema de hoy; la conversión de las
  opciones de cada tipo la hace el visor (`validatePageWidgets`, tarea 9).

**2. Qué no se guarda y qué no se publica.**

| Falla                                                                                       | Guardar | Publicar o volver |
| ------------------------------------------------------------------------------------------- | ------- | ----------------- |
| `validatePage` falla (estructura o reglas del documento, también una variable no declarada) | No      | No                |
| Tipo de widget no instalado, u otra regla del contrato de widget (`validatePageWidgets`)    | Sí      | No                |
| Referencia rota hacia fuera del documento (`checkPageReferences`)                           | Sí      | No                |

- «Toda página guardada valida» (criterio «Documento sólido»). El porqué dice que una referencia
  rota se guarda como borrador: vale para lo que `validatePage` no puede ver, como dice el ADR 0151
  («Al guardar»). Una variable que la página nombra y no declara es una regla del documento:
  responde con su ruta y no se guarda.
- **Un tipo no instalado se guarda** y el widget no se toca: instalarlo después deja publicar la
  misma versión.
- Guardar y validar responden con la lista de lo que falta para publicar
  (`check: { publishable, problems, warnings }`).
- **Publicar y volver son la misma operación**, y revisan de nuevo contra lo que hay hoy, dentro de
  su transacción. Volver a una versión cuyo dataset ya no existe se rechaza.

**3. Referencias que se revisan** (`apps/web/src/server/page-references.ts`, razones en
`PAGE_REFERENCE_REASONS`): cada dataset declarado existe en el espacio y tiene versión publicada;
contra esa versión, las columnas (las de entrada siempre; las de ranuras, orden, calculados, punto,
candidatos y opciones cuando la forma no agrupa ni mide), los parámetros (el que no existe y el
obligatorio sin valor por defecto que falta), `rangeParam` y el tipo de columna de cada ranura; los
grupos; la página de `open_page`, y las variables que se le pasan si esa página ya tiene versión
publicada; y la regla de comparación con nombre, que hoy no existe en ninguna parte.

- Una versión publicada sin columnas medidas da `dataset_not_measured`; una columna repetida en la
  fuente, `ambiguous_column`. Ninguna pasa callada.
- El tipo que sale de una medida: contar es `integer`; el promedio, `decimal` (`float` si la columna
  lo es); suma, mínimo y máximo, el de la columna; razón y participación, `decimal`; acumulado, el
  de su campo.
- **Las variables de una página de destino sin publicar no se revisan.** Exigirlo impediría publicar
  dos páginas que se enlazan entre sí, y sus variables pueden cambiar antes de publicarse.

**4. Dos cambios a la vez.** Guardar y publicar toman la fila de la página con `for update`: los
números salen en orden y cada publicación anota como anterior la que de verdad reemplazó. Guardar
pide `baseNumber`, el número de la última versión que vio quien guarda; si hay una más nueva
responde 409 `stale_page` (propuesta). Publicar toma además los datasets que la página declara con
`for share`, en orden de id: borrar o publicar uno de ellos toma su fila con `for update` y queda
en fila. Las pruebas lo provocan con una transacción que retiene la fila y esperan a ver las
sesiones detenidas en `pg_stat_activity`.

La espera de un candado la corta el plazo de cada sentencia del pool de la app (`getDb()`,
`DATABASE_QUERY_TIMEOUT_SECONDS`, 30 s por defecto; ADR 0088 y 0134): si vence, la operación falla,
la transacción se deshace y no cambia nada.

**5. Quién ve qué.** `page.view` lista las páginas publicadas y lee el documento publicado; para
quien no edita páginas una sin publicar no existe (404) y no recibe el número de la última versión.
Borradores, versiones, validar, guardar y publicar piden `page.edit`.

**Visibilidad por grupos: no está, a propósito.** El modelo de F2 la nombra, pero `can()` (contrato
aprobado, ADR 0006) no la sabe hacer cumplir y ese ADR la deja para F3. No hay columna ni campo:
una página que dijera «solo estos grupos» y se mostrara a todo el espacio abriría un acceso. Las
rutas rechazan el campo (`unrecognized_keys`). Se eligió no crear una columna de un solo valor: no
protege nada y F3 necesita su migración igual, con su tabla de grupos. Decisión consultada al
orquestador (2026-11-26).

**6. «Dónde se usa».** Una página usa un dataset si su versión publicada o su última versión lo
declaran. Las versiones viejas no cuentan: volver a una la revisa de nuevo. El proveedor recibe a
quien pregunta: el nombre y el id de un uso publicado piden `page.view`, y los de uno que solo está
en la última versión, `page.edit`. Sin eso el uso va sin nombre ni id, y borrar sigue pidiendo
confirmar.

**Rutas de los problemas.** Las referencias se revisan sobre el documento como llegó. Solo si está
bien y algún widget se convierte, se revisa además la página convertida; en ese caso raro la ruta es
la de la convertida. Ningún tipo de mentira cambia referencias al convertirse, así que esa segunda
vuelta no tiene prueba propia.

**7. Topes.** Las listas de páginas y de versiones entregan hasta 500. Las versiones guardadas no
tienen tope, como las de un dataset. El cuerpo de las rutas que traen un documento admite
`PAGE_MAX_BYTES` más 16 KiB (el tope común es 1.000.000 bytes, menos que una página válida).

## Propuestas: lo que el plan no pedía

El borrador como última versión, `baseNumber`, la dirección corta pedida al crear y las razones
`dataset_not_measured`, `ambiguous_column`, `missing_parameter` y `unknown_target_variable`.

## Para las tareas que siguen

- **F3, visibilidad por grupos.** Por el camino del ADR 0006: el recurso página suma, como
  obligatorio, quién entra; el actor suma sus grupos; la firma de `can` no cambia. Va con su
  migración (la tabla de grupos de la página) y alcanza a todo lo que entrega algo de una página:
  `listPages`, `getPage`, la ruta de datos y `pageDatasetUsages`.
- **Rutas de páginas que el porqué lista y esta tarea no hizo:** cambiar la ficha (nombre,
  dirección, carpeta), duplicar, borrar, exportar e importar. La tarea no las pedía en su condición
  de terminada y ninguna otra tarea del plan las nombra. Exportar es un documento que viaja: lleva
  su versión de esquema y su conversión. Al borrar hay que decidir qué pasa con los `open_page` que
  la nombran.
- **Tarea 7 (reglas de comparación).** `loadFacts` entrega `comparisonRules` vacío: quien guarde las
  reglas las lee ahí.
- **Tarea 8 (ruta de datos).** Lee la versión publicada. Publicar no comprueba que el tipo de una
  variable calce con el del parámetro que alimenta, ni da acceso a datos: cada consulta corre con
  el acceso de quien mira (ADR 0032), y `visibleWhen` por grupo se hace cumplir en el servidor. Un
  dataset puede cambiar después de publicada la página: la ruta de datos responde el error de ese
  widget.
- **Tarea 9 (visor).** `getPageDeps` (`server/page-api.ts`) arma un registro vacío: mientras no se
  arme desde la instalación, ninguna página con widgets se publica. Hoy no hay búsqueda por
  dirección corta; la lista la trae.
- **Tarea 21 (editor).** Cada guardado es una versión inmutable de hasta 1 MiB y no se borran. Un
  editor no puede guardar solo cada pocos segundos: si lo necesita, va un borrador que se pisa, como
  el de los datasets, en una tabla nueva.
- **Tarea 22 y F3.** Traducen `PAGE_REFERENCE_REASONS` con claves es y en, con una prueba que las
  compare.
- **F4, roles a medida.** El aviso de cambio de esquema de un dataset junta los nombres de sus usos:
  con un rol sin `page.view` llegarían vacíos y habrá que decir «una página» en su lugar.

## Nota del 2026-11-26 (tarea 9)

`getPageDeps` ya arma el registro desde la instalación y hay visor y búsqueda por dirección corta
(ADR 0166).

## Nota del 2026-11-26: reglas de comparación (tarea 7)

Desde el ADR 0162 las reglas se guardan por espacio. En el punto 3, la regla con nombre ya existe, y
si es de calendario se revisa su dataset (`broken_comparison_calendar`); también se revisa la que
nombra el valor por defecto de una variable. Publicar toma además las reglas con `for share` (punto
4). En el punto 6, una página usa también el calendario de las reglas que nombra.

## Nota del 2026-11-26: tipos de las columnas

Desde el ADR 0177 publicar corre además el motor de forma sobre las columnas de la versión publicada,
con cuatro razones más. En el punto 3, el párrafo «El tipo que sale de una medida» ya no vale: la
revisión no calcula tipos, usa los que entrega el motor (una razón y una participación son `float`,
no `decimal`). `PageFacts` trae además el idioma y la zona del espacio.

Además cambian dos cosas de los puntos 2 y 4. La revisión espera un hilo del grupo de las formas y
corre **fuera de la transacción**: publicar revisa antes y, con los candados tomados, vuelve a leer
lo que la página nombra y solo publica si nada cambió; si no deja de cambiar, responde 409
`page_references_changed`. Una revisión que no termina deja `review_incomplete`: se guarda y no se
publica. Si el grupo no tiene lugar o el hilo no arranca, crear y guardar guardan igual con
`review_incomplete` (punto 2: guardar no se niega por falta de recursos); validar y publicar
responden `rate_limited` o `internal` y no cambian nada. La comparación contra otro período también
se revisa al publicar (ADR 0177, «Lo que queda sin revisar»).

## Nota del 27-nov-2026 (ADR 0183)

Desde que quien solo ve una página corre sus datasets por ella, declarar un dataset es darle sus
datos a quien la vea. Crear, guardar y publicar (también volver a una versión) piden, además de
`page.edit`, `query.edit` sobre cada dataset que declara la versión (`page_version.dataset_ids`, la
columna que lee el motor). Ver el ADR 0183, punto 3.
