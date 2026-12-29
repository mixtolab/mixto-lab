# 0149. El tema de fábrica toma los valores de Tinta

Fecha: 2026-11-25. Estado: aceptada, revisada (frontera F2-1). Arreglo (nivel N3). La dirección la eligió
la revisión de la maqueta por decisión del equipo (ADR 0146, «Dirección elegida»). No toca rutas
sensibles: el esquema del tema no cambia.

## Qué se decidió

1. **El tema de fábrica es Tinta**, en claro y en oscuro: los colores, `radius` 2, `spacingUnit` 5,
   densidad cómoda y `chartFontSize` 12. La lista es la sección «Tinta (elegida)» de
   [`values.md`](../../packages/core/fixtures/theme/tinta-values.md). `packages/core/src/theme-tinta.test.ts` la lee y la
   compara token por token con `factoryTheme`: los 39 colores en cada modo, los 4 ajustes, los
   pasos de texto nuevos, el peso 300, el radio 16 y la fila de tabla. El lector es estricto: una
   fila que no entiende da rojo. No hay tokens nuevos ni versión nueva del esquema, y la foto de la
   versión 1 no cambia.
2. **La escala cruda de colores es la de Tinta.** Los azules, grises y demás de antes se quitan:
   ya nada los usaba y el catálogo de tokens los habría seguido mostrando. Ahora son `ink` (grises
   cálidos) y una familia por tono.
3. **La grilla sigue al atenuado.** Tinta pide `chartGrid` igual a `muted` (`#e9e6de` y
   `#282622`), más suave que el borde. Antes seguía a `border`. Se cambia a qué sigue
   (`COLOR_FOLLOWS`) en vez de volverla un color suelto: así la grilla y el resto siguen cambiando
   juntos (ADR 0141). Efecto en un tema guardado que no escribió `chartGrid`: cambiar `border` ya
   no mueve la grilla y cambiar `muted` sí.
4. **El peso 300 se llama `figure`.** La maqueta lo nombra `light`, pero la clase sería
   `font-light`, un nombre de Tailwind que la regla de `theme-tailwind.test.ts` prohíbe escribir en
   un componente. Los otros tres pesos ya se nombran por su papel. El primitivo es 300.
5. **El radio de los paneles es fijo:** `RADIUS_PANEL` 16, variable `--mx-radius-panel`, clase
   `rounded-panel`. No sigue al radio base, como `RADIUS_PILL`.
6. **Pasos de texto `display` (40/44) y `displaySmall` (32/36).** `display` lleva además el
   espaciado de −0,01 em que dice la lista (`--mx-text-display-tracking`). La lista no se lo pone a
   `displaySmall`, así que no lo lleva.
7. **La fila de tabla mide 44 cómoda y 40 compacta.** La lista la dice como `tableRowHeight` + 12;
   se guarda en el token, para que ningún componente sume 12 por su cuenta.

Quedan fuera, como dice otro cambio: el trato de los gráficos, del bloque y de la chispa, el armazón en
teléfono, y las sugerencias y filtros. Tampoco se cambia el encabezado de tabla: sigue sobre
`muted`; es parte del trato de la tabla, junto con su raya de 2 px. Ninguna pantalla usa todavía
los pasos nuevos, el peso `figure` ni `rounded-panel`.

## Qué ve un espacio con un tema guardado

Lo guardado son diferencias sobre el de fábrica (ADR 0141), y no se reescribe.

- **Sin cambios:** ve Tinta entero.
- **Con algunos cambios:** conserva los suyos y ve Tinta en todo lo demás. Lo que sigue a un color
  suyo lo sigue (con `border` propio, los ejes y el borde del aviso). El anillo de foco no sigue al
  primario: quien cambió solo `primary` ve el anillo en la tinta de Tinta.
- **Versión 1:** lo que era igual a la foto de la versión 1 pasa a Tinta; lo distinto se conserva.

Lo prueba `packages/core/src/theme.test.ts` («un espacio que cambió algunos colores…», «la grilla
sigue al atenuado» y «se lee y se ve igual»).

**Un tema parcial puede quedar ilegible.** Un color propio se combina con un fondo o un texto que
cambió debajo. Medido con la regla de 4,5 sobre los 24 pares de la app:

- `packages/core/fixtures/theme/v2-default.json` (el tema sembrado antes, convertido):
  14 pares bajo 4,5; el peor, `primaryForeground` sobre `primary` en oscuro, 1,23;
