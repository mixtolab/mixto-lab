# 0257. Los cambios de una página: operaciones con su inversa

Fecha: 27-dic-2026. Estado: vigente. El equipo lo aprobó el 27-dic-2026 con todas sus propuestas,
incluidas las reglas que agregó la revisión. Es un contrato de una sola vez (F3 tarea 1,
adelantada a la puerta para agentes por el orden vigente). Lo marcado como **propuesta** no lo
pedía el plan.

## Contexto

Una página es un documento JSON (ADR 0151). Hoy se cambia de una sola forma: mandando el documento
entero. La galería del editor hace eso mismo por dentro (ADR 0236).

El plan pide un solo lenguaje de cambios para todo lo que edita una página: el constructor visual,
el deshacer, la comparación de versiones y las herramientas de los agentes (F2b tarea 7). Pide
también que cada operación tenga su inversa, que el resultado sea el mismo por cualquier camino y
que lo que deja la página inválida se rechace con la ruta y la razón.

## Resumen para aprobar

1. **Un cambio es una lista de operaciones que entra completa o no entra.** Mover un widget empuja
   a otros: son varias operaciones y un solo cambio. La página se revisa al final de la lista, con
   la misma revisión de guardar. Si algo falla no cambia nada, y la respuesta dice qué operación o
   qué parte de la página falló y por qué.
2. **Son trece operaciones.** Agregar, cambiar y quitar para lo que tiene nombre (datasets,
   variables y widgets), reordenar widgets, y poner o sacar un valor en una parte de la página o
   de un widget, nombrada por su ruta. Los gestos del plan (duplicar, cambiar de tipo, mover a
   otro contenedor, conectar un filtro) se arman con ellas. **Propuesta:** el plan listaba unos 35
   gestos como operaciones; con trece hay menos que aprender y menos donde equivocarse, y una
   parte nueva del documento queda cubierta sin inventar operaciones.
3. **Cada cambio aceptado devuelve su inversa**, que es otra lista de las mismas operaciones.
   Aplicarla deja la página exactamente como estaba. Deshacer es aplicar la inversa, y rehacer, la
   inversa de la inversa.
4. **Todo se nombra por su identidad, nunca por su posición:** un widget por su `id`, una variable
   o un dataset por su nombre. Nada se inventa al aplicar (ni identificadores ni posiciones), así
   que el mismo cambio sobre la misma página da siempre lo mismo, lo haga una persona, la API o un
   agente.
5. **Solo toca el documento.** Con estas operaciones no se puede publicar, borrar la página,
   cambiarle el nombre ni tocar permisos, conexiones o datos.
6. **Propuesta: comparar dos versiones sale del mismo lenguaje.** Una función entrega la lista de
   operaciones que lleva de una página a otra. Sirve para comparar versiones, para revisar lo que
   hizo un agente y para que editar el código a mano no rompa el deshacer.
7. **Propuesta: las operaciones no se guardan para repetirlas.** Lo que vale es el documento. Así
   una versión nueva del documento no obliga a convertir operaciones viejas.

**27-dic-2026 (F5a tarea 6):** la versión 2 de la página suma `models`, así que con la regla de
los mapas con nombre son dieciséis operaciones: se agregan `model.add`, `model.set` y
`model.remove`.

## Qué se decidió

El código vive en `packages/core/src/page-operations.ts`. `core` no importa a nadie, así que las
operaciones no conocen el registro de widgets, la base ni quién las pide.

### 1. El cambio

```json
{
  "operations": [
    { "op": "variable.add", "name": "periodo", "value": { "type": "date_range", "default": null } },
    {
      "op": "widget.set",
      "id": "w3",
      "path": "/data/params/rango",
      "value": { "kind": "variable", "name": "periodo" }
    },
    {
      "op": "widget.set",
      "id": "w3",
      "path": "/layout/desktop",
      "value": { "x": 0, "y": 2, "w": 6, "h": 4 }
    }
  ]
}
```

`applyPageChange(page, change)` devuelve `{ ok: true, page, inverse, warnings }` o
`{ ok: false, problems }`. No cambia la página que recibe y no lanza errores por una entrada mala.

- Las operaciones se aplican en orden, cada una sobre lo que dejó la anterior.
- Los pasos intermedios pueden no ser una página válida: intercambiar dos widgets pasa por un
  momento en que se cruzan. Solo se revisa el final.
- Una lista vacía vale y no cambia nada.

