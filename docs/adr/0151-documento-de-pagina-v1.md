# 0151. El documento de página, versión 1

Fecha: 2026-11-25. Estado: aceptada, revisada (frontera F2-1). Tarea 3 de F2, contrato de una sola vez. Su
resumen lo aprueba la revisión propia (el equipo, 25-nov-2026): la segunda revisión aprobó con cambios
el resumen con la reserva cubierta («Segunda revisión», al final).

## Contexto

Una página es un documento JSON y es la única fuente de verdad: el visor la dibuja tal cual, el
constructor de F3 la edita y el agente de F5 la escribe (el registro interno, «El documento de
página»). Las reglas que fija el porqué son cinco: sin código ni SQL, errores con dirección, versión
con su camino de conversión, disposición por punto de quiebre y widgets por tipo y versión del tipo.

El repo ya tiene cómo guardar documentos con versión (`defineDocument`, ADR 0005). La regla de
`documents.contract.ts` exige esquemas llanos, sin `refine`, sin valores por defecto y con objetos
estrictos, y una copia congelada por versión. Por eso lo que un esquema llano no puede decir
(referencias, repetidos, la grilla) va en una revisión aparte.

## Qué se decidió

**1. Partes.** El código vive en `packages/core/src/page-document.ts`, como documento `page`
registrado.

| Parte       | Campos                                                                                                                    |
| ----------- | ------------------------------------------------------------------------------------------------------------------------- |
| Cabecera    | `title`; y opcionales `description`, `icon` y `settings` (`refreshSeconds`, `maxWidth`)                                   |
| `datasets`  | alias local → `{ "id": "<uuid del dataset>" }`                                                                            |
| `variables` | nombre → variable con `type`, `default` (o `null`; la de campo, nunca), y opcionales `label` y `remember`                 |
| `widgets`   | lista con `id`, `type`, `typeVersion`, `layout` y `options`; y opcionales `title`, `data`, `visibleWhen` e `interactions` |

**2. Lo que no puede contener.** Ni código ni SQL, ni los datos (se piden al abrir), ni el código
del widget (vive en el registro), ni colores o medidas fijas (`maxWidth` es un tamaño del tema).
Esto se cuida en dos capas:

- **Estructura (la garantía).** Ningún campo se ejecuta ni se interpreta. Los objetos son estrictos,
  así que una clave `sql` o `query` da `unknown_key`. Las operaciones sobre los datos son una lista
  cerrada: agrupar, agregar, ordenar, limitar y los calculados razón, participación y acumulado.
  Ninguna se escribe como fórmula. Las referencias son nombres.
- **Avisos sobre el texto.** `scanForCode` recorre todos los textos del documento, también los de
  claves desconocidas y los de `options`, y avisa con `code_not_allowed`, con `kind` `sql`,
  `script` o `markup`. Los avisos van en `warnings` de una página válida y no rechazan nada
  («Cambios de la revisión», 1). Lo que tiene forma de sentencia SQL, de función, flecha o llamada de
  JavaScript, de plantilla `${…}` o de etiqueta HTML.
  - Es heurística. Un falso positivo es un aviso de más. Un falso negativo es texto inerte, porque
    nada lo ejecuta.
  - Falso positivo conocido: un texto que es exactamente «select X from Y» o «delete from Y».
  - Falsos negativos conocidos: `TRUNCATE x` sin `TABLE`, y un alias al final de la consulta.
  - Antes de comparar, cada tira de espacios queda en uno solo, y cada cuantificador sobre texto
    libre tiene tope (a lo más 400 caracteres, el de la consulta y el de los atributos de una
    etiqueta). Así, por cada posición del texto se prueban a lo más
    unos cientos de pasos. Sin juntar los espacios, «function» seguido de 5.000 espacios tardaba
    22 s. No revisa textos más largos que el máximo del esquema (20.000), porque esos ya se
    rechazan.

**3. Nombres.**

- Alias de dataset, variable, parámetro, ranura, medida, área, evento, regla de comparación e
  identificador de widget: `^[a-z][a-z0-9_]{0,39}$`, el mismo patrón de los parámetros de un dataset.
- Tipo de widget: `^[a-z][a-z0-9-]{0,39}$` (por ejemplo `kpi-card`), más `typeVersion` entero desde 1.
  El documento no enumera tipos.
- Un dataset se nombra por un alias local que apunta a su `id`. El nombre del dataset no sirve:
  solo es único por carpeta (`dataset_workspace_folder_name_idx`) y cambia al renombrarlo. Con el
  alias, importar una página en otro espacio cambia solo esa lista.
- Un valor que entra a un parámetro, a un filtro o a otra página es `{ "kind": "variable", "name":
  "periodo" }` o `{ "kind": "value", "value": … }`; a otra página puede ir también un campo del
  punto elegido, `{ "kind": "point", "field": … }`. No es un texto con `$`, que obligaría a adivinar
  cuándo un texto es una referencia.

**4. Formato de un error.** `validatePage(raw)` devuelve `{ ok: true, page, upgradedFrom, warnings }` o
`{ ok: false, problems }`, y cada problema es así:

```json
{
  "path": "/widgets/0/layout/desktop/w",
  "reason": "too_large",
  "params": { "maximum": 12, "inclusive": true }
}
```

- `path` es un JSON Pointer (RFC 6901) sobre el documento como llegó; la raíz es `""`. Una clave con
  `/` o `~` se escribe `~1` o `~0`, así que ni una clave inválida rompe la ruta.
- `reason` sale de una lista cerrada: `STRUCTURE_PROBLEM_REASONS` en `documents-problems.ts`, común a
  todo documento, y `PAGE_PROBLEM_REASONS`. No es el código ni el mensaje de Zod.
- `params` lleva solo valores JSON llanos.
- No hay mensaje en texto. La pantalla traduce `reason` y `params` con sus claves es y en, y el agente
  los lee tal cual.
- Una clave desconocida da un problema por clave, con la ruta de la clave. Una clave que falta da
  `required`, no «tipo equivocado».
- La lista no repite ruta y razón, y tiene tope (`MAX_DOCUMENT_PROBLEMS` = 100). Si hay más, el último
  problema es `too_many_problems`.

**5. El orden de la revisión.**

1. Tamaño: hasta 1 MiB de JSON (`document_too_large`). Si el documento no es JSON, da `too_deep` o
   `not_json`.
2. Versión: `missing_version` o `newer_version`. Si falla, se dice solo eso.
3. Las opciones de cada widget, revisadas a mano con las reglas del esquema (`optionProblems`). Las
   que no pasan llegan vacías al esquema, y así su costo no depende de cómo fallen.
4. Estructura y lo que ningún campo puede traer (`scanDocument`: `__proto__`, texto que no se
   puede guardar, más de 32 niveles, o más de 16 dentro de `options`), juntas con lo del paso 3.
