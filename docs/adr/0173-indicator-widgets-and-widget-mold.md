# 0173. Los widgets de indicadores y el molde para sumar un widget

Fecha: 2026-11-26. Estado: aceptada, revisada. Tarea 12 de F2 (N3). No toca rutas
sensibles (`packages/widget-*/src/` no está en `docs/templates/sensitive-routes.md`; el cambio es
nuevo en `packages/`, en `apps/web/messages/` y en `apps/web/e2e/`). Depende de la tarea 9 (ADR 0166).

## Qué faltaba

El contrato (0157) y el visor (0166) existían, pero ningún widget de verdad. Esta tarea trae los
primeros tres, los de indicadores de la primera tanda del catálogo: **tarjeta de indicador**,
**fila de indicadores** y **medidor contra meta**. Son además el molde: los widgets de las tareas
13 a 18 copian cómo se arma el paquete, cómo se diseña y qué se deja editar. La receta y las
reglas de diseño están al final, en «Para las tareas que siguen».

## Decisión

### 1. Tres paquetes, un tipo cada uno (nombres propuestos)

| Paquete                      | Tipo         | Qué dibuja                                                                                     |
| ---------------------------- | ------------ | ---------------------------------------------------------------------------------------------- |
| `packages/widget-kpi-card`   | `kpi-card`   | Una cifra, su variación frente a otra medida, cuánto lleva de su meta y un minigráfico.        |
| `packages/widget-kpi-row`    | `kpi-row`    | Hasta 6 indicadores lado a lado, cada uno con su nombre, su cifra y su variación.              |
| `packages/widget-goal-gauge` | `goal-gauge` | Una media circunferencia que se llena hasta el valor sobre su meta, con el porcentaje adentro. |

Un widget no depende de otro (regla de `check-deps`, ADR 0166), así que lo que los tres comparten
se **copia** y una prueba compara las copias (punto 9).

### 2. Qué datos piden (ranuras)

| Tipo         | Ranuras                                                                             | Forma adicional                                        |
| ------------ | ----------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `kpi-card`   | `value` (1 medida), `against` (0 a 1 medida), `goal` (0 a 1 medida)                 | `trend` (opcional): `axis` (fecha) y `values` (medida) |
| `kpi-row`    | `values` (1 a 6 medidas), `against` (0 a 6 medidas, en el mismo orden que `values`) | —                                                      |
| `goal-gauge` | `value` (1 medida), `goal` (0 a 1 medida)                                           | —                                                      |

Todas leen la **primera fila** del resultado: son indicadores de un solo valor.

### 3. El diseño: la maqueta Tinta manda (ADR 0146 y 0149)

La vara es la página de la maqueta aprobada (`docs/brand/mockup/tinta.html`, vista `pagina`) y
sus valores (`packages/core/fixtures/theme/tinta-values.md`). Lo que se tomó de ahí, y con qué clase del tema:

- **La cifra** (`figure.tsx`): paso `display` (40/44) desde tableta y `displaySmall` (32/36) en
  teléfono, en peso `figure` (300). Su **unidad** (lo que la función de formato escribe después del
  último dígito: `M`, `%`, la moneda que va detrás) va en `subtitle`, peso `regular`, pegada a la
  cifra. El texto sigue siendo el de la función de formato, entero: solo se le da otro tamaño a su
  cola. Un valor que no se pudo escribir («Sin valor») no va como cifra: va en `subtitle`, apagado.
- **La variación** (`delta.tsx`): una flecha y el porcentaje en peso `emphasis`, del color de su
  tono (`success`, `danger`, o `foreground` si no hay bueno ni malo), **sin caja**; al lado, en
  `caption` apagado, contra qué se compara («vs 176.940»). Qué es subir y qué tono le toca lo
  deciden `deltaDirection` y `deltaTone` de `@mixto/ui`, los mismos de su insignia. La insignia
  `DeltaBadge` (una píldora con borde) **no se usa**: la maqueta dibuja la variación como texto.