### 2. Las operaciones

| Operación         | Campos                | Qué hace                                                 | Su inversa                                      |
| ----------------- | --------------------- | -------------------------------------------------------- | ----------------------------------------------- |
| `page.set`        | `path`, `value`       | Pone un valor de la cabecera (título, descripción, etc.) | `page.set` con lo que había, o `page.unset`     |
| `page.unset`      | `path`                | Saca un valor de la cabecera                             | `page.set` con lo que había                     |
| `dataset.add`     | `name`, `value`       | Declara un dataset con un alias que no existe            | `dataset.remove`                                |
| `dataset.set`     | `name`, `value`       | Cambia a qué dataset apunta un alias que existe          | `dataset.set` con lo que había                  |
| `dataset.remove`  | `name`                | Quita un alias que existe                                | `dataset.add` con lo que había                  |
| `model.add`       | `name`, `value`       | Declara un modelo con un alias que no existe             | `model.remove`                                  |
| `model.set`       | `name`, `value`       | Cambia a qué modelo apunta un alias que existe           | `model.set` con lo que había                    |
| `model.remove`    | `name`                | Quita un alias de modelo que existe                      | `model.add` con lo que había                    |
| `variable.add`    | `name`, `value`       | Crea una variable que no existe                          | `variable.remove`                               |
| `variable.set`    | `name`, `value`       | Cambia entera la definición de una variable que existe   | `variable.set` con lo que había                 |
| `variable.remove` | `name`                | Quita una variable que existe                            | `variable.add` con lo que había                 |
| `widget.add`      | `widget`, `before`    | Agrega un widget entero, con un `id` que no existe       | `widget.remove`                                 |
| `widget.remove`   | `id`                  | Quita un widget que existe                               | `widget.add` con el widget y su lugar           |
| `widget.reorder`  | `id`, `before`        | Cambia el lugar de un widget en la lista                 | `widget.reorder` con el lugar que tenía         |
| `widget.set`      | `id`, `path`, `value` | Pone un valor en una parte de un widget                  | `widget.set` con lo que había, o `widget.unset` |
| `widget.unset`    | `id`, `path`          | Saca una parte opcional de un widget                     | `widget.set` con lo que había                   |

- **`add` exige que no exista y `set` y `remove`, que exista.** Un agente que cree estar creando
  una variable no pisa otra con el mismo nombre: recibe `already_exists`.
- **`before`** es el `id` del widget que queda después, o `null` para ir al final. Va siempre. El
  orden de la lista es parte del documento: es el orden en que el visor los pone en la pantalla.
  Reordenar un widget antes de sí mismo lo deja donde está.
- **`page.set` y `widget.set` crean o reemplazan.** Para un título o una opción no hay que saber si
  ya tenía valor.
- **El `id` de un widget y los nombres no cambian.** Renombrar es agregar el nuevo, apuntar cada
  uso y quitar el viejo, en un solo cambio (propuesta: queda como receta, punto 9).
- **Un mapa nuevo en la raíz del documento recibe sus tres operaciones con la misma regla.** La
  versión 2 de la página, que trae el cubo, sumó `models` con `model.add`, `model.set` y
  `model.remove`. Lo que esa versión agrega dentro de un widget (`modelData`) lo cubre
  `widget.set`.
- **Un mapa con nombre existe siempre, aunque esté vacío** (propuesta). En el esquema vigente es
  obligatorio, como hoy `datasets` y `variables`. Si pudiera faltar, agregar la primera entrada
  tendría que crearlo, y quitar la última dejaría `{}` donde antes no había nada: la inversa ya no
  devolvería la misma página. Para la versión 2, la conversión desde la versión 1 pone
  `models: {}`.
- **Cada clave de la raíz se cambia de una sola forma.** La cabecera es una lista cerrada
  (`title`, `description`, `icon` y `settings`); `datasets`, `variables` y `widgets` tienen sus
  operaciones. Una prueba compara esas listas con el esquema vigente: quien agregue una clave a la
  raíz no pasa las pruebas hasta decidir con qué operación se cambia. Sin esto, `page.set` habría
  aceptado `/models` apenas existiera, y darle después sus operaciones le habría cambiado el
  significado a una que ya estaba en main (punto 11).

### 3. Las rutas

Una ruta es un JSON Pointer (RFC 6901), como las de los problemas del ADR 0151. La de `page.*`
parte de la raíz del documento y la de `widget.*`, del widget: `/title`, `/layout/desktop`,
`/data/slots/value`, `/options/columns/2/label`.