5. Las reglas cruzadas de `checkPage`, solo si la estructura pasó entera, opciones incluidas:
   identificador repetido, dataset o variable no declarados, variable de otro tipo, caja fuera de
   la grilla, cajas que se cruzan (salvo con visibilidad opuesta), contenedor que no existe o en
   ciclo, campo que la forma no entrega (también el del punto elegido y los candidatos de una
   variable de campo), rango al revés, fecha que no existe, `days` mal puesto, elementos de otro
   tipo, valor por defecto fuera de los candidatos, texto de una línea con caracteres de control y
   topes de los mapas.

Sobre una estructura rota, una referencia tendría que adivinarse, y un problema inventado es peor
que una segunda vuelta. Lo fija la prueba «las reglas cruzadas esperan a que la estructura pase».

**6. Versión.**

- Esta es la versión 1, congelada en `packages/core/schemas/page.v1.json`.
- Un cambio de forma, aunque solo sume un campo opcional, agrega la versión N+1 con su conversión
  desde N y sus ejemplos en `fixtures/page/`. Lo exige `documents.contract.test.ts`.
- Un documento de una versión anterior se valida en la suya, con las rutas de su forma, y se abre
  convertido. `upgradedFrom` lo dice.
- Uno de una versión más nueva que el código no se acepta: da `newer_version` con `schemaVersion` y
  `currentVersion`, y nada se guarda encima.
- La rama de versión anterior se prueba con un documento inventado de dos versiones
  (`documents-problems.test.ts`).

**7. Disposición.**

- Cada widget lleva `layout.phone`, `layout.tablet` y `layout.desktop`, las tres obligatorias. Cada
  una es `{x, y, w, h}` sobre 12 columnas, con `x + w ≤ 12`. `y` y `h` se cuentan en filas, y el
  alto de una fila lo decide el renderizador.
- Secciones, pestañas y panel son widgets contenedores. Un widget va dentro de uno con
  `layout.parent: { widget, area }`. El documento comprueba que el contenedor exista y que no haya
  ciclos.
- Dos cajas del mismo lugar (mismo contenedor y área) no se cruzan en ningún punto de quiebre,
  salvo que su visibilidad sea opuesta («Cambios después de la revisión (reserva)», 6).

**8. Enlace de datos (`data`).**

- `dataset` (el alias) y `params` (parámetro → valor).
- `shape`, opcional, con `filters`, `groupBy`, `measures`, `calculated`, `sort` y `limit` con `rest`.
  Un filtro cuya variable vale `null` no se aplica. Cada operación pide su valor («Cambios de la
  revisión», 4).
  - Una medida es `{ name, agg, field }`, o `{ name, agg: "count_rows" }` para contar filas sin
    columna. `count` cuenta los valores no nulos de su columna.
  - Con `groupBy` o `measures`, la forma entrega esos campos más los calculados, y las ranuras, el
    orden y `compare.measure` se revisan contra ellos.
  - Un calculado usa medidas o calculados anteriores, nunca una columna de agrupación.
  - Sin `groupBy` ni `measures` (un dataset que ya viene agregado), la forma trabaja sobre columnas
    que el documento no conoce, y no se revisan hasta el guardado.
- `slots`: ranura → lista de campos, siempre una lista. Un campo de `slots` o de `sort` puede ser
  una variable de tipo `field` (el selector de métrica).
- `extra`, opcional: nombre → otra forma del mismo dataset, `{ shape, slots, compare? }`, hasta 10.
- `compare`, opcional:
  - `against` es `previous_period`, `previous_year`, `shift` (con `amount` y `unit`), `rule` (una
    regla con nombre del espacio), `measure` (otra medida del mismo resultado) o `variable` (una
    variable de tipo `comparison`).
  - `rangeParam` dice qué parámetro se desplaza.

**9. Variables, visibilidad e interacción.**

- Las variables pueden ser de tipo `date_range`, `date`, `text`, `number`, `boolean`, `choice`,
  `list`, `comparison`, `granularity` o `field`. Los valores por defecto de fecha y de rango tienen
  la forma de los parámetros de dataset. Una fecha va del año 1 al 9999.
- `visibleWhen` es una lista de condiciones que se cumplen todas: `variable_in`, `variable_not_in`,
  `variable_set`, `variable_empty` o `group` (por id de grupo).
- `interactions` es una lista de acciones, cada una con el evento `on` que la dispara:
  - `set_variable`: un control escribe una variable, o una selección cruzada la toma `from` un
    campo del punto elegido, `{ "kind": "point", "field": … }`.
  - `clear_variables`.
  - `open_page`: navegación con contexto, con `page` (un id) y `pass` (hasta 50), cuyos valores son
    una variable, un valor fijo o un campo del punto elegido.
- Dos widgets del mismo lugar pueden ocupar la misma caja si su visibilidad es opuesta («Cambios
  después de la revisión (reserva)», 6).

**El ejemplo de cinco widgets** del porqué, escrito completo con estos nombres, está en
`packages/core/fixtures/page/v1-five-widgets.json` y valida. Su primer widget:

```json
{
  "id": "w1",
  "type": "kpi-card",
  "typeVersion": 1,
  "title": "Venta neta",
  "layout": {
    "phone": { "x": 0, "y": 0, "w": 12, "h": 2 },
    "tablet": { "x": 0, "y": 0, "w": 6, "h": 2 },
    "desktop": { "x": 0, "y": 0, "w": 3, "h": 2 }
  },
  "data": {
    "dataset": "ventas_diarias",
    "params": { "rango": { "kind": "variable", "name": "periodo" } },
    "shape": { "measures": [{ "name": "venta_neta", "agg": "sum", "field": "venta_neta" }] },
    "slots": { "value": ["venta_neta"] },
    "compare": { "against": { "kind": "previous_year" }, "rangeParam": "rango" }
  },
  "options": { "format": "currency" }
}
```

`fixtures/page/v1-all-parts.json` usa todas las partes: los diez tipos de variable, contenedor con
pestañas, filtros, calculados, conteo de filas, una fila de totales en `extra`, el selector de
métrica en una ranura y en el orden, comparación por variable y por medida, visibilidad por grupo,
dos widgets en la misma caja con visibilidad opuesta, opciones de ocho niveles, y la selección
cruzada y la navegación con el punto elegido.

## Lo que se supone, y qué pasa si falla

- **Que ningún campo se ejecuta.** Es lo que sostiene «sin código ni SQL». Si una tarea posterior
  ejecutara o interpretara un texto del documento, el aviso de `scanForCode` no la protege: esa
  tarea rompe la regla y tiene que cambiar.
- **Que 16 niveles de `options` bastan.** Un gráfico declarativo con capas y ejes, o una tabla con
  formato condicional, llegan a nueve o diez. Si no alcanzan, se suben en una versión nueva.
  Mientras tanto, el documento se rechaza con `too_deep` en la ruta, sin perder nada.
