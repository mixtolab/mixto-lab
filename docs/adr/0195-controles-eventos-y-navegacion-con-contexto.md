# 0195. Los eventos de un widget, los controles y la navegación con contexto

Fecha: 2026-11-27. Estado: aceptada, revisada (tarea 17 de F2, otro cambio, primera tanda). Toca dos rutas
sensibles: `packages/widgets/src/` (`view.ts`, lo que recibe el componente) y
`apps/web/src/server/page-viewer.ts` (lo que el servidor entrega al visor).

## Qué faltaba

El documento de página ya declara interacciones (`set_variable`, `clear_variables`, `open_page`,
ADR 0151) y cada tipo declara sus eventos (ADR 0157), pero un componente no tenía cómo emitir un
evento ni cómo leer la variable que muestra (ADR 0178, «Para las tareas que siguen»). Sin eso no hay
controles, selección cruzada ni navegación.

## Decisión

### 1. El widget emite un nombre; qué pasa lo dice el documento

`WidgetViewProps` suma `interactions` (`packages/widgets/src/view.ts`):

- `emit(evento, detalle)`. El detalle trae lo que el evento tenga: `value` (lo que eligió un
  control), `row` (el punto elegido: el índice de una fila de `data.main.rows`) y `only` (de las
  variables que el evento limpia, cuáles).
- `events`: por evento, qué variables escribe, cuáles escribe desde el punto, cuáles limpia y si
  abre una página. Un evento sin interacciones no está, y emitirlo no hace nada.
- `variables`: **solo las que nombran sus interacciones**, con etiqueta, tipo, valor, si están en el
  valor de la página y, en una de campo, sus candidatos. Así un control lee lo que muestra de la
  variable de su `set_variable`, y un widget no ve el resto del estado de la página.

El componente no recibe la dirección, el enrutador ni el documento. El visor resuelve el evento con
las interacciones del documento (`apps/web/src/lib/viewer/interactions.ts`, `resolveEvent`), en su
orden: la que viene después manda sobre la misma variable. El visor sigue sin nombrar ningún tipo.

**Por qué el contrato no alcanzaba, y cómo queda.** Lo que fijó la tarea 9 (ADR 0166, punto 3) para
`WidgetViewProps` eran el id, el tipo, las opciones, los datos, el idioma, el formato y las áreas: todo
de lectura. El resumen aprobado del contrato (ADR 0157) declaraba los eventos de un tipo, pero dejaba
«qué recibe el componente» fuera, así que un tipo podía declarar `change` y no tenía cómo emitirlo, ni
cómo saber qué valor mostrar. `interactions` es lo mínimo que falta: un `emit` y lo que el documento
dice de sus propios eventos. Es **opcional** (`interactions?: WidgetInteractions | undefined`): un
widget que no emite eventos (los de las tareas 12, 13, 14 y 15) no la lee y sus pruebas no la pasan, y
para ellos no cambia nada. El visor la pasa siempre; sin interacciones en el documento llega con
`events` y `variables` vacíos. Un control que no la recibe, o que no encuentra la variable de su
evento, lo dice en su celda (`widgets.controls.unbound`) en vez de dibujar algo que no haría nada.

### 2. Qué valor escribe cada acción

- **`set_variable` sin `from`** escribe `detail.value` si a simple vista es del tipo de la variable
  (`fitsVariable`). La revisión completa la hace el servidor al leer la dirección (ADR 0178): el
  navegador no carga Zod.
- **`set_variable` con `from`** (selección cruzada) escribe la celda del punto (`valueFromCell`):
  texto, número, lógico, fecha fija, un candidato de una variable de campo, o un elemento de una
  lista. **Elegir otra vez lo ya elegido lo quita**: en una lista sale ese elemento y en las demás
  la variable queda sin nada elegido (una de campo no cambia: no puede quedar sin valor). Un rango,
  una comparación y una granularidad no salen de una celda: no se escribe nada.
- **`clear_variables` vuelve cada variable al valor de la página**, y deja de recordarla (propuesta:
  el ADR 0151 solo lo decía para una de campo). Es lo mismo que «Volver a los valores de la página»,
  variable por variable: el autor que quiere «nada elegido» pone ese valor por defecto. Con `only`
  el widget acota a algunas de las que el evento nombra, nunca a otra.
- **`open_page`** pasa un valor fijo, una variable **como queda después del evento** o una celda del
  punto. Si un evento abre una página, solo navega allá: sus cambios de variable no se aplican antes
  en esta página (dos navegaciones seguidas dependerían de su orden).