- Todos los tramos menos el último tienen que existir. No se crean partes intermedias: para poner
  `/data/shape/limit` en un widget sin forma, se pone `/data/shape` entera.
- El último tramo es una clave de objeto o un lugar que ya existe en una lista. `set` crea o
  reemplaza la clave, o reemplaza el lugar. `unset` quita la clave, que tiene que existir: si
  falta responde `path_not_found`, porque su inversa tiene que saber qué había.
- Para agregar o quitar elementos de una lista se pone la lista entera. Vale para las columnas de
  una tabla, las pestañas, los filtros y las medidas.
- Una ruta mide a lo más 4.000 caracteres y tiene a lo más 32 tramos, que es lo que anida una
  página; con más se rechaza con `too_deep`. Una que no es un JSON Pointer se rechaza con
  `bad_format`.
- Lo que no se puede se rechaza antes de tocar nada, y la respuesta dice por qué en `cause`, de
  una lista cerrada:

| `cause`           | Qué ruta                                                                            |
| ----------------- | ----------------------------------------------------------------------------------- |
| `root`            | La ruta vacía: la página o el widget entero no se reemplazan así                    |
| `identity`        | `/id` de un widget                                                                  |
| `other_operation` | En `page.*`, `/widgets`, `/datasets` y `/variables`. `use` dice qué operación sirve |
| `reserved`        | `/schemaVersion` en `page.*`, y cualquier tramo `__proto__`                         |
| `list_item`       | Sacar un lugar de una lista: se pone la lista entera                                |
| `not_header`      | En `page.*`, una clave que no es de la cabecera. `allowed` dice cuáles sí           |

### 4. La inversa

- Sale de la página tal como estaba justo antes de cada operación. La del cambio es la lista de
  inversas en orden contrario.
- **Vale sobre la página que dejó el cambio.** Aplicada ahí, devuelve una página igual a la
  original. Igual quiere decir el mismo JSON: el orden de las listas cuenta y el de las claves no,
  porque la base tampoco lo guarda (`jsonb`).
- La inversa es un cambio como cualquier otro: pasa por la misma función y la misma revisión, y
  tiene a su vez inversa. Rehacer da de nuevo la página del cambio.
- Si la página cambió después por otro lado, la inversa ya no corresponde. Quien guarda no la
  aplica: el pedido nombra la revisión sobre la que trabaja y una revisión vieja se rechaza
  (punto 8).

### 5. Qué se revisa, y cuándo

1. El peso del cambio (punto 7) y la forma de cada operación, con un esquema estricto.
2. Al aplicar cada operación, solo lo suyo: que exista lo que nombra, que no exista lo que agrega y
   que la ruta se pueda seguir.
3. Al final, la página entera con `validatePage`: la misma revisión de guardar, con sus topes, sus
   reglas cruzadas y sus avisos. No hay una segunda revisión escrita para las operaciones.

Lo que `validatePage` no ve sigue donde estaba (ADR 0159): un tipo de widget que no está instalado
o una columna que no existe dejan aplicar el cambio y no dejan publicar. Quien guarda responde con
la misma lista de lo que falta para publicar que al guardar el documento entero.

### 6. Los rechazos

```json
{ "scope": "operation", "operation": 1, "path": "/id", "reason": "not_found",
  "params": { "kind": "widget", "name": "w9" } }
{ "scope": "page", "operation": null, "path": "/widgets/3/layout/desktop/w", "reason": "too_large",
  "params": { "maximum": 12, "inclusive": true }, "widget": "w3" }
```

Cada problema dice de qué es, en `scope`, porque de eso depende dónde se mira su `path`:

- **`change`, del cambio como llegó:** no es un objeto, le sobra una clave, pasa el tope, anida
  demasiado (`too_deep`) o trae algo que no es JSON (`not_json`). `operation` es `null`, y `path`
  dice dónde, dentro del cambio.
- **`operation`, de una operación:** `operation` es su lugar en la lista y `path`, la ruta dentro
  de la operación como llegó. Los problemas de forma se informan todos juntos, hasta cien, y con
  uno solo no se aplica nada. Al aplicar se informa el primero y se para ahí: las siguientes
  dependen de esa, y un problema inventado es peor que una segunda vuelta.
