# 0209. El indicador con viñeta y el número destacado con texto

Fecha: 2026-11-29. Estado: propuesta. Tarea 12 de F2, segunda tanda. No toca rutas
sensibles: suma dos paquetes en `packages/`, un archivo, una entrada y `BaseFigure` en
`packages/widgets-kit/`, cinco clases de color en `apps/web/src/app/globals.css`,
claves en `apps/web/messages/`, casos en `apps/web/e2e/` y `pnpm-lock.yaml`. Sin migraciones.
Sigue el molde del ADR 0173 y la pieza común del 0184.

## Qué faltaba

La primera tanda trajo la tarjeta, la fila y el medidor. El registro interno
(«Catálogo de widgets de F2») pone en la segunda tanda de Indicadores el **indicador con viñeta**
(valor, meta y rangos) y el **número destacado con texto**.

## Decisión

### 1. Dos paquetes, un tipo cada uno

| Paquete                            | Tipo               | Ranuras                                                           |
| ---------------------------------- | ------------------ | ----------------------------------------------------------------- |
| `packages/widget-bullet-chart`     | `bullet-chart`     | `value` (1 medida), `goal` (0 a 1), `ranges` (0 a 3, los límites) |
| `packages/widget-highlight-number` | `highlight-number` | `value` (1 medida)                                                |

Los dos leen la primera fila, declaran `compare: false` y no emiten eventos (`events: {}`), como el
medidor.

### 2. La viñeta: qué dibuja

Se dibuja con la base del ADR 0198 (punto 7). De arriba abajo, pegado arriba: la cifra
(`BaseFigure`); cuánto lleva de la meta, como el avance de la base («Meta» a la izquierda, «**74,9 %**
de 47,5 M» a la derecha); el dibujo, en un carril de punta redonda (`rounded-pill`); y el comienzo y
el final de la escala (`caption` apagado).

- **La escala** va del menor al mayor de lo que hay que mostrar (valor, meta y límites), con el
  cero siempre adentro: la barra nace en el cero, hacia la derecha o, si el valor es negativo,
  hacia la izquierda. El comienzo y el final se escriben desde el dato que los da, como llegó, no
  desde la cuenta (ADR 0173, «Qué se supone»).
- **Los rangos.** Los límites son dónde termina cada rango: con `b1 < b2 < b3`, van del comienzo a
  `b1`, de `b1` a `b2` y de `b2` al final. El último límite solo asegura hasta dónde llega la escala.
  Hasta tres (`MAX_RANGES`), los de un semáforo. Un solo límite no separa nada: queda un fondo, como
  sin rangos. Se ordenan y se quitan los repetidos.
- **El tono de los rangos** sale de los pasos de un solo tono del tema (`chartSequential1` a `3`),
  que la base pide «para mapas de calor y rangos». El mejor rango lleva el paso 1, el mismo del
  carril sin rangos (la base dibuja el carril del avance con su primer paso); el peor, el 3. Si lo
  bueno es subir (o «ninguna»), el peor es el de abajo; si es bajar, el de arriba. El tema ya traía
  esos colores pero sin clase: `globals.css` suma `fill-chart-sequential-1` a `5`, atadas a sus
  variables `--mx-chart-sequential-*`.
- **La barra del valor** ocupa el tercio del medio, con el color de acento (`ACCENT_FILL` de la
  pieza). Pasa a `success` cuando la meta se cumple: llegar a ella si lo bueno es subir, no pasarla
  si es bajar; con «ninguna» no se marca. «Llegar» es el avance como queda escrito
  (`write.progress`): 99,996 % no la cumple.
- **La meta** es una raya vertical de 2 px (`--mx-border-thick`) en `foreground`.
- **Para un lector de pantalla**, el dibujo es una imagen con su descripción: el valor, la escala,
  la meta y los rangos. La conjunción de los rangos va en la clave (`summaryTwoRanges`,
  `summaryThreeRanges`) y no en `write.list`: `list` junta con el idioma del espacio, y la frase
  está en el de la pantalla.
- **Tamaño.** Dos filas de alto, como la tarjeta y el medidor. Más ancho que ellos (4 columnas en
  escritorio, 6 en tableta, 12 en teléfono): una barra se lee por su largo.

