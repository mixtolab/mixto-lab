# 0178. Las variables de la página: dirección web, preferencia por persona y recálculo selectivo

Fecha: 2026-11-26. Estado: aceptada, revisada. Tarea 10 de F2 (N3). Suma a lo que dejaron
los ADR 0151 (las variables del documento) y 0166 (el visor).

## Qué faltaba

El visor dibujaba cada página con los valores por defecto y pedía los datos con `variables: {}`. Una
vista filtrada no se podía compartir.

## Decisión

### 1. Un valor tiene la forma del valor por defecto, y se revisa con las mismas reglas

Un rango es `{ kind: "fixed", from, to }` o `{ kind: "relative", preset, days, previous }`, y «nada
elegido» es `null`. `parseVariableValue` (`packages/core/src/page-variables.ts`) revisa un valor
poniéndolo en el lugar del `default` de su variable: el mismo esquema y la misma `checkVariable` del
documento v1. No hay una segunda lista de lo que vale. Además rechaza un texto que la base no
guarda, y una comparación por una regla que la página no nombra (`pageComparisonRuleNames`, ADR
0162): así un enlace abre con el valor de la página y lo dice, en vez de fallar al pedir los datos.
El documento v1 no cambió.

### 2. Precedencia: dirección web, preferencia, valor por defecto

Se decide variable por variable (`lib/viewer/variables-resolve.ts`, en el servidor).

- Un valor de la dirección que no calza con su tipo vuelve al **valor por defecto**, no a la
  preferencia, y la página lo dice con la etiqueta de la variable. El texto que llegó no se repite.
- Un nombre que la versión publicada no declara no entra, y la página dice que el enlace traía
  filtros que no tiene.
- La preferencia solo vale en variables con `remember`. Una que ya no calza (la página cambió) se
  ignora sin aviso: no la trajo nadie en un enlace.

### 3. Cómo viajan en la dirección

`v.<nombre>=<texto>` (una lista repite el parámetro), `vn=<nombre>` para «nada elegido» y
`ve=<nombre>` para una lista vacía. Así ningún texto se confunde con «nada». Los rangos son
`2026-01-01..2026-03-31` o `last_days.30.prev`, y las comparaciones `shift.4.week`. Los demás
parámetros de la dirección se conservan.

- **El visor escribe todas las variables, ordenadas por nombre**, también las que están en su valor
  por defecto. Es lo que hace fiel al enlace: quien lo abre no mezcla su preferencia con la vista de
  quien lo mandó. Se ordenan por nombre porque el documento se guarda en un `jsonb`, que no conserva
  el orden de las claves.
- Al abrir con una dirección incompleta, el visor la completa con `history.replaceState`, sin
  recargar. Cambiar una variable es `router.push`: el botón de atrás vuelve al valor anterior.
- **Tope: 6.000 caracteres** para la parte de las variables. La dirección llega en las cabeceras de
  la petición, que Node limita a 16 KiB con las cookies. Si no cabe, las que están en su valor por
  defecto se escriben como `vd=<nombre>` («el de la página»). Si aún no cabe, las más largas quedan
  fuera y la página dice cuáles. Un cambio cuyo valor no cabe no se aplica, y se dice.
- **Un valor relativo viaja relativo.** «Este mes» compartido hoy y abierto el mes que viene muestra
  el mes que viene: es lo que la persona eligió. Quien quiera fijar fechas manda un rango fijo.

### 4. No es un permiso

Quien ve una página puede poner cualquier valor válido en cualquier variable que ella declara. Lo
que la dirección no puede hacer:

- sumar variables, widgets, parámetros o filtros: solo existen los de la versión publicada, y un
  valor fijo del documento no es una variable;
- ver un widget oculto por grupo (la condición sigue sin cumplirse) o una página sin acceso;
- entregarle a quien calcula los datos algo sin revisar: `openPageData` revisa de nuevo cada valor
  que manda el navegador, y `page.variables` es lo único que la tarea 8 puede usar.

Una variable `choice`, `text`, `number` o `list` no tiene candidatos en el documento: acepta
cualquier valor de su tipo. **Una restricción de filas no se hace con una variable ni con
`visibleWhen`**: es de las reglas de acceso del dataset (ADR 0032), que la ruta de datos aplica con
quien mira.

### 5. Recálculo selectivo