- **Que la revisión a mano de `options` y su esquema dicen lo mismo.** Lo compara una prueba valor
  por valor. Si un día no lo dijeran, lo que se pierde es solo el costo acotado: un widget apartado
  siempre trae su problema, y si no lo trajera, `validatePage` valida de nuevo el documento entero.
  Nunca devuelve una página con las opciones vaciadas.
- **Que 1 MiB y 200 widgets bastan para una página.** La página de referencia tiene 27 tipos. Si no
  alcanza, se sube el tope en una versión nueva.

## Propuestas: lo que el plan no pedía

- La lista `datasets` con alias local.
- Los valores con `kind` en vez de `"$variable"`.
- Las ranuras siempre como lista.
- `maxWidth` como tamaño del tema.
- El formato JSON Pointer.
- El tope de problemas.
- `control_character`.
- Las tres disposiciones obligatorias.
- Los contenedores como widgets con `parent`.

## Para las tareas que siguen

- **Tarea 4 (contrato de widget).** El documento solo exige que `options` sea JSON llano, con hasta
  16 niveles, listas de hasta 500 y textos de hasta 20.000 caracteres. Le quedan a la tarea 4:
  - el esquema de opciones de cada tipo y que el tipo y su versión existan;
  - qué ranuras hay, con su cantidad mínima y máxima;
  - qué formas adicionales (`extra`) acepta un tipo, con qué nombre y con qué ranuras;
  - qué eventos emite un tipo, cuáles traen un punto elegido, y qué áreas tiene un contenedor;
  - la migración de opciones entre versiones del tipo.

  Un manifiesto no debe declarar una opción que sea código, una expresión o una fórmula: eso rompe
  la regla de este documento.
- **Al guardar (tarea 5).** Corre `validatePage` y, además, revisa que existan en el espacio:
  - los `id` de dataset, sus columnas y sus parámetros;
  - los grupos, la página de `open_page` y la regla de comparación con nombre.

  Una referencia rota deja guardar como borrador y no deja publicar. La lista de datasets de
  `page_version` sale de `datasets`.
- **Tareas 6 y 7.** Implementan `shape`, `extra` y `compare` como están escritos aquí. Si necesitan
  otra forma, va en la versión 2.
  - Una forma adicional se calcula sobre el mismo resultado en caché que la principal.
  - El valor de una variable de campo llega por la dirección web y no pasa por esta revisión: quien
    la resuelve (tareas 6 y 8, en el servidor) rechaza un valor que no esté en `choices` y usa el
    valor por defecto.
  - Qué valor pide cada operación de filtro ya lo fija el esquema («Cambios de la revisión», 4).
- **Tareas 16 y 18 (gráfico declarativo, texto con valores dinámicos).** El documento no rechaza
  etiquetas HTML ni `${…}`: solo avisa. Que el texto no ejecute nada es de esas tareas: el texto con
  formato tiene que ser estructurado (o un subconjunto de Markdown), y los valores dinámicos,
  referencias con `kind` y no plantillas.
- **Tareas 9 y 10.** Dibujan `layout` con `parent`, y llevan las variables a la dirección web y a
  `remember`.
  - Evalúan `visibleWhen` con la semántica escrita en «Cambios después de la revisión (reserva)»,
    6. Si la evaluaran de otra forma, dos widgets que el documento deja en la misma caja podrían
    verse a la vez.
  - Limpiar una variable de campo (`clear_variables`) la vuelve a su valor por defecto: no puede
    quedar sin valor.
- **El editor (tarea 22 y F3)** traduce cada `reason` con claves es y en. Una prueba debe comparar
  esas claves con `STRUCTURE_PROBLEM_REASONS` y `PAGE_PROBLEM_REASONS`.
- **Tercera tanda.** Profundizar, variables que acompañan y vistas entran como campos opcionales en
  una versión 2, con conversión identidad.
- **Mejora posible.** Correr las reglas cruzadas también sobre partes válidas de un documento con
  la estructura rota, para dar todo en una sola vuelta.
- **La copia congelada pesa unos 101 KB** (`wc -c packages/core/schemas/page.v1.json`: 103553
  bytes). Cada nivel de `options` es ahora una definición con nombre en `$defs`; lo que pesa es
  la forma, que `extra` repite entera, porque Zod escribe en línea lo demás.

## Cambios de la revisión

Revisó Fable 5.2 con esfuerzo alto, el 2026-11-25, sobre `4c1d08d`. Cuatro graves de la fase (1 a 4), arreglados en la
ronda con pruebas que dan rojo sin el arreglo (28 en total, en `page-document.test.ts`), y uno de
mantenimiento (5), que es una cifra del PR.

1. **El detector de código ya no rechaza: avisa.** Marcaba prosa corriente como código: «Ventas =>
   Margen (%)», «<Todas las tiendas>», «JavaScript: uso por equipo», «Close the window. Open the
   report.», «Select a store from above», «Create user account (admin)». Y dejaba pasar `<svg/onload=alert(1)>`, `alert(1)` o `TRUNCATE ventas`.
   - Rechazaba también valores que tienen que igualar un dato (un filtro por la categoría «<Sin
     asignar>»), que nadie puede reescribir. Y no protegía nada ahí: el valor de una variable llega
     por la dirección web y nunca pasa por esta revisión.
   - Una heurística no puede ser parte del contrato: sus expresiones no están en la copia
     congelada, así que afinarlas cambiaría qué páginas son válidas sin versión nueva.
   - Ahora `validatePage` devuelve los avisos en `warnings` cuando la página es válida. La
     garantía es la estructura. Si se quiere rechazar una forma de texto, va como regla exacta del
     esquema en una versión nueva.
2. **Una lista de números con un texto daba la ruta de otro elemento.** `[1, "a"]` con `itemType:
   "number"` decía «`/default/0` tiene que ser texto». El valor por defecto era una unión de dos
   listas que no conoce `itemType`. Ahora es una sola lista de textos o números, y
   `item_type_mismatch` da la ruta del elemento.
3. **Dos cosas pasaban sin error.** Ahora las ataja `scanDocument`, en cualquier campo:
   - La clave `__proto__` en un mapa (`variables`, `options`, `params`): Zod la descarta sin
     avisar, y la página guardada no era la que llegó. Da `unknown_key` con su ruta.
   - Un texto con U+0000 o con medio par sustituto: validaba y Postgres no lo guarda en un `jsonb`
     (comprobado en Postgres 16). Da `unstorable_text`.
4. **Los filtros aceptaban valores sin significado.** `between` con un valor suelto, `in` con un
   texto y `eq` con una lista validaban, y la tarea 6 habría tenido que rechazar páginas ya
   guardadas. Ahora el esquema lo dice:
   - `eq`, `ne`, `gt`, `gte`, `lt`, `lte`: un valor suelto (texto, número o booleano; sin
     `null`, para eso están `is_null` y `not_null`), o una variable `text`, `number`, `boolean`,
     `choice`, `date` o `granularity`.
   - `in`, `not_in`: una lista de 1 a 100 valores, o una variable `list`.
   - `between`: un par `[desde, hasta]`, o una variable `date_range` o `list`.
   - Una variable de otro tipo da `wrong_variable_type`, y su `params.expected` es ahora siempre
     una lista de tipos.
