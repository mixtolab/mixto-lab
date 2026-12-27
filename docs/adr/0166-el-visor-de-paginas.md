# 0166. El visor de páginas: widgets desde la instalación, estados, aislamiento y datos por partes

Fecha: 2026-11-26. Estado: aceptada, revisada. Tarea 9 de F2 (N3). Toca rutas sensibles
(`packages/widgets/src/`, `.pnpmfile.cjs`, `scripts/connectors-installed.cjs`,
`scripts/generar-conectores.mjs`): lleva revisión propia antes de entrar a main.

## Qué faltaba

El documento de página (0151), el contrato de widget (0157) y las páginas guardadas (0159) no
tenían quien las dibujara. `getPageDeps` armaba un registro vacío, así que ninguna página con
widgets se podía publicar.

## Decisión

### 1. El registro de widgets sale de la instalación (patrón del 0081)

- **Un widget es `packages/widget-<tipo>`**, con nombre `@mixto/widget-<tipo>`, que exporta en `.`
  la definición (`export const widget`) y en `./client` su carga (`export const load`), la misma
  función que usa la definición. La regla está en `scripts/connectors-installed.cjs`
  (`findWidgets`), junto a la de conectores. `.pnpmfile.cjs` se los suma a la app,
  `check-deps` les aplica la regla de `src/` del 0094 y que no dependan de otro widget ni de un
  conector, y `scripts/generar-conectores.mjs` escribe dos archivos que no se suben:
  `apps/web/src/widgets-generated/server.ts` y `client.ts`. Van en una carpeta propia porque la
  prueba del reemplazo atómico del 0081 exige que junto al registro de conectores no quede nada
  más. No cambia ningún `turbo.json`: la tarea `conectores` de la app ya corre el generador y sus
  entradas ya incluyen la regla, el generador y el código de los paquetes.
- **El tipo y el origen salen de la carpeta.** La definición tiene que declarar el tipo de su
  carpeta, y `widget-x-…` es de afuera; las demás, del catálogo. El paquete no puede decirlo en
  otro campo. Un paquete que no calza (sin `widget`, otro tipo, otra carga) detiene el registro
  nombrando cada paquete (`apps/web/src/server/widgets.ts`).
- **Qué se supone:** que todo lo que hay en `packages/` es código que el repo revisa. La carpeta
  no impide que alguien con acceso al repo llame `widget-medidor` a un paquete suyo. El día que
  haya widgets de terceros instalables (F6), quien los instale tiene que dar el origen, no el
  paquete.
- **La condición de terminada** («sumar uno solo cambia su carpeta y el lockfile») la prueba
  `scripts/crear-widget.test.mjs` en una copia desechable: suma un widget, compara el contenido de
  todos los archivos antes y después y exige que fuera de su carpeta solo cambie `pnpm-lock.yaml`,
  que la app compile y que su registro lo liste.

### 2. Los widgets de prueba solo entran en un armado de prueba, y solo existen con `ENABLE_TEST_WIDGETS=1`

Los recorridos y `verificar-mixto` necesitan un widget que falle al dibujarse y otro que dibuje
filas, en la app armada. `packages/widget-x-mixto-prueba-rota` y `-valor` llevan
`mixto.testOnly: true` (solo permitido en `widget-x-…`; un valor que no sea booleano detiene el
registro). Hay dos llaves, y hacen falta las dos:

- **Al armar, `MIXTO_BUILD_TEST_WIDGETS=1`.** Sin ella, el generador
  (`scripts/generar-conectores.mjs`, `widgetsForBuild`) no los escribe en el registro del servidor
  ni en el mapa de cargas del navegador, y `apps/web/next.config.ts` no los pasa a
  `transpilePackages` (`testWidgetsLeftOut`), así que ni su nombre queda en la configuración que
  guarda el armado. Su código no entra. Otro valor que no sea `1`, `0` o vacío detiene el armado.
  La regla vive en `scripts/connectors-installed.cjs`, junto a la de qué es un widget. Está declarada en el `env` de turbo (`apps/web/turbo.json`)
  en las tareas que corren el generador. Solo la ponen los armados de los recorridos: el trabajo
  `flows` de la CI y el paso de armado del control local. La imagen
  (`deploy/server/Dockerfile`) arma con ella en `0`, y un despliegue serverless arma sin ella.
