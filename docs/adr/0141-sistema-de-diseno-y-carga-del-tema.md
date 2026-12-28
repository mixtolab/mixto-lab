# 0141. Sistema de diseño: tres niveles de tokens, tema como diferencias y compilación con caché

Fecha: 2026-11-25. Estado: aceptada, revisada (frontera F2-1). Tarea 24 de F2. Toca rutas sensibles:
`packages/core/schemas/theme.v2.json` (documento guardado).

## Qué se decidió

1. **Tres niveles, y solo uno se guarda.** Los primitivos (colores, tamaños y pesos crudos) y las
   escalas y medidas de componente viven en el código (`packages/core/src/theme-scales.ts`). El
   tema guardado tiene solo lo semántico que un espacio puede cambiar: colores de claro y oscuro
   (con las paletas de gráficos, los ejes, la grilla, el aviso y la sombra), radio base, unidad de
   espaciado, densidad y letras. Así un token de componente nuevo no obliga a una versión nueva
   del documento.
2. **Tema versión 2: solo diferencias.** Todo es opcional. `resolveTheme` lo combina con el de
   fábrica. Los colores de ejes, grilla y aviso, y las letras de títulos y de gráficos, siguen a
   otro token mientras el tema no los cambie. El espacio nuevo se siembra sin diferencias.
3. **Conversión 1 a 2.** La versión 1 guardaba el tema entero. La conversión quita lo que es igual
   a la **foto fija** del tema de fábrica de la versión 1 (`defaultThemeTokensV1`) y deja lo demás
   como diferencia. Contra la foto y no contra el de fábrica actual: una conversión publicada
   tiene que dar siempre lo mismo. Un tema v1 se ve igual que antes. Qué se asume: que un valor
   igual al de fábrica de entonces no era una elección; si lo era, ese color pasa a seguir al de
   fábrica y se vería distinto solo cuando el de fábrica cambie. No se pierde nada guardado: la
   fila no se reescribe al leerla. Un token que la versión 2 no admite se suelta y se avisa (ver
   "Cambios de la revisión").
4. **Un token que sobra o está mal se deja fuera solo a él.** El esquema sigue estricto (la regla
   de documentos no admite objetos que descartan claves, y guardar algo así se rechaza). Al
   **mostrar**, `readStoredTheme` conserva lo que entiende y avisa en el registro de lo que no.
   Lo leído así no se guarda encima. Un documento de una versión más nueva, sin versión o que no
   es un objeto no se adivina: se ve el de fábrica.
5. **Compilación con caché por versión.** `themeCss` arma las variables `--mx-*`. La fila se lee en
   cada petición, y compilar se guarda en una caché de proceso cuya clave es el resumen SHA-256 de
   lo guardado: la versión de un tema es su contenido. La tabla `theme` no tiene columna de
   versión, y `updated_at` no cambia con una escritura directa. Tope: 100 versiones; al pasarlo
   sale la que lleva más tiempo sin pedirse y se vuelve a compilar. El aviso de un tema que no se
   lee entero sale una vez por versión compilada, no en cada petición.
6. **Carga.** El bloque sigue saliendo como `<style>` con nonce dentro de la primera respuesta
   (ADR 0008 y 0058). Cada juego de colores vale también para `[data-mx-scope="light|dark"]`, que
   usa el catálogo para mostrar los dos modos a la vez.
7. **Tailwind sin escalas propias.** `globals.css` borra las de color, texto, peso, radio, sombra,
   curva y quiebre, y declara las del tema por su papel (`text-body`, `font-strong`,
   `rounded-theme`, `h-control`, `layer-popover`). Todo espacio (`p-4`) es un múltiplo de la
   unidad del tema. Lo que Tailwind genera sin pasar por el tema (`z-10`, `rounded-full`,
   `duration-200`, o un valor entre corchetes de texto, radio, sombra, peso, duración, curva o
   capa) lo rechaza una prueba que lee el código. Los anchos y las columnas de disposición entre
   corchetes (`grid-cols-[auto_1fr]`) siguen permitidos. Los puntos
   de quiebre no pueden ser variables: están en la escala y repetidos en `globals.css`, y una
   prueba los compara.
8. **Densidad y alto de fila.** La densidad es del tema y elige las medidas de componente. La
   tabla de resultados dibuja solo las filas visibles y necesita el alto como número: lo recibe
   del servidor por contexto, junto con el tema.
9. **Catálogo** en `/w/[slug]/settings/appearance/catalog`, con el permiso `appearance.edit`. Se
   arma de las mismas listas que la hoja. Su prueba saca lo que debe aparecer del esquema del
   tema y de lo que exporta `theme-scales.ts`, no de las listas que el catálogo recorre.
10. **Movimiento reducido:** con `prefers-reduced-motion: reduce` todas las duraciones valen cero.

## El tema de fábrica es una propuesta