5. **Una cifra del PR no se reproducía.** «Sin la revisión de cruces, falla 1»: fallan 2 sin
   `boxesCross` y 39 sin `checkPage`. Corregida en el cuerpo del PR.

`serializePage` decía «listo para guardar» y solo revisa el esquema: su comentario lo dice ahora.

**Queda escrito, sin cambio de código:**

- `checkPage` corre sobre la página ya convertida. Con una versión 2 que cambie una ruta, los
  problemas de las reglas cruzadas de un documento v1 saldrían con rutas de la v2. Quien escriba la
  versión 2 tiene que correr las reglas cruzadas de cada versión sobre su forma, o traducir las
  rutas.
- Una clave repetida en el texto JSON no se puede ver aquí: `validatePage` recibe el objeto ya
  leído, y `JSON.parse` se queda con la última. Si importa, lo revisa quien lee el texto.
- `visibleWhen` por grupo no es un permiso: lo tiene que hacer cumplir la ruta de datos (tarea 8),
  no el navegador.
- Las pruebas no cuidan tres bordes que hoy funcionan: un rango de un solo día, los caracteres de
  control de C1 y U+2029.

## Resumen aprobado

Aprobado **con cambios y con una reserva** por la revisión propia (Fable 5.2, esfuerzo alto, 2026-11-25; el equipo delegó
la aprobación el 25-nov-2026). Los cambios son los cuatro primeros de «Cambios de la
revisión», ya hechos. La reserva está al final del resumen: no está arreglada y pide una decisión
antes de cerrar la tarea 4. El resumen que vale es este:

**Partes.** Lo que no puede contener: código, SQL, datos, código de widget ni colores o medidas
fijas.

| Parte       | Campos                                                                                                         |
| ----------- | -------------------------------------------------------------------------------------------------------------- |
| Cabecera    | `title`; y opcionales `description`, `icon` y `settings`                                                       |
| `datasets`  | alias → `{ id }`                                                                                               |
| `variables` | nombre → `{ type, default, label?, remember? }`, en nueve tipos                                                |
| `widgets[]` | `id`, `type`, `typeVersion`, `layout`, `options`; y opcionales `title`, `data`, `visibleWhen` e `interactions` |

- `layout`: `phone`, `tablet` y `desktop` sobre 12 columnas, más `parent`.
- `data`: `dataset`, `params`, `shape`, `slots` y `compare`.
- La garantía contra el código es la estructura: objetos estrictos, operaciones cerradas y nada que
  se ejecute. Ningún campo significa código.
- `scanForCode` solo avisa (`warnings`) de los textos con forma de SQL, script o marcado. No rechaza:
  una heurística no decide qué página es válida.
- Un filtro pide el valor de su operación: comparar, uno suelto; `in` y `not_in`, una lista;
  `between`, un par; y la variable tiene que ser de un tipo que calce.

**Nombres.**

- Widget: `id` con `^[a-z][a-z0-9_]{0,39}$`, único; `type` con `^[a-z][a-z0-9-]{0,39}$`; y
  `typeVersion`.
- Dataset: un alias local declarado en `datasets`, que apunta al uuid. El nombre no sirve: solo es
  único por carpeta y cambia.
- Variable: clave de `variables`. Se usa como `{ "kind": "variable", "name": "periodo" }`.

**Formato de un error.** Es `{ path, reason, params }`:

```json
{
  "path": "/widgets/0/layout/desktop/w",
  "reason": "too_large",
  "params": { "maximum": 12, "inclusive": true }
}
```

- `path` es un JSON Pointer sobre el documento como llegó.
- `reason` sale de una lista cerrada, no de Zod.
- No hay texto: lo traducen la pantalla (claves es y en) o el agente.
- El tope es de 100 problemas, y si hay más, el último es `too_many_problems`.
- Las reglas cruzadas corren solo si la estructura pasó.
- En cualquier campo, lo conozca o no el esquema, se rechazan con su ruta: la clave `__proto__`
  (`unknown_key`), un texto con U+0000 o medio par sustituto (`unstorable_text`) y más de 32 niveles
  (`too_deep`).

**Versión.**

- Esta es la v1, congelada en `schemas/page.v1.json`.
- Todo cambio de forma es una versión N+1, con conversión y ejemplos.
- Un documento viejo se abre convertido (`upgradedFrom`).
- Uno más nuevo que el código da `newer_version` en `/schemaVersion`, con `schemaVersion` y
  `currentVersion`, y no se guarda encima.

**Abierto a la tarea 4.**

- El esquema de `options` de cada tipo (aquí solo JSON llano, de hasta seis niveles).
- Que exista el tipo y su versión.
- Las ranuras, los eventos, las áreas de un contenedor y la migración de opciones.
- Ninguna opción puede ser código ni fórmula.

Que existan los datasets, columnas, grupos y páginas se revisa al guardar (tarea 5).

**Reserva: lo que piden las dos primeras tandas y la v1 no deja nombrar.** No está arreglado ni
diseñado. Cada uno obligaría a una versión 2 en cuanto su tarea lo necesite, así que son posibles
graves de la fase que piden una decisión antes de cerrar la tarea 4. Ninguno se resuelve por
`options`.

- Una segunda forma del mismo dataset para un widget: el total de una tarjeta con minigráfico o la
  fila de totales de una tabla, cuando la medida no se suma (promedio, conteo distinto, razón).
  Tareas 12 y 13.
- Contar filas sin nombrar una columna (`measures[].field` es obligatorio). Tarea 6.
- Una variable en el lugar de un campo: el selector de métrica. Tarea 17.
- El valor del punto elegido como valor de `pass` en `open_page`: hoy hay que escribirlo antes en
  una variable de la página de origen. Tarea 17.
- Más de seis niveles en `options`: un gráfico declarativo con capas o una tabla con formato
  condicional no caben. Tareas 13 y 16.
- Dos widgets en el mismo lugar con visibilidad opuesta dan `overlap`: la regla no mira
  `visibleWhen`. Tarea 9.

**Versión 2 ya prevista por el porqué** (campos opcionales, conversión identidad): la tercera
tanda, con nivel, tendencia, tramos y variables que acompañan.

## Cambios después de la revisión (reserva)

Construyó: Opus 5.5, esfuerzo alto, el 2026-11-25. La revisión aprobó el resumen con una reserva:
seis cosas que piden las dos primeras tandas y la v1 no dejaba nombrar. Todavía no hay páginas
guardadas (las tablas llegan con la tarea 5) y la v1 no está en main, así que cambiarla no cuesta
nada; dejarla así obligaba a una versión 2, con su conversión, apenas se construyera encima. La
decisión del orquestador fue que la v1 las cubra antes de entrar. Por la misma razón, y solo por
ella, la copia congelada `page.v1.json` se escribió de nuevo.