- **El minigráfico**: línea de 1 px (`--mx-border-thin`) en `mutedForeground` y un punto final de
  5 px de diámetro en el color de acento (`chart1` de fábrica), sin área. La maqueta dice 1,25 px;
  el tema solo tiene 1 y 2, y se usó 1.
- **La fila**: como la franja de indicadores de la maqueta: el nombre en `body` apagado, la cifra,
  la variación, y **una línea de 1 px en `border` entre un indicador y el siguiente**. Si no caben
  lado a lado se parten en renglones (columnas de al menos 10 rem, la medida de la maqueta) y la
  línea queda solo entre los que comparten renglón.
- **El medidor** no está en la maqueta. Se diseñó con sus mismas reglas: el fondo del arco es una
  línea de 2 px (`--mx-border-thick`) en `border`; el avance, un trazo de 5 px (`--spacing`) en el
  color de acento, que pasa a `success` cuando la meta se cumple; **el porcentaje cumplido va
  adentro del arco**, como cifra, y debajo, en `caption`, el valor (en `emphasis`) y su meta
  («35,6 M de 47,5 M»). La cifra de adentro sigue al ancho de la celda (`title`, `displaySmall` o
  `display`) para caber siempre dentro del dibujo.
- **Nada flota.** El contenido va pegado arriba, en el orden en que se lee, sin repartirse por el
  alto. Si la celda es más alta, el minigráfico crece (hasta 100 px) y el resto queda en blanco
  abajo; el medidor, que es un dibujo simétrico, va centrado.
- **El tamaño recomendado es el que llena la celda.** Una fila de la grilla mide 100 px en el tema
  de fábrica (`GRID_ROW_STEPS` = 20 en `apps/web/src/lib/viewer/grid-css.ts`, por la unidad de
  espacio de 0,3125 rem del tema). La tarjeta y el medidor recomiendan **2 filas de alto** y 3
  columnas en escritorio, 4 en tableta y 6 en teléfono (de a dos, como la maqueta). La fila
  recomienda las 12 columnas y **1 fila de alto**: el alto de una celda es un mínimo (0166) y la
  celda crece hasta su contenido, que en la fila depende de cuántos indicadores trae y de en
  cuántos renglones se parten; así nunca queda hueco debajo. Antes los tres recomendaban 3 y 4
  filas y el contenido quedaba repartido en una celda vacía.

Las dos medidas que no salen del tema son de disposición, no de aspecto: el ancho mínimo de una
columna de la fila (`10rem`, el de la maqueta) y desde qué ancho de celda crece la cifra del
medidor (`10rem` y `@3xs`). No hay color, tamaño de letra, peso ni grosor escrito a mano
(`rules.test.ts` de cada paquete rechaza los colores).

### 4. La forma del valor, de fábrica

Todo número lo escribe la función de formato única (ADR 0164), con el idioma, la moneda y la zona
del espacio. Encima del ajuste de la columna del dataset, el widget decide:

- **Abreviado: solo desde un millón** (`abbreviate: "auto"`, `ABBREVIATE_FROM` en `numbers.ts`).
  `48.200.000` se escribe `48,2 M`; `182.430` se escribe entero. Por debajo del millón el número
  cabe en la tarjeta más angosta y se lee mejor entero (`182,4 mil` es más largo y dice menos). El
  valor de comparación y la meta siguen la misma regla, cada uno por su tamaño.
- **Decimales: los de la columna** (`decimals: null`) cuando el valor va entero. Abreviado, los de
  la columna no cuentan (son los de la unidad, no los del millón): a lo más uno, regla de la
  función de formato. Quien quiere otra cosa la fija en la opción, y esa sí vale abreviado (ver
  «Cambios de la revisión»).
- **Todo porcentaje que el widget calcula lleva un decimal fijo**: la variación (`+6,2 %`), el
  avance de la meta (`101,5 %`) y la cifra del medidor (`74,9 %`). Con cero decimales, un 99,6 %
  se leería «100 %» sin haber llegado.
