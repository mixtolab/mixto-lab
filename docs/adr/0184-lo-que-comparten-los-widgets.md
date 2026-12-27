# 0184. Lo que comparten los widgets, en un paquete: `@mixto/widgets-kit`

Fecha: 2026-11-27. Estado: aceptada, revisada. Arreglo (N3), antes de la tarea 13.
Cambia el molde del ADR 0173. No toca rutas sensibles: el cambio está en `packages/widgets-kit/`
(nuevo), `packages/widget-*/src/`, `packages/core/src/format.ts` (una función nueva),
`scripts/check-deps*.mjs`, `apps/web/src/app/globals.css`, los textos, los recorridos de
indicadores y `pnpm-lock.yaml`.

## Qué pasaba

Los tres widgets de indicadores (0173) repetían cinco archivos: `choices.ts`, `numbers.ts`,
`figure.tsx`, `delta.tsx` y `spark.ts`. Un widget no puede depender de otro (`check-deps`, 0166) y
`@mixto/ui` no traía esas piezas, así que se copiaban y `copies.test.ts` avisaba si una copia se
desviaba. Avisar no evita copiar: los widgets 13 a 18 iban a copiar lo mismo seis veces más, y un
arreglo en los números tenía que hacerse en nueve lugares.

La revisión dejó además cuatro menores en esas piezas, que se arreglan aquí, una sola vez.

## Decisión

### 1. Un paquete propio, `@mixto/widgets-kit` (nombre propuesto)

Las piezas pasan a `packages/widgets-kit`. Los tres widgets la declaran y la importan; se borran
sus copias y `copies.test.ts`.

**Por qué no `@mixto/ui`.** Lo que se comparte no es solo dibujo: `numbers.ts` y `spark.ts` leen el
resultado de un widget (`WidgetResult`, `WidgetFormat` de `@mixto/widgets`) y escriben con la
función de formato de `@mixto/core`; `choices.ts` son las listas de las opciones de un widget.
`@mixto/ui` es el sistema de diseño de toda la app, sin datos, y no dependía de ningún paquete del
repo (0161; desde la ronda 3, solo de `@mixto/core/format`, ver «Cambios de la revisión», 3). Ponerlas ahí le sumaba dos dependencias y le daba un saber que no es suyo. Además, cada
pieza de `@mixto/ui` entra a su catálogo vivo (0161), y estas solo tienen sentido dentro de un
widget.

**Por qué ese nombre.** Una carpeta `packages/widget-<algo>` es un widget por regla
(`scripts/connectors-installed.cjs`, 0166): la app la instalaría como un tipo y `check-deps` no
dejaría que otro widget dependa de ella. `widgets-kit` sigue a `source-kit` (lo que comparten los
conectores, 0095) y, como `packages/widgets` (el contrato), no lleva guion después de `widget`.

**Qué permite la regla de dependencias.** Un widget puede declarar `@mixto/widgets-kit` (no es un
widget ni un conector). El paquete, a su vez, no depende de ningún widget ni de ningún conector:
`check-deps` le aplica la misma regla que a un widget (`checkManifest`; por cualquier camino,
`reachErrors`, «Cambios de la revisión»), y su prueba está en `scripts/check-deps.test.mjs`.
Depende de `@mixto/core` (solo `@mixto/core/format`), `@mixto/widgets` (solo tipos), `@mixto/ui`
(`deltaDirection`, `deltaTone`, `deltaToneWord`) y `react`.

**Cómo llega a la app.** No hace falta declararlo en `apps/web`: lo trae cada widget, igual que los
conectores traen `@mixto/source-kit`. Tailwind sí tiene que leer sus clases, y su carpeta no calza
con el patrón de los widgets: `globals.css` suma `@source "../../../../packages/widgets-kit/src"`, y
`apps/web/src/lib/viewer/widget-styles.test.ts` compila esa línea sobre un árbol inventado.

### 2. Qué trae, por una entrada cada pieza

