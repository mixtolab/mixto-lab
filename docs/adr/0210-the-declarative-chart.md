# 0210. El gráfico declarativo: una gramática cerrada que se compila a la capa

Fecha: 2026-11-29. Estado: aceptada, revisada (26-dic-2026). El equipo confirmó el 26-dic-2026 la
gramática propia, sin Vega-Lite. Tarea 16 de F2. No
cambia la capa de gráficos (`packages/charts`), ni el contrato de widget, ni el documento de
página. Suma el paquete `packages/widget-declarative-chart` y sus claves de idioma.

## Qué hay que resolver

El gráfico declarativo es la puerta por donde una persona o un agente escribe un gráfico que el
catálogo no trae. Lo que escriba no puede ejecutar código, cargar nada de fuera, pedirle funciones
a la librería (formateadores, `rich`, plantillas), ni saltarse el tema, la función de formato única
o los topes de tamaño. Una especificación inválida o peligrosa se rechaza con un error que dice qué
campo y por qué.

El ADR 0137 dejó abierta la gramática ("se toma cuando se construya"; Vega-Lite era la candidata).
Se toma aquí.

## Decisión

### 1. La especificación son las opciones del widget, con un esquema cerrado

No es una opción de la librería ni Vega-Lite. Es un objeto estricto de Zod, llano como pide el
ADR 0157, en las `options` del widget `declarative-chart`:

| Opción                                                   | Qué es                                                                                                     |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `layers`                                                 | Una capa por cada columna de la ranura `values`, en su orden. De una a seis.                               |
| capa                                                     | `{ kind: "line" }`, `{ kind: "area", stack }` o `{ kind: "bar", stack }`, cada una con su `name`.          |
| `stack`                                                  | El nombre de una pila (la forma de los nombres de página) o `null`. Solo en área y barras.                 |
| `format`, `decimals`, `abbreviate`                       | La forma del eje de valores, con las listas de la función única (`FORM_FIELDS`).                           |
| `references`, `valueBands`, `periodBands`, `annotations` | Las marcas de los widgets de series (`MARK_OPTIONS`, ADR 0192), con las referencias más estrictas (abajo). |

Cada lista tiene su tope (seis capas, seis marcas por clase, nombres de hasta 60 caracteres), y
ningún campo lleva una dirección, un color, una letra, una función ni una plantilla: no hay dónde
escribirlos.

**Las referencias son más estrictas que en los widgets de series.** Ahí una línea de valor
escrito sin número se acepta y no dibuja nada, y un número junto a un cálculo se ignora. Aquí las
dos se rechazan al guardar: `kind` se escribe siempre, `value` es obligatorio si es `value` y no
existe si es `average`, `median`, `min` o `max`. Los widgets de series no cambian: su esquema ya
tiene páginas guardadas y apretarlo pide una versión nueva con conversión.

**Los nombres son texto libre.** Un nombre, una pila o una marca que se llame como una clave de
`Object.prototype` (`__proto__`, `constructor`) se guarda y se dibuja como cualquier otro. La
causa se cerró en la capa de gráficos (ADR 0218), que también da a cada serie su color por su
lugar; este esquema no veta textos.

**Lo que no es opción, por la base del ADR 0198.** Las reglas de los gráficos de la base
(`docs/brand/rediseno/sistema.html`) dicen «un solo eje vertical por gráfico» y «con dos series o
más siempre hay leyenda». Por eso no hay segundo eje ni una opción para apagar la leyenda: una
especificación que los pida se rechaza como cualquier clave que no existe. El grosor de la línea,
el ancho de la barra, sus esquinas y el aire entre barras son de la capa y del tema, no de la
especificación.

**Por qué no la opción de la librería.** `checkChartOption` es una lista de lo que no se acepta:
cuida que un widget del catálogo no se salte el tema por descuido, no resiste a quien escribe para
romperla. Con los módulos que hoy registra la capa, una opción escrita por un agente todavía
podría, por ejemplo, poner `link` en un dato de un árbol de rectángulos con `nodeClick: "link"`, y
la librería abre esa dirección en una ventana (también una `javascript:`); o mandar listas sin
tope. Cerrar eso en la capa sería otra lista de lo prohibido que crece con cada versión de la
librería. Además, el contrato no deja guardar una opción así: un esquema de opciones no admite
`z.unknown()` (ADR 0157).

**Por qué no Vega-Lite.** Sería una segunda librería y una segunda puerta al dibujo, sin el tema,
la función única ni las pruebas de la capa. Compila expresiones con `Function`, que la política de
contenido de la app prohíbe; con `vega-interpreter` la cumple, pero en la prueba del ADR 0137
dibujó 50.000 puntos en 283 ms contra 67 ms de ECharts.

### 2. Una sola puerta al dibujo

