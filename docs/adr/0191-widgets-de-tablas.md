# 0191. Los widgets de tablas: la tabla y la lista de ranking

Fecha: 2026-11-27. Estado: en main, sin revisar. Tarea 13 de F2 (N3), primera tanda de
Tablas (el registro interno, «Objetos»): la tabla completa y la lista de ranking. La tabla dinámica
va en un segundo PR, que cierra otro cambio. No toca rutas sensibles ni agrega migraciones. Fuera de
`packages/widget-table` y `packages/widget-ranking-list` cambian `pnpm-lock.yaml`, los textos
`widgets.table` y `widgets.rankingList`, la pieza común (`packages/widgets-kit/src/bar.tsx`, punto
6, y `check-menu.tsx`, punto 9), los recorridos, la receta de tablas del mapa de funcionalidades
(`.claude/skills/verificar-mixto/funciones/paginas.md`) y estos documentos.

## Qué se decide

### 1. Solo se dibuja lo visible

Una tabla con desplazamiento dibuja una ventana de filas: las que se ven, más un margen
(`OVERSCAN`, 12 filas por lado) y un paso de 6 filas (`WINDOW_STEP`) para no cambiar la ventana en
cada píxel. Lo que queda arriba y abajo lo ocupan dos espaciadores.

- **El alto del espaciador sale del alto de fila del tema, sin `style` ni medida escrita.** Es un
  dibujo vacío (`<svg viewBox="0 0 1 n">`) de ancho `--mx-table-row-height`: el navegador le da
  `n` veces ese alto. La regla de los widgets (ADR 0058 y 0186) prohíbe el atributo `style` y las
  medidas a mano, y un alto en píxeles calculado en el componente sería las dos cosas.
- **El mismo dibujo, de 1 × 1, mide el alto de fila** para saber qué fila toca según el
  desplazamiento. No se lee la variable ni se supone un número.
- **Una fila oculta en el encabezado fija el ancho de cada columna:** lleva, sin alto y fuera de
  la lectura, la celda más ancha de cada columna (`columnStats`: el número de mayor tamaño y el
  texto más largo). Así una columna mide lo mismo se dibuje la fila que se dibuje, y la tabla no
  baila al desplazarse.
- **La zona va sin anclaje de desplazamiento** (`[overflow-anchor:none]`, `NO_SCROLL_ANCHOR` en
  `grid.tsx`). Al desplazar, la ventana cambia: el espaciador de arriba crece y el de abajo se
  achica. Chromium y WebKit, por su cuenta, corren la zona para que el elemento que se veía (el
  espaciador de abajo) quede donde estaba: la zona salta al final y la fila que toca queda millones
  de píxeles fuera de lugar. Era el rojo del relevo: la fila 50.001 quedaba 2.199.567 px arriba
  del encabezado. Medido fuera de la app, con la misma ventana armada a mano
  (`node docs/marca/widgets/tablas/medir/ancla.mjs $PWD/apps/web chromium`, y `webkit`): con
  anclaje, `scrollTop` pasa de 2.200.000 a 4.399.472 y la fila queda a −2.199.472 px; sin él, se
  queda en 2.200.000 y la fila en 0, en los dos navegadores. El espaciador no tenía la culpa: el
  svg de 49.988 filas mide 2.199.472 px, justo 49.988 × 44, en los dos
  (`medir/svg.mjs`).
- **Por qué no una librería de filas virtuales:** las que hay posicionan cada fila con `style`
  (`transform` o `top`), que aquí no se puede, y la tabla dejaría de ser una `<table>` con
  encabezado y pie fijos por CSS.

**Qué se supone:** que cada fila dibujada mide exactamente el alto de fila del tema. Si una fila
midiera más (un contenido más alto que la fila), la ventana se correría: se vería una fila
distinta de la que toca, nunca un dato cambiado ni perdido. No se supone a ciegas: el recorrido
`tablas.spec.ts` lo mide en el navegador (punto 7).

### 2. Tope de 100.000 filas por tramo