- un tema que solo escribe `light.primaryForeground: "#000000"`: 1,22.

Se reproduce poniendo ese tema en lugar de `factoryTheme` en la prueba «todos los pares de texto
sobre fondo…» de `theme.test.ts`, con `resolveTheme(readStoredTheme(tema).overrides)`; el PR trae el
comando. Es el costo de guardar diferencias, que no cambia aquí: no se
pierde ni se corrompe nada guardado. Hoy un tema solo se cambia en la base (no hay editor), y otro
cambio dice que no hay instalaciones fuera de las pruebas. Otro cambio pide resolver el caso del tema
sembrado entero **antes del próximo cambio del de fábrica**, y este es ese cambio.

## La maqueta queda congelada

`comprobar.ts` usaba el código vivo como columna «Hoy» y también como base de cada dirección. Con
Tinta en el código, la maqueta quedaba montada sobre sí misma. Medido al regenerarla así: 80 líneas
de la sección «Tinta (elegida)» pasaban a decir `igual` (los valores de sus tokens no cambiaban, y
`theme-tinta.test.ts` seguía en verde: no lo notaba), la fila de tabla de `temas.js` pasaba de 32 a
44 en Tinta, que su HTML suma otra vez con 12, y de 28 a 40 en Señal, que suma 8; Señal cambiaba su
grilla y la portada tomaba Tinta.

Ahora se monta sobre `antes-de-tinta.json`: el tema, lo que cada color y letra sigue, las escalas
y los pares de contraste del commit `acdd361`. La genera `foto.mts` extrayendo ese commit, y
`foto.mts --comprobar` dice si el archivo es lo que sale de él. `base.ts` resuelve cada dirección
como lo hacía `resolveTheme` entonces. El esquema del tema v2 sigue siendo el de la app. Un par de
contraste que la app sume después no entra en la maqueta: lo mide la prueba de la app sobre el tema
de fábrica.

**Supuesto:** `foto.mts` necesita ese commit en la historia y el `zod` instalado. Sin ellos falla;
la maqueta se sigue generando con la foto guardada. La nota en el ADR 0146, que dice que
`--comprobar` pide volver a generar, y su supuesto de que el «hoy» es el de main quedan
reemplazados por esta sección.

Ni el control local ni la compuerta corren `comprobar.ts --comprobar` ni `foto.mts --comprobar`
(`grep -n "comprobar.ts\|foto.mts" ~/.mixto/ci-local.sh ~/.mixto/compuerta.sh`): si lo generado se
queda viejo, solo se ve al correrlos a mano.

Como la prueba lee un archivo de fuera de su paquete, `packages/core/turbo.json` lo declara como
entrada de `test`. Sin eso, un cambio solo en el documento podía salir verde desde la caché de turbo
(`pnpm turbo run test --filter=@mixto/core --dry=json` lista las entradas).

**Nota del 26-nov-2026:** esa declaración ya no existe. La tarea `test` va sin caché de turbo
para todos los paquetes y `packages/core/turbo.json` se borró ([ADR 0165](0165-tests-run-without-the-turbo-cache.md)).

## Qué se supone, y qué pasa si falla

- **Que la sección conserva sus títulos y las formas de la columna «Propuesta»** (negrita, `igual`,
  «sigue a otro») y las frases de las escalas. Si `comprobar.ts` cambia de formato, la prueba da
  rojo y dice qué no entendió; no se salta filas.
- **Que las pantallas de hoy caben con la unidad de espacio 5.** Se comprobó con los recorridos del
  PR; una pantalla sin recorrido podría verse apretada, sin perder ningún dato.

## Para las tareas que siguen

- Los títulos de página y la cifra de un indicador usan `text-display` (en teléfono,
  `text-display-small`); la cifra, además, `font-figure`. El panel del analista y las hojas usan
  `rounded-panel`.
- La maqueta dibuja el título de teléfono (`displaySmall`) también con −0,01 em, que su lista no
  dice. Las pantallas deciden si lo suman al paso.
- La tarea de las tablas decide el encabezado sin fondo (`componentColors.tableHeader`).
- La capa de gráficos necesita la serie de comparación en `chartAxisLabel` (ADR 0146).
- El editor de tema (F3) debería avisar si un par queda bajo 4,5 después de combinarlo con el de
  fábrica.