- **`page`, de la página:** casi siempre de la que resultaría. `operation` es `null` y lo demás es
  el problema de `validatePage`, sin cambios. Si cae dentro de un widget, lleva además su `id`,
  porque quien manda operaciones piensa en identificadores y no en posiciones. También es `page`
  lo que impide partir de la página que llegó: trae su número de versión, algo que no es JSON,
  anida o pesa de más, o repite un `id` de widget.
- **Solo JSON.** Un valor que no existe en JSON (`undefined`, `NaN`, una fecha, una función, un
  hueco en una lista) se rechaza con `not_json` y su ruta, en el cambio y en la página que llega.
  No se descarta en silencio: escrito y vuelto a leer sería otra cosa o desaparecería, y la
  pantalla y el servidor verían cambios distintos.
- Las razones salen de listas cerradas. Para la forma de una operación son las del ADR 0151
  (`required`, `unknown_key`, `wrong_type` y las demás). Las propias son seis:

| Razón               | Cuándo                                                      | `params`                                     |
| ------------------- | ----------------------------------------------------------- | -------------------------------------------- |
| `unknown_operation` | `op` no está en la lista                                    | `op`                                         |
| `not_found`         | No existe el widget, la variable o el dataset que se nombra | `kind`, `name`                               |
| `already_exists`    | Ya existe lo que se quiere agregar                          | `kind`, `name`                               |
| `path_not_found`    | Un tramo de la ruta no existe                               | `missing`: la ruta hasta ese tramo           |
| `path_not_allowed`  | La ruta nombra algo que no se cambia así                    | `cause` y, según la causa, `use` o `allowed` |
| `change_too_large`  | El cambio o su inversa pasan el tope                        | `maximum`, `what`                            |

No hay mensajes en texto: como en el ADR 0151, la pantalla traduce razón y parámetros con sus
claves es y en, y el agente los lee tal cual.

### 7. Topes

Un cambio pesa a lo más 4 MiB como JSON, cuatro veces el tope de una página, **y su inversa
también**. Si alguno pasa, el cambio se rechaza entero. Así todo cambio aceptado se puede deshacer
por la misma puerta por la que entró, y rehacer.

La inversa se lee con el mismo lector que un cambio que llega, antes de aceptar. Medir su peso no
alcanza: un paso intermedio puede anidar más de lo que se lee, y la inversa guarda lo que había
ahí. Si no se puede leer, el cambio se rechaza diciendo que es por la inversa (`what: "inverse"`,
con `change_too_large` o `too_deep`). Lo halló la revisión.

La inversa lleva lo que el cambio sacó: contenido de la página, que nunca pesa más de 1 MiB, y
contenido que el propio cambio metió y volvió a sacar. Un cambio corriente queda muy lejos del
tope. Solo se rechaza por la inversa uno que mete y vuelve a sacar megas de contenido, y ese no
tiene un uso que lo pida.

**El costo de aplicar un cambio sigue a su peso.** Para eso hay tres reglas más:

- En ningún paso puede haber más de 400 widgets, el doble de los de una página: alcanza para
  reemplazarlos todos agregando primero y quitando después. La operación que pasa de ahí se rechaza
  con `too_many`, en ese momento y no al final. Sin este tope, un cambio de 70.000 altas cabía en
  los 4 MiB y tenía al proceso 30 a 40 segundos sin atender a nadie, porque cada operación
  recorría una lista que no paraba de crecer (lo halló la revisión).
- Un widget se busca por su `id` en un índice, no recorriendo la lista.
- Lo que llega se lee con un presupuesto: lo que pesaría más que el tope se corta sin terminar de
  leerlo, tenga la forma que tenga.

No hay tope de cantidad de operaciones: con estas reglas lo da el peso. El peor caso medido es
0,24 s para un cambio de 3,9 MiB con 90.395 operaciones (quitar y agregar un widget una y otra vez
con la lista llena). El cambio de 70.000 altas se rechaza en 0,2 s, en la operación 395.

### 8. Guardar y no pisarse

No es de esta tarea, pero el contrato lo necesita dicho:

- Quien aplica un cambio fuera de la memoria nombra la revisión sobre la que trabaja. Si la página
  ya tiene otra, no se aplica nada y se responde `stale_page`, como hoy al guardar.
- **Los permisos se revisan sobre la página que resulta, entera,** y no solo sobre lo que el
  cambio tocó. Hoy guardar una versión pide `page.edit` y poder leer todos los datasets que la
  página declara (ADR 0183). Nadie aplica operaciones por una puerta que no pase por esa misma
  revisión.