- **Entre dos porcentajes, la variación va en puntos** (`−0,6 pp`), no como porcentaje de un
  porcentaje: de 24,4 % a 23,8 % «bajó 2,5 %» se lee como si la tasa fuera otra. Vale cuando la
  columna tiene forma de porcentaje o la opción `format` lo pide.
- En español, `1000` va sin punto y `10.000` con punto: es la regla de agrupación del idioma en
  `Intl` (`node -p "new Intl.NumberFormat('es').format(1000) + ' ' + new Intl.NumberFormat('es').format(10000)"`
  da `1000 10.000`), no un número que se saltó la función de formato.

### 5. Lo que la persona puede editar (opciones)

El panel de propiedades de F3 se arma solo desde el esquema de opciones, así que **lo que una
persona razonable querría cambiar es una opción**, con un valor de fábrica que ya se ve bien. Un
color se elige **dentro de la paleta del tema** (`chart1` a `chart6`), nunca libre.

**Tarjeta (`kpi-card`)**

| Opción       | Valores                                 | De fábrica | Por qué ese valor                                          |
| ------------ | --------------------------------------- | ---------- | ---------------------------------------------------------- |
| `format`     | `auto`, `number`, `percent`, `currency` | `auto`     | La forma ya se eligió una vez, en la columna del dataset.  |
| `decimals`   | 0 a 10, o vacío                         | vacío      | Lo mismo: los de la columna.                               |
| `abbreviate` | `auto`, `always`, `never`               | `auto`     | Punto 4: abrevia solo lo que no cabe entero.               |
| `goodWhen`   | `up`, `down`, `neither`                 | `up`       | La mayoría de los indicadores mejora al subir.             |
| `showChange` | sí / no                                 | sí         | Si la página trae con qué comparar, es para verlo.         |
| `showGoal`   | sí / no                                 | sí         | Ídem.                                                      |
| `showTrend`  | sí / no                                 | sí         | Ídem.                                                      |
| `accent`     | `chart1` a `chart6`                     | `chart1`   | Es el color de «la serie actual» en los gráficos de Tinta. |

**Fila (`kpi-row`)**

| Opción                  | Valores                                 | De fábrica | Por qué ese valor                                                   |
| ----------------------- | --------------------------------------- | ---------- | ------------------------------------------------------------------- |
| `indicators[].label`    | texto de hasta 60 letras                | vacío      | Vacío deja el nombre de la columna (que es un identificador).       |
| `indicators[].goodWhen` | `up`, `down`, `neither`                 | `up`       | Va por indicador: en una misma fila conviven ventas y devoluciones. |
| `indicators[].format`   | `auto`, `number`, `percent`, `currency` | `auto`     | Como en la tarjeta.                                                 |
| `indicators[].decimals` | 0 a 10, o vacío                         | vacío      | Como en la tarjeta.                                                 |
| `abbreviate`            | `auto`, `always`, `never`               | `auto`     | Una sola regla para la fila: se comparan entre sí.                  |
| `showChange`            | sí / no                                 | sí         | Como en la tarjeta.                                                 |
| `dividers`              | sí / no                                 | sí         | La línea entre indicadores es la de la maqueta.                     |

`indicators` va en el orden de la ranura `values`, hasta 6. Un indicador sin su ajuste usa los de
fábrica.

**Medidor (`goal-gauge`)**

| Opción             | Valores                                 | De fábrica | Por qué ese valor                                           |
| ------------------ | --------------------------------------- | ---------- | ----------------------------------------------------------- |
| `goal`             | un número, o vacío                      | vacío      | La meta de la ranura manda; esta es la de reserva.          |
| `format`           | `auto`, `number`, `percent`, `currency` | `auto`     | Como en la tarjeta (vale para el valor y la meta de abajo). |
| `decimals`         | 0 a 10, o vacío                         | vacío      | Como en la tarjeta.                                         |
| `abbreviate`       | `auto`, `always`, `never`               | `auto`     | Como en la tarjeta.                                         |
| `showValue`        | sí / no                                 | sí         | El porcentaje solo no dice de cuánto se habla.              |
| `accent`           | `chart1` a `chart6`                     | `chart1`   | Como en la tarjeta.                                         |
| `highlightReached` | sí / no                                 | sí         | Cumplir la meta es lo que el medidor está para mostrar.     |