| Entrada                      | Qué es                                                                                              |
| ---------------------------- | --------------------------------------------------------------------------------------------------- |
| `@mixto/widgets-kit/choices` | Las listas cerradas de las opciones (`GOOD_WHEN`, `FORMATS`, `ABBREVIATE`, `ACCENTS`) y su lectura. |
| `@mixto/widgets-kit/numbers` | Leer números y ranuras, `writers(format)`: el valor, la variación y el avance de una meta.          |
| `@mixto/widgets-kit/figure`  | `Figure`, la cifra destacada con su unidad más chica.                                               |
| `@mixto/widgets-kit/delta`   | `Delta`, la variación como texto: flecha, porcentaje, palabra de tono y «vs …».                     |
| `@mixto/widgets-kit/name`    | `PART_NAME`, la clase del nombre de una parte (un indicador, una serie).                            |
| `@mixto/widgets-kit/spark`   | El minigráfico: puntos, trazo y extremos.                                                           |

Una entrada por pieza, como `@mixto/source-kit`: la definición de un widget (`index.ts`, en el
servidor) importa solo `choices`, sin traer React. El código es el de las copias, sin cambios
salvo los cuatro arreglos de abajo y que `writers.percent` pasa a ser `writers.progress`.

### 3. Los cuatro menores de la revisión

**3.1. La flecha y el color dicen lo mismo que el texto.** Con 1.000.001 contra 1.000.000 la
variación es +0,0001 %, que con un decimal se escribe «0,0 %»; la flecha subía en verde y el lector
decía «Sube». Ahora `writers.change` devuelve la variación **como queda escrita**:
`roundAsWritten` redondea al mismo decimal que la función de formato y lo que da cero es cero. La dirección y el
tono salen de ahí: «Sin cambio», sin color. Vale también en puntos (0,2440001 contra 0,244 es
«0,0 pp»).

`roundAsWritten` es una función nueva de `@mixto/core/format`, al lado de la función de formato:
solo ahí se usa `Intl.NumberFormat` (ADR 0164, `scripts/check-format.mjs`). Le pide a `Intl` el
número sin idioma (`en-US`, cifras latinas, sin agrupar, a lo más `decimals` decimales) y lo vuelve
a leer. Es el mismo redondeo con que escribe la función de formato: `Intl` con su modo de fábrica
(la mitad, lejos del cero), que en un porcentaje corre la coma dos lugares antes de redondear. Como
dos caminos deciden el redondeo, `packages/core/src/format.test.ts` los compara: para 22 valores
en el borde del redondeo, en `es`, `en` y `ar-EG` (otras cifras), en porcentaje y en número, el
texto es el del cero si y solo si `roundAsWritten` da cero, y escribir el número redondeado da el
mismo texto que el original.

**3.2. «100,0 %» solo con la meta cumplida.** Con 99.996 de 100.000 el medidor escribía «100,0 %»
y el arco no pasaba al color de «bien». **La regla del redondeo:** un avance se redondea como todo
porcentaje que el widget calcula (un decimal, al más cercano), salvo que **un avance que no llegó a
la meta nunca se escribe «100,0 %»**: se escribe el mayor valor por debajo, «99,9 %». Así 74,96 %
sigue siendo «75,0 %» y 101,47 % sigue siendo «101,5 %» (no cambian las cifras que ya se veían), y
«100,0 % o más» quiere decir siempre «meta cumplida». `writers.progress` devuelve el texto, la
fracción escrita (`shown`) y si se cumplió (`reached`), juntos, para que no se puedan separar. El
medidor marca la meta con `reached` y su `<meter>` lleva el valor escrito con su decimal (99,9, no
100). La tarjeta usa la misma regla en «… de la meta de …».

Se descartó truncar todo avance (101,47 % se leería «101,4 %»): arregla el borde, pero escribe mal
todo lo demás y no redondea como el resto de los porcentajes del producto.