- La respuesta, sean los problemas o la inversa, no sale antes de comprobar `page.edit`: la
  inversa trae contenido de la página.
- Hoy la revisión es el número de versión (`baseNumber`). Con el borrador de trabajo de la tarea 2
  será la revisión del borrador. La herramienta de F2b puede partir con lo de hoy.
- Una pila de deshacer vale solo para la cadena de revisiones que hizo esa misma sesión. Si entra
  una revisión de otro (una persona o un agente), la pila se vacía y se avisa.

### 9. Recetas

Un gesto que necesita varias operaciones es una receta: una función que mira la página y entrega
un cambio. No es parte del contrato, y agregar una no lo cambia. Cada una vive donde está lo que
necesita saber: en `core` si solo mira el documento, en `packages/widgets` si necesita el registro
(cambiar de tipo, subir un widget a la versión instalada de su tipo, renombrar una variable que se
usa en opciones) y en el motor de disposición si empuja widgets.

| Gesto del plan                                       | Con qué operaciones                                                            |
| ---------------------------------------------------- | ------------------------------------------------------------------------------ |
| Agregar, quitar un widget                            | `widget.add`, `widget.remove`                                                  |
| Duplicar                                             | `widget.add` con la copia, su `id` nuevo y su lugar                            |
| Mover, cambiar tamaño                                | `widget.set` de `/layout/<tamaño de pantalla>`, más los de los que empuja      |
| Cambiar tipo                                         | `widget.set` de `/type`, `/typeVersion`, `/options` y lo que cambie de `/data` |
| Cambiar título                                       | `widget.set` o `widget.unset` de `/title`                                      |
| Elegir dataset                                       | `dataset.add` si falta el alias, y `widget.set` de `/data`                     |
| Asignar una columna a una ranura                     | `widget.set` de `/data/slots/<ranura>`                                         |
| Cambiar la forma o la comparación                    | `widget.set` de `/data/shape` o de `/data/compare`                             |
| Conectar un parámetro                                | `widget.set` de `/data/params/<parámetro>`                                     |
| Cambiar una opción                                   | `widget.set` o `widget.unset` de `/options/<ruta>`                             |
| Secciones y pestañas                                 | `widget.add` y `widget.remove` del contenedor; sus pestañas son una opción     |
| Mover a otro contenedor                              | `widget.set` de `/layout`                                                      |
| Variables: crear, cambiar, quitar                    | `variable.add`, `variable.set`, `variable.remove`                              |
| Conectar a un control, selección cruzada, navegación | `widget.set` de `/interactions`                                                |
| Visibilidad                                          | `widget.set` o `widget.unset` de `/visibleWhen`                                |
| Título, descripción, icono, ajustes                  | `page.set`, `page.unset`                                                       |
| Tema de la página                                    | `page.set`, cuando el documento tenga ese campo                                |

### 10. Comparar dos páginas (propuesta)

`diffPages(from, to)` entrega una lista de operaciones que, aplicada a `from`, da `to`.

- Cabecera, datasets y variables: una operación por cada cosa distinta.
- Widgets: quita los que ya no están, agrega los nuevos y reordena con la menor cantidad de
  `widget.reorder`.
- Un widget que está en las dos: baja por los objetos clave por clave y trata cada lista como un
  solo valor. Si necesita más de 20 operaciones, lo reemplaza entero (`widget.remove` y
  `widget.add` en su lugar): se lee mejor y acota el peso.
- Dos páginas iguales dan una lista vacía. El resultado es siempre el mismo para las mismas dos
  páginas, y siempre cabe en el tope.

Con esto el conjunto de operaciones queda probado como completo: de cualquier página válida se
llega a cualquier otra.

### 11. Cómo cambia este contrato

- Se pueden agregar operaciones. El significado de una que ya está en main no cambia: si hace
  falta otro, va con otro nombre. Es la regla de las migraciones (ADR 0048).
- Una operación desconocida se rechaza; nunca se ignora.
- **Propuesta:** la lista de operaciones y sus campos se guarda como copia congelada, en
  `packages/core/operations/page-change.json`, y una prueba la compara. La herramienta de F2b
  describe su entrada con ese mismo esquema (`pageChangeJsonSchema()`), sin escribirlo de nuevo.
  Las razones propias, las causas y los valores de `scope` son listas cerradas con su prueba.
