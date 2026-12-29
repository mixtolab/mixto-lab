# 0167. Los orígenes de un tope son una tabla cerrada, y la lista de rutas sensibles tiene prueba

Fecha: 2026-11-26. Estado: aceptada, revisada. Arreglo: los menores M1 y M2 de la
revisión de la frontera F2-1. M3 ya estaba resuelto por el ADR 0081. Lo marcado como propuesta no
lo pedía el issue.

## Contexto

**M1.** `problemsFromZod` (ADR 0151) preguntaba si el origen de un tope era `string`, `number` o
`bigint`, y todo lo demás caía en «lista». Zod 4.6.7 dice `int` cuando un entero pasa el rango
seguro, así que salía `too_many`. Si el campo tenía además su propio tope, salían dos problemas en la
misma ruta.

**M2.** `sensitive-routes.txt` se cambiaba a mano y nada la comprobaba.

## Qué se decidió

**Una tabla cerrada por origen (`SIZE_ORIGINS`).** `string` es texto; `number`, `int` y `bigint` son
número; `array`, `set` y `map` son lista. `date` y `file` están en la tabla sin razón: la lista de
razones no tiene una para una fecha o un archivo, y un documento guardado, que es JSON, no los trae.
Esos dos, un origen que no está en la tabla y un aviso sin origen salen `invalid`, con el código de
Zod en `params.detail`. Antes lo desconocido se decía como lista; ahora no se adivina.

La tabla se tipa contra el tipo de Zod (`$ZodIssueTooBig["origin"]`, sin el `string & {}` con que lo
deja abierto). Si una versión nueva suma un origen a ese tipo, `pnpm typecheck` da rojo. `map` se
suma a mano: Zod lo dice y no lo declara.

**Un campo, un problema por razón de tope.** `z.int().min(1).max(100)` con un entero fuera del rango
seguro da dos avisos de Zod. Sale uno, con el límite que más aprieta: el máximo menor, el mínimo
mayor y, a igual número, el exclusivo. Decir el del rango seguro mandaría a probar un número que el
campo tampoco acepta. La fusión está en `problemsFromZod` y no en `finishProblems`, porque la revisión
de la definición de un tipo de widget (`packages/widgets/src/manifest.ts`) usa lo primero sin pasar
por lo segundo. No cambian la forma del problema ni la lista de razones.

**La prueba de la lista corre el comando del documento** (`scripts/rutas-sensibles.test.mjs`). Saca
el filtro del bloque de «Cómo se mira» y lo ejecuta con `sh`, para no escribir la regla dos veces.
Comprueba que cada fila de la tabla tiene muestras, que cada muestra existe en el repo y queda
marcada, que lo que queda fuera no se marca, y que una prueba agregada no cuenta.

**Cada línea de la lista es necesaria** (propuesta). La prueba quita las líneas de a una y exige que
alguna muestra deje de marcarse. Así «quitar una fila da rojo» vale para todas. (Que «una ruta nueva sin
muestra también da rojo» no se cumplía: ver «Cambios de la revisión».) Con esa regla sobraban dos expresiones, que no cambiaban el resultado:
`^scripts/compuerta\.test\.mjs$` y `^packages/connectors/src/testing/services`. Se quitaron. Con y
sin ellas, `git ls-files | grep -E -f docs/templates/sensitive-routes.txt` marcó, sobre `bd597ccd`, los mismos 485
archivos (se agrega `| wc -l` para contarlos).

## Lo que se supone, y qué pasa si falla

- **Zod 4.6.7 es la versión que se probó.** Cada origen de la prueba sale de un esquema real, y la
  prueba comprueba el origen que la librería pone. Si una versión nueva lo cambia, da rojo. Si dice
  uno nuevo sin declararlo en su tipo, sale `invalid`: se pierde precisión, no se dice algo falso. El
  documento se rechaza igual en todos los casos.
- **La prueba de la lista corre con `sh` y `grep -E` del sistema.** Si faltan o el comando falla, la
  prueba da rojo.

## Para las tareas que siguen

- Quien agregue una ruta sensible suma su muestra (`sensitive-routes.md`, «Cuándo se cambia»). Una
  expresión que otra ya cubre no entra: su ruta va solo como muestra.
- Si se mueve o se borra un archivo de muestra, la prueba da rojo y se cambia la muestra.
- La prueba corre el filtro, no el `git diff` que lo alimenta. Hoy ese `git diff` deja pasar un
  archivo movido hacia una ruta sensible: git lo dice en una sola línea (`R100`, ruta vieja, ruta
  nueva), y cada expresión parte con `^`, así que solo mira la vieja. No lo cambió este arreglo
  porque cambia cómo el orquestador mira cada PR.