**3.3. Bueno o malo se entiende sin el color.** Antes el tono solo lo decía el color (WCAG 1.4.1):
con «bueno al bajar» y una subida, la flecha subía en rojo y el lector decía «Sube». Ahora `Delta`
escribe al lado del porcentaje, **a la vista**, una palabra de tono: «mejor» o «peor» (`better`,
`worse`), en `caption` y del color de su tono. La lee el lector de pantalla («Sube +6,2 % mejor vs
176.940») y la ve quien no distingue los colores. Sin tono (ni bueno ni malo, o sin cambio) no hay
palabra. Las claves son `widgets.shared.tone.good` y `.bad`. Es el único cambio visible de este
arreglo en la página de indicadores (punto 4).

La insignia `DeltaBadge` de `@mixto/ui` tenía la misma falla y se arregla igual: la píldora tiene
lugar, así que escribe la palabra a la vista después del porcentaje (`tones`, ahora obligatorio;
en el catálogo vivo, `uiCatalog.delta.good` y `.bad`). Qué palabra le toca a cada tono vive en un
solo lugar, `deltaToneWord` de `@mixto/ui`, y la usan la insignia y la variación de la pieza común.

Se buscó si otra pieza dice bueno o malo solo con color
(`git grep -n -E 'tone[=:] ?"(success|danger|warning)"|text-(success|danger|warning)\b|bg-(success|danger|warning)|border-(success|danger|warning)|stroke-(success|danger)|fill-(success|danger)'`
en `packages/ui/src`, `packages/charts/src`, `apps/web/src` y los widgets). En `@mixto/charts` no
hay ninguna. En `@mixto/ui`, `Notice` lleva un ícono por tono y su `toneLabel`; `Badge` pinta un
texto que escribe quien la usa; los botones de peligro, `DataState` y los campos inválidos llevan
su texto. En la app, los avisos de error llevan su texto, y la comparación de versiones de un
dataset marca lo agregado y lo quitado también con `+` y `-`. El arco del medidor, que pasa a
`success` al cumplir la meta, lo dice además con «100,0 %» o más (punto 3.2).

**3.4. El nombre largo se lee entero.** El nombre de un indicador de la fila llevaba `truncate`: uno
de 60 letras (el tope del esquema) se cortaba con puntos suspensivos y no había forma de leerlo.
Ahora usa `PART_NAME` (`min-w-0 break-words text-body text-muted-foreground`): se parte en
renglones, también dentro de una palabra larga (un nombre de columna sin espacios), y nunca se
corta. Un `title` no bastaba: no se ve con el dedo ni con el teclado. Si un nombre ocupa dos
renglones, la cifra de ese indicador queda un renglón más abajo que las de sus vecinos: se prefirió
eso a esconder el nombre.

## Qué se supone, y qué pasa si falla

- **Que la función de formato redondea con el modo de fábrica de `Intl`.** Si un día fija otro
  (`roundingMode`), `roundAsWritten` redondearía distinto y la prueba que los compara da rojo. Mientras
  no se arregle, lo peor es una flecha que no calza con el texto en el último decimal; el número
  escrito no cambia y no se pierde nada.
- **Que los porcentajes calculados llevan un decimal** (`COMPUTED_DECIMALS`, ADR 0173). La regla del
  avance se escribe sobre esa constante: con dos decimales, el mayor valor por debajo sería 99,99 %.

## Topes

- **Los escritores de `roundAsWritten`** se guardan en un mapa por cantidad de decimales. `Intl` admite
  de 0 a 100, así que el mapa nunca pasa de 101; hoy se usan dos (1 y 3).

## Cómo se comprueba

- `pnpm turbo run test --filter=@mixto/core --filter=@mixto/widgets-kit --filter=@mixto/widget-kpi-card --filter=@mixto/widget-kpi-row --filter=@mixto/widget-goal-gauge`:
  el redondeo comparado con la función de formato (`format.test.ts`),
  las pruebas de la pieza (`numbers.test.ts`, `delta.test.tsx`, `name.test.ts`, `rules.test.ts`) y
  las de los tres widgets, con su suite de contrato. Cada menor tiene su prueba en la pieza y en el
  widget que lo mostraba, y cada una da rojo sin su arreglo.
- `node --test scripts/check-deps.test.mjs`: la pieza no puede depender de un widget ni de un
  conector.