- **Propuesta:** las operaciones no son un formato de guardado. Nada las guarda para repetirlas
  después: la bitácora de auditoría puede anotarlas, pero lo que vale es el documento. Se aplican
  sobre la página ya convertida a la versión de hoy, y el resultado queda en esa versión.

## Lo que se supone, y qué pasa si falla

- **Que la página de partida es válida.** Lo es toda la que se guardó con las reglas de hoy. Si una
  regla se endureció sin subir la versión (pasó una vez, ADR 0163), una página guardada antes puede
  no validar. Ahí solo entra un cambio que la arregle, y su inversa se rechaza porque volvería a
  dejarla inválida. No se pierde nada: la respuesta dice dónde está el problema, y el documento
  sigue como estaba.
- **Que edita una persona a la vez y cada pedido nombra su revisión.** Las operaciones no mezclan
  dos ediciones simultáneas ni lo intentan. Si dos llegan a la vez, la segunda recibe `stale_page`
  y no se aplica: nunca se pisa en silencio.
- **Que revisar la página entera en cada cambio alcanza para la fluidez.** En una página corriente
  son milisegundos; el peor caso medido de `validatePage` es 0,4 s con 1 MiB válido (ADR 0151). Si
  una página muy grande no cumple el criterio de 200 ms, el arreglo es revisar solo lo tocado,
  detrás del mismo contrato. Mientras, el cambio se aplica bien y tarda más.
- **Que quien recibe un cambio por la red limita antes el tamaño del pedido.** Esta función mide
  el cambio y rechaza el que pasa del tope, pero para medirlo ya lo tiene en memoria. Las rutas de
  la app ya limitan el cuerpo de un pedido; la herramienta de F2b y la ruta de la tarea 2 tienen
  que hacerlo igual. Si alguna no lo hace, un pedido enorme gasta memoria de ese proceso antes de
  rechazarse; no cambia ninguna página.
- **Que una página que llega salió de `validatePage`.** Si trae algo que no es JSON o repite un
  `id`, no entra ningún cambio y la respuesta dice dónde. `diffPages` supone lo mismo: con algo que
  no es JSON lanza un error, porque es una falla de quien llama y no una entrada de una persona.
- **Que el navegador y el servidor corren el mismo código.** El constructor puede aplicar un cambio
  en pantalla antes de que el servidor responda. Después de una actualización podrían diferir: vale
  lo que diga el servidor, y la pantalla recarga.

## Propuestas: lo que el plan no pedía

- Trece operaciones y recetas, en vez de una operación por gesto.
- El cambio como unidad, revisado al final.
- Identidad en vez de posición, y nada inventado al aplicar.
- Que identificadores y nombres no cambien.
- El tope de 4 MiB para el cambio y para su inversa.
- `diffPages` dentro de esta tarea, con el reemplazo entero pasadas 20 operaciones.
- La copia congelada de las operaciones.
- Que las operaciones no se guarden para repetirlas.
- El `id` del widget en los problemas de la página, y `scope` en todos.
- La cabecera como lista cerrada, y que un mapa con nombre exista siempre.
- El tope de 400 widgets en un paso intermedio y el de 32 tramos en una ruta.

## Alternativas que se dejaron

- **Una operación por gesto (unas 35).** Cada una con su inversa escrita a mano y su prueba. Más
  superficie para un agente y más lugares donde una inversa puede salir mal, y cada parte nueva del
  documento obliga a operaciones nuevas. Los nombres de los gestos no se pierden: quien muestra un
  cambio los saca de la operación y de su ruta.
- **JSON Patch (RFC 6902) tal cual.** Nombra los widgets por su posición en la lista. Agregar uno
  antes corre las posiciones de los demás, y un cambio armado sobre una lectura anterior tocaría
  otro widget sin dar error.
- **Revisar después de cada operación.** No deja intercambiar dos widgets ni quitar una variable y
  sus usos por pasos.
- **Calcular siempre la inversa comparando el antes y el después.** Sirve, pero deja una sola pieza
  (la comparación) sosteniendo el deshacer y el comparar. Con las dos, cada una prueba a la otra.

## Para las tareas que siguen

- **F2b tarea 7.** La herramienta de modificar un borrador recibe `{ base, operations }`, llama a
  `applyPageChange` y guarda por la misma puerta que la ruta de versiones, con sus permisos (punto
  8). La prueba de paridad compara el mismo cambio por la ruta y por la herramienta, y lleva un
  caso de permiso: un `dataset.add` de un dataset que quien pide no puede leer se rechaza igual
  por los dos caminos.
