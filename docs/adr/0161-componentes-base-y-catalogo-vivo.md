# 0161. Los componentes base viven en `@mixto/ui`, con un catálogo vivo y capturas de referencia

Fecha: 2026-11-26. Estado: en main, sin revisar. Tarea 25 de F2 (N3). No toca rutas sensibles (el comando de
`docs/plantillas/rutas-sensibles.md` no imprime nada).

## Decisión

1. **Paquete propio, `packages/ui`** (`@mixto/ui`), como dice el plan: los widgets no pueden
   importar la app. No conoce Next, next-intl ni la base. Ninguna pieza escribe un texto (llegan
   traducidos) ni un color (salen de las clases del tema, ADR 0141). Tailwind las lee con
   `@source` en `globals.css`, y las reglas de la app contra tamaños, pesos y capas escritos a
   mano valen también para el paquete (`theme-tailwind.test.ts`). `sources.test.ts` rechaza un
   color escrito.
2. **Una sola lista** (`catalog.ts`, `UI_CATALOG`): cada componente con lo que exporta, sus
   variantes y sus estados. El catálogo de la app se arma de ella y las pruebas comparan: lo que
   exporta el paquete con la lista, y lo dibujado con cada variante y estado, en es y en. El tipo
   de las muestras exige una por entrada.
3. **Dependencias** (aprobadas por el orquestador, 26-nov-2026): `@radix-ui/react-dialog` 1.3.1 y
   `@radix-ui/react-tooltip` 1.4.1, de la misma tanda que `react-dropdown-menu` 2.2.1. Radix ya
   es parte del plan (F0, ADR 0008). Se descartó el `<dialog>` del navegador porque, por cómo
   funciona un modal nativo, lo montado en `body` (los menús y ayudas de Radix) quedaría inerte y
   debajo (no se probó); y una ayuda emergente accesible hecha a mano es frágil. La etiqueta `<style>` con la que el diálogo traba el desplazamiento lleva el nonce
   (ADR 0058): lo comprueba un recorrido, con el vigilante de la política en verde.
4. **Pestañas propias.** `@radix-ui/react-tabs` 1.2.1 y su `react-roving-focus` ponen `style` en
   lo que se pinta en el servidor (`outline: none` en la barra y `animation-duration` en el
   panel elegido, en su `dist/index.mjs`), y la política de contenido lo bloquea. Una prueba
   comprueba que el catálogo no escribe ningún atributo `style` al pintarse en el servidor.
5. **Casilla, interruptor y selector son los del navegador.** La casilla y el interruptor se
   dibujan con `appearance-none` para no pintar colores del sistema. La lista que despliega un
   `<select>` la dibuja el sistema operativo y no sale del tema.
6. **Esperas sin perder el foco.** Un botón o un interruptor cargando no usa `disabled`: lleva
   `aria-disabled` y anula el clic (el que hacen Enter, Espacio y el envío de un formulario). La
   paginación hace lo mismo en los extremos. El selector cargando sí queda deshabilitado.
7. **Catálogo de estados (D5):** `DataState`, con seis estados: cargando, sin datos, error,
   truncado, sin permiso y dato atrasado (la unión del encargo y del plan). Truncado y atrasado
   acompañan al dato; los demás ocupan su lugar. Los textos comunes están en `dataStates` (es y
   en), y `AppDataState` los pone. `StatePanel` sigue siendo el estado de una pantalla entera.
8. **El catálogo se dibuja en el modo de la persona,** en
   `/w/[slug]/settings/appearance/components`, con el permiso `appearance.edit`. No muestra los
   dos modos a la vez, como sí hace el de valores: un diálogo, un menú o una ayuda se montan en
   `body`, fuera de un panel con `data-mx-scope`, y saldrían con el modo de la página. Cambiar el
   modo desde el menú de la cuenta cambia el catálogo entero sin recargar.
9. **Sin duplicados:** las clases de botones, campos, pestañas y menús de la app salen ahora del
   paquete (`forms/classes.ts`, `tabs.ts`, `menu-parts.tsx` solo las nombran). Con eso, los menús
   de la app ganan la sombra flotante, y los campos deshabilitados, fondo atenuado. Las demás
   pantallas no se pasan a los componentes en esta tarea.