- La prueba lee las rutas escritas entre comillas en cada celda de la tabla: cada una tiene su
  muestra en la fila, y todo archivo que nombra queda marcado (cambio de la revisión, abajo). Una ruta
  escrita sin comillas no la ve.
- `scripts/rutas-sensibles.test.mjs` y `sensitive-routes.txt` no están en la lista. Sumarlos haría que
  un cambio a la lista lleve revisión propia: es una decisión sobre qué se revisa, y no se tomó aquí.
- `too_many_problems` por el tope de opciones de un widget (`packages/widgets/src/page.ts`) corta los
  avisos de Zod antes de traducirlos. Si el corte cae entre los dos de un mismo campo, sale el del
  rango seguro, que es cierto, junto con el aviso de que hay más.

## Cambios de la revisión

Revisión (Opus 5.5, 26-nov-2026).

- **Todo lo que nombra la tabla queda marcado, y cada ruta tiene su muestra.** La prueba ataba las
  filas de la tabla y las líneas de la lista, pero no las rutas de cada celda. Se sumó
  `packages/core/src/roles*` a la fila de permisos, sin expresión ni muestra, y las 22 pruebas dieron
  verde. Es la misma falla del M2: la tabla dice que algo es sensible y el comando no lo marca.
  Tampoco era cierto que «una ruta nueva sin muestra también da rojo»: si la ruta entra como otra
  alternativa de una expresión que ya existe (`(permissions|data-access|roles)`), la línea sigue
  siendo necesaria y nada da rojo. Ahora la prueba saca cada ruta entre comillas de la columna
  «Rutas». Exige que alguna muestra de su fila calce con ella y que todo archivo de `git ls-files` que
  nombra quede marcado por el comando. Lo segundo ataja una ruta más ancha que su expresión: con
  `packages/core/src/data*` la muestra de `data-access.ts` calza, pero `datasets.ts` no se marca. Lo
  que una fila nombra para dejarlo fuera (`*/*/vitest.config.ts`) va en `NOMBRADAS_FUERA`: la fila
  tiene que seguir nombrándolo, y ningún archivo suyo puede quedar marcado. Hay casos fijos que dan
  rojo con cada uno de estos cambios:
  - una ruta nueva en una fila, con y sin su alternativa en la lista;
  - una fila nueva, y una fila sin rutas;
  - una ruta más ancha que su expresión;
  - un nombre suelto que solo calza en otra carpeta;
  - lo nombrado fuera, si deja la tabla o si pasa a marcarse.
- **La tabla pone entre comillas solo rutas, completas desde la raíz.** Los nombres sueltos
  (`members.ts`, `secrets.ts`, `cache-*.ts` y otros) se escriben con su carpeta. Dos menciones de
  `src/` en el texto quedaron sin comillas. `playwright.config` y `vitest.config.ts` pasaron a
  `*/*/playwright.config.*` y `*/*/vitest.config.ts`. Biome volvió a alinear la tabla.
- **Lo que no ve:** una ruta escrita en la tabla sin comillas.
- **Se midió y quedó en pie:** las dos expresiones quitadas no tenían efecto. Cada una calza solo con
  rutas que ya marcaba otra, que es un prefijo suyo. Sobre todos los archivos de la rama y de main
  (485 marcados), la lista de main y la de la rama dan la misma salida (`cmp`). En M1 se probaron
  contra Zod 4.6.7 `superRefine` con un origen propio y con `number`, `custom`, unión discriminada,
  unión llana, `pipe`, intersección, `int32`, `uint32`, `int64`, `z.coerce.date()`, un `lte` sobre un
  objeto y un tope de tamaño sobre algo sin `Set` ni `Map`. Cada uno dio la razón de su origen o
  `invalid`, y los topes del mismo lado dieron un solo problema con el que más aprieta. Sin la fila
  `file`, `pnpm --filter @mixto/core typecheck` no compila (TS2741).
- **Sigue en pie el corte de `packages/widgets/src/page.ts`** que el ADR nombra arriba. Se provocó con
  51 campos `z.int().max(100)` a 2^53 en las opciones de un widget. Los 50 primeros dicen
  `maximum: 100`, el 51 dice `maximum: 9007199254740991`, y al final va `too_many_problems`. Queda
  como menor de la revisión.