- **Al correr, `ENABLE_TEST_WIDGETS=1`.** El servidor solo registra los que el armado trae con
  esta variable (documentada en `docs/instalacion.md`, «Widgets de prueba»). Sin ella, publicar
  uno responde `unknown_widget_type`, el visor no lo dibuja y la puerta de datos no le pide nada.

Con la de armado apagada, la de ejecución no hace aparecer nada: no hay qué registrar.

**Lo prueban:**

- `scripts/widgets-installed.test.mjs`: qué entra según la variable de armado.
- `scripts/widgets-de-prueba-en-armado.mjs`: revisa un armado (trozos, mapa de cargas, trazas
  `.nft.json`, paquetes) y falla con un rastro de ellos. Lo corren el trabajo `build` de la CI
  sobre `apps/web/.next` y el `Dockerfile` antes de seguir armando la imagen.
- La prueba de la imagen: arranca la app con `ENABLE_TEST_WIDGETS=1`, comprueba que un widget de
  prueba no se publica y revisa la carpeta entera de la imagen.

Los recorridos corren sobre un armado con los widgets de prueba, y la imagen se arma aparte, con su
propio `pnpm --filter @mixto/web build`. Nunca hubo un solo armado. La diferencia entre los dos
armados es la que fija el generador: los dos paquetes de prueba, sus líneas en el registro y sus
trozos. Su componente va en un trozo aparte que solo se descarga si una página lo dibuja.

### 3. Qué recibe el componente (`packages/widgets/src/view.ts`)

`WidgetViewProps`: `id`, `type`, `options` (resueltas, con sus valores por defecto), `data`
(`main` y `extra`, o `null`), `locale` (el idioma de la pantalla), `format` y `areas` (lo que va
en cada área de un contenedor, ya dibujado). No cambia el contrato de widget del 0157: lo dejaba para esta tarea. El resultado es
`ShapedResult` del motor de forma; una asignación en `lib/viewer/pieces.test.ts` deja de compilar
si cambia. La comparación de período (tarea 7, aún fuera de main) no está en
`WidgetData`: la suma quien la dibuje primero (tareas 8 y 12), con la forma de la tarea 7.

**El formato (ADR 0164).** Los valores llegan como viajan y se escriben con la función única,
nunca con una propia. El visor entrega **solo datos**, en `format`:

- `environment`: idioma, zona horaria, moneda y comienzo de semana **del espacio**. Los lee la
  pantalla del servidor (`p/[page]/page.tsx`) y bajan como datos planos. El comienzo de semana no
  lo usa hoy la función (no escribe semanas): va para el widget que agrupe o dibuje una.
- `reasonText`: el texto de un valor que no se puede escribir, con las claves `format.reasons` en
  el idioma de la pantalla. Un paquete de widget no tiene el catálogo de la app.

La función **viaja con el código de cada tipo**: el componente importa `@mixto/core/format` y arma
su formateador con `tolerantFormatter(format.environment)`, que ante una zona que el navegador no
conoce sigue sin zona en vez de lanzar (0164, punto 3; si lanzara, el límite de error daría por
rotos todos los widgets con datos). Prepara una función por columna, no por celda. La forma de
cada columna sale de `resolveFormat` con su `type` y con `format` y `decimals`, que
`WidgetColumn` suma como **opcionales**: son los ajustes de la columna del dataset (0038).
`ShapedColumn` del motor de forma hoy no los trae, así que mientras la tarea 8 no los mande manda
el tipo.

Para eso `packages/core/src/format.ts` es una **hoja**: no importa nada en ejecución y se publica
sola como `@mixto/core/format`. `DATASET_COLUMN_MAX_DECIMALS` pasó de `datasets.ts` a ella
(`@mixto/core` lo sigue exportando) y `tolerantFormatter` pasó de `lib/format.ts` de la app, que
un paquete no puede importar. `format-leaf.test.ts` da rojo si la hoja importa algo en ejecución.

`preparePageWidgets` es `validatePageWidgets` widget por widget: publicar exige la página entera,
dibujarla no. Un widget cuyo tipo no está, cuyas opciones no pasan, cuya conversión falla o cuya
revisión lanza sale `unavailable` y los demás salen listos. Esto decide lo que el 0157 dejaba al
visor («lo muestra como error o lo aísla»): se aísla y se registra en el servidor.

### 4. La página y la grilla