Lo que **no** es opción, y por qué: los tamaños de letra, los pesos y los grosores (son del tema:
se cambian para todos a la vez); el orden de las partes (es la jerarquía del diseño); y los textos
fijos («vs», «de la meta»), que son de las claves de idioma.

### 6. La variación se compara contra otra medida, no contra un período (propuesta)

La comparación de período es la tarea 7, que todavía no está en main, y `WidgetData` no la trae
(0166, punto 3). Para no inventar su forma, los tres declaran `compare: false` y piden la medida de
comparación **como una ranura más** (`against`). El componente calcula la variación:
`(valor − base) / |base|`, o la diferencia en puntos entre dos porcentajes (punto 4).

- **Qué se supone:** que la base llega en el mismo resultado. Con base `0`, nula o que no es
  número, la variación no se inventa: se lee «Sin comparación» y el valor se muestra igual. Un
  valor nulo se escribe con el texto de la función de formato, nunca como cero.
- **Cuando llegue la tarea 7:** un tipo `kpi-card` versión 2 con `compare: true`, y su conversión
  de la 1 a la 2 con prueba. La versión 1 queda como está (la suite de contrato lo exige).

### 7. El dibujo no usa la capa de gráficos (propuesta)

El minigráfico y el arco son SVG dibujados por el componente, con clases del tema: ningún color
escrito y ningún atributo `style`, que la política de contenido bloquea (0058). La capa de gráficos
(0142) recibe el tema por un contexto de la app (`ChartThemeProvider`) que un paquete de widget no
puede importar, y trae la librería entera para dos trazos sin ejes, leyenda ni aviso. El SVG sigue
al tema sin recargar, porque cambia la variable CSS y no el código. Los dibujos se estiran a su
celda (`preserveAspectRatio="none"`) y sus trazos conservan el grosor (`vector-effect`); por eso el
punto final del minigráfico es un trazo casi sin largo con la punta redonda y no un `<circle>`, que
se deformaría.

### 8. Los textos, los estados y la accesibilidad

- **Textos.** Un widget declara `next-intl` (la misma versión que la app) y usa
  `useTranslations("widgets.<tipo>")`. Las claves están en `apps/web/messages/es.json` y `en.json`,
  bajo `widgets`: `widgets.shared` (lo que usan dos o más) y una por tipo. Los nombres del
  manifiesto y las etiquetas de las opciones van, como manda el contrato, en `{ es, en }` dentro de
  la definición. Las pruebas del widget leen los **archivos reales** de idiomas y fallan si falta
  una clave.
- **Estados.** Cargando, sin datos, error, sin permiso, incompleto y atrasado los pone el visor con
  el catálogo de D5 (0166, punto 5). El componente solo recibe datos que sirven. Lo que sí le toca:
  un valor que no se puede escribir y la falta de una meta (el medidor deja el arco vacío con el
  valor adentro y dice «Falta una meta mayor que cero.»).
- **Accesibilidad.** La dirección de la variación va con palabras (ocultas a la vista), no solo con
  color y flecha. El minigráfico es una imagen con descripción generada desde sus datos y trae su
  **tabla** de valores, oculta a la vista. El medidor trae un `<meter>` con nombre y el porcentaje;
  el arco y la cifra de adentro son solo para los ojos. La fila es una lista de definiciones.

### 9. Topes y lo que se repite

- **Puntos del minigráfico: 366** (`MAX_TREND_POINTS`, `spark.ts`). Con más, quedan los últimos 366,
  y el dibujo y la tabla dicen lo mismo.
- **Indicadores de la fila: 6** (`MAX_INDICATORS`). Más no pasa la revisión de la página: el
  contrato rechaza la ranura, y el esquema, una lista de ajustes más larga.
- El minigráfico se ordena por fecha solo si **todas** las fechas se leen; si una no, queda el
  orden de la forma.