La zona con desplazamiento lleva a lo más 100.000 filas (`MAX_WINDOW_ROWS`). Con más, la tabla
pagina en tramos de ese tamaño, con la paginación de `@mixto/ui`.

**El alto máximo de una caja, medido:** 33.554.428 px en Chromium y en WebKit (una caja de
34.000.000 px o más mide eso; el svg se queda en 33.554.432, que es 2²⁵). Comando:
`node docs/marca/widgets/tablas/medir/svg.mjs $PWD/apps/web chromium` (y `webkit`, con el WebKit de
Playwright: `pnpm --filter @mixto/web exec playwright install webkit`). Pasado ese alto el
espaciador deja de crecer y el final de la tabla no se alcanza. El alto de fila del tema es 44 px
(cómodo) o 40 (compacto) (`packages/core/src/theme-scales.ts`), así que 100.000 filas son
4.400.000 px: una octava parte del tope, y cabrían unas 762.000 filas de 44. El tope se deja en
100.000 porque es lo que el plan pide recorrer y lo que se midió (abajo), no porque el navegador no
dé para más. Es de filas y no de píxeles porque el alto de fila es del tema.

### 3. La tabla en teléfono (D4)

De fábrica, **una tarjeta por fila** (`phone: "cards"`): la primera columna es el título de la
tarjeta y las demás van como pares de nombre y valor, con texto que se parte en renglones. Ninguna
columna se pierde ni se corta, que es lo que pide D4 («una tabla de 12 columnas se lee en teléfono
sin perder datos»). Las tarjetas van por páginas y no en una zona con desplazamiento propio: en
un teléfono la página ya se desplaza, y una zona dentro de otra atrapa el dedo.

La opción `phone: "pinned"` deja la tabla, con la primera columna fija. Sirve cuando comparar
filas importa más que leer una entera.

El teléfono se detecta con el punto de quiebre `md` del tema (una marca con `hidden md:block` que
el componente lee), no con un ancho escrito.

### 4. El widget no suma

Los totales, los subtotales de los grupos y el minigráfico de cada fila llegan del servidor por
las formas adicionales `totals`, `groups` y `trend`, y se emparejan con las columnas **por
nombre**. La razón: el widget puede tener un resultado cortado o paginado, y un total sumado en el
navegador sobre lo que llegó sería un número falso. Además sumar decimales con `Number` pierde
cifras, y la regla es que un valor se escribe como llegó.

### 5. Columnas fijas: solo la primera

`pinFirst` fija la primera columna. Fijar varias pide saber el ancho de cada una para correr la
siguiente, y eso es una medida escrita en el componente. Queda como idea (abajo).

### 6. La barra pasa a la pieza común

La barra de un valor contra el mayor de su grupo la usan la celda con barra de la tabla y cada
renglón de la lista de ranking. Por la regla del ADR 0184 (lo que usa un segundo widget va a la
pieza, no se copia) vive en `@mixto/widgets-kit/bar`: `Bar`, `barShare`, `maxAbsOf` y
`ACCENT_FILL`, con su prueba (`bar.test.tsx`).

### 7. La imagen en la celda no entra en este PR

El catálogo de F2 nombra la imagen dentro de la celda. La política de contenido solo deja
`img-src 'self' data:` (`apps/web/src/lib/security-headers.ts`, ruta sensible), así que una imagen
de otro origen no carga. Decisión del orquestador (27-nov-2026): no se abre la política. Las
imágenes que vienen en los datos se cargarán por una ruta de la app que las trae del servidor
(con revisión propia). Cuando otro cambio entre a main, la tabla suma `display: "image"`.

### 8. La lista de ranking

`packages/widget-ranking-list`: una fila del resultado por renglón, **en el orden en que llega**
(el orden y el límite son de la forma de datos, no del widget), con su lugar, su nombre, su valor,
la barra contra el mayor de los que se muestran y la variación frente a la ranura `against`.

