# 0292. Los controles y los filtros de la página, como la muestra

Fecha: 28-dic-2026. Estado: aceptada. Cambia las alturas de control del
[ADR 0214](0214-las-escalas-de-la-base-nueva.md) y la forma de los controles de página del
[ADR 0195](0195-controles-eventos-y-navegacion-con-contexto.md). Sigue a los ADR 0222, 0240, 0241 y 0243.

## Qué pasaba

El equipo pidió, más de una vez, que lo visual de Mixto Lab siga la muestra aprobada. La app se apartaba en
tres cosas que se ven en cada pantalla (la lista entera, con capturas, va en otro cambio):

- **Los filtros de una página publicada** eran tarjetas con título: el de fechas mostraba seis atajos,
  dos campos y un botón, y el de tiendas, la lista entera. Entre los tres ocupaban unos 330 px antes de
  la primera cifra. En la muestra aprobada el 26-dic son una fila de controles bajo el título.
- **Todo era más grande.** Un control medía 36 de alto con letra de 14; en la muestra, 32, y 28 el de
  una barra.
- **El selector y la fecha eran los del navegador**, con su flecha y su calendario, distintos en cada
  sistema. En la muestra son propios.

## Decisión

### 1. Dos alturas de control, las de la muestra

Son las de la muestra aprobada el 26-dic: 32 y 28.

- `controlHeight` pasa de 36 a **32** (compacta: de 32 a 28). Es el de un formulario, una acción o
  una ficha de filtro.
- `controlSmallHeight`, nuevo: **28** (compacta: 24). Es el de una barra: botones chicos
  (`h-control-small`, `buttonClass(variant, "small")`).
- La letra de un botón pasa a `support` (13) y la del chico a `caption` (12). El texto de un campo
  sigue en `body` (14).
- La pestaña usa su propia altura, `tabHeight`, que pasa de 40 a **36**, la de la muestra.
- En teléfono los dos controles y la pestaña miden lo que se toca con el dedo (44), como antes.

Las medidas de componente no son parte del tema guardado (ADR 0214 y 0276): cambian para todos los
espacios, también para los que tienen su tema. Los colores de cada tema no cambian.

### 2. Selector y fecha propios, con el control del navegador debajo

`SelectInput` y `DateInput`, en `@mixto/ui`, se usan como un `<select>` y un
`<input type="date">`: con `<option>`, `value` o `defaultValue`, `name`, `required`, `min`, `max` y
`onChange`. El control del navegador sigue en la página, escondido y sin ocupar lugar, y es el que
guarda el valor: el formulario lo envía con su nombre, el navegador revisa `required`, `min` y `max`,
y `onChange` llega igual. Lo que se ve es un botón que abre una lista o la hoja del mes (`Calendar`).

- Al elegir, el valor se escribe en el control escondido con el escritor del prototipo y se avisa
  con `input` y `change`, como lo haría la persona: así React lo ve.
- El selector es un cuadro combinado de solo selección: se recorre con flechas, Inicio, Fin y la
  primera letra; Enter o Espacio eligen; Escape cierra y devuelve el foco.
- La hoja del mes se recorre por días, semanas (flechas), meses (Re Pág y Av Pág) y años (con
  Mayúsculas). Cada día es un botón con la fecha entera. La semana empieza el día que dice el
  espacio, el mes y los días se escriben con su formato, y «hoy» es el de su zona (ADR 0187 y 0229).
  Lo escribe `calendarWriter`, en la función única de formato de `@mixto/core`, y «hoy» lo lee el
  lector de zonas (`zoneClock`): ninguna pieza de la interfaz arma su propio `Intl`.
- `Select`, el campo con etiqueta, ya usa `SelectInput`. Las demás pantallas que escriben un
  `<select>` o una fecha del navegador pasan a estas piezas en otro pendiente. Las partes 2 y 3
  (cifras, gráfico y tabla de la página; inicio, ajustes, galería, dataset y modelo) quedan en otros
  pendientes.