- `/w/[slug]/p/[dirección]` dibuja la versión publicada. `server/page-viewer.ts` busca la
  dirección corta en el espacio (sin pasar por la lista de 500) y usa `getPage`, que decide quién
  la ve: quien no edita no distingue una sin publicar de una que no existe; quien edita ve que
  falta publicarla.
  Lo que no se ve se responde con la pantalla de «no encontrada» y **estado 200**, no 404: la
  respuesta ya se está transmitiendo bajo `w/[slug]/loading.tsx` cuando la página lo sabe. El
  recorrido del lector comprueba lo que importa: una sin publicar y una que no existe dan el mismo
  estado, el mismo título y el mismo texto, y ni el título ni el nombre de la página viajan en la
  respuesta.
- Al navegador va un modelo sin ids de datasets, parámetros ni filtros.
- **`visibleWhen`** se resuelve en el servidor: lo que no se ve no viaja ni pide datos. Un grupo
  nunca se cumple (todavía no hay grupos, F3). Una variable se mira contra su valor por defecto
  hasta la tarea 10.
- La grilla son 12 columnas. Las posiciones por punto de quiebre van en un `<style>` con nonce
  (el atributo `style` está bloqueado, 0058); tableta desde `breakpointScale.md` y escritorio
  desde `lg`, la única lista. El alto de cada fila lo pone la celda (`min-height` en pasos de la
  escala de espacio), así la silueta de carga ya tiene el tamaño final y una fila vacía se cierra.
- Los contenedores dibujan sus hijos por área (hasta 10 niveles). Si el contenedor no se puede
  dibujar, sus hijos se muestran igual debajo de su error.
- Un widget fuera de pantalla no carga su código hasta acercarse (`IntersectionObserver`, con
  margen de media pantalla). Al imprimir se dibujan todos.

### 5. Estados y aislamiento

Todo estado sale de `AppDataState` (D5): cargando, sin datos (la forma principal sin filas),
error (con la acción según la clase de F1), sin permiso, incompleto (alguna forma cortada) y
atrasado (parte con `stale`). Un widget que no pide datos no pasa por los estados de los datos; mientras
baja su código sí muestra la silueta de carga. Cada
componente tiene su límite de error; lo que lanza queda en su celda, con «Intentar de nuevo», y se
vuelve a intentar si llega un dato nuevo.
Lo que falla del widget mismo (se cae al dibujarse, su tipo no está o su código no llega) usa el
estado de error del catálogo con su propio título, «No se pudo mostrar este widget»: el título
común habla de datos que no se pudieron cargar, y eso no pasó (se vio al usar la app).

### 6. Cómo pide y recibe los datos (lo que cumple la tarea 8)

Tipos y lectura en `lib/viewer/protocol.ts`.

- **Una petición** por página abierta: `POST /api/w/[slug]/pages/[pageId]/data` con
  `{ protocol: 1, versionId, variables, widgets }`. `widgets` son todos los visibles que piden
  datos, sin repetir. Nunca enlaces ni filtros. `variables` hoy es `{}` (tarea 10). «Intentar de
  nuevo» de un widget pide solo ese.
- **Respuesta:** `200` `application/x-ndjson`, una parte por línea, en cualquier orden y cada
  una apenas está lista. Líneas vacías: se ignoran y mantienen viva la respuesta.
  - `{ widget, status: "ok", data: { main, extra }, stale? }`. Cada forma es un `WidgetResult`.
  - `{ widget, status: "error", code, sourceClass? }`: `code` de `AppError`; `sourceClass`, la
    clase de F1, de la que sale el texto con la acción sugerida. **El error es por widget:** un
    dataset que falla no corta la respuesta.
  - `{ widget, status: "forbidden" }`.
  - **Resultado cortado:** `truncated: true` en la forma; el visor lo dice junto al dato.
  - **Anterior mientras llega el nuevo:** `stale: true`, y después otra parte del mismo widget.
    La última manda.
- **Lo que no llega:** si la respuesta se cierra sin la parte de un widget, queda en error
  (`missing`); si solo llegó la anterior, se queda mostrándola como atrasada. Partes de widgets no
  pedidos se ignoran. Una línea mal formada o de más de 16 MiB corta la lectura. `401`/`403`:
  sin permiso; `409`: «la página cambió», con recargar; otro estado: error.