**Lo que se copia y una prueba lo compara:** `choices.ts` (las listas de las opciones y su
lectura), `numbers.ts` (lectura de números, ranuras y formato) y `figure.tsx` (la cifra) son
idénticos en los tres paquetes; `delta.tsx` (la variación), en la tarjeta y la fila; `spark.ts`,
solo en la tarjeta. `packages/widget-kpi-card/src/copies.test.ts` recorre `packages/widget-*` y
compara cada copia con la de la tarjeta.

## Qué se supone, y qué pasa si falla

- **Que los números llegan como el motor de forma los entrega** (una cifra decimal llega como
  texto). `toNumber` acepta un número o un texto con forma de número y nada más; otra cosa no se
  convierte y la variación y el avance quedan sin dato. No se pierde ni se corrompe nada.
- **Que `Number` alcanza para una razón.** El valor mostrado lo escribe la función de formato desde
  el dato como llegó; solo la variación, el avance y la decisión de abreviar usan `Number`. Una
  cifra de más de 15 dígitos significativos da una razón aproximada, nunca un valor mostrado
  distinto.
- **Que la unidad va después del último dígito.** Si un idioma la escribe antes (`$48.2M` trae la
  `M` detrás y el `$` delante), lo de delante queda del tamaño de la cifra. El texto es el mismo.
- **Que el visor entrega `options` ya validadas** (0166). Aun así `readOptions` cae al valor de
  fábrica ante cualquier cosa rara. `options.test.ts` compara la lectura con el esquema.
- **Que la primera fila es el indicador.** Si la forma devuelve varias, las demás no se dibujan.

## Cómo se comprueba

- `pnpm turbo run test --filter=@mixto/widget-kpi-card --filter=@mixto/widget-kpi-row --filter=@mixto/widget-goal-gauge`:
  la suite de contrato (`widget.test.ts`, con la copia congelada de cada versión), el componente en
  español y en inglés con los archivos de idiomas reales, las opciones y las reglas del código.
- `apps/web/e2e/indicadores.spec.ts` y `indicadores-telefono.spec.ts`: una página publicada con los
  tres tipos y otra con cada tipo cargando, sin datos y con error, en escritorio (1280 px) y en
  teléfono (390 px), en es y en en. Miden además que la celda no queda más alta que su contenido y
  que la cifra del medidor cabe en su arco. Como la ruta de datos (tarea 8) no está, el navegador
  la reemplaza como en `visor.spec.ts`.
- `scripts/crear-widget.test.mjs` (0166): sumar un widget solo cambia su carpeta y
  `pnpm-lock.yaml`.
- Las capturas de los cuatro casos, al lado de la maqueta: `docs/brand/widgets/indicadores/`.

## Para las tareas que siguen

### Reglas de diseño para todo widget (13 a 18)

1. **La vara es la maqueta Tinta.** Antes de escribir, abre `docs/brand/mockup/tinta.html` y lee
   `values.md`. Lo que el widget dibuja tiene que verse al menos así de bien al lado de ella.
2. **Diseña para el tamaño recomendado y declara el que llena la celda.** Una fila de la grilla
   son 100 px, y a la celda hay que restarle su relleno y su título. El alto es un mínimo: la
   celda crece con su contenido, nunca se achica. Si tu contenido mide menos que tu alto
   recomendado, baja el recomendado: no repartas el contenido con `justify-between`. Lo que
   sobre, que lo tome la parte que gana con más alto (el dibujo).
3. **Pegado arriba, en orden de lectura.** La raíz del componente es
   `flex min-h-0 min-w-0 flex-1 flex-col`. Solo un dibujo simétrico (un medidor) va centrado.
4. **Jerarquía con la escala del tema:** la cifra, en `display`/`displaySmall` y peso `figure`; el
   nombre de una parte, en `body` apagado; lo secundario, en `caption` apagado; lo que importa
   dentro de lo secundario, en `emphasis`. Usa `Figure` (cópiala) para toda cifra destacada.