### 3. La viñeta no dibuja con la capa de gráficos

Es la misma razón del medidor (ADR 0173, punto 7), que el ADR 0194 no cambió: la viñeta no tiene
ejes, leyenda, aviso ni clic, y la capa trae la librería entera para tres rectángulos y una raya.
Es un SVG que se estira a su celda (`preserveAspectRatio="none"`) dentro de una caja de alto fijo
de la escala del tema (`h-4`), con clases del tema y sin `style`. Por eso no aplican los ADR 0194 ni
0205. La regla de `valueIs` de la tarea 15 tampoco: es para las marcas que dibuja la capa.
Tampoco la parte de un todo de `@mixto/charts/share`: la viñeta no escribe partes, solo el avance
hacia la meta, que ya era de la pieza común.

### 4. El número destacado: qué dibuja

Como la venta neta de la página de referencia de la base, con su frase debajo: la cifra principal
(`BaseFigure` en `BASE_MAIN_FIGURE`) y, debajo, en texto de apoyo (`body`, `mutedForeground`), lo
que escribe quien arma la página, con sus saltos de renglón (`whitespace-pre-line`). El texto es **contenido de la
página**, como el título de la celda: no pasa por las claves de idioma y se ve igual en es y en en.
El widget no tiene textos propios y no declara `next-intl`. Sin texto, queda la cifra sola.

Un texto con valores adentro («{valor} clientes nuevos») es otro widget del catálogo («Texto con
formato y valores dinámicos», Contenido): aquí no se arma.

### 5. Lo que la persona puede editar

**Viñeta (`bullet-chart`)**

| Opción             | Valores                                 | De fábrica | Por qué ese valor                                        |
| ------------------ | --------------------------------------- | ---------- | -------------------------------------------------------- |
| `goal`             | un número, o vacío                      | vacío      | La meta de la ranura manda; esta es la de reserva.       |
| `ranges`           | hasta 3 números                         | ninguno    | Los de la ranura mandan si traen uno; estos, de reserva. |
| `format`           | `auto`, `number`, `percent`, `currency` | `auto`     | Como en la tarjeta (ADR 0173).                           |
| `decimals`         | 0 a 10, o vacío                         | vacío      | Como en la tarjeta.                                      |
| `abbreviate`       | `auto`, `always`, `never`               | `auto`     | Como en la tarjeta.                                      |
| `goodWhen`         | `up`, `down`, `neither`                 | `up`       | Ordena el tono de los rangos y dice qué es cumplir.      |
| `accent`           | `chart1` a `chart6`                     | `chart1`   | El color de «la serie actual», como en la tarjeta.       |
| `highlightReached` | sí / no                                 | sí         | Como en el medidor.                                      |
| `showGoal`         | sí / no                                 | sí         | Si hay meta, es para ver cuánto falta.                   |
| `showScale`        | sí / no                                 | sí         | Sin la escala, el largo de la barra no dice cuánto es.   |

Los límites de la opción se escriben con la forma del valor; los de la ranura, con su columna.

**Número destacado (`highlight-number`)**

| Opción       | Valores                                 | De fábrica | Por qué ese valor                                      |
| ------------ | --------------------------------------- | ---------- | ------------------------------------------------------ |
| `text`       | texto de hasta 280 letras               | vacío      | Lo escribe quien arma la página; vacío, la cifra sola. |
| `format`     | `auto`, `number`, `percent`, `currency` | `auto`     | Como en la tarjeta.                                    |
| `decimals`   | 0 a 10, o vacío                         | vacío      | Como en la tarjeta.                                    |
| `abbreviate` | `auto`, `always`, `never`               | `auto`     | Como en la tarjeta.                                    |
| `align`      | `start`, `center`                       | `start`    | Pegado al comienzo, como todo indicador (regla 3).     |

### 6. Los nombres de los valores de las listas, en la pieza