### 3. La cascada no es una pieza nueva

Un control con opciones de un dataset es un widget con datos: sus opciones son las filas de su forma
principal. Depender de otro control es nombrar la variable del padre en su enlace de datos (un
parámetro o un filtro): el recálculo selectivo (ADR 0178, punto 5) ya vuelve a pedir sus opciones
cuando el padre cambia. Lo que faltaba es que el hijo no se quede con un valor que ya no está en su
lista: el padre declara `clear_variables` sobre el hijo en su mismo evento.

### 4. La dirección de la otra página

`open_page` nombra un id; el visor vive en `/w/<espacio>/p/<nombre>`. El servidor entrega, en vez
del id, el nombre en la dirección de cada destino (`targetSlugs`, una consulta por página vista):
solo páginas de este espacio y ya publicadas. Un destino que no está llega como `null`, el clic no
navega y la página lo dice (`viewer.variables.notOpened`). El destino decide por su cuenta si quien
llega lo puede ver.

Los valores viajan como texto (`passSearch`): aquí no se sabe de qué tipo es cada variable del
destino, y allá se revisan como en cualquier dirección. Lo que no se nombra sale de la preferencia o
del valor de la página. Si no caben en el tope de 6.000 caracteres no se navega: no se manda una
dirección a medias.

### 5. Un cambio no saca de la dirección a otra variable (menor K6b de otro cambio)

`change` descartaba sin aviso una variable que ya estaba en la dirección cuando otra crecía. Se
decidió **no dejar crecer** (`changeSearch`): si con los valores nuevos no cabe uno de ellos, o deja
de caber una variable que hoy sí está, el cambio entero no se aplica y la página dice cuál se quiso
cambiar. Una variable que ya no cabía antes no frena el cambio de otra. La prueba provoca el caso
(`interactions.test.ts`, «no deja crecer»).

### 6. Los controles de la primera tanda

Seis tipos, cada uno en su `packages/widget-control-<tipo>` con el molde del ADR 0173, todos de la
categoría `controls` y todos con un solo evento:

| Tipo                     | Escribe                                        | Opciones de                               | Evento               |
| ------------------------ | ---------------------------------------------- | ----------------------------------------- | -------------------- |
| `control-date-range`     | `date_range`                                   | sus atajos y, si se quiere, dos fechas    | `change` con `value` |
| `control-select`         | `choice`, `text`, `number`, `list`, `field`    | sus datos, o los candidatos de campo      | `change` con `value` |
| `control-comparison`     | `comparison`                                   | no comparar, período o año anterior       | `change` con `value` |
| `control-granularity`    | `granularity`                                  | hora, día, semana, mes (y trimestre, año) | `change` con `value` |
| `control-segmented`      | `choice`, `text`, `number`, `field`, `boolean` | sus datos, los candidatos, o sí y no      | `change` con `value` |
| `control-active-filters` | (ninguna: limpia)                              | las variables de su `clear_variables`     | `clear` con `only`   |

- **Lo común va en `@mixto/widgets-kit`, no copiado en cada control:** `control.ts` (qué variable
  muestra un control, cuándo dos valores son el mismo, las opciones que salen de los datos, el valor
  al elegir y la búsqueda sin mayúsculas ni tildes), `control-text.ts` (los atajos de fechas y cómo
  se lee un valor de cualquier tipo) y `choice-group.tsx` (el grupo de opciones con los controles
  del navegador: botones de opción o casillas, en fila como los chips de Tinta o en lista).
- **Los atajos de fechas no se calculan en el navegador.** Cada atajo escribe un rango relativo
  (`{ kind: "relative", preset: "this_month", … }`), que el servidor resuelve en la zona del espacio
  (ADR 0187), igual que el valor por defecto de un parámetro. «Otras fechas» escribe dos días sin
  hora (`fixed`), que no tienen zona.
- **Elegir lo ya elegido** en un selector múltiple lo quita, y una lista vacía queda sin nada elegido
  (`null`: el filtro no se aplica), no como lista vacía.
- **Un valor que el control no ofrece** (un rango relativo de otros días, un corrimiento de
  comparación, que llega del documento o de la dirección) se muestra también, elegido: la persona ve
  qué se está mirando aunque no lo pueda elegir desde ahí.