Cada una tiene un documento válido que la usa y documentos inválidos con su ruta y su razón
exactas, en `page-document.test.ts` («la reserva: lo que la v1 deja nombrar» y `CASES`). El ejemplo
de cinco widgets no cambió y sigue validando; `v1-all-parts` usa las seis.

### Las seis, y cómo quedaron

**1. Otra forma del mismo dataset: `data.extra`.** Nombre → `{ shape, slots, compare? }`, hasta 10.
Usa el mismo dataset y los mismos parámetros, y se calcula sobre el mismo resultado en caché. La
forma es completa y no hereda nada de la principal: una fila de totales repite sus filtros, y así
un promedio o un conteo distinto se calcula sobre las filas y no sumando los de cada grupo. Sus
ranuras, su orden y su comparación se revisan contra sus propios campos.

```json
"extra": {
  "totals": {
    "shape": { "measures": [{ "name": "ticket", "agg": "avg", "field": "ticket" }] },
    "slots": { "values": ["ticket"] }
  }
}
```

- Inválido: una ranura de `extra` con un campo que su forma no entrega da `unknown_field` en
  `/widgets/1/data/extra/totals/slots/values/0`. Sin `shape`, `required`. Con once, `too_many` en
  `/widgets/1/data/extra`.
- Es del contrato de widget (tarea 4) qué nombres acepta cada tipo (`totals`, `trend`) y con qué
  ranuras, porque eso lo sabe el manifiesto y no el documento. El documento solo da el lugar.

**2. Contar filas: `{ "name": "tickets", "agg": "count_rows" }`.** Sin `field`. Las demás
agregaciones lo piden, y `count` sigue siendo «valores no nulos de esa columna».

- Inválido: `count_rows` con `field` da `unknown_key` en `…/measures/0/field`; `count` sin él,
  `required` en la misma ruta.

**3. Una variable en el lugar de un campo: la variable de tipo `field`.**

```json
"metrica": {
  "type": "field",
  "choices": [{ "field": "venta_neta", "label": "Venta neta" }, { "field": "unidades" }],
  "default": "venta_neta"
}
```

- Los candidatos son una lista cerrada en el documento, porque el valor de la variable llega por
  la dirección web y no pasa por esta revisión. El servidor (tareas 6 y 8) rechaza un valor que no
  esté en la lista y usa el valor por defecto.
- Siempre tiene valor: `default` es uno de los candidatos (`not_allowed` si no) y no admite null.
  Limpiarla la vuelve al valor por defecto.
- Se usa como `{ "kind": "variable", "name": "metrica" }` en `slots` y en `sort[].field`, que leen
  la salida de la forma. Con eso, un ranking con selector de métrica se ordena por la métrica
  elegida. Cada candidato tiene que salir de la forma: si falta uno, `unknown_field` en la ruta del
  uso, con `params.name` (el candidato) y `params.variable`. Si la forma no conoce sus campos (sin
  `groupBy` ni `measures`), eso va al guardado, como los demás campos.
- No vale en las columnas de entrada (`groupBy`, `measures[].field`, `filters[].field`): ahí
  cambiaría qué se agrupa o se filtra, que es el cambio de desglose de la tercera tanda.
- Inválidos: una variable de otro tipo en el lugar de un campo da `wrong_variable_type` con
  `expected: ["field"]`; un candidato repetido, `duplicate_name`; sin valor por defecto,
  `wrong_type`.

**4. El punto elegido: `{ "kind": "point", "field": "tienda" }`.** Es un campo de la fila del
resultado principal del widget sobre la que la persona hizo clic. Vale en `open_page.pass` y en
`set_variable.from`.

- `set_variable.from` nombraba una ranura. Ahora nombra un campo con la misma forma que `pass`,
  para que «el valor elegido» se diga de una sola manera. Una ranura puede tener varios campos, y
  el campo no deja dudas.
- El campo tiene que salir de la forma principal (`unknown_field` si no) y el widget tiene que
  tener `data` (si no, `unknown_field` también). Un punto no vale en un parámetro de dataset:
  `not_allowed` en `…/params/tienda/kind`.
- Qué eventos traen un punto lo dice el tipo (tarea 4). Un `pass` con punto en un evento que no lo
  trae se rechaza con el registro.

**5. `options` de hasta 16 niveles, sin perder el tope del costo.**

- Cada nivel es una definición con nombre en `$defs` (`pageOptionLevel0` a `pageOptionLevel15`). La
  copia congelada crece con los niveles y no con su potencia. Escrito en línea, cada nivel repetía
  dos veces el de abajo, y 16 niveles no cabían.
- El tope sigue en el esquema, y lo dice también `scanDocument` como `too_deep` con
  `params.maximum: 16`, una sola vez por causa, en la ruta del primer nivel que sobra.
- Lo que protege el costo es el tamaño (1 MiB), los niveles y las listas de hasta 500. Al medirlo
  apareció que el costo dependía de cómo fallara el documento, y no del tope. Con 16 niveles
  empeoraba: un documento de 1 MiB con un problema al fondo de cada cadena tardaba 4 s. Y uno con
  125.000 claves inválidas podía hacer caer `validatePage` con `RangeError`, también con seis
  niveles: pasó en una de dos corridas con el código de la ronda anterior, y pasa siempre con la
  prueba que lo cuida si se quitan los dos arreglos.
  - La causa: cuando un valor falla adentro, Zod junta los problemas de todas las ramas de cada
    nivel de arriba, y `problemsFromZod` los agregaba con `push(...lista)`.
  - El arreglo: `optionProblems` revisa a mano, en una pasada, las mismas reglas del esquema para
    `options`. Zod solo ve las opciones que pasaron, y las que no llegan vacías, con las mismas
    rutas para lo demás.
  - El `push` ya no extiende la lista.
  - En la unión de cada nivel, las listas y los objetos van primero: un valor válido calza en la
    primera rama.
- Una prueba compara la revisión a mano con el esquema, valor por valor, en 26 valores en los dos
  lados de cada regla («las opciones se revisan igual que el esquema»).
- Inválido: 17 niveles dan `too_deep` en `/widgets/3/options/a/…/a`, con 16 `a`.

**6. Dos widgets en la misma caja con visibilidad opuesta no dan `overlap`.** Se decide sin evaluar
nada, con una semántica de `visibleWhen` que las tareas 9 y 10 tienen que cumplir:

- vacío es null, la lista vacía o el texto vacío; `variable_set` es lo contrario de `variable_empty`;
- `variable_in` se cumple si el valor es igual a uno de `values` (mismo tipo JSON y mismo valor) o,
  con una variable de tipo `list`, si alguno de sus elementos lo es;
- `variable_not_in` es lo contrario de `variable_in`.
- la comparación no convierte tipos (`1` no es `"1"`), y un texto de solo espacios no está vacío;
- con una variable que no es de tipo `list`, un valor que llega como lista no cumple ningún
  `variable_in`: no se miran sus elementos (precisión de la segunda revisión; el cuarto caso
  depende de ella).