- **Quién corta y en cuánto:** el visor aborta tras **120 s sin ningún byte** o **600 s en total**
  (`data-source.ts`). Una consulta puede esperar su turno más que 120 s: la ruta tiene que mandar
  líneas vacías mientras trabaja (por ejemplo cada 15 s). Una respuesta cortada no pierde nada: el
  widget ofrece intentarlo de nuevo. Al terminar por cualquier camino el visor aborta la petición: en una
  respuesta que no es 200 el cuerpo sin leer la dejaba abierta (se vio al usar la app).
- **Dos respuestas a la vez** (un reintento mientras la primera sigue abierta): cada widget solo
  acepta partes de la última petición que lo pidió (`data-controller.ts`).
- **La puerta del servidor, ya escrita:** `openPageData` y `servePageData`
  (`server/page-viewer.ts`). La ruta de la tarea 8 pasa por ahí. Antes de leer un dato exige que
  quien pide vea la página y que esté publicada (`not_found`, también a quien edita un borrador),
  que `versionId` sea la publicada (`conflict`, `stale_page_version`) y que cada widget pedido sea
  de esa versión, tenga datos y la persona lo vea (`validation_failed`, `unknown_widget`).
  `servePageData` además deja salir solo las partes de los widgets pedidos. La tarea 8 escribe el
  proveedor (`PageDataProvider`), la ruta, `encodePart` y las líneas vacías.

### 7. El código de cada tipo y el peso

El componente se pide con el `load` del contrato, solo cuando una página lo dibuja
(`lib/component-loader.ts`): una carga compartida por tipo, cortada a los **20 s**, y la que falla no
se recuerda. La memoria tiene a lo más una entrada por tipo instalado.

**Peso.** «Carga inicial» son todos los guiones que el navegador descarga hasta que la página
queda dibujada, sin los trozos de los widgets, comprimidos con gzip (sin las librerías de
gráficos, que ningún widget usa todavía). Se repite desde la raíz con:

```sh
pnpm build && ~/.mixto/e2e-con-turno.sh visor.spec.ts -g "carga inicial"
```

(fuera de esta máquina, `pnpm --filter @mixto/web test:e2e visor.spec.ts -g "carga inicial"`).
El recorrido usa la app ya construida: sin el `pnpm build` mide la anterior. Imprime la cifra y
falla desde 200.000 bytes. Con este cambio, ya junta la tarea 11, imprimió **169,3 kB**
(13 guiones; 165,4 kB los 11 que pide el HTML). Lo que hubo que sacar del armazón para
entrar en el presupuesto:

- `browser-setup.tsx` (layout raíz) importaba Zod solo para ponerlo en `jitless`: toda pantalla
  lo descargaba. Ahora lo escribe en `globalThis.__zod_globalConfig` (`lib/zod-jitless.ts`), que
  es lo que Zod lee; `zod-jitless.test.ts` lo comprueba contra la Zod instalada.
- `user-menu.tsx` importaba los modos desde `lib/theme-css.ts`, que arrastra `@mixto/core`: van en
  `lib/mode.ts`.
- Con la tarea 11, el armazón monta `ChartFormatProvider`, y por su archivo bajaban el barril de
  `@mixto/core` y Zod: con solo juntarla, el mismo recorrido imprimió **216,9 kB** y dio rojo. El
  proveedor va solo en `chart-format-provider.tsx`, que importa nada más que tipos de la hoja;
  `useChartValues` queda en `chart-format.tsx`, que baja con los gráficos.
- Los proveedores del tema de gráficos y del alto de fila importaban valores de `core`: se
  separaron en `chart-theme-provider.tsx` y `table-row-height-provider.tsx`.
- `@mixto/ui` declara `sideEffects: false`, y ya no viajan el diálogo ni la ayuda emergente que
  el visor no usa.
- **Los menús del armazón (cuenta y espacio) se cargan al usarlos.** Todo lo que usa el menú de
  Radix vive en `components/shell/shell-menus.tsx`, que solo pide `lazy-menu.tsx`: al acercar el
  puntero o el foco, y al activarlo. Hasta entonces hay un botón propio con el mismo nombre y
  `aria-haspopup`; al llegar el código se cambia por el menú de Radix ya abierto, que al cerrarse
  devuelve el foco al botón. Si la persona se va con el teclado antes de que llegue, no se le abre
  encima. La carga la corta `createComponentLoader` a los 20 s. Si no llega (el caso real: una
  pestaña abierta antes de un despliegue), se dice y se ofrece **recargar**, porque «Salir» y
  «Cuenta» solo existen en ese menú. El layout le pasa al armazón datos (`accountHref`), no
  elementos: `AccountItem` y `SignOutItem` como elementos del servidor se llevaban Radix a la
  carga inicial. El recorrido del peso falla si algún guion del visor trae
  `data-radix-menu-content`, y otro recorre el teclado y la falla con recarga.