5. **Color con significado, no de adorno.** `success` y `danger` solo para bueno y malo; los datos,
   en la paleta de gráficos (`chart1`…); las líneas de apoyo, en `border` y `mutedForeground`.
6. **Grosores del tema:** 1 px (`stroke-(length:--mx-border-thin)`), 2 px (`--mx-border-thick`) o
   la unidad de espacio (`--spacing`, 5 px). Si necesitas otro, no lo escribas: pídelo.
7. **Un SVG que se estira no le da alto a su celda.** Va dentro de una caja con posición absoluta
   (`absolute inset-0.5` y el SVG `size-full`); si no, pide ser cuadrado y estira la fila.
8. **Lo que se parte en renglones, que se parta solo** (`grid-cols-[repeat(auto-fit,minmax(…))]`),
   y pruébalo a 390 px con `sinDesbordeHorizontal`.
9. **Captura los cuatro casos** (claro y oscuro, escritorio y teléfono), en es y en, y los estados,
   y míralos al lado de la maqueta antes de dar nada por listo. El recorrido temporal con que se
   sacaron estas está descrito en `docs/brand/widgets/indicadores/README.md`.

### Reglas de opciones para todo widget

- Todo lo que una persona querría cambiar es una opción con valor de fábrica: forma y decimales,
  qué partes se muestran, qué es «bueno», y el color **dentro de la paleta del tema**
  (`ACCENTS` en `choices.ts`: nunca un color libre).
- Las listas cerradas viven en `choices.ts` y las usan el esquema (`index.ts`) y la lectura del
  navegador (`options.ts`); `options.test.ts` compara las dos.
- Cada opción lleva su etiqueta en `optionLabels` y cada valor de una lista cerrada, en
  `valueLabels`. Dentro de una lista de objetos el camino es `lista.*.clave`
  (`"indicators.*.goodWhen"`).
- En tu ADR va la tabla de opciones con el porqué de cada valor de fábrica, como el punto 5.

### La receta para sumar un widget (copia `packages/widget-kpi-card`)

1. **Carpeta y paquete.** `packages/widget-<tipo>`, con `package.json` `@mixto/widget-<tipo>`
   (`exports`: `.` → `./src/index.ts`, `./client` → `./src/client.ts`; dependencias `@mixto/core`,
   `@mixto/widgets`, `next-intl`, `react`, `zod`, y `@mixto/ui` si usa sus piezas; nunca otro
   widget ni un conector), `tsconfig.json` igual al de la tarjeta, y `src/client.ts` con
   `"use client"` y `export const load = () => import("./component").then((m) => m.default)`.
   `.pnpmfile.cjs` lo suma a la app solo.
2. **La definición** (`src/index.ts`): `export const widget: WidgetDefinition` con el manifiesto
   (tipo igual al de la carpeta, nombre y descripción en `{ es, en }`, categoría del catálogo),
   `versions[1]` con `size` por punto de quiebre (regla 2 de diseño), `data` (ranuras con papel y
   tipos; `compare: false` mientras no exista la tarea 7), `events`, `areas: null`, `options`
   (`z.strictObject`, cada opción con valor de fábrica), `optionLabels` y `valueLabels`.
   `upgrades: {}` en la versión 1.
3. **El componente** (`src/component.tsx`, export por defecto, recibe `WidgetViewProps`):
   `useTranslations("widgets.<tipoEnCamello>")` para todo texto; números y fechas con
   `writers(format)` de `numbers.ts` (copia, sin cambios) y nunca con uno propio; colores solo con
   clases del tema; ningún atributo `style`; ningún estado propio (vacío, cargando, error: del
   visor). Importa tipos de `@mixto/widgets` con `import type` y valores de `@mixto/core/format`,
   jamás el barril de `@mixto/core` (trae Zod al navegador).
4. **Los textos.** Un bloque propio `widgets.<tipoEnCamello>` en `es.json` y `en.json`, con las
   mismas claves; lo que usan dos widgets o más va en `widgets.shared`. No reordenes lo de otros.