- `apps/web/e2e/indicadores.spec.ts` y `indicadores-telefono.spec.ts`: lo de antes y, nuevo, que un
  nombre de 60 letras no desborda su caja y se parte en más de un renglón, a 1280 y a 390 px.
- `rules.test.ts` de la pieza aplica las reglas del código (color, texto visible, `style`) a ella y a
  cada `packages/widget-*/src`, con sus subcarpetas, y da rojo si un widget lleva su copia.
- `node --test scripts/check-deps.test.mjs` cubre también el camino indirecto (`reachErrors`).

## Para las tareas que siguen

### Qué toma un widget nuevo de la pieza común (13 a 18)

Cambia la receta del ADR 0173 («La receta para sumar un widget»), pasos 1 y 3, y la regla de
diseño 4:

- **Declara `@mixto/widgets-kit`** en su `package.json` y nunca copia sus archivos. `@mixto/ui`, solo
  si usa una pieza del sistema de diseño (un botón, una tabla).
- **Las opciones** salen de `@mixto/widgets-kit/choices`: `GOOD_WHEN`, `FORMATS`, `ABBREVIATE`,
  `ACCENTS` y `ACCENT_STROKE`, `MAX_DECIMALS`, `ValueForm` y `DEFAULT_FORM`, y la lectura
  (`option`, `choice`, `flag`, `decimalsOf`, `formOf`). Una lista que solo usa ese widget va en su
  `options.ts`; si la usa un segundo widget, se mueve aquí.
- **Todo número** con `writers(format)` de `@mixto/widgets-kit/numbers`: `value` para una cifra,
  `of` para una celda con la forma de su columna, `change` para una variación y `progress` para un
  avance. Nunca un `Intl` propio ni un redondeo a mano.
- **Toda cifra destacada** con `Figure` (`@mixto/widgets-kit/figure`); **toda variación** con
  `Delta`, con sus `labels` (`widgets.shared.delta.*`) y sus `tones` (`widgets.shared.tone.*`);
  **todo nombre de una parte** (una serie, una columna, un indicador) con `PART_NAME`, nunca con
  `truncate`.
- **Un minigráfico** con `@mixto/widgets-kit/spark`.
- **No lleva `rules.test.ts`.** Las reglas del código de un widget (sin colores, textos ni `style`
  escritos) viven solo en `packages/widgets-kit/src/rules.test.ts`, que mira cada
  `packages/widget-*/src`: el widget nuevo queda cubierto sin copiar nada. Sus pruebas propias
  (`component.test.tsx`, la suite de contrato) sí las escribe.

Lo que un widget nuevo necesita y la pieza no trae se escribe en el widget. Cuando un segundo
widget lo necesita, pasa a la pieza en el mismo PR, con su prueba: nunca se copia.

### Ideas, no defectos

- **Una variación sin caja en `@mixto/ui`.** Si la app necesita la variación como texto fuera de un
  widget, `Delta` puede pasar a `@mixto/ui` y la pieza volver a exportarla.
- **Alinear las cifras de la fila** cuando un nombre ocupa dos renglones (una grilla con
  subgrilla); hoy la cifra baja con su nombre.

## Cambios de la revisión

Revisó: Opus, esfuerzo alto (27-nov-2026). Dos graves, de mantenimiento:

1. **La regla de dependencias solo miraba lo declarado, con su nombre.** `checkManifest` ve las
   claves de `package.json` que empiezan con `@mixto/widget-` o `@mixto/connector-`. La pieza (o un
   widget) llegaba igual a un widget o a un conector a través de otro paquete del repo que lo
   declarara (`@mixto/widgets-kit` → `@mixto/ui` → `@mixto/widget-…`; nada le impide a `@mixto/ui`
   declararlo), o declarándolo con otro nombre (`"x": "workspace:@mixto/widget-…@*"`, `npm:`) o por
   su carpeta (`link:`, `file:`, `workspace:../…`). Hoy ningún paquete lo hace: la regla no lo
   habría atajado. **Arreglo:** `reachErrors` en `scripts/check-deps.mjs`, que `checkRepo` corre
   sobre todos los paquetes: desde cada widget y desde la pieza recorre el grafo de dependencias del
   repo (de quien se mira, todo lo que declara; de los que están en el camino, lo que se instala con
   ellos, sin sus `devDependencies`), con el paquete real de cada declaración, y da error con el
   camino entero. Pruebas en `scripts/check-deps.test.mjs`: una sobre la lista de paquetes (por
   otro paquete, con otro nombre, por carpeta, `devDependencies` del camino, ciclo) y otra sobre un
   repo en disco con `checkRepo`; las dos dan rojo sin el arreglo.