La especificación se compila a un `SeriesPlan` y de ahí a una `ChartOption` con `seriesOption`, la
misma pieza de los widgets de series (`@mixto/widgets-kit/series`). Se dibuja con `WidgetChart`,
que pasa por `drawableOption` y `checkChartOption`. El widget no escribe ninguna clave de la
librería: lo que la capa no acepta tampoco llega por aquí, y lo que la capa promete (tema, forma
única, marcas declaradas) vale igual.

### 3. Dos momentos de rechazo

- **Al guardar la página.** El esquema rechaza todo lo que se ve sin datos: una clave que no
  existe (`formatter`, `rich`, `color`, `link`, `series`, cualquier clave de la librería), un tipo
  equivocado, un valor fuera de su lista, un texto o una lista sobre su tope, una pila en una
  línea. El error es el del documento de página (ADR 0151): la ruta en JSON Pointer y una razón de
  una lista cerrada, igual para una persona que para un agente. La pantalla la traduce por sus
  claves de idioma. Como todo problema de las opciones de un widget (ADR 0157 y 0159), el
  borrador se guarda con el problema en su revisión y no se puede publicar: publicar se niega con
  `page_not_publishable` y el mismo problema, así que nunca llega al visor. Lo prueba el recorrido
  `apps/web/e2e/declarativo.spec.ts`.
- **Al dibujar.** Lo que depende de varias opciones o de las columnas que llegaron: que haya una
  capa por cada columna de la ranura, que cada anotación nombre una capa que existe y que una pila
  junte capas de una sola clase. La celda lo dice con el estado de error del catálogo (D5,
  `DataState`), en es y en, con el campo y el porqué, y no dibuja nada. Si aun así la capa
  rechazara la opción compilada (sería un defecto de este widget), la celda nombra la ruta que
  rechazó.

**Lo que queda pendiente, sin parche.** Las reglas del segundo momento se podrían revisar al
guardar, porque las columnas de cada ranura están en el documento (`data.slots`). El contrato de
widget (tarea 4) no tiene dónde declarar una revisión de varias opciones, y sumarla es cambiar un
contrato aprobado: es decisión del equipo. Mientras, el error llega al dibujar.

### 4. Qué no trae la versión 1

Un eje de categorías o de tiempo y uno de valores, con líneas, áreas y barras. No trae barras de
lado, proyección, dona, dispersión ni los demás módulos de la capa: el catálogo ya los tiene, y
cada uno entra después como versión nueva del tipo, con su conversión, sin tocar lo guardado.

## Cómo se comprueba

- `packages/widget-declarative-chart/src/spec.test.ts`: cada forma peligrosa (función, plantilla,
  `formatter`, `rich`, color, letra, imagen, dirección, `link`, la opción de la librería entera,
  claves de `__proto__`, listas y textos sobre su tope, números no finitos) se rechaza con su ruta
  y su razón, contra el esquema que arma el registro desde la copia congelada.
- `compile.test.ts`: lo que el esquema acepta compila a una opción que `checkChartOption` acepta, y
  las reglas del dibujo dan su error.
- `component.test.tsx`: la celda dibuja el gráfico o el error, en es y en.
- `hostile-names.test.ts`: cada clave de `Object.prototype` como nombre, pila, marca, columna y
  categoría pasa por el esquema, la lectura y la compilación sin cambiar nada global.
- `apps/web/e2e/declarativo.spec.ts`: en la app, un nombre `__proto__` se dibuja y la pestaña queda
  igual. Sin los parches del ADR 0218 este caso cae.
- `widget.test.ts`: la suite del contrato de widget.

**Que caen si se afloja (medido el 29-nov-2026).** Con la capa de barras como objeto que deja
pasar claves, cae la suite del contrato y `spec.test.ts` no carga (el registro rechaza el esquema).
Con el nombre sin tope caen dos casos de `spec.test.ts`, uno de ellos la guarda de fondo. Sin la
revisión de las pilas caen sus dos casos de `compile.test.ts`.

## Cambios de la revisión (26-dic-2026)

- **`pnpm lint` fallaba** en la punta revisada: faltaba el formato de la tabla de arriba y de la
  bitácora. Se aplicó; no cambia ningún texto.
- **El motivo contra Vega-Lite estaba incompleto:** decía que la política de contenido la prohíbe,
  y el ADR 0137 midió que con `vega-interpreter` la cumple. Queda corregido arriba.
- **Decidido por el equipo (26-dic-2026):** se queda la gramática propia y Vega-Lite no entra, aunque
  las decisiones cerradas del proyecto lo nombraban. Si algún día se quiere, entra como otro tipo
  de widget o como versión nueva de este, con su conversión.
- El código no cambió. Ninguna de las pruebas rotas a propósito pasó (pila, relleno, leyenda, capa
  rara, pila inválida, topes, anotación y pila mezclada).