| Opción                             | De fábrica                                  | Por qué                                                                                             |
| ---------------------------------- | ------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `limit`                            | 10                                          | Lo que se lee de una mirada; de 3 a 50. Lo que pasa del tope se dice («Y 3 más que no se muestran») |
| `format`, `decimals`, `abbreviate` | los de la columna, abreviar desde un millón | Igual que los indicadores (ADR 0173)                                                                |
| `showPosition`                     | sí                                          | El lugar es lo que hace de una lista un ranking                                                     |
| `showBar`                          | sí                                          | Compara de una mirada; el valor va siempre escrito al lado                                          |
| `showChange`                       | sí                                          | Solo se ve si la ranura `against` trae con qué comparar                                             |
| `goodWhen`                         | que suba                                    | Igual que los indicadores                                                                           |
| `accent`                           | `chart1`                                    | Dentro de la paleta del tema, nunca un color libre                                                  |

La fila del «resto» (`restRow`) no compite: va al final, sin lugar ni barra, y no cuenta para el
mayor.

### 9. El menú de columnas es un menú de verdad, no un `<details>`

La primera versión de «Columnas» era un `<details>` con casillas. Funcionaba con el ratón, pero no
se cerraba con Escape ni con un clic afuera, se quedaba abierto encima de la tabla y no devolvía el
foco al botón: no cumple el criterio de Accesibilidad de F2. Además tapaba la tabla: en
`verificar-mixto` (28-nov, evidencia `2026-11-28T14-50-12-594Z-ADSE4e`, paso 55), con «Columnas»
abierto, el clic en el encabezado «Venta» para ordenar no llegaba, porque la lista de casillas
quedaba encima del botón. El hilo de la tarea lo cambió al pausar (28-nov) y el relevo lo
terminó, en vez de descartarlo:

- **`CheckMenu` en `@mixto/widgets-kit/check-menu`**: el mismo menú de Radix de `Menu` en
  `@mixto/ui` (`@radix-ui/react-dropdown-menu` 2.2.1, la versión que ya usa el repo: no entra un
  paquete externo nuevo, solo la línea del paquete en `pnpm-lock.yaml`), con `CheckboxItem`
  (`role="menuitemcheckbox"`). Se recorre con las flechas, se cierra con Escape o con un clic
  afuera y devuelve el foco. Marcar no lo cierra, para cambiar varias seguidas.
- **Va en la pieza común y no en `@mixto/ui`** porque la tarea no toca `@mixto/ui` (la condición
  de terminada del encargo); si otra pantalla lo pide, pasa a `@mixto/ui` junto a `Menu`.
- **La última columna a la vista sigue sin poder esconderse** (casilla desactivada, que el teclado
  salta).
- **Prueba:** `tablas.spec.ts`, «el menú de columnas…» (ratón, teclado, Escape, foco, clic afuera
  y la casilla desactivada). La de `component.test.tsx` solo ve el botón: el menú cerrado no se
  dibuja en el servidor. **La guarda, probada:** con `onSelect={() => undefined}` (marcar cierra el
  menú), armado con `MIXTO_BUILD_TEST_WIDGETS=1 pnpm build` y
  `~/.mixto/e2e-con-turno.sh e2e/tablas.spec.ts -g "menú de columnas"`, da rojo en la línea 143:
  el segundo clic no encuentra la casilla «Tickets». Con la guarda, verde 5 de 5
  (`--repeat-each=5`).

## Lo que se midió

Comando, en los dos casos: `MIXTO_BUILD_TEST_WIDGETS=1 pnpm build` y
`~/.mixto/e2e-con-turno.sh e2e/tablas.spec.ts e2e/tablas-telefono.spec.ts` (los recorridos imprimen
las líneas `MEDIDA`). Chromium de Playwright, M1 Pro, tema de fábrica, 100.000 filas inventadas
(`fuenteDeTablas`). Escritorio a 1280 × 720; teléfono a 390 × 844. Los tiempos van desde la acción
hasta el cuadro en que lo esperado ya está dibujado (`tiempoHasta`, `apps/web/e2e/tablas.ts`).
Solo se miden: ninguna prueba los compara contra un plazo.