El encargo pedía partir de la marca y de la maqueta aprobada. En el repo no hay una maqueta
aprobada (`docs/marca/` tiene los logos, y el registro interno dice que el nivel
visual no está aprobado). El 25-nov-2026 el orquestador dijo que siguiera así, mientras le
pregunta al equipo:

- los colores de la app se mantienen (`primary` `#2563eb` y `#3b82f6`, ADR 0050), con la letra del
  sistema y el radio 8; nada de índigo ni letras nuevas;
- **son propuesta, hasta que el equipo apruebe el diseño,** todos los tokens nuevos: la paleta
  secuencial y la divergente (derivadas del azul, el rojo y los grises de hoy), los colores de
  gráfico, la sombra, las escalas y las medidas de componente y de densidad.

Si el equipo trae una maqueta, cambian valores: los del tema de fábrica, las escalas y, si hace falta
una letra, su archivo. Los temas guardados siguen a los valores nuevos en lo que no pisaron. La
foto de la versión 1 no se toca. Si la maqueta pide un token que no está en el esquema (la marca
del cliente, por ejemplo), eso es una versión 3 con su conversión.

## Qué se supone, y qué pasa si falla

- Que nadie depende de que un tema sembrado antes guarde los colores de entonces. ADR 0050: no hay
  instalaciones fuera de las pruebas. Si hubiera una con el tema de fábrica de antes del 0050,
  conserva esos colores como diferencias (el ejemplo `v2-default.json` lo muestra). No se pierde
  nada.
- Que dos contenidos distintos no dan el mismo SHA-256. Si pasara, un espacio vería los colores de
  otro; no se pierde ningún dato.
- Que el navegador usa 16 px por `rem` en la tabla de resultados: si la persona agranda la letra,
  el alto de fila sigue en píxeles, como antes de esta tarea.

## Para las tareas que siguen

- **Tarea 2 (capa de gráficos):** `chartTheme(tokens, modo)` entrega paletas, ejes, grilla, aviso y
  letra ya resueltos. Un tema admite `oklch()`, y ECharts necesita hexadecimal (ADR 0137).
- **Tarea 25 (componentes):** las medidas y colores de un componente nuevo van en `theme-scales.ts`
  y en `globals.css`. `p-card` y `h-tab` todavía no los usa ningún componente.
- **Tarea 19:** el segundo tema de fábrica y la validación de paletas (contraste y daltonismo).
  Esta tarea no comprueba que las series de una paleta se distingan.
- **F3 (editor):** guardar solo diferencias; rechazar un tema que no pase el esquema o el
  contraste, con el token y la razón; la marca (nombre, logo, icono) pide una versión nueva. La
  densidad por persona, si se hace, entra por un atributo como el del modo.
- La prueba de contraste mide el tema de fábrica. Un tema guardado con poco contraste hoy solo se
  puede escribir en la base; lo frena la validación de F3.

## Cambios de la revisión

Revisó Fable 5.2, esfuerzo alto, el 25-nov-2026.

- **Las letras se leen como lista de familias, no contando comillas.** La hoja dejaba pasar una
  letra si tenía una cantidad par de cada tipo de comilla. Con las de un tipo dentro de las del
  otro (`fontMono` igual a `"'"'`, que el esquema admitía) quedaba una cadena abierta que se
  tragaba el resto de la hoja: en el navegador, la página salía sin fondo y sin ningún color.
  Ahora una letra vale solo si es una lista de familias separadas por comas, cada una entera
  entre comillas de un solo tipo o escrita como palabras sueltas; lo demás se cambia por la de
  fábrica, como antes. Dentro de las comillas no se admite la comilla del otro tipo: un nombre
  como `"Letra d'Or"` cae a la de fábrica.

Segunda ronda, antes de que la versión 2 entre a main y quede fija. Cambió el esquema de la
versión 2 y su copia congelada (`packages/core/schemas/theme.v2.json`, que todavía no estaba en
main); la versión 1 y su copia no cambiaron.

- **Una sola regla de letras, en el esquema.** La versión 2 admitía cualquier texto de 1 a 200
  caracteres: una letra que la hoja descartaba (`Source Sans 3, sans-serif`, con una palabra
  suelta que empieza con número) se guardaba, se veía la de fábrica y el catálogo mostraba la
  guardada. Ahora la regla es `fontSchema` de `packages/core/src/theme.ts`, la hoja escribe una
  letra solo si pasa ese esquema, y `isFontFamilyList` se borró. `theme-css.test.ts` los ata:
  para cada letra de la lista, "la versión actual la admite" es igual a "la hoja la escribe".
  La expresión no lleva banderas (la copia congelada no las guarda), así que no puede decir
  "letra" con `\p{L}`: dice letras y números ASCII más cualquier carácter que no es ASCII.
  Límite conocido: un signo no ASCII que no es letra pasa la regla aunque el navegador puede no
  tomarlo por nombre. Se ve otra letra y no se pierde nada.