2. **El molde mandaba copiar `rules.test.ts`.** Los tres widgets llevaban la misma copia de las
   reglas del código (color, texto visible, `style`) y la pieza sumaba una prueba que comparaba las
   copias: lo mismo que otro cambio llama parche de `copies.test.ts` («avisar no evita copiar»), y la
   receta de este ADR decía a los widgets 13 a 18 que lo copiaran otra vez. **Arreglo:** las reglas
   viven solo en `packages/widgets-kit/src/rules.test.ts`, que las aplica a la pieza y a cada
   `packages/widget-*/src` (también los de prueba, y con sus subcarpetas, que antes no se miraban);
   se borraron las tres copias. La prueba da rojo si un widget vuelve a llevar su copia (roja con el
   código del PR: las tres) y ve un defecto plantado en una subcarpeta. Lo que se supone: que
   `pnpm test` corre la prueba de la pieza; con `--filter` de un solo widget no corre, y la corren
   la suite entera, la compuerta y el CI.
3. **`DeltaBadge` decidía la flecha con la variación sin redondear (ronda 3).** Era la misma causa
   del primer menor: la píldora escribe «0,0 %» y la flecha y la palabra decían que subió o bajó.
   La variación de la pieza común ya decidía con el número como se escribe (`roundAsWritten`).
   **Arreglo:** `DeltaBadge` recibe `decimals` (los decimales con que `text` escribe el porcentaje,
   o `null` si el texto trae todos los suyos, sin redondear) y `deltaDirection(change, decimals)`
   decide con `roundAsWritten(change, decimals + 2)`, la misma función de `@mixto/core/format` y no
   una copia: la regla vive en un solo lugar. El parámetro es obligatorio, para que quien dibuja la
   insignia diga con cuántos decimales escribió. **Costo:** `@mixto/ui` declara `@mixto/core`
   (`workspace:*`, solo el subpaquete `format`, sin dependencias de terceros); `core` no importa a
   nadie, así que no hay ciclo, y `pnpm-lock.yaml` suma solo ese enlace. Lo que se supone: que quien
   pasa `decimals` escribió `text` con ese mismo número de decimales; si no, la flecha puede
   contradecir el texto como antes, sin perder ni corromper datos. La prueba nueva de
   `packages/ui/src/delta-badge.test.tsx` da rojo sin el arreglo («Sube +1,0 % mejor» donde debe
   decir «Sin cambio»). El catálogo vivo pasa `decimals={null}`: sus capturas no cambian.

## Nota del 27-nov-2026: la pieza suma el gráfico y su leyenda (ADR 0194)

La tabla del punto 2 suma cuatro entradas: `chart-tokens`, `chart-theme`, `chart` y `legend`. La
pieza depende ahora también de `@mixto/charts`, y `apps/web` la declara, porque el armazón del
espacio monta desde ella el tema de los gráficos. Ver el
[ADR 0194](0194-graficos-dentro-de-un-widget.md).

## Nota del 29-nov-2026: la pieza suma la barra y el menú de casillas (ADR 0191)

La tabla del punto 2 suma dos entradas más: `bar` (`Bar`, `barShare` y `maxAbsOf`, la barra de un
valor contra el mayor de su grupo, que usan la tabla y la lista de ranking) y `check-menu`
(`CheckMenu`, el menú de casillas de Radix, en la misma versión que `@mixto/ui`). La pieza depende
ahora también de `@radix-ui/react-dropdown-menu`. Ver el [ADR 0191](0191-widgets-de-tablas.md).
