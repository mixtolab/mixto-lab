# 0137. Prueba visual de librerías de gráficos: ECharts y Vega-Lite

Fecha: 2026-11-24. Estado: aceptada, revisada (frontera F2-1). Tarea 1 de F2 (N3).

**Decisión de librería: ECharts** para los gráficos del catálogo (el equipo, 24-nov-2026, sobre la propuesta de abajo). La gramática declarativa de los gráficos que escriba el agente sigue abierta (ver "Recomendación").

## Cómo se mira

Desde la raíz del repositorio, después de `pnpm install --frozen-lockfile`:

| Para qué            | Comando                                                | Qué deja                                                                         |
| ------------------- | ------------------------------------------------------ | -------------------------------------------------------------------------------- |
| Abrir la galería    | `pnpm --filter @mixto/chart-gallery gallery`           | Arma el sitio, lo sirve en un puerto libre y dice la dirección                   |
| Solo armar el sitio | `pnpm --filter @mixto/chart-gallery build`             | `apps/chart-gallery/dist/site/` con su `index.html`; abre también con doble clic |
| Capturas (96)       | `pnpm --filter @mixto/chart-gallery captures`          | `apps/chart-gallery/dist/site/captures/`, con su `index.html`                    |
| Medidas             | `pnpm --filter @mixto/chart-gallery measure [nombres]` | Las tablas de abajo y sus datos en `apps/chart-gallery/dist/measures/`           |

Las capturas y las medidas usan el Chromium de Playwright 1.63.0
(`pnpm --filter @mixto/chart-gallery exec playwright install chromium` si falta). Las capturas son
los doce gráficos de cada candidata en escritorio (1280 × 800) y teléfono (390 × 844, al doble de
densidad), en claro y en oscuro: 12 × 2 × 2 × 2. El gráfico 12 va oscuro en los dos modos.

En la galería se cambia el modo, el idioma, el dibujo (lienzo o SVG) y el estilo: **tema de
fábrica** o **por defecto de la librería**. La calidad visual se juzga mirando, y es del equipo.

## Qué se decidió sobre la prueba

1. **La galería es un paquete aparte, `apps/chart-gallery`.** No lo declara ni lo importa ningún
   paquete del producto (lo comprueba `src/apart.test.ts`). La imagen copia solo la app armada, así
   que no entra. Va en `apps/` para que la miren los mismos controles que al resto (lint,
   `check:deps`, `check:supply`, `check:agnostic`, turbo y la compuerta). El sitio armado y las
   capturas no se suben al repo: salen con un comando.
2. **Dos candidatas, sin tercera.** Observable Plot no trae acercar ni selección propias; uPlot solo
   cubre series sobre ejes, no dona, embudo ni mapa de calor; Chart.js no trae embudo ni mapa de
   calor sin extensiones de terceros. No hay razón escrita para creer que alguna gane. Es lo que se
   sabe de ellas, no algo medido aquí.
3. **Los mismos datos** salen de un generador con semilla (`src/data.ts`), y los textos de un
   diccionario propio en español e inglés.
4. **El tema sale del tema de fábrica de `@mixto/core`.** La construcción lo lee, lo pasa por su
   documento con versión y lo mete en el paquete. `src/tokens.ts` arma los tokens de gráficos; el
   estilo de cada librería (`src/echarts/theme.ts`, `src/vega/config.ts`) solo usa esos tokens, y
   las opciones de los doce gráficos no llevan colores.
5. **Lo que el tema de hoy no trae se deriva de otros de sus tokens:** ejes de `mutedForeground`,
   grilla de `border`, aviso de `surface`, `surfaceForeground` y `border`, escala continua de
   `muted` a `chart1`, y la letra de la interfaz. No se agregó ningún token: es un documento
   guardado y es de la tarea 24.
6. **Cada candidata se mide como podría ir al producto**, bajo la política de contenido de la app
   (ADR 0058: ni `eval` ni estilos en línea). Vega va con `vega-interpreter`, sin él no dibuja.
   ECharts va con el aviso dibujado dentro del gráfico (`renderMode: "richText"`), porque su aviso
   en HTML pierde el formato. La política va copiada en `scripts/csp.ts`: nadie importa la app. Si
   la de la app cambia, la copia queda vieja y solo se equivoca esta medida.