El servidor entrega por widget `uses`: las variables que nombra su enlace de datos, también en las
formas adicionales (`widgetDataVariables`). Una prueba la compara con lo que `checkPage` dice que
cada widget nombra. Al cambiar la dirección, el servidor vuelve a armar la página (la visibilidad se
decide allá, ADR 0166) y el navegador pide, en una sola petición, solo los widgets cuyos `uses`
cambiaron de valor y los que se ven por primera vez. Uno que se oculta y vuelve sin cambios conserva
sus datos. Una petición abierta de la que ya nadie espera nada se aborta, así que a lo más queda una
abierta por widget. Las opciones de un widget y `visibleWhen` no cuentan para pedir datos.

### 6. Preferencia por persona

Va en la base, en `user_page_state`. **No en una cookie ni en `localStorage`:** serían del
navegador y no de la persona. No la seguirían a otro equipo, y la heredaría quien entre en el mismo
navegador. Tampoco en `app_setting` ni en los atributos de las personas: los atributos deciden qué
filas ve cada quien. El orquestador autorizó la migración
(26-nov-2026).

- **La tabla** (migración 0040): a lo más una fila por persona y página, `document` con el documento
  `page-state` v1 y su versión, y `updated_at`. Lleva `workspace_id`, como las demás tablas del
  espacio, y la clave compuesta impide una fila de una página de otro. Se va en cascada con la
  página, la persona y el espacio. Quitar a alguien del espacio no la borra: no se la puede leer ni
  escribir mientras no vuelva.
- **Se guarda cuando la persona cambia una variable en la página** (`change`), nunca al dibujarla.
  Al dibujar no se distingue un cambio propio de un enlace que mandó otra persona: abrir un enlace
  no cambia lo recordado. Tampoco lo cambia escribir la dirección a mano.
- **«Volver a los valores de la página» olvida** esas variables, en vez de recordar el valor por
  defecto de hoy: así la persona sigue al de la página si cambia.
- `PATCH /api/w/[slug]/pages/[pageId]/state` pide `page.view` a través de `getPage`. La persona sale
  de la sesión. Solo entran las variables publicadas con `remember`, revisadas contra su tipo; una
  que no calza rechaza el pedido entero. Al guardar salen las que la página ya no recuerda, así la
  fila no pasa de las variables de la página (50). No se audita: es de la persona y no cambia nada
  de lo que otros ven.
- **A la vez:** la fila se crea si falta y se bloquea (`for update`) antes de leerla, así dos
  pedidos de la misma persona no se pisan (prueba con dos sesiones y una barrera; sin el candado da
  rojo). Dos pestañas que cambian la misma variable: queda la última que llega.
- **En el navegador va una petición a la vez** (`preference-saver.ts`): dos cambios seguidos no
  pueden llegar al revés. Lo elegido mientras tanto se junta en una sola pendiente, que no pasa de
  las variables de la página. Cada petición la corta el navegador a los 20 s. Si falla, la pantalla
  lo dice y no se repite sola.
- **Lo guardado que esta versión no sabe leer** (de una versión más nueva) no se pisa: la página
  abre sin preferencia y guardar falla.
- **Hasta la tarea 17 ningún control elige un valor.** La lectura, la precedencia, el guardado y el
  olvido funcionan; desde la pantalla solo se puede olvidar.

## Qué se supone, y qué pasa si falla

- **Que Next (16.4.6, versión fija) intercepta `history.replaceState`** en un efecto de su
  enrutador, padre del visor (`next/dist/client/components/app-router.js`). Si el visor y el
  enrutador se montan en el mismo pintado, el efecto del visor corre antes, y una llamada directa
  borra el estado que Next guarda en la entrada: al volver a ella, el botón de atrás no hace nada.
  Por eso la dirección se completa en una microtarea. Medido con `visor-variables.spec.ts`:

  | Armado                             | Sin la microtarea    | Con la microtarea |
  | ---------------------------------- | -------------------- | ----------------- |
  | Como está (`w/[slug]/loading.tsx`) | verde                | verde             |
  | Sin `loading.tsx`                  | rojo al volver atrás | verde             |

  Hoy el visor se hidrata después del enrutador porque `loading.tsx` lo pone bajo `Suspense`, así
  que **el recorrido no da rojo si solo se quita la microtarea**: ella cuida que esto no dependa de
  ese archivo. Para repetir la tabla: borrar `loading.tsx`, cambiar `queueMicrotask(` por una
  llamada directa, y correr `pnpm build` y ese recorrido. Si una versión nueva de Next dejara de
  interceptar la función así, el recorrido (dirección incompleta, un cambio y atrás) lo dice. No
  toca datos.
- **Que 6.000 caracteres caben** en lo que haya delante de la app. Un proxy con un tope menor
  respondería con error a un enlace largo; con las direcciones de las páginas normales no se llega.
  No se pierde nada.