- Al abrirlo con teclado la primera vez, el foco queda en el menú y la primera flecha abajo va a
  la primera opción (Radix no vio la tecla que lo abrió).

## Qué se supone, y qué pasa si falla

- **Que cada vuelta de conversiones saca al menos una.** `preparePageWidgets` repite hasta que la
  página convertida pasa. Cada vuelta que no cierra tiene al menos un problema y `culprits` le da
  a cada problema al menos un widget convertido: ese deja de convertirse, así que con N widgets
  bastan N vueltas y una más. Con datos el tope no se agota. La guarda que queda después (lo que
  no se convirtió no se dibuja) cubre que `culprits` deje de cumplirlo; `view-round-limit.test.ts`
  arma ese caso a mano reemplazándolo.

- **Que un componente no se queda en un bucle sin fin.** El navegador usa un solo hilo: eso
  congela la pestaña y ningún límite de error lo aísla. Lo cuida la revisión de cada widget. No se
  pierde ni se corrompe dato alguno.
- **Que Zod sigue leyendo `__zod_globalConfig`** (4.6.7, versión fija). Si una versión nueva lo
  cambia, `zod-jitless.test.ts` da rojo; si pasara igual, la política de contenido bloquearía el
  intento y el vigilante de los recorridos lo vería. No toca datos.
- **Que `IntersectionObserver` existe**; sin él, todo se dibuja de inmediato.

## Propuestas: lo que el plan no pedía

`ENABLE_TEST_WIDGETS`; la puerta `openPageData`/`servePageData`; que los hijos de un contenedor
roto sigan visibles; los plazos de 20, 120 y 600 s.
También el título propio del error de un widget: `AppDataState` acepta `title`, como ya aceptaba
`body`; el estado y su dibujo siguen siendo los del catálogo (D5).

## Para las tareas que siguen

- **Tarea 8:** ver el punto 6. `DATA_SOURCE_CLASSES` repite `SOURCE_ERROR_CLASSES`; una prueba
  los compara. La ruta tiene que sumarse a las recetas de permisos de las rutas.
- **Tarea 10:** `PageViewer` pasa `variables: {}`; `visibleWhen` usa los valores por defecto en
  el servidor (`lib/viewer/visibility.ts`). **El peso:** el recorrido «carga inicial» falla si el
  visor llega a 200 kB; lo que sume código al navegador mira esa cifra, y lo que no se necesita al
  dibujar se carga al usarlo (como los menús del armazón).
- **Formato (tarea 8):** mandar en cada `WidgetColumn` el `format` y los `decimals` de la columna
  del dataset cuando la columna del resultado conserva su significado (una agrupación o una suma
  de un monto sigue siendo un monto; un conteo, no). Sin ellos un monto sale como número.
- **Formato (widgets):** importar de `@mixto/core/format`, nunca el barril `@mixto/core` en lo que
  corre en el navegador (trae Zod); `tolerantFormatter(format.environment)`, `resolveFormat` por
  columna y `format.reasonText`. `component.test.ts` del widget de prueba de valor es el ejemplo
  de la prueba. El visor no formatea nada.
- **Widgets (12 a 18):** un paquete `widget-<tipo>` con `zod`, `./client` (que empieza con
  `"use client"`; ver «Cambios de la revisión») y su prueba con
  `checkWidgetContract`. Los estados no se dibujan en el componente. Las clases de Tailwind las
  recoge `globals.css` con `packages/widget-*/src/**/*`. Un patrón que termina en la carpeta no
  recoge nada (lo comprueba `lib/viewer/widget-styles.test.ts`, que compila esa línea).
- **Rutas sensibles (propuesta para quien lleva `docs/plantillas`):** `packages/widget-*/src/`
  corre en el navegador y en el servidor y no está en la lista.
- **Faltan del porqué y no los pide otro cambio:** refresco automático, vista de impresión (hoy solo
  se dibujan todos al imprimir), menú por widget y aviso de antigüedad, vista previa del borrador
  (tarea 21), lista de páginas y su enlace en la navegación.

## Cambios de la revisión

Revisó: Opus 5.5, alto (26-nov-2026). Dos fallas, las dos vistas con un recorrido en rojo antes del
arreglo.