Con esa semántica se sabe que dos widgets son opuestos, para cualquier valor de la variable,
también uno mal tipado que llegue por la dirección web, cuando sobre una misma variable declarada:

1. uno pide `variable_set` y el otro `variable_empty`;
2. uno pide `variable_empty` y el otro un `variable_in` sin null ni texto vacío;
3. uno pide un `variable_in` cuyos valores están todos en los `variable_not_in` del otro, juntos;
4. la variable no es una lista, y no hay un valor común a todos los `variable_in` de los dos.

No se sabe, y se tratan como si pudieran verse juntos:

- los grupos, porque una persona puede estar en varios;
- variables distintas, aunque estén ligadas;
- dos `variable_not_in`;
- una variable de lista en dos `variable_in`;
- un `variable_in` con null o texto vacío contra `variable_empty`;
- un widget sin condiciones.

Pruebas: ocho pares opuestos que validan y ocho que siguen dando `overlap`. Una más con tres widgets:
el primer cruce es opuesto y el segundo no, y se dice el segundo. Cada widget se resume una vez
por variable y cada par se decide una vez, así que 200 widgets en la misma caja cuestan menos de
0,2 s.

### Lo que cambió además de las seis

- `set_variable.from` es un campo del punto, no una ranura (punto 4).
- `field` es el décimo tipo de variable, y el único sin null.
- `options` se revisa antes del esquema (`optionProblems`, punto 5). Si alguna opción no pasa, las
  reglas cruzadas esperan, como con cualquier estructura rota. La unión de cada nivel cambió de
  orden en la copia congelada.
- `documents-problems.ts`, común a todos los documentos, cambia en tres cosas:
  - un número que no es finito (`Infinity`, `NaN`) se dice `received: "non_finite_number"`;
  - `jsonTypeName` se exporta;
  - `problemsFromZod` ya no usa `push(...lista)`.
- Una fecha va del año 1 al 9999, sin `Date`.
- `optionProblems`, como `checkPage`, lee el documento con las rutas de la v1. Quien escriba la
  versión 2 tiene que darle las rutas de cada versión, o correrla sobre la forma de la suya.

### Los menores del informe

- **K10, año menor que 100.** `0099-01-01` daba `invalid_date`, porque `Date.UTC` lee esos años
  como 19xx. Ahora la fecha se revisa sin `Date`, del año 1 al 9999. El año 0 no existe en
  Postgres, adonde llega la fecha como parámetro, y da `invalid_date`. `isRealDate` de
  `datasets.ts` tiene el mismo defecto y queda pendiente, fuera de esta tarea.
- **K10, dos errores por una causa.** 40 niveles en `options` daban `wrong_type` en el nivel 7 y
  `too_deep` en el 32. Ahora dan un solo `too_deep`, en el nivel 17.
- **K8.** `pass` tenía tope ninguno. Ahora tiene 50 (`too_many`), como las variables.
- **K9.** `Infinity` (JSON `1e999`) decía «esperaba number, recibió number». Ahora dice
  `received: "non_finite_number"`, y lo mismo `NaN`.
- **K6b.** El comentario y el ADR decían 400 caracteres y el marcado usaba 500. Ahora usa 400, y
  una prueba mira los dos lados del borde.
- **K6a.** El bloque `compuerta` va en el cuerpo con lo que la compuerta pida declarar.
  Las pruebas de la tira de espacios siguen dando rojo solo por el plazo del corredor: es una
  prueba de que no vuelve atrás, y no hay otra forma de verlo sin medir el tiempo.

### Frases del «Resumen aprobado» que ya no valen

- «en nueve tipos»: son diez, con `field`.
- «`data`: `dataset`, `params`, `shape`, `slots` y `compare`»: más `extra`.
- «aquí solo JSON llano, de hasta seis niveles»: son 16.
- «más de 32 niveles (`too_deep`)»: y más de 16 dentro de `options`.
- «Las reglas cruzadas corren solo si la estructura pasó»: también las opciones.
- «Reserva: … No está arreglado ni diseñado»: está cubierta aquí.

### Resumen para aprobar: lo nuevo

Se suma al «Resumen aprobado», que sigue valiendo en lo demás:

- **Variables.** Diez tipos. `field` lleva `choices` (`{ field, label? }`, hasta 50) y un `default`
  que es uno de ellos, nunca null.
- **`data`.** Las medidas pueden ser `count_rows`, sin `field`. `slots` y `sort` aceptan una
  variable de campo, y sus candidatos tienen que salir de la forma. `extra` nombra hasta 10 formas
  más del mismo dataset, cada una `{ shape, slots, compare? }`, sin herencia.
- **Interacciones.** El punto elegido es `{ kind: "point", field }`, en `set_variable.from` y en
  `pass` (hasta 50 valores).
- **`options`.** Hasta 16 niveles, revisadas a mano antes del esquema con sus mismas reglas.
- **Visibilidad.** La semántica de `visibleWhen` está escrita arriba. Dos widgets del mismo lugar
  pueden ocupar la misma caja solo en los cuatro casos en que se sabe que son opuestos.
- **Abierto a la tarea 4.** Qué formas adicionales acepta cada tipo y con qué ranuras, y qué
  eventos traen un punto.

### Costo, medido

Con `pnpm exec tsx`, sobre la punta de esta ronda: mediana y máximo de 5 corridas de `validatePage`,
todo bajo 1 MiB. Antes, con el código de la ronda anterior (`770fddc`), los tres primeros tardaban
0,9 a 1,1 s, 2,2 a 2,5 s y 1,7 a 2,4 s; con claves malas en `options`, a veces caía.

| Documento                                           | Tamaño | Mediana | Máximo |
| --------------------------------------------------- | ------ | ------- | ------ |
| `options`: cadenas de 16 niveles, válidas           | 977 KB | 356 ms  | 382 ms |
| `options`: cadenas con una lista de más             | 977 KB | 160 ms  | 182 ms |
| `options`: clave mala al fondo de cada cadena       | 977 KB | 30 ms   | 60 ms  |
| `options`: 125.000 claves malas                     | 978 KB | 46 ms   | 53 ms  |
| `options`: 110.000 objetos `{x:1}`, válidos         | 978 KB | 304 ms  | 315 ms |
| 90.000 variables que no son objeto                  | 959 KB | 214 ms  | 252 ms |
| 25.000 ranuras con una variable mal escrita         | 968 KB | 202 ms  | 240 ms |
| 6.000 formas adicionales que fallan                 | 986 KB | 68 ms   | 87 ms  |
| Visibilidad: 200 widgets en la misma caja, opuestos | 424 KB | 159 ms  | 167 ms |

Ninguna prueba lo afirma con un reloj; lo que sí se prueba es que 125.000 claves malas ya no hacen
caer la validación.