- **Que una vuelta al servidor por cambio basta para la vara de 300 ms** con datos en caché. No se
  midió: la ruta de datos es de la tarea 8. La revisión la midió sin esa ruta (ver «Cambios de la
  revisión»).

## Propuestas: lo que el plan no pedía

- El botón «Volver a los valores de la página». Los controles que eligen un valor son de la tarea
  17: sin este botón, nada en la pantalla cambiaría una variable.
- El formato de la dirección, `vd`, el tope y los avisos.
- Que un valor relativo viaje relativo.

## Para las tareas que siguen

- **Tarea 8.** Usa `open.page.variables`, nunca lo que trae la petición. La ruta tiene que pasar las `variables` del pedido
  en `DataAsk`: sin eso, un widget que solo se ve con un valor distinto del de la página responde
  `unknown_widget`. Los valores vienen con la
  forma del documento: para el motor de forma, una fecha o un rango relativo se resuelven con
  `resolveDatePreset` y `resolveRangePreset` en la zona del espacio, y un rango pasa a `[desde,
  hasta]`. `null`, `""` y `[]` son «nada elegido» (el motor no aplica ese filtro). Un valor de
  variable no pasó por ninguna lista del dataset: la compilación lo trata como cualquier parámetro.
- **Tarea 17.** Un control cambia una variable con `change` de `useVariableUrl`
  (`components/viewer/variable-bar.tsx`), que escribe la dirección. `WidgetViewProps` no tiene
  todavía cómo emitirlo: es del contrato de widget. `clear_variables` sobre una variable de campo la
  vuelve a su valor por defecto (ADR 0151). La navegación con contexto arma la dirección de destino
  con `variableSearch`; lo que no nombre sale de la preferencia o del valor por defecto.
- **Tarea 31.** La vista por defecto va entre la dirección y la preferencia: es una fuente más de
  `resolveVariables`.
- **Mejora posible.** Al copiar el enlace, ofrecer fijar las fechas relativas.
- **Mejora posible.** Si la vara de 300 ms no se cumple con la vuelta al servidor, resolver en el
  navegador los cambios que no tocan la visibilidad.

## Cambios de la revisión

Revisó: Opus, esfuerzo alto (27-nov-2026). Sin graves: no cambió código.

- **La vara de 300 ms, medida en parte.** De clic en «Volver a los valores de la página» a la celda
  con el valor nuevo, que es el mismo camino que usará `change`: `router.push`, la página armada de
  nuevo en el servidor y la petición de datos. Con el armado `standalone` de los recorridos
  (`MIXTO_BUILD_TEST_WIDGETS=1 pnpm build`), Postgres local, la fuente de prueba en el navegador
  (sin ruta de datos) y una página de cinco widgets: 12 cambios, entre 25 y 60 ms, mediana 40 ms. El
  botón de atrás, entre 6 y 21 ms. No cuenta la ruta de datos (tarea 8) ni un equipo medio: la vara
  sigue sin poder darse por cumplida hasta medirla con datos de verdad. La prueba que midió lee el
  reloj y no quedó en el repo.
  _Nota del 28-nov-2026:_ medida otra vez con la ruta de datos de la tarea 8, desde un control de
  la tarea 17: 12 cambios entre 90 y 222 ms, mediana 118 ms (ADR 0195, punto 8).
- **Probado y sin falla:** un campo que no es candidato de una variable `field`, o «nada» en ella,
  no entra por la dirección, por `openPageData` ni por el `PATCH`; un número `1e999`, un rango
  `this_month.30` o `last_days` sin días, `%00` y un valor repetido vuelven al de la página; quien es
  de otro espacio no lee ni escribe la preferencia de una página de este; la fila se va al borrar la
  persona y al borrar la página. Quitando el filtro por persona, la revisión en `openPageData`, la
  mirada a `remember` o el «solo lo que cambió», sus pruebas dan rojo (1, 3, 1 y 6 fallan).
- **Queda como menor:** al cambiar una variable con `change`, si otra que ya estaba en la dirección
  deja de caber, se cae sin aviso (ver el informe de la revisión).

## Nota del 27-nov-2026 (ADR 0185)

La ruta de datos ya pasa las `variables` del pedido en `DataAsk` y da forma con
`open.page.variables`. Pide además la revisión estricta (`DataAsk.strict`): una variable que la
página no declara o un valor que no calza se rechaza diciendo cuál, en vez de valer su valor por
defecto. Abrir la página sigue como aquí.