- **Un widget que se suspende se llevaba la página.** El componente no tenía un límite de
  `Suspense` propio: si se suspendía (una promesa que no se cumple, un `lazy` suyo, un `use` de un
  dato), React buscaba el de la ruta (`w/[slug]/loading.tsx`) y la página entera volvía a la
  silueta de carga, el título y los widgets sanos incluidos; con una promesa que nunca se cumple,
  para siempre. Ahora cada celda envuelve su componente en `Suspense`, dentro de su límite de error:
  el que se suspende queda «cargando» en su celda y los demás siguen. Un contenedor suspendido
  tiene a sus hijos en sus áreas, así que esperan con él, como mientras baja su código.
- **Un widget con estado o efectos no armaba, o entraba en la carga inicial.** La definición lleva
  `load` (0157), así que el servidor llega hasta `./client` y, por su `import()`, compilaba también
  el componente. Uno que usa `useState` o `useEffect` rompe el build («importing a module that
  depends on `useEffect` into a React Server Component module»); marcado `"use client"`, el
  componente pasa a ser una referencia de cliente de la ruta y su trozo viaja en los guiones del HTML
  del visor, antes de que la celda se acerque (medido en una página que usa ese tipo). Los dos widgets de prueba no lo veían porque no tenían
  estado. El límite de cliente va en `./client`: `findWidgets` exige que empiece con
  `"use client"` (`scripts/widgets-installed.test.mjs`), así el servidor se detiene ahí y el
  componente baja solo al navegador y solo cuando una página lo dibuja.
- **El widget de prueba roto** suma `modo` (`dibujo`, de fábrica; `espera`, `efecto` y `bucle`). El
  recorrido «un widget que se suspende para siempre, lanza en un efecto o dibuja sin fin no se
  lleva la página» los usa, y como `efecto` y `bucle` tienen estado, el recorrido del peso cubre ya
  a un widget con estado.
- **El código de los widgets de prueba viajaba en la imagen.** El punto 2 lo justificaba con «un
  solo build», pero la imagen se arma con su propio `pnpm --filter @mixto/web build` y en serverless
  arma quien despliega. El generador los deja fuera salvo con `MIXTO_BUILD_TEST_WIDGETS=1`, y el
  punto 2 ya dice cómo. Con el código de antes, el revisor de armados y la prueba de la imagen
  daban rojo.
- **Un `mixto.testOnly` que no era booleano se leía como «no».** Con `"true"` escrito como texto, el
  widget de prueba quedaba registrado como uno normal, sin `ENABLE_TEST_WIDGETS`. Ahora detiene el
  registro (`scripts/widgets-installed.test.mjs`).

> **Nota (2026-11-27, ADR 0182):** el punto 4 decía que con el `min-height` de la celda «la silueta
> de carga ya tiene el tamaño final». No era cierto: el panel de estado pedía su propio alto y la
> celda crecía hasta él. Desde el ADR 0182 el panel ocupa la celda, y la celda mide lo mismo
> cargando, sin datos, con error y con datos.

## Nota del 2026-11-26: lo que la tarea 10 cambió (ADR 0178)

- El visor ya no pide con `variables: {}`: manda el valor de cada variable, y `openPageData` lo
  revisa de nuevo contra la versión publicada.
- `visibleWhen` se mira contra el valor con que se está viendo la página, no contra el de defecto.
- Al cambiar una variable no se vuelve a pedir todo: solo los widgets cuyos datos la usan.

## Nota del 27-nov-2026 (ADR 0183)

La ruta de datos en lote ya está (tarea 8): el proveedor es `server/page-data.ts` y la ruta,
`app/api/w/[slug]/pages/[pageId]/data/route.ts`, con una línea vacía cada 15 s. Cada `WidgetColumn`
lleva el `format` y los `decimals` de la columna del dataset cuando la columna conserva su
significado (ADR 0183, punto 7). `visor.spec.ts` sigue con la fuente de prueba en el navegador;
la ruta de verdad la recorren `visor-por-partes.spec.ts` y `visor-por-partes-telefono.spec.ts`.

## Nota del 27-nov-2026 (ADR 0194)

`chart-theme-provider.tsx` ya no está en la app: el armazón monta `ChartThemeProvider` desde
`@mixto/widgets-kit/chart-tokens`, que sigue sin importar ningún valor de `@mixto/core`. Ver el
[ADR 0194](0194-graficos-dentro-de-un-widget.md).
