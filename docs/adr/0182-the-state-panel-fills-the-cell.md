# 0182. El panel de estado ocupa la celda del widget

Fecha: 2026-11-27. Estado: en main, sin revisar. Arreglo, sobre el visor (ADR 0166) y el
catálogo de estados (ADR 0161). Lo marcado como propuesta no lo pedía el issue.

## Contexto

La grilla del visor le da a cada widget una celda con un alto mínimo: `h` filas de la escala de
espacio (`min-height` en `grid-css.ts`). El ADR 0166 decía que así «la silueta de carga ya tiene el
tamaño final». No era cierto: el panel de estado (`DataState`) pedía su propio alto, y ese alto no
sale de la grilla. En la página de prueba de dos filas, la celda con datos mide 220 px y la que carga, 303
(`visor-celda.spec.ts`, con el visor de main). Mientras el widget cargaba, estaba sin datos o con
error, la celda crecía hasta el panel; al llegar los datos volvía a su alto y todo lo de abajo subía. El ADR 0161 ya
anotaba que la silueta de carga no tenía el tamaño final.

No era cosa de los indicadores: pasa con cualquier widget cuya caja sea más baja que su panel.
Los indicadores (ADR 0173) solo lo mostraron porque miden 2 filas.

## Decisión

**1. El panel de estado no pide alto: ocupa el que sobra en la celda.** `DataState` recibe `fill`.
Con él, el panel va en un hueco (`flex-1`, `basis-0`, `min-h-0`, sin contenido en el flujo) y se
dibuja dentro, en posición absoluta. El hueco vale lo que queda de la celda después del título, y
la celda mide lo que la grilla le da en cualquier estado. Si el panel no cabe, se desplaza por
dentro (el de error, que tiene un botón y un texto que hay que poder leer); la silueta de carga se
recorta, porque no dice nada. El centrado es `justify-center-safe`: mientras cabe va al centro y,
si no cabe, empieza arriba, así nada queda fuera de alcance por arriba. Con `fill` el panel se
compacta (propuesta): el ícono va junto al título y no encima, el texto baja a `text-caption`, y los
márgenes y huecos se achican. Con eso, en una celda de 2 filas de una columna de 4 de escritorio caben el
título, el texto de una falla de la fuente y el botón «Intentar de nuevo» (captura en
el registro interno); con un texto más largo, el botón queda abajo, a un
desplazamiento.

**2. El visor lo usa en todo estado de la celda.** `WidgetCell` pasa `fill` en cargando (también el
de un componente suspendido), sin datos, error de datos, widget no disponible, falla del código y
widget roto. `AppDataState` solo reenvía la opción. Ningún widget lo decide: es de la celda, así
que vale para todos, también los que todavía no existen.

**3. Los avisos junto a los datos no cambian.** «Incompleto» y «atrasado» son una línea sobre los
datos y no un panel: no llevan `fill` (el componente lo ignora para ellos) y suman su línea al
contenido de la celda, como siempre.

**4. Un contenedor que no se puede dibujar vuelve a pedir su alto (propuesta).** Sus hijos van
debajo de su error y la celda crece con ellos. Con el panel en un hueco que se achica, el error
podía quedarse sin sitio. Ese estado nunca pasa a «con datos» en la misma celda: no hay salto que
evitar.

**5. El recorrido mide la celda, no solo mira.** `visor-celda.spec.ts` y
`visor-celda-telefono.spec.ts` llevan una página de widgets de 2 filas por los cuatro estados
(cargando, sin datos, error y con datos, con un «intentar de nuevo» en medio) con una fuente de
datos de prueba que responde cuando el recorrido lo dice, sin plazos. En cada paso, cada celda mide
lo que la grilla le da (su `min-height` calculado) y lo que hay debajo empieza donde empieza con
datos. En escritorio (1280 px) y en teléfono (390 px).

## Lo que se supone

- **El título y el relleno de la celda caben en su alto.** Con una fila (80 px) y un título de dos
  líneas la celda ya medía más que su caja, con o sin estado. El panel no lo empeora: el hueco vale
  0 y el estado se recorta. Es un widget con una caja demasiado baja para su título; lo dice el
  editor, no el visor.
- **Un widget con datos que mide más que su celda** (una tabla larga) sigue creciendo, como antes.
  Este arreglo evita que el estado sea la causa del salto; no recorta ni desplaza los datos. Si
  una tabla debe desplazarse dentro de su celda, es otra decisión (ver abajo).
- **`justify-center-safe` y `inset-0` las soporta el navegador del visor.** Tailwind 4.3 genera
  `justify-content: safe center`. En un navegador que no entienda `safe`, la regla se descarta y el
  panel queda arriba en vez de al centro: se ve peor, no se pierde nada.

## Lo que no se eligió

- **Fijar la altura de la celda (`height` en vez de `min-height`).** Haría que el estado y los
  datos midieran lo mismo, pero recortaría una tabla o un texto largo, y el ADR 0166 eligió que el
  contenido pueda estirar la celda.
- **Medir cada panel y darle un mínimo propio.** Es el parche por widget que hoy no existe; la
  causa es que el panel mande sobre la celda.
- **Subir el `min-height` hasta el panel más alto.** Taparía el síntoma en los indicadores y
  rompería las cajas bajas que sí caben.

## Para las tareas que siguen

- **Widgets 13 a 18:** heredan el molde. Un estado nuevo en la celda va por `AppDataState` con
  `fill`; si un widget necesita pintar su propia silueta de carga, que la dibuje dentro del alto de
  su celda y no del suyo.
- **El panel que se desplaza y el teclado.** Un panel de estado que no cabe se desplaza por dentro;
  quien usa teclado llega al botón de reintento (el foco lo trae a la vista), pero no a un texto sin
  controles. La revisión de accesibilidad (tarea 22) decide si ese panel lleva `tabIndex={0}`.
- **Silueta con la forma final.** La silueta común sigue siendo una (dos barras). Una silueta por
  tipo de widget, con la forma de lo que viene, queda para quien la necesite: ya cabe en la celda.
- **Desplazar los datos dentro de la celda.** Si una tabla larga debe desplazarse por dentro en vez
  de estirar la celda, se decide con el widget de tabla (tarea 13): hoy estira.