- **Topes.** Un control lee a lo más 500 opciones de sus datos (`CONTROL_OPTIONS_MAX`); el segmentado
  dibuja a lo más 12 (`SEGMENTS_MAX`). Las que pasan no se ofrecen y el control lo dice
  (`widgets.controls.truncated`); los datos cortados por la forma también.
- **La etiqueta** es la de la variable (su `label`, o su nombre). Va arriba en texto apagado, como
  los filtros de Tinta, o solo para el lector de pantalla (`showLabel: false`) cuando el título de la
  celda ya la dice.
- **Al teléfono** cada opción mide lo que un toque (`max-md:min-h-touch`), como los chips de Tinta.

### 7. La versión 2 de los indicadores (tercera ronda)

`kpi-card` y `kpi-row` pasan a la versión 2, que solo suma el evento `select` (el toque en un
indicador): trae el punto (la fila 0, la única que tienen) y, como `value`, el nombre del campo del
indicador, para escribir una variable de campo (`value: ["field"]`, el selector de métrica de otro
widget). Con `from: { kind: "point", field }` escribe la cifra de cualquier columna de esa fila, y
con `open_page` la lleva a otra página.

- **La conversión de la 1 a la 2 deja el widget como está** (`upgrades[1]`): nada de la versión 1
  deja de valer. La copia congelada de la 1 no cambia; la de la 2 la escribió `writeMissingFrozen`.
  La suite de contrato de cada uno corre las dos versiones y un ejemplo de la 2 con el evento.
- **Lo común va en `@mixto/widgets-kit/control`:** la declaración del evento
  (`SELECT_EVENT_DECLARATION`), `pointSelection` (emite y dice cuál está elegido) y la clase del
  botón (`PICK_TARGET`). No se copia en cada indicador.
- **Solo hay botón si el documento le da interacciones a `select`.** Sin ellas (o en un documento
  de la versión 1) el indicador se dibuja como antes: no se ofrece algo que no haría nada.
- **El botón es el nombre del indicador** (en la tarjeta, la cifra más el campo para el lector de
  pantalla, porque su nombre es el título de la celda) y su área de toque cubre el indicador
  entero. `aria-pressed` dice si una variable de campo de su evento vale ese nombre, y la elegida
  se subraya con el color primario del tema: no se marca solo con color.
- **El nombre que se escribe es el de la columna del resultado** (el `name` de la medida). Es lo
  mismo que eligen los candidatos de una variable de campo, que son campos de salida de la forma
  (ADR 0151): una tarjeta con `slots.value: [{ kind: "variable", name: "metrica" }]` muestra lo
  que se tocó en la fila. Un nombre que no es candidato no se escribe (`fitsVariable`).
- **El recorrido de resumen a detalle** (`apps/web/e2e/controles.ts`, en escritorio y teléfono)
  lo usa entero por la ruta de datos de verdad: el segmentado elige la región, la fila cambia la
  métrica de la tarjeta, la tarjeta abre el detalle con las dos (`open_page`), allá los filtros
  activos quitan la región, y el botón de atrás vuelve al detalle filtrado y al resumen como quedó.

### 8. La vara de 300 ms, con la ruta de datos (cuarta ronda)

Medida sobre el recorrido de resumen a detalle, con la ruta de datos de verdad (tarea 8, ADR 0183),
la fuente de prueba en Postgres local y el armado `standalone` de los recorridos
(`MIXTO_BUILD_TEST_WIDGETS=1 pnpm build`), en el M1 Pro de 8 núcleos: del clic en una región del
control segmentado a la tarjeta con la cifra nueva, que es `change`, la página armada de nuevo en
el servidor y la petición de datos de los widgets que usan la región. **12 cambios, entre 90 y
222 ms, mediana 118 ms.** El botón de atrás, de 82 a 89 ms. Incluye la espera de Playwright entre
un intento y otro de `toContainText`, así que es una cota por arriba. La prueba lee el reloj y no
quedó en el repo: es un `.spec.ts` temporal que usa `prepararResumen` de `e2e/controles.ts`, toca
`Sur` y `Norte` por turnos y toma `performance.now()` antes del clic y después de
`expect(tarjeta).toContainText(cifra)`; se corrió con `~/.mixto/e2e-con-turno.sh <ese archivo>`.
No cuenta un equipo medio ni una fuente remota.

`targetSlugs` tiene su prueba con Postgres (`page-viewer.test.ts`, «cada página que abre un widget
llega con su dirección»): un destino sin publicar llega como `null`, y también uno de otro espacio,
aunque la versión publicada lo nombre (escrita a mano en la base, porque publicar no lo deja). Sin
la condición del espacio, o sin la de publicada, da rojo.