Son **propuesta**, porque el plan no las pedía: medir cada candidata bajo la política de contenido
de la app, convertir a hexadecimal los colores en `oklch()`, el estilo "por defecto de la librería"
como interruptor de la galería, no subir al repo el sitio ni las capturas, y la prueba
`src/apart.test.ts`.

## Que todo color sale del tema

- `src/theme-only.test.ts`: ningún archivo de la galería escribe un color; el estilo de cada
  candidata, con el tema de fábrica y con uno de colores absurdos, usa solo colores de ese tema; las
  especificaciones no llevan colores; cambiar `chart1` cambia el estilo de las dos.
- En el navegador (`measure theme`): la galería se abre con un tema absurdo puesto antes de cargar,
  sin tocar su código, y se juntan los colores del dibujo vectorial, quieto y con el aviso abierto.

Lo que se corrió es lo de arriba: el tema absurdo puesto desde afuera y la prueba unitaria que cambia
`chart1`. Como la construcción lee `defaultThemeTokensV1`, un cambio en
`packages/core/src/theme.ts` llega a la galería al volver a armarla; eso sigue del código y no se
corrió editando ese archivo.

## Las medidas

Máquina de las medidas: Apple M4 Pro, 12 núcleos, 24 GB, macOS (darwin 25.5.0 arm64), Chromium
153.0.8010.12 sin ventana, Node 24.22.3.

Cada tabla sale de `pnpm --filter @mixto/chart-gallery measure <nombre>`; sin nombre, salen todas.

### Peso que agrega al navegador (`measure weight`)

Empaquetado con el mismo esbuild 0.25.12, minificado; en miles de bytes. No cuenta las opciones de
cada gráfico ni la página.

| Candidata                                                       | Sin comprimir | gzip -9 | brotli |
| --------------------------------------------------------------- | ------------- | ------- | ------ |
| ECharts (módulos de los doce gráficos, lienzo y SVG, `aria`)    | 714           | 243     | 204    |
| Vega-Lite en el navegador (vega, vega-lite, intérprete y aviso) | 804           | 277     | 236    |
| Solo Vega, si la especificación se compila en el servidor       | 548           | 195     | 166    |

La tercera fila es un peso, no una forma probada: la galería compila en el navegador.

La carga inicial de la app no cambia. Se armó la app dos veces, en `main` sin esta rama y con ella,
con `pnpm turbo run build --filter=@mixto/web --force`, y se sumaron los archivos de primera carga
de cada ruta que lista `.next/diagnostics/route-bundle-stats.json`. Sin comprimir son iguales byte
a byte en las 21 rutas; con gzip -9, 7 son iguales y 14 difieren en 3 bytes o menos. Ningún archivo
de `.next/static` ni de `.next/standalone/apps` nombra `echarts`, `vega` o `zrender` como palabra, y
la app armada no lleva esos paquetes.

### Dibujo con 50.000 puntos (`measure draw`)

Mediana de 10 corridas en milisegundos, página nueva en cada una, desde que se pide el dibujo hasta
dos cuadros después del aviso de término de la librería (incluye armar el estilo y, en Vega-Lite,
compilar; leer un píxel obliga a terminar el lienzo). Las variantes se alternan. Los dos cuadros
ponen un piso de unos 17 a 33 ms. Las cifras caen en múltiplos de un cuadro: la resolución es de
unos 17 ms, y dos variantes a menos de eso (como ECharts con y sin `lttb`) no se distinguen. Dos corridas: con la máquina libre (carga 3,6) y con otros
trabajos encima (carga de 56 a 49, ya con el código final). La primera es la que vale; la segunda
muestra que la proporción se sostiene.