- **Una palabra clave de CSS no es una letra** (el equipo, 25-nov-2026). Una familia sin comillas que
  es, entera, `inherit`, `initial`, `unset`, `revert`, `revert-layer` o `default` no se admite,
  sola o como un elemento de la lista, sin distinguir mayúsculas: la hoja la escribiría y el
  navegador no la toma por familia. Entre comillas sí vale (`"inherit"` es un nombre), y también
  como parte de un nombre de varias palabras (`Default Sans`) o de otra palabra (`inherited`).
  La conversión 1 a 2 la suelta y la nombra en el aviso, como a lo demás. Qué se asume: que el
  navegador aplica una familia de varias palabras sin comillas aunque una sea palabra clave
  (`Default Sans`). No se comprobó en un navegador; si falla, se ve otra letra, sin aviso, y no
  se pierde nada.
- **Color propio de la versión 2.** `oklch()` pide números bien formados (`62`, `0.19`, `.5`) y
  entre ellos solo lo que CSS toma por espacio. La expresión de la versión 1 admitía
  `oklch(. . .)`, `oklch(1..2 0 0)` y el espacio de no separar; queda igual, con otro nombre
  (`colorV1Schema`), porque ya está en main. `colorSchema` es el de la 2 y es el que usa la hoja.
  Todo color que la 2 admite lo admitía la 1.
- **La conversión 1 a 2 suelta lo que la 2 no admite.** Sin esto, un tema de la versión 1 con
  una letra o un color así daba `upgrade_failed` y se veía entero el de fábrica. La conversión
  filtra sus diferencias contra la forma de la versión 2, token por token, de modo que no puede
  dar un documento que la 2 rechace. `readStoredTheme` nombra lo soltado en `ignored`
  (`fontSans`, `light.ring`) aunque el documento fuera válido en su versión, y el aviso
  `theme.unreadable` sale con esos nombres, una vez por versión compilada. La fila no se toca.
  Qué se asume: que ese token ya no se veía. Vale para un `oklch()` mal formado y para una
  palabra suelta que empieza con número (el navegador los descartaba). No vale para una letra
  que la hoja de main escribía y el navegador aplicaba, como `"Letra d'Or"`: esa pasa a verse
  con la de fábrica (ya pasaba desde el primer arreglo de esta revisión), queda guardada y sale
  en el aviso.
- **Un lector tolerante por versión.** `readStoredTheme` leía con la forma de la versión 1 todo
  lo que no fuera la versión actual: con una versión 3, un tema de la 2 habría perdido en
  pantalla los tokens que la 1 no tenía. Ahora hay una tabla con un lector por versión, y su
  tipo exige uno por cada versión del documento (agregar una versión sin lector no compila). Una
  versión sin lector no se lee con la forma de otra: da un error propio, con código `internal`
  y la versión en el mensaje, y se ve el de fábrica.

## Cambios

- 2026-11-25: la letra de fábrica es Outfit, por decisión del equipo, y deja de ser la del
  sistema que dice "El tema de fábrica es una propuesta". La del código no cambia. Con esto, "Un
  tema v1 se ve igual que antes" (punto 3) ya no vale para la letra: la que era igual a la de la
  foto de la versión 1 se ve con Outfit. La conversión no cambia. Ver el ADR 0144.

## Nota del 25-nov-2026

El tema de fábrica ya no es el de «El tema de fábrica es una propuesta»: es Tinta. La grilla de un
gráfico sigue ahora a `muted`, no a `border`. Lo de «un tema v1 se ve igual que antes» vale para lo
que el tema cambió; lo igual a la foto de la versión 1 se ve como el de fábrica de hoy. Ver el
[ADR 0149](0149-tema-de-fabrica-tinta.md).

## Nota del 26-nov-2026

Los componentes base viven en `@mixto/ui`, con su propio catálogo vivo. `h-tab` sigue sin usarse. Ver el
[ADR 0161](0161-componentes-base-y-catalogo-vivo.md).

## Nota del 27-nov-2026

Tres escalas nuevas en `theme-scales.ts`, sin cambiar el documento guardado (punto 1): `strokeScale`
(trazos de dibujo, `--mx-stroke-*`), `layoutScale` (medidas de disposición, `--mx-layout-*`) y
`cellBreakpointScale`, los puntos de quiebre de una celda. Estos, como los de la ventana (punto 7),
no pueden ser variables: `globals.css` los repite como `--container-cell-*` y una prueba los compara.
Ver el [ADR 0186](0186-grosor-de-la-chispa-y-medidas-de-disposicion.md).

## Nota del 28-dic-2026

Un tema con cambios ya no toma en lo demás los valores del tema de fábrica de hoy: guarda sobre cuál
se hizo y se queda en ese hasta que alguien acepta el nuevo. El documento es la versión 5. Ver el [ADR 0276](0276-un-tema-guardado-recuerda-su-tema-de-fabrica.md).