- **F2b tarea 7, el esquema de la entrada.** La copia congelada usa `oneOf` con trece ramas y
  `value` sin tipo. Algunos proveedores de modelos aceptan solo una parte de JSON Schema en la
  entrada de una herramienta (suposición de la revisión, sin probar). Esa tarea lo prueba con los
  proveedores que se usen. Si alguno no lo acepta, la herramienta describe su entrada de otra
  forma y la revisa con esta misma función: el contrato es la función, no el dibujo del esquema.
- **F3 tarea 2 (borrador de trabajo).** La ruta de aplicar operaciones sobre una revisión, y la
  regla de la pila de deshacer del punto 8.
- **F3 tarea 3 (disposición).** El empuje entrega operaciones `widget.set` de `/layout/...`; van en
  el mismo cambio que el gesto.
- **F3 tareas 4 y 5.** El lienzo y el panel no cambian el documento por su cuenta: arman cambios.
  Un widget guardado en una versión anterior de su tipo se sube primero con una receta
  (`upgradeWidget` ya existe en `packages/widgets`), porque el panel sale del esquema de hoy.
- **F3 tarea 11 y F2b tarea 10.** La comparación se muestra desde `diffPages`. El texto de cada
  línea sale de la operación y del comienzo de su ruta, con claves es y en; para una opción, de la
  etiqueta que su tipo declara.
- **F5a tarea 6 (página versión 2).** Suma `model.add`, `model.set` y `model.remove`, con `models`
  obligatorio en el esquema (vacío si no hay) y `models: {}` en la conversión desde la versión 1.
  La prueba que compara la raíz del esquema con las operaciones cae hasta que eso esté.
- **El editor de hoy (ADR 0236)** sigue guardando el documento entero hasta que la tarea 2 lo pase
  a cambios.
- **Mejora posible.** Operaciones para insertar, quitar y mover un elemento de una lista de
  opciones, si mandar la lista entera resulta incómodo para los agentes. Se agregan sin cambiar las
  demás.

## Cómo se prueba

La condición del plan es «las secuencias al azar pasan y la herramienta de F2b usa estas mismas
operaciones». Las secuencias salen de una semilla fija, parten de los ejemplos de `fixtures/page/`
y siguen sobre las páginas que ellas mismas van dejando:

1. Todo cambio termina en una página válida o en un rechazo con problemas de las listas cerradas.
   Nunca lanza un error y nunca cambia la página que recibió.
2. Todo cambio aceptado, seguido de su inversa, devuelve la página original; y la inversa de la
   inversa, la del cambio.
3. Para pares de páginas válidas, aplicar `diffPages(a, b)` sobre `a` da `b`, y `diffPages(a, a)`
   es vacío.
4. La prueba exige que una parte de los cambios se acepte y otra se rechace, y que cada operación y
   cada razón propia aparezcan.
5. Rota a propósito cada inversa y cada comprobación, alguna prueba da rojo. Las cifras van en el
   PR.

Con la semilla de hoy son 4.000 cambios: 1.599 se aceptan (476 con más de una operación) y 2.401 se
rechazan, por 24 razones distintas; cada operación se acepta al menos 30 veces. La página y la
inversa viajan escritas como JSON entre un paso y el siguiente, que es como llegan de verdad.

El costo se prueba sin plazos: el cambio de 70.000 altas tiene que rechazarse en la operación 395,
la que pasa el tope, y no al final.

Con fallas puestas a propósito en el código, una por vez, las pruebas cayeron veintitrés veces de
veintitrés: doce al escribir el código (la inversa en el mismo orden, un widget quitado que olvida
su lugar, no revisar la página al final, dejar pasar `__proto__`, no copiar la página que llega, no
medir la inversa y otras) y once tras la revisión (sin el tope de widgets, la cabecera abierta,
dejar pasar `undefined` o `NaN`, aceptar el lugar que sigue al último de una lista, no cortar los
problemas en cien, el umbral de la comparación corrido en uno, leer sin presupuesto y otras). El
caso de la inversa que anida de más entraba antes del arreglo, y su prueba daba «aceptado».

La segunda mitad de la condición, que la herramienta de F2b use estas operaciones, se cierra en F2b
tarea 7 con su prueba de paridad.
