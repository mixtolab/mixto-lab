# 0172. Los recorridos del visor no suponen dónde está la página

Fecha: 2026-11-26. Estado: en main, sin revisar. Arreglo, sobre la tarea 9 (ADR 0166).
Solo cambia recorridos: `apps/web/e2e/visor.ts`, `visor-telefono.spec.ts` y `visor.spec.ts`.

## Qué pasaba

`visor-telefono.spec.ts` fallaba a veces después de `page.reload()`: «Tiendas listas», el primer
widget, se quedaba en «Cargando datos» y la prueba no encontraba la celda «Norte».

La causa está en la prueba, no en el visor. Antes de recargar, la prueba bajaba hasta el último
widget. Al recargar, el navegador **vuelve adonde estaba la página** (restauración del
desplazamiento). En la página de prueba eso es el final, a unos 2.164 px. El visor no dibuja ni
baja el código de un widget hasta que se acerca a la pantalla, con un margen de media pantalla
(ADR 0166, punto 4). El primer widget quedaba a −2.016 px, fuera de ese margen, y la prueba no
subía antes de buscarlo.

Si la página vuelve al final o no depende del orden en que llegan las cosas:

- **Pasa** si, cuando el navegador restaura, la página todavía mide 874 px. La restauración queda
  topada en 30 px (874 − 844) y el primer widget está en pantalla.
- **Falla** si para entonces la página ya mide sus 3.102 px. La restauración lleva al final.

Medido con un recorrido de diagnóstico que anota `scrollY`, el alto, el evento `load` y cada
`scroll` después de recargar (10 corridas: 8 pasaron así, 2 fallaron así). En una de las que
pasaron, el desplazamiento cambió 8 ms después de `load`. Por eso no se puede contar con que la
restauración termine antes de `load`, ni corregir la prueba desplazándose después de recargar.

**El visor no tiene defecto.** Con los guiones retrasados, la página vuelve al final siempre. Ahí,
subir hasta cada celda las dibuja todas: 5 de 5, con «Tiendas listas» dibujada. Es la conducta del
ADR 0166: lo lejano se dibuja al acercarse.

## Decisión

1. **Para volver a dibujar la página en otro idioma, los recorridos del visor usan una navegación
   nueva (`page.goto(page.url())`), no `page.reload()`.** Una navegación nueva no restaura el
   desplazamiento: la página parte arriba. En 10 de 10 corridas `scrollY` fue 0, también cuando la
   página ya medía 3.102 px al llegar `load`. Lo que se prueba es el idioma y no la recarga, y el
   servidor vuelve a dibujar con la cookie nueva igual que al recargar.
2. **`comprobarEstados` mira cada celda con ella en pantalla.** Antes de comprobar el estado de un
   widget, lo trae a la vista (`scrollIntoViewIfNeeded`) y lo comprueba ahí, como lo haría una
   persona. Así no depende de que quien la llama haya recorrido antes la página, ni de dónde esté.
   El recorrido del teléfono ya no recorre la página antes de comprobar.

No se apaga `history.scrollRestoration`: escondería lo que hace un navegador de verdad. Tampoco se
subió ningún plazo.

## Qué se supone, y qué pasa si falla

- **Que una navegación nueva no restaura el desplazamiento.** Se midió con el Chromium de los
  recorridos: 10 de 10 con `goto` partieron en 0, y 5 de 5 también con los guiones retrasados, que
  con `reload()` volvían al final 5 de 5. Los comandos y el diagnóstico están en el PR. Si
  una versión nueva del navegador lo cambiara, no daría un rojo fijo: `comprobarEstados` sube hasta
  cada celda, así que la falla volvería a veces, solo cuando la restauración llegue después de que
  el recorrido trajo una celda a la vista. La señal sería la de este issue: una captura con la
  página al final y una celda de arriba en «Cargando datos». Solo toca pruebas: no se pierde ni se
  corrompe ningún dato.

## Para las tareas que siguen

- Un recorrido que recarga una página del visor no puede suponer que se ve la parte de arriba. Si
  lo que prueba no es la recarga, conviene una navegación nueva. Si es la recarga, hay que subir
  hasta cada celda antes de mirarla y contar con que la restauración puede llegar después de
  `load`.
- Los recorridos de las tareas 8, 10 y 12, que van a dibujar más widgets, pueden usar
  `comprobarEstados` o el mismo patrón: traer la celda a la vista y comprobarla ahí.