5. **La copia congelada.** Escribe `schemas/<tipo>.v1.json` con `writeMissingFrozen(widget,
   <carpeta schemas>)` de `@mixto/widgets/testing` (una prueba desechable que lo llame; nunca a
   mano). Mientras tu tipo no esté en main puedes borrarla y volver a escribirla; después, cambiar
   una versión publicada falla la suite: se suma la versión 2 con su conversión (`upgrades[1]`).
6. **Las pruebas del paquete:** `widget.test.ts` (`checkWidgetContract` con un ejemplo mínimo y uno
   completo por versión), `component.test.tsx` (en es y en en, con los archivos de idiomas reales
   y `onError` que anota; el entorno del espacio en `es` y la pantalla en `en`), `options.test.ts`
   y `rules.test.ts` (copia de la tarjeta). Quita cada guarda y mira que su prueba da rojo.
7. **El lockfile.** `pnpm install`, nunca a mano. Fuera de tu carpeta solo cambian
   `pnpm-lock.yaml`, tus textos, tus recorridos y tus documentos.
8. **El recorrido.** `apps/web/e2e/<nombre>.spec.ts` y `<nombre>-telefono.spec.ts`: copia
   `indicadores.ts` (dataset inventado, página publicada con los tamaños recomendados, otra con los
   estados, fuente de datos de prueba) y `indicadores-comun.ts`. Se corre con
   `~/.mixto/e2e-con-turno.sh <archivo>` sobre un armado hecho con `MIXTO_BUILD_TEST_WIDGETS=1`.
9. **Úsalo como una persona** con la habilidad `verificar-mixto` y deja la evidencia en el PR.

### Lo que queda para quien siga (ideas y decisiones abiertas, no defectos)

- **El marco de la celda es del visor, y no es el de Tinta.** La maqueta dibuja los bloques de una
  página **sin caja** (`values.md`: raya superior de 2 px, título en `heading` peso 500; entre
  indicadores, una línea). El visor (0166) pone cada widget en una caja con borde y fondo, con el
  título en `bodyLarge` peso 600. Los indicadores se diseñaron para verse bien dentro de esa caja
  y no dependen de ella: si el visor pasa al marco de Tinta, no hay que tocarlos. La fila de
  indicadores ya es, por dentro, la franja de la maqueta.
- **La variación como texto debería ser una pieza de `@mixto/ui`.** Hoy `delta.tsx` vive copiada en
  dos widgets, con su propia flecha, porque `@mixto/ui` no exporta `Icon` y su `DeltaBadge` es una
  píldora. Una variante sin caja de `DeltaBadge` (o exportar `Icon`) la reemplaza; la tabla de la
  tarea 13 la va a necesitar igual.
- **La chispa de 1,25 px.** `values.md` la aprobó en 1,25; el tema tiene 1 y 2. Si se quiere
  exacta, falta un grosor en el tema.
- **Gráficos con ejes (tarea 13 en adelante).** Necesitan la capa de gráficos (0142), que pide el
  tema por contexto. Antes de la primera hay que decidir cómo se lo entrega el visor a un widget.
- **Comparación de período (tarea 7).** Cuando entre, `kpi-card` y `kpi-row` pasan a la versión 2
  con `compare: true` (punto 6).
- **La segunda tanda de indicadores** (viñeta, número destacado con texto) no se hizo: no la pide
  el plan para esta tarea.

## Cambios de la revisión

Revisó: Opus 5.5, alto (26-nov-2026). Dos fallas en los números, las dos en lo que se muestra; las
pruebas nuevas fallan sin el arreglo (4 rojas: 2 en la tarjeta y 2 en el medidor).