**El peor caso encontrado dentro de los topes tarda de 1,3 a 1,6 s** (segunda revisión). Son 40
widgets, cada uno con 11 formas de 20 ranuras de 50 números: 953 KB, con todos los mapas y las
listas dentro de su tope. Tardó 1,26 s de mediana y 1,29 s de máximo en una tanda de 3 corridas, y
1,27, 1,48 y 1,56 s en otra, las dos dentro del turno. No cae y se rechaza con sus 100 problemas,
pero junta 440.000 para devolver 100. Los documentos de la tabla tardan 0,36 s o menos; este no
estaba en ella. Se repite desde la raíz del repo con:

```sh
pnpm --filter @mixto/core exec tsx -e '
const { validatePage } = require("./src/page-document.ts");
const d = JSON.parse(require("node:fs").readFileSync("fixtures/page/v1-five-widgets.json", "utf8"));
const slots = () =>
  Object.fromEntries(Array.from({ length: 20 }, (_, i) => ["s" + i, Array(50).fill(1)]));
const extra = () =>
  Object.fromEntries(Array.from({ length: 10 }, (_, k) => ["e" + k, { shape: {}, slots: slots() }]));
const w = d.widgets[1];
d.widgets = Array.from({ length: 40 }, (_, i) => ({
  ...w,
  id: "w" + i,
  data: { ...w.data, slots: slots(), extra: extra() },
}));
for (let n = 0; n < 3; n += 1) {
  const t = performance.now();
  const r = validatePage(d);
  const ms = Math.round(performance.now() - t);
  console.log(JSON.stringify(d).length, "bytes,", ms, "ms,", r.ok ? "ok" : r.problems.length);
}'
```

El arreglo queda como issue de mantenimiento, sin tocar el código en esta tarea: que
`problemsFromZod` pare de convertir al llegar al tope de problemas. No acota lo que Zod junta
antes; si eso no alcanza, lo siguiente es validar cada widget por separado y parar al pasar de 100.

### Rojo sin el arreglo

Quitado uno a uno, con `pnpm --filter @mixto/core exec vitest run src/page-document.test.ts
src/documents-problems.test.ts src/documents.contract.test.ts`:

| Sin                                                | Fallan      |
| -------------------------------------------------- | ----------- |
| la revisión de las formas adicionales              | 2           |
| el tope de formas adicionales                      | 1           |
| `count_rows` (el esquema de medida anterior)       | 5           |
| la revisión de los candidatos contra la forma      | 2           |
| el valor por defecto entre los candidatos          | 1           |
| la revisión del campo del punto                    | 3           |
| los 16 niveles (con 6)                             | 3           |
| apartar las opciones que no pasan (Zod las ve)     | 20          |
| que la revisión a mano diga la profundidad         | 2           |
| mirar la visibilidad en los cruces                 | 10          |
| cada uno de los cuatro casos opuestos              | 3, 1, 3 y 3 |
| que el cuarto caso no valga con listas             | 1           |
| la fecha sin `Date` (K10)                          | 1           |
| el tope de `pass` (K8)                             | 1           |
| `non_finite_number` (K9)                           | 2           |
| los 400 caracteres del marcado (K6b)               | 1           |
| apartar las opciones y el `push` sin extender: cae | 20          |

## Segunda revisión

Revisó Fable 5.2 con esfuerzo alto, el 2026-11-25, sobre `5466e90`: solo lo que cambió desde la
primera revisión (`git diff a9c84e1`). **Veredicto del resumen nuevo: aprobado con cambios.** Los
cambios son las cuatro reglas de abajo; las tres primeras están hechas en esta ronda y la cuarta es
una frase de la semántica de `visibleWhen`. El resumen que vale es el «Resumen aprobado» más
«Resumen para aprobar: lo nuevo», con estas reglas.

### Cambios de la revisión

**Grave, de la fase: `validatePage` caía con un documento inválido de menos de 1 MiB.** Un
documento inválido tiene que devolver la ruta y la razón de cada error, y estos lanzaban
`RangeError`:

- una variable de lista con 150.000 listas vacías en `default` (con 120.000 no caía);
- un widget con 9.000 ranuras de 50 números cada una.

La ronda anterior había visto esa caída dentro de `options` y la arregló ahí (`optionProblems`). La
causa seguía en el resto del documento: Zod agrega los problemas de cada valor de un mapa y de cada
elemento de una lista con `push(...lista)`, y con más de unos 125.000 en una sola parte pasa el
tope de argumentos. Llegaba ahí todo lo que el esquema dejaba crecer sin tope: los mapas, que en
Zod no pueden decir cuántas claves admiten (su tope se revisaba después, en `checkPage`), y la
lista por defecto de una variable, que no tenía máximo. Una lista con máximo no tiene el problema:
Zod la rechaza por su largo antes de mirar un solo elemento.

Reglas, hechas:

1. **Los mapas se acotan antes del esquema.** `mapProblems` revisa las claves de `datasets` (50),
   `variables` (50), `data.params` (50), `slots` (20, también en cada forma adicional),
   `data.extra` (10) y `pass` (50). El que pasa da `too_many` en su ruta, con el mismo `maximum`
   que antes, y llega vacío al esquema: lo de adentro no se mira. Como con las opciones, las reglas
   cruzadas esperan (con un mapa vaciado inventarían problemas, por ejemplo un dataset que falta).
   Esos topes salieron de `checkPage`: viven en un solo lugar. `options` (100 claves) sigue en
   `checkPage`, porque su contenido ya lo acota `optionProblems`.
2. **El valor por defecto de una variable de lista admite hasta 100 elementos**, como la lista de un
   filtro. Es el único cambio de la copia congelada `page.v1.json` (`maxItems: 100`).
3. **Si el esquema no puede juntar los problemas, el documento se rechaza y no cae.**
   `checkDocumentStructure` atrapa ese `RangeError` y responde `too_many_problems` con
   `shown: 0`, sin ruta. Vale para todos los documentos que usen `documents-problems.ts`.
4. **Semántica de `visibleWhen`:** las dos frases agregadas en el punto 6 (sin conversión de tipos,
   y una lista en una variable que no es de lista no cumple ningún `variable_in`).

Lo que se supone: con todos los mapas y las listas dentro de su tope, lo que un widget puede juntar
cabe en una llamada. Son a lo más unos 75.000 problemas (11 formas con 50 filtros de 100 valores y
20 ranuras de 50 campos): es una cuenta sobre el esquema, estimada y no medida. El margen depende
de la pila del proceso, que no es nuestra. Además, el documento de 440.000 problemas repartidos en
40 widgets no cayó porque Zod junta los de un objeto por su camino compilado, sin `push(...lista)`;
donde Zod no compile (un entorno que no permita `eval`), la cota es el documento entero. En los dos
casos, si falla pasa lo de la regla 3: el documento, que es inválido, se rechaza con
`too_many_problems`. Nunca se guarda ni se pierde nada.