| Qué                                                          | Escritorio (2 corridas) | Teléfono (3 corridas) |
| ------------------------------------------------------------ | ----------------------- | --------------------- |
| Saltar a la fila 50.001 (tabla con desplazamiento)           | 21,6 y 28,0 ms          | 4,9 a 17,8 ms         |
| Cuadro al desplazar 6 filas por cuadro, 120 cuadros: mediana | 16,4 y 16,7 ms          | 15,5 a 16,7 ms        |
| Lo mismo, el peor cuadro                                     | 24,3 y 29,3 ms          | 24,1 a 25,1 ms        |
| Ordenar 100.000 filas por un clic en el encabezado           | 23,4 y 24,6 ms          | 27,2 a 34,9 ms (fija) |
| Ordenar 100.000 tarjetas desde «Ordenar por»                 | —                       | 22,1 a 30,9 ms        |
| Pasar a la página siguiente de tarjetas                      | —                       | 1,5 a 3,6 ms          |

En teléfono el desplazamiento se mide en la tabla de
primera columna fija (`phone: "pinned"`): con tarjetas no hay zona propia, se pasa de página.

- **Cada fila mide el alto del tema:** 44 px, y se dibujan 29 filas de 100.000 en escritorio. El
  alto total de la zona es 4.400.045 px: 100.000 × 44 más el encabezado y medio píxel de borde.
- **El espaciador de abajo mide 0,5 px más que sus filas,** una sola vez: la media línea del borde
  que lo une a la última fila dibujada (bordes unidos). Con espaciador arriba, la fila que toca
  queda corrida exactamente lo que ese espaciador mide de más (`sobraArriba`), menos de un píxel;
  el recorrido lo compara exacto.
- **La ventana no se corre:** a la mitad la fila 50.001 queda bajo el encabezado, y en los 120
  cuadros de desplazamiento seguido la fila que toca estuvo en su lugar en todos (`corridas` = 0).
  Sin la guarda del punto 1 (`NO_SCROLL_ANCHOR` vacío, la app armada de nuevo), los recorridos
  dan rojo (ver «La guarda, probada»).
- **Un cuadro de unos 16 ms de mediana es el ritmo de la pantalla** (60 por segundo): la tabla no
  lo frena. El peor, de 24 a 29 ms, es un cuadro perdido de 120.

### La guarda, probada

Con `NO_SCROLL_ANCHOR` vacío en `grid.tsx`:

- `pnpm --filter @mixto/widget-table test`: 1 de 32 en rojo, «con 100.000 filas dibuja solo las
  primeras y deja el resto en un espaciador» (la aserción de la clase).
- Con la app armada así (`MIXTO_BUILD_TEST_WIDGETS=1 pnpm build`) y
  `~/.mixto/e2e-con-turno.sh e2e/tablas.spec.ts e2e/tablas-telefono.spec.ts`: 2 de 4 en rojo, los
  dos de 100.000 filas (escritorio y teléfono), en «la fila 50.001 llega justo bajo el
  encabezado». Los otros dos no desplazan.

Con la guarda de vuelta, 32 de 32 y 4 de 4.

## Supresión de lint

`packages/widget-table/src/grid.tsx` lleva un `biome-ignore lint/a11y/noNoninteractiveTabindex`:
la zona con desplazamiento tiene `tabIndex={0}` para que se pueda recorrer con el teclado. Es la
misma supresión, con la misma razón, de la `Table` de `@mixto/ui`.

## Para las tareas que siguen

- **Un widget con muchas filas** copia la ventana de `grid.tsx` y `rowWindow` (`rows.ts`). Si un
  segundo widget la necesita (la tabla dinámica de otro cambio), pasa a `@mixto/widgets-kit`.
- **La barra** de un valor: `@mixto/widgets-kit/bar`.
- **Ideas, no defectos:** fijar más de una columna; la imagen en la celda; el alto de fila
  de la maqueta Tinta (`valores.md`: `tableRowHeight` + 12), que hoy la tabla no usa: usa el alto
  de fila del tema tal cual, como la `Table` de `@mixto/ui`.