| Variante                                                       | Libre: mediana (mínimo y máximo) | Cargada: mediana (mínimo y máximo) |
| -------------------------------------------------------------- | -------------------------------- | ---------------------------------- |
| **ECharts, lienzo, sin submuestreo**                           | **67** (64 y 67)                 | 84 (82 y 117)                      |
| **Vega-Lite, lienzo, intérprete**                              | **283** (282 y 286)              | 334 (332 y 352)                    |
| ECharts, lienzo, con su submuestreo `lttb`                     | 67 (65 y 69)                     | 86 (68 y 102)                      |
| Vega-Lite, lienzo, expresiones compiladas (pide `unsafe-eval`) | 100 (98 y 102)                   | 133 (115 y 134)                    |
| Vega-Lite, lienzo, con la capa que da el aviso en la serie     | 1250 (1233 y 1267)               | 1500 (1468 y 1800)                 |
| ECharts, SVG                                                   | 76 (65 y 84)                     | 100 (82 y 116)                     |
| Vega-Lite, SVG, intérprete                                     | 283 (266 y 286)                  | 341 (315 y 367)                    |

La corrida libre se hizo antes de pasar el aviso de ECharts a `richText`, que no entra en el dibujo.

### Interacción y teclado (`measure interaction`)

Con el cursor y el teclado de Playwright; "cambia" compara la imagen del gráfico antes y después.

| Comprobación                                                  | ECharts                      | Vega-Lite                                        |
| ------------------------------------------------------------- | ---------------------------- | ------------------------------------------------ |
| Aviso al pasar el cursor, de 12                               | 12                           | 11 (sin él la serie de 50.000, por lo de arriba) |
| Acercar con la rueda: línea, dispersión y serie larga         | sí                           | sí                                               |
| Seleccionar un área en la dispersión                          | sí (botón de la herramienta) | sí (arrastrar con Mayús, sin botón a la vista)   |
| Seleccionar una barra con clic                                | sí                           | sí                                               |
| Paradas de tabulador dentro de los gráficos                   | 0                            | 0                                                |
| Gráficos que responden a tabulador, flechas, `+`, `-` y Enter | 0                            | 0                                                |

Ninguna da teclado por su cuenta. La leyenda filtra o resalta con clic en las dos, sin medir.

### Accesibilidad (`measure a11y`)

Con lo que cada una hace sola (en ECharts, con su componente `aria` encendido; en Vega, con la
descripción de cada gráfico). La última columna sale del árbol que Chromium entrega a las ayudas
técnicas, sin textos sueltos. No se probó con un lector de pantalla.

| Candidata | Dibujo | Gráficos con descripción | Etiquetas `aria-label` | Nodos con nombre en el árbol |
| --------- | ------ | ------------------------ | ---------------------- | ---------------------------- |
| ECharts   | lienzo | 12                       | 12                     | 12                           |
| Vega-Lite | lienzo | 12                       | 12                     | 12                           |
| ECharts   | SVG    | 12                       | 12                     | 12                           |
| Vega-Lite | SVG    | 12                       | 5369                   | 5499                         |

De las 5.369 etiquetas de Vega en SVG, 5.000 son los puntos de la dispersión; las otras 369 se
reparten entre los doce gráficos, con sus ejes y leyendas.