## Qué se supone, y qué pasa si falla

- **El punto es una fila de la forma principal que el widget tenía a la vista.** Si los datos
  cambiaron entre el dibujo y el clic, el índice se lee contra el resultado que el visor le pasó a
  ese dibujo; una fila o una columna que no está no escribe nada.
- **Dos pestañas o un clic doble:** cada evento es una navegación a una dirección completa; gana la
  última, como en el ADR 0178. No se pierde ni se corrompe nada guardado.

## Topes

No hay cola ni caché nueva. La consulta de destinos pide a lo más tantas páginas como interacciones
tiene la página vista, y la corta el plazo de sentencia de la conexión.

## Para las tareas que siguen

**Lo que falta de la tarea 17** (esta ronda dejó el camino de los eventos, sin ningún control):

1. ~~Los seis controles de la primera tanda~~ (segunda ronda, punto 6), con la prueba de componente
   de cada uno (tercera ronda). La versión 2 de los indicadores con `select` quedó en la tercera
   ronda (punto 7).
2. ~~La selección cruzada y la navegación desde los indicadores~~ (tercera ronda, punto 7).
3. ~~El recorrido de resumen a detalle con el botón de atrás, en escritorio y teléfono, y las
   capturas en `docs/marca/widgets/controles/`~~ (tercera ronda, punto 7). ~~La habilidad
   `verificar-mixto`~~ (cuarta ronda): el botón de atrás no lo puede apretar, lo cubre el recorrido.
4. ~~La prueba de `targetSlugs` con Postgres (`page-viewer.test.ts`): un destino sin publicar o de otro
   espacio llega como `null`.~~ (cuarta ronda, punto 8).
5. ~~Volver a medir la vara de 300 ms con la ruta de datos de la tarea 8~~ (cuarta ronda, punto 8).
6. La selección cruzada desde los gráficos, cuando entre el PR base de la tarea 14.
7. ~~La bitácora de F2~~ (cuarta ronda).

**Mejora posible.** El lector de pantalla lee la tarjeta elegible como «21 (mirar tickets)», con el
nombre de la columna: una columna del resultado no trae etiqueta. Se podría tomar la del candidato
de una variable de campo que la nombre (`choices`), cuando la hay.

## Cambios de la revisión (28-nov-2026)

Revisó: Fable 5.2, esfuerzo alto. El resumen del contrato (`interactions` en `WidgetViewProps`, los
cuatro tipos nuevos y lo que suma `page-viewer.ts`) queda aprobado tal como está en «Decisión»,
puntos 1 y 4.

**Un segundo evento se arma sobre el primero.** Cada cambio es una navegación, y mientras el servidor
arma la página la que se ve sigue con los valores de antes. Un segundo control tocado en ese rato
(el segmentado y enseguida la fila de indicadores, por ejemplo) armaba su dirección con
`page.variables`, es decir con el valor viejo del primero: el primer cambio se perdía sin aviso, y
si su variable se recordaba, la preferencia guardada quedaba distinta de lo que se veía. «Gana la
última» (el supuesto de arriba) vale para dos clics en el mismo control, no para dos controles. Solo
funcionaba si el servidor respondía antes del segundo toque.

Ahora `apps/web/src/lib/viewer/pending-values.ts` guarda los valores de la última navegación hasta
que llega su página (la que se ve tiene la dirección que se pidió) o la persona va atrás o adelante
(`popstate`). Una página de una navegación anterior que llegue antes no lo suelta. `go` y `apply`
de `useVariableUrl`, y `resolveEvent` en el visor, trabajan sobre `latest()`: las variables con lo
pendiente encima. No hay plazos: no depende de cuánto tarde el servidor.

- La prueba que lo provoca: `controles.spec.ts`, «dos controles tocados seguidos, antes de que
  responda el servidor, quedan los dos». Retiene las respuestas de navegación del resumen hasta
  después del segundo toque. Con el código anterior da rojo; con el arreglo, verde.
- La lógica, sin navegador: `pending-values.test.ts`.

**Supuesto, y qué pasa si falla.** Lo pendiente se suelta al ver la dirección pedida. Si el servidor
redirige a otra página, el visor se desmonta y lo pendiente se va con él. Si una navegación falla,
Next recarga la página entera. En ningún caso se guarda nada distinto de lo que la persona eligió.