Pruebas, en rojo sin el arreglo: «muchos problemas en una sola parte no hacen caer la validación»
(`page-document.test.ts`, 9 casos) y «un documento con más problemas de los que el esquema puede
juntar» (`documents-problems.test.ts`). Con el código de `5466e90` fallan 10, tres de ellas con
`RangeError`; sin la regla 3 sola, falla 1. La prueba que existía («125.000 claves inválidas no
hacen caer la validación») no lo atajó porque armaba el caso solo dentro de `options`.

La tabla «Rojo sin el arreglo» cambia en dos filas con esta ronda. Sin el tope de `pass` (K8)
fallan 2 y no 1 (medido). Los topes de formas adicionales, ranuras, parámetros, datasets y
variables ya no están en `checkPage` sino en `mapProblems`, y cada uno tiene una prueba más; esas
filas no se midieron de nuevo. Las demás filas de los menores se repitieron y coinciden: K10, 1;
K9, 2; K6b, 1.

### Lo que se juzgó y se sostiene

- **Las seis** dejan nombrar lo que pedía la reserva, y ninguna mete en el documento algo del
  contrato de widget: qué nombres de `extra` acepta cada tipo, con qué ranuras, y qué eventos traen
  un punto quedan en la tarea 4.
- **`set_variable.from` como punto.** Se pierde una sola cosa que la ranura decía: «el campo que
  esté en esa ranura». Importa cuando la ranura lleva una variable de campo: el punto nombra un
  campo fijo. Hoy no hace falta (la selección cruzada pasa una dimensión, y las variables de campo
  no valen en `groupBy`); la tercera tanda, con el cambio de desglose, va a necesitar que
  `point.field` acepte una variable de campo. Es un campo opcional más en la versión 2 ya prevista.
- **Los cuatro casos de visibilidad opuesta** son correctos con la semántica escrita. Es por
  lectura del código, caso por caso, y sin una prueba ejecutable que evalúe la semántica: no se
  encontró un par que el validador declare opuesto y que pueda verse a la vez, tampoco con valores
  mal tipados, con listas ni con varias condiciones sobre la misma variable. El tercero vale
  también con listas; el cuarto no, y el código lo excluye.
- **Las dos revisiones de `options`.** Es el camino correcto mientras el esquema sea de Zod: la
  causa del costo es cómo Zod junta los problemas de una unión anidada, y no se puede quitar desde
  afuera. Las dos salen ya de las mismas constantes (largo del texto, largo de la lista, patrón de
  la clave, niveles); lo único escrito dos veces es qué tipos valen. Con valores de JSON no se
  encontró ninguno donde digan distinto. Lo que se encontró está en «Menores».
- **`documents-problems.ts`.** Hoy solo lo usa la página (`checkDocumentStructure` y
  `problemsFromZod` no tienen otro llamador): ningún otro documento cambia de conducta, y
  `non_finite_number` no pide nada en ellos.
- **La copia congelada** dice lo mismo que el código (la prueba de contrato pasa), y cada menor de
  la primera revisión da rojo sin su arreglo.

### Menores, sin arreglar (van al informe de la revisión)

Las clases son las de la tabla del registro interno.

- **K8, el costo con muchos problemas dentro de los topes.** Con 40 widgets, cada uno con 11
  formas de 20 ranuras de 50 números (953 KB), `validatePage` tarda de 1,3 a 1,6 s: la lista de
  problemas crece sin tope mientras se junta. El detalle, el comando para repetirlo y el arreglo
  que queda como issue de mantenimiento están en «Costo, medido».
- **K10, `isRealDate` de `datasets.ts`.** Tendría el defecto de los años menores que 100, según el
  constructor. La revisión no lo comprobó: está fuera de los archivos de la tarea.
- **K13, valores que no son JSON en `options`.** Son dos copias de la misma regla. Con un objeto de prototipo heredado
  (`Object.create({ x: 1 })`), la revisión a mano lo rechaza (`wrong_type`, «esperaba object,
  recibió object») y el esquema lo acepta. Con una lista con un hueco (`[1, , 3]`) es al revés, y
  la rechaza el esquema. Ninguno sale de `JSON.parse`, y la prueba que compara las dos revisiones
  no los tiene.

Medido después del arreglo, dentro del turno: la lista por defecto con 340.000 elementos malos,
14 ms; el widget con 9.000 ranuras, 16 ms; 200 widgets en la misma caja con 10 condiciones de 100
valores cada uno, opuestos de a pares (785 KB), 227 ms de mediana y 250 ms de máximo. La revisión
de cruces es cuadrática en los widgets de un lugar, y el tope de 200 la acota.

## Nota del 2026-11-25: lo que la tarea 4 tomó

Lo que este ADR deja a la tarea 4 (opciones de cada tipo, que el tipo y su versión existan,
ranuras, `extra`, eventos con punto, áreas y conversión) lo fija el ADR 0157. La página se revisa
contra los tipos con `validatePageWidgets` (`packages/widgets`), que corre `validatePage` primero.
Para eso `page-document.ts` exporta, sin cambiar su conducta, `PAGE_MAX_SLOTS`,
`PAGE_MAX_EXTRA_RESULTS`, `PAGE_SLOT_MAX_FIELDS`, `PAGE_FIELD_ROLES` y `shapeFieldRoles`.

## Nota del 2026-11-26: lo que la tarea 5 tomó

Lo que este ADR deja a «Al guardar (tarea 5)» lo fija el ADR 0159: qué se guarda, qué no se publica
y qué referencias se revisan contra el espacio.

**Nota del 2026-11-26 (tarea 6, ADR 0160).** El motor de forma ya existe. El documento v1 no
cambió. Qué hace cada operación, en qué orden y con qué tipos está en el ADR 0160, que además dice
formas que la v1 deja escribir y el motor no puede aplicar: `limit.rest` sin `groupBy` ni
`measures`, un `sort` por un acumulado y un calculado que nombra a otro posterior. Su arreglo va en
`validatePage`, en otro cambio.

**Nota del 2026-11-26 (arreglo, ADR 0167).** La forma de un problema y la lista de razones
no cambiaron. Cambió la traducción de los topes: un entero fuera del rango seguro es `too_large` o
`too_small`, dos topes del mismo lado en un campo dan un solo problema con el que más aprieta, y un
tope de un origen sin razón propia sale `invalid`.

## Nota del 2026-11-26: lo que la tarea 7 tomó

`compare` se aplica como está escrito aquí, sin cambiar el documento. La regla con nombre ya existe
(ADR 0162). Dos cosas que el esquema no dice y que se cumplen al pedir los datos: el valor de una
variable de comparación solo puede nombrar una regla que la página ya nombra, y la dimensión de fecha
que se desplaza es la única del resultado.

## Nota del 2026-11-26: lo que la tarea 10 tomó

Las variables en la dirección web, `remember`, la semántica de `visibleWhen` con valores de afuera
y la forma de un valor las fija el ADR 0178. El documento v1 no cambió; `page-document.ts` exporta
además, sin cambiar su conducta, `checkVariable`, `isStorableText`, `nameSchema` y los esquemas de
los valores de fecha, rango y comparación.