Los nombres que el panel de propiedades muestra para cada valor de `FORMATS`, `ABBREVIATE`,
`GOOD_WHEN` y `ACCENTS` estaban escritos en cada widget que los usa (cinco), y los de forma y
abreviado, también en `series-schema.ts`. Los dos de esta tanda los habrían escrito otra vez. Viven
ahora en `@mixto/widgets-kit/option-labels` (sin Zod) y `series-schema.ts` los vuelve a exportar
desde ahí, para que los widgets de series no cambien. Los dos widgets nuevos los importan.

### 7. La base del ADR 0198, y lo que el tema todavía no tiene

Regla del equipo del 29-nov-2026: todo lo visible se hace con la base del ADR 0198
(`docs/brand/rediseno/`), no con Tinta. La base no tiene una viñeta ni un número destacado: se
tomaron sus piezas más cercanas, el indicador «Venta neta» de `escritorio.html` (cifra principal,
frase debajo y avance contra la meta) y las reglas de `sistema.html` (letra, «Datos: cantidad»).

**La cifra.** La base escribe la unidad del mismo tamaño y peso que los dígitos (`48,2 M`), y la
`Figure` de la pieza común (Tinta) la achica. La pieza suma `BaseFigure`, que los dos widgets usan;
la tarjeta, la fila y el medidor siguen con `Figure` hasta otro cambio.

**Lo que la base pide y el tema no tiene** (no se escribió a mano; se usó lo más cercano del tema):

| La base                                   | Lo que se usó                             | Pieza que falta |
| ----------------------------------------- | ----------------------------------------- | --------------- |
| Cifra, 30/36, peso 650                    | `displaySmall` (32/36), `strong` (600)    | -               |
| Cifra principal, 56/60, peso 650          | `display` (40/44), `strong` (600)         | -               |
| Carril del avance, 8 px de alto           | `h-4` (20 px, cuatro unidades de espacio) | -               |
| Carril, color `--track` (= primer paso)   | `chartSequential1` del tema actual        | -               |
| Colores de la base (tinta, hojas, series) | los del tema actual (Tinta)               | -               |

El carril de 20 px es más alto que los 8 de la base a propósito: los rangos de fondo y la barra del
valor (un tercio del alto) necesitan alto para separarse. Cuando el tema traiga los pasos de la base,
`BASE_FIGURE` y `BASE_MAIN_FIGURE` cambian en la pieza y no en cada widget.

## Qué se supone, y qué pasa si falla

- **Que el tema separa sus pasos de un solo tono.** Un tema que los iguale deja los rangos sin
  separación visible: la barra, la meta y la descripción siguen. Es del tema, no del widget.
- **Que los límites son números de la misma unidad que el valor.** Si no lo son, el dibujo no tiene
  sentido, pero cada número escrito es el que llegó.
- **Que la primera fila es el indicador**, como en la primera tanda.

## Cómo se comprueba

- `pnpm turbo run test --filter=@mixto/widget-bullet-chart --filter=@mixto/widget-highlight-number`:
  la suite de contrato con la copia congelada de la versión 1, el componente en es y en en con los
  archivos de idiomas reales, las opciones contra el esquema y la escala (`scale.test.ts`). Las
  reglas del código las mira `packages/widgets-kit/src/rules.test.ts`, y las clases,
  `apps/web/src/lib/theme-tailwind.test.ts`.
- `apps/web/e2e/indicadores.spec.ts` e `indicadores-telefono.spec.ts`: los dos tipos en la página
  de indicadores (dos de cada uno, uno con ranuras y otro con opciones) y en la de estados, en
  escritorio y en teléfono, en es y en en. Miden que la viñeta llena el ancho de su celda sin
  estirarla.
- Las capturas, en `docs/brand/widgets/indicadores/`.

## Lo que queda

- **Los nombres de las listas en los widgets de antes.** `kpi-card`, `kpi-row`, `goal-gauge`,
  `ranking-list` y `table` siguen con su copia. Cambiarlos a `option-labels` no cambia ningún
  esquema congelado; es menor y no es de esta tarea: va a otro cambio.
- **Los eventos.** Ninguno de los dos emite `select` (ADR 0195). La tarjeta lo hace desde su
  versión 2; si se quiere aquí, es una versión 2 de cada tipo.
- **La comparación de período** (`compare: true`), cuando se pida para estos dos.