### 3. Los controles de una página van sin tarjeta y en fila

- Un widget de la categoría `controls` se dibuja **sin tarjeta**: sin borde ni relleno, sobre la
  hoja y del alto de lo que tiene. Su celda no toma el alto mínimo de su fila (100 px con la unidad
  de fábrica), así que una fila de filtros mide lo que un campo. Su título sigue nombrando la región
  para el lector de pantalla; a la vista lo dice la ficha. Mientras carga ocupa el alto de su ficha, para
  que la página no salte al llegar los datos (ADR 0182). Si no se puede dibujar (sin datos, sin
  permiso, con error de datos o del widget), el estado pide su propio alto y va en tarjeta con el
  nombre del control a la vista, para que se lea de qué filtro es y su botón se pueda tocar: sin alto
  mínimo, un estado que llena la celda quedaba cortado. Sale de la categoría del
  tipo, no de su nombre.
- Los cuadros que abre una ficha (`Popover`) miden a lo más el alto que queda en la pantalla y se
  desplazan por dentro: en un teléfono, «Aplicar» siempre se alcanza.
- En la lista de una sola opción, cada opción es un botón: las flechas recorren sin elegir, y Enter,
  Espacio o un clic eligen y cierran. Con botones de opción del navegador, cada flecha elegía, cerraba
  el cuadro y pedía datos.
- **El selector y el rango de fechas son una ficha** que dice qué filtra y lo elegido
  («Tienda Todas», «Período Este mes») y abre un cuadro: la lista, con búsqueda si son muchas, o los
  atajos y la hoja del mes. En el rango, el primer día elegido es el inicio y el segundo el término
  (si va antes, se dan vuelta), y «Aplicar» los usa.
- **Segmentado, granularidad y comparación** son un selector de vista de una sola pieza: un carril
  apagado con la elegida en blanco, y el nombre del grupo a la izquierda, en la misma línea.

No cambia el documento de la página ni el de ningún widget: cambia cómo se dibuja lo que ya dicen.

### 3b. Como se ve cada pieza, según la muestra

- **Borde de un botón secundario y de una ficha**: `--mx-border-strong`, el filo del tema corrido un
  8 % hacia la tinta (`mixedColors` en `theme-scales.ts`). Con el tema de fábrica da el de la
  muestra, y el de un tema propio sale de sus colores: ningún tema guardado cambia.
- **Selector de vista**: el carril va con el velo de lo agrupado (`accent`) y la opción elegida del
  color de una tarjeta, con filo y sombra; en claro es más clara que el carril y en oscuro, más honda.
- **La ficha del período** nombra lo que es una semana, un mes o un año enteros («Semana 51» con sus
  fechas en gris, «diciembre de 2026», «2026»). La semana es del año en que caen la mayoría de sus
  días, con la semana que empieza el día que dice el espacio; con el lunes es la de ISO 8601.
- **La lista de una sola opción** es un menú de filas, sin círculos: la elegida en gris y con su
  visto bueno.
- **«Nada elegido» se puede escribir**: el selector (versión 2 de su widget) suma la opción
  `allLabel`, porque «Todas» no concuerda con cualquier lista. Vacía, usa el texto de la app. La
  conversión de la versión 1 deja el widget como estaba.

### 4. El contraste del borde de un campo no baja

El borde de un campo sigue en 3 a 1 contra el fondo (ADR 0222). La muestra lo lleva más suave. Queda como
**propuesta** para el equipo: la ficha de un filtro y el botón de un selector se reconocen por su texto y su
flecha, que es lo que pide la regla de contraste de los controles, así que podrían llevar el borde
suave de una tarjeta; los campos donde se escribe, no.

## Consecuencias

- Las capturas de referencia de los recorridos cambian y hay que volver a tomarlas.
- Quien arma una página con los controles repartidos en columnas anchas los ve separados: la ficha
  va al principio de su celda. Juntarlos más es poner celdas más angostas.
- Un recorrido que elegía con `selectOption` sobre un `Select` ahora abre el botón y elige la opción.