1. **El abreviado tomaba los decimales de la columna.**
   - **Antes:** con `abbreviate: "auto"` (de fábrica) y una columna de 0 decimales (importes
     enteros, lo común en moneda), la cifra abreviada se redondeaba al millón: `1.500.000` se leía
     «2 M», `1.480.000 €` «1 M €» y `47.500.000 €` «48 M €». La prueba del medidor lo daba por bueno
     («36 M € de 48 M €», con un avance de 74,9 %).
   - **Ahora:** `writers.value` (`numbers.ts`, en los tres paquetes) abrevia con `decimals: null`
     salvo que la persona fije los decimales en la opción: `1,5 M`, `47,5 M €`. Entero, la cifra
     sigue con los de la columna.
   - **Prueba:** «los decimales de la columna no redondean la cifra abreviada» en
     `widget-kpi-card/src/component.test.tsx`; en el medidor, «35,6 M € de 47,5 M €». Como
     `numbers.ts` es una copia atada por `copies.test.ts`, la prueba de la tarjeta cuida las tres.
2. **Dos valores mostrados pasaban por `Number`.** «Qué se supone» dice que nunca pasa.
   - **Antes:** el medidor escribía la meta de la ranura desde `toNumber(meta)`, y el resumen del
     minigráfico, su mínimo y su máximo desde `Math.min`/`Math.max`. Con `9007199254740993` (2^53 + 1)
     se leía `9.007.199.254.740.992`.
   - **Ahora:** la meta de la ranura se escribe desde el dato como llegó, y el resumen toma el punto
     más bajo y el más alto (`extremes` en `spark.ts`) y escribe su valor crudo.
   - **Prueba:** «la meta de la ranura se escribe como llegó» (medidor) y «los valores de más de 15
     dígitos se escriben como llegaron, también en el minigráfico» (tarjeta).

## Nota del 27-nov-2026: las piezas comunes ya no se copian (ADR 0184)

Lo que este ADR manda copiar (`choices.ts`, `numbers.ts`, `figure.tsx`, `delta.tsx`, `spark.ts`) vive
ahora en un paquete, `@mixto/widgets-kit`, que los widgets declaran e importan; `copies.test.ts` se
borró. Tampoco se copia `rules.test.ts`: sus reglas viven solo en la pieza y miran cada widget
. Donde aquí dice «cópiala» o «copia, sin cambios», vale la sección «Qué toma
un widget nuevo de la pieza común» del ADR 0184. El mismo arreglo cambió tres conductas de este ADR: la flecha y el
color de la variación salen del número como queda escrito (0,0 % es «sin cambio»), un avance que no
llegó a la meta nunca se escribe «100,0 %», y la variación lleva una palabra de tono a la vista
(«mejor», «peor»). El nombre de un indicador de la fila ya no se corta: se parte en renglones.

## Nota del 27-nov-2026: los grosores y las medidas de disposición salen del tema (ADR 0186)

Lo que el punto 3 dice de la chispa («la maqueta dice 1,25 px; el tema solo tiene 1 y 2, y se usó
1») y de las dos medidas de disposición que «no salen del tema» ya no vale. La chispa va en 1,25 px
(`--mx-stroke-spark`); la columna de la fila, con `--mx-layout-column-min`; la cifra del medidor
crece con `@cell-sm:` y `@cell-md:`. La frase «no hay grosor escrito a mano» no era cierta: la línea
entre indicadores era `w-px` y la flecha de la variación, `stroke-2`. Ahora son
`w-(--mx-border-thin)` y `--mx-stroke-icon`. `apps/web/src/lib/theme-tailwind.test.ts` compila las
clases de todo widget y rechaza un largo escrito, una variable que no es del tema, un grosor de trazo
que no es una variable o un punto de quiebre de contenedor que no es de la celda. La
regla 6 de diseño («Grosores del tema») suma `--mx-stroke-spark` y `--mx-stroke-icon`; la idea
abierta «La chispa de 1,25 px» queda hecha.

## Nota del 27-nov-2026: un widget ya puede dibujar con la capa de gráficos (ADR 0194)

La decisión que «Lo que queda para quien siga» dejaba abierta («Gráficos con ejes») está tomada: el
tema llega por contexto desde `@mixto/widgets-kit`, y un widget dibuja con `WidgetChart`
(`@mixto/widgets-kit/chart`) y su leyenda con `ChartLegend`. La receta de un widget con gráfico está
en «Para las tareas que siguen» del [ADR 0194](0194-charts-inside-a-widget.md).