La descripción de ECharts la arma solo, con los datos: es larga y en español se lee mal ("los datos
para 1 son 0, 121.3"). La de Vega es el texto que se le dé; en SVG suma cada marca, eje y leyenda.

### Exportar a imagen (`measure export`)

En las dos, con lienzo y con SVG en pantalla, los 12 PNG y los 12 SVG se abren como imagen. Vega lo
trae con una llamada para cada formato. ECharts entrega el formato del dibujo en pantalla; para el
otro, la capa dibuja una copia.

### El tema (`measure theme`)

| Candidata | Cambian con otro tema | Quietos, sin colores de fuera | Con el cursor y el aviso |
| --------- | --------------------- | ----------------------------- | ------------------------ |
| ECharts   | 12 de 12              | 12 de 12                      | 11 de 12                 |
| Vega-Lite | 12 de 12              | 12 de 12                      | 12 de 12                 |

Las dos mezclan distinto la escala continua: ECharts en RGB y Vega, de fábrica, en HCL. Por eso el
mapa de calor de Vega se ve más violáceo con los mismos dos extremos. No es una diferencia de tema, y
Vega admite pedirle RGB.

"Dentro del tema" es el color de un token (con cualquier transparencia), un punto de la escala
continua mezclado como lo hace la librería y, en ECharts, el aclarado que calcula sobre un color de
serie al pasar el cursor: es del tema pero no es un valor suyo. El que falla es el mapa de calor de
ECharts: la celda bajo el cursor se aclara desde un color intermedio y lleva borde blanco y sombra
negra, aun con el borde pedido en el tema. La medida mira también la sombra de los filtros.

Para llegar a esto hubo que decirle a cada una, en su tema: en ECharts, el símbolo lleno (el de
fábrica rellena de blanco), los colores fuera de rango de la escala y el aviso sin sombra (la de
fábrica es negra y fija; el tema no trae sombras); en Vega, el rectángulo de
selección (de fábrica, gris oscuro fijo) y los colores del aviso, que no los toma de la
configuración.

Un color en `oklch()`, mezclado entre rojo y azul:

| Entrada                              | ECharts               | Vega                                         |
| ------------------------------------ | --------------------- | -------------------------------------------- |
| Sin convertir                        | falla con `TypeError` | devuelve `oklch(0.54 0.285 146.6)`, un verde |
| Convertido a hexadecimal por la capa | morado, correcto      | morado, correcto                             |

### Política de contenido de la app (`measure csp`)

| Variante                                                | Dibujados | Con aviso | Violaciones                                                  |
| ------------------------------------------------------- | --------- | --------- | ------------------------------------------------------------ |
| ECharts con su aviso en HTML, el de fábrica             | 12        | 12        | 214 (`style-src-attr`): sale sin marcas de color ni columnas |
| ECharts con `richText`, como la galería                 | 12        | 12        | 0                                                            |
| Vega-Lite con intérprete y aviso con estilos en archivo | 12        | 11        | 0                                                            |
| Vega-Lite con expresiones compiladas                    | 0         | 0         | 12 (`script-src eval`): no dibuja                            |

### Salud de cada proyecto (24-nov-2026)

Comandos: `npm view <paquete> version license time --json`,
`gh api repos/<repo>` y `gh api "repos/<repo>/commits?since=2026-08-26T00:00:00Z&per_page=100"`.
"Estables en 12 meses" cuenta las versiones sin sufijo publicadas desde el 24-nov-2025; los autores
son los distintos de esos commits en la rama principal, sin cuentas de robot.

| Paquete          | Última versión      | Licencia     | Estables en 12 meses |
| ---------------- | ------------------- | ------------ | -------------------- |
| echarts          | 6.1.0 (19-may-2026) | Apache-2.0   | 1                    |
| vega             | 6.4.0 (14-ago-2026) | BSD-3-Clause | 4                    |
| vega-lite        | 6.5.0 (8-oct-2026)  | BSD-3-Clause | 3                    |
| vega-interpreter | 2.3.2 (14-ago-2026) | BSD-3-Clause | 3                    |
| vega-tooltip     | 1.1.0 (18-sep-2025) | BSD-3-Clause | 0                    |

| Repositorio    | Último cambio | Commits en 90 días | Autores en 90 días | Issues y PR abiertos | Estrellas |
| -------------- | ------------- | ------------------ | ------------------ | -------------------- | --------- |
| apache/echarts | 13-oct-2026   | 13                 | 2                  | 1475                 | 67.789    |
| vega/vega      | 24-nov-2026   | 36                 | 10                 | 507                  | 12.051    |
| vega/vega-lite | 24-nov-2026   | 31                 | 5                  | 837                  | 5.563     |

Ninguno está archivado. `pnpm check:supply` queda en verde con las cinco: sin avisos altos ni
críticos y sin licencias fuera de la lista.

### Lo que costó hacer los doce en cada una

Se ve en `src/echarts/options.ts` y `src/vega/specs.ts`.

- **ECharts:** los doce son tipos o combinaciones que ya trae. A mano: el sitio de la leyenda en
  pantalla angosta (no lo calcula solo) y pedir el símbolo lleno (el de fábrica es un círculo con
  relleno blanco fijo).
- **Vega-Lite:** no tiene embudo: son barras de `x` a `x2`, con el sitio de los rótulos reservado en
  la escala. El aviso que junta las series pide una capa con `pivot` y una regla. El orden del
  apilado, el minigráfico (el área nace en el cero) y el doble eje piden indicarlo. Una vez hecho,
  se ve parejo.

### Qué no se midió

Gestos táctiles (pellizcar para acercar), un lector de pantalla de verdad, la demora del aviso y del
acercamiento con 50.000 puntos, y otros navegadores. Las medidas son en Chromium.

## Recomendación (propuesta)

**Propuesta: ECharts para los gráficos del catálogo.** La gramática declarativa de los gráficos que
escriba el agente (la segunda mitad de la hipótesis del plan) es otra decisión: se toma cuando se
construya, y Vega-Lite sigue siendo la candidata.

Razones:

1. **Dibuja 50.000 puntos unas cuatro veces más rápido** en la configuración que la app admite: 67
   ms contra 283 ms. Vega baja a 100 ms solo compilando expresiones, que la política prohíbe.
2. **El aviso con 50.000 puntos viene sin trabajo.** En Vega-Lite, con el patrón probado (una capa
   de puntos invisibles con selección al más cercano), el dibujo sube a 1,25 s. Es el costo de ese
   patrón: no se probó otro más barato y no es un límite demostrado de la librería.
3. **Pesa algo menos** si Vega-Lite compila en el navegador: 243 contra 277 kB con gzip. Si la
   especificación se compilara en el servidor, Vega quedaría en 195 kB.
4. Trae el embudo y el aviso de varias series sin armarlos.

Lo que se pierde, y pesa en contra:

- **Accesibilidad en SVG:** Vega etiqueta cada marca, eje y leyenda (5.369 etiquetas en los doce).
  ECharts da una descripción por gráfico, larga y mal redactada en español ("los datos para 1 son
  0, 121.3"). En lienzo quedan parejas. Ninguna da teclado.
- **Mantenimiento:** en 90 días, ECharts tuvo 2 autores y una sola versión estable en 12 meses;
  Vega, 10 autores y cuatro versiones.
- **Política de contenido:** el aviso HTML de fábrica de ECharts pierde su formato en la app. Con
  `richText` se ve bien, pero el aviso deja de ser HTML: un contenido propio se escribe en el
  formato de texto de la librería. No se probó qué pasa con un aviso HTML sin atributos `style`.
- **Tema:** con el cursor encima, un gráfico (el mapa de calor) muestra colores que no son del tema.

Si lo que más pesa es que el catálogo se lea por lector de pantalla sin trabajo propio, la elección
razonable es Vega-Lite, y el precio es el tiempo de dibujo y armar a mano el embudo y los avisos.

## Qué se supone, y qué pasa si falla

- Que los tiempos de esta máquina ordenan igual a las candidatas en las de las personas. Si no, la
  razón 1 pesa menos; no se pierde ningún dato.
- La lista de componentes (`scripts/sbom.mjs`) lee todo `pnpm-lock.yaml`, así que las librerías
  candidatas aparecen en la de la imagen aunque la app no las lleve. La etapa de construcción de la
  imagen también las descarga. Pasa lo mismo hoy con las herramientas de prueba.

## Para las tareas que siguen

- **Tarea 2 (la capa):** entregar los colores en hexadecimal. El tema admite `oklch()`, y al mezclar
  sin convertir, ECharts falla con un error y Vega devuelve un verde entre rojo y azul
  (`src/colors.ts` convierte).
- Con ECharts: `renderMode: "richText"`, `line.symbol: "circle"` y el aviso sin sombra en el tema, y el aclarado al pasar
  el cursor sale del color de la marca (en el mapa de calor, además, hay que fijarlo por serie).
- Con Vega: `vega-interpreter` siempre, `vega-tooltip` sin sus estilos y con los colores puestos
  desde el tema del gráfico (el aviso cuelga del cuerpo de la página), y la selección con su color
  en la configuración.
- Ninguna da teclado: la capa o el widget tienen que ponerlo, junto con la tabla de datos como
  alternativa y, con ECharts, una descripción propia.
- **Tarea 24:** faltan en el tema las paletas secuencial y divergente, ejes, grilla, aviso y letra de
  gráfico. La prueba no tiene ningún gráfico divergente.
- Cuando se elija, la candidata que pierda sale de `apps/chart-gallery` y del lockfile, o la galería
  entera si ya cumplió.

## Nota del 25-nov-2026

El tema ya tiene las paletas secuencial y divergente, ejes, grilla, aviso y letra de gráfico, y
`chartTheme` los entrega resueltos. La galería lee `factoryTheme`; `defaultThemeTokensV1` quedó como
la foto fija de la versión 1: ADR 0141.