10. **Prueba visual: capturas de referencia** (`toHaveScreenshot`, sin dependencia nueva), de
    cada componente y de cada capa abierta, en claro y oscuro, en escritorio y teléfono, en
    `apps/web/e2e/componentes.spec.ts-snapshots/` y `componentes-telefono.spec.ts-snapshots/`
    (`ls apps/web/e2e/componentes*-snapshots/*.png | wc -l` da 96). Sin umbral de diferencia
    propio. Antes de mirar se espera la letra del tema y se vuelve a cargar, porque con
    `font-display: optional` (ADR 0144) el primer documento puede quedar con la de respaldo. Las
    secciones se capturan con una ventana de 2600 px de alto y la sección al centro: con la
    ventana de teléfono, la barra inferior fija salía en medio de las secciones altas y tapaba lo
    que había detrás.
11. **La ayuda emergente abre en el cuadro de animación siguiente.** La librería la cierra con
    cualquier desplazamiento. Al llegar con el Tab a un botón fuera de la vista, el navegador
    desplaza la página y el evento llega con la ayuda ya abierta: quien usa teclado no la veía.
    El navegador despacha los eventos de desplazamiento antes de los cuadros de animación (HTML,
    «update the rendering»; aquí solo lo comprueba el recorrido, en el Chromium de Playwright), así
    que no es una espera por tiempo. Como la librería no avisa un
    cierre mientras no abrió, el componente anula la apertura pendiente si el foco se va o se
    aprieta Escape. El recorrido «también si el Tab tiene que desplazar» da rojo sin esto, en
    escritorio y en teléfono. Se supone que la página no usa desplazamiento suave
    (`scroll-behavior: smooth`): con él llegarían eventos en cuadros siguientes y la ayuda se
    cerraría, sin perder ningún dato.

## Qué se supone, y qué pasa si falla

- **Que las capturas se comparan en macOS con el Chromium de Playwright,** donde corre el control
  local. Las referencias son solo de macOS (decisión del orquestador, 26-nov-2026). En Linux el
  recorrido da rojo porque faltan: no se salta. Cuando vuelva GitHub Actions hay que generarlas
  (issue del orquestador). Otra versión de macOS o del navegador puede mover píxeles: da rojo, y
  las referencias se regeneran con `--update-snapshots` mirando cada diferencia.
- **Que un cambio intencional de aspecto regenera sus capturas** y se miran en el PR.
- Nada de esto guarda ni toca datos.

## Propuestas: lo que el plan no pedía

El botón de borde invisible (`ghost`) y el de solo ícono; la hoja desde abajo (la pide D6 para los
filtros en teléfono); la insignia de variación con «qué es bueno» por cifra; el índice del
catálogo.

## Para las tareas que siguen

- **Tarea 9 (visor):** usar `AppDataState` para los estados de un widget; la clase de error de F1
  entra por `body` y la acción sugerida por `action`. La silueta de carga con el tamaño final del
  widget no está: `DataState` dibuja una silueta común.
- **Widgets (12 a 18):** solo importan `@mixto/ui`; reciben los textos. Un componente nuevo se
  suma a `UI_CATALOG`, a las muestras y a las capturas.
- **Tarea 13:** las primitivas de tabla no traen primera columna fija ni tarjetas (D4).
- **Tarea 22:** revisar con una herramienta automática de accesibilidad; aquí hay teclado, nombres
  y roles, no esa revisión.
- Pasar las pantallas de la app a los componentes (hoy usan sus clases).
- `h-tab` (ADR 0141) sigue sin uso: las pestañas miden `h-control`, que hoy vale lo mismo.
- El catálogo no muestra gráficos: siguen en su pantalla (ADR 0142).

> **Nota (2026-11-26, ADR 0166):** `AppDataState` acepta además un `title` ya traducido. Lo usa el
> visor cuando lo que falla es el widget y no sus datos.

> **Nota (2026-11-27, ADR 0182):** `DataState` acepta `fill`: el panel ocupa el espacio que le da
> quien lo contiene en vez de pedir el suyo. El visor lo usa en la celda de cada widget, así la
> silueta de carga y los demás paneles miden lo que la grilla le da al widget.

> **Nota (2026-11-27, ADR 0184):** `DeltaBadge` pide `tones` y escribe a la vista «mejor» o «peor»
> cuando la variación es buena o mala: el color solo no lo decía (WCAG 1.4.1). La palabra que le
> toca a cada tono la da `deltaToneWord`, que usa también la variación de los widgets.

> Nota (27-nov-2026): `@mixto/ui` declara ahora `@mixto/core`, solo para `roundAsWritten` de
> `@mixto/core/format`, y así la insignia de variación decide con el número como se escribe
> (ADR 0184, «Cambios de la revisión», 3).
