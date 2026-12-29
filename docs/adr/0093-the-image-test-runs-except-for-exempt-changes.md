# 0093. La prueba de la imagen corre salvo que todo lo cambiado se sepa exento

Fecha: 2026-11-21. Estado: aceptada, revisada (frontera F1-2; ver "Cambios de la revisión", al final). Arreglo (nivel N2, grave 1 de la
revisión de la frontera F1-2). Corrige el ADR 0087. Toca `scripts/imagen-afectada.mjs` y su prueba.

## Contexto

El ADR 0087 decidía si corría la prueba de la imagen con una lista de archivos que la afectan, y
suponía que la lista era completa y que lo de fuera lo cubrían `pnpm build` y los recorridos. No era
cierto. El Dockerfile corre tres cosas que nadie más corre: `build:migrate` (empaqueta
`packages/db/src/cli/migrate.ts` y todo lo que importa), `build:ops` y la salida `standalone` de
Next dentro de una imagen sola. Mover la constante de la carpeta de migraciones a
`packages/db/src/migrations/folder.ts` funciona en el repo, deja a `ops/migrate.mjs` sin
sus migraciones (`Can't find meta/_journal.json file`), y el guion decía `no`.

## Decisión

**Camino 1 del issue: la lista al revés.** La prueba corre siempre, salvo que _todo_ lo que cambió
esté en la lista de exentos, que vive solo en `scripts/imagen-afectada.mjs`:

- documentos: `docs/` y cualquier `*.md`;
- pruebas y recorridos: `*.test.*`, `*.spec.*`, `apps/web/e2e/`;
- código de la app: `apps/web/src/` salvo `apps/web/src/ops/` (lo empaqueta `build-ops.mjs`); otro
  cambio pide dejarlo fuera;
- `.github/`, salvo `.github/workflows/ci.yml` (define el trabajo de la imagen);
- `deploy/` nunca se exime, ni sus pruebas ni sus documentos.

Todo lo demás —cualquier `packages/*/src`, `build-ops.mjs`, `next.config.ts`, `ci.yml`, un archivo de
un tipo que nadie previó— corre la prueba. El guion sigue diciendo `si` ante la duda; `ci.yml` y el
control local siguen llamándolo igual (`node scripts/imagen-afectada.mjs <base> <punta>`).

**Por qué este y no el camino 2** (cubrir en `pnpm test` lo que solo ve la imagen y dejar la lista
corta): el camino 2 sigue siendo una lista de lo que afecta; cada pieza que la imagen arme mañana
(otro `build:*`, otro archivo que copie) vuelve a depender de que alguien la sume. La causa
es esa dependencia. Con la lista al revés, el error de omitir un archivo se paga con una prueba de
más; con la lista directa, con una imagen rota en main.

## Lo que supone, y qué pasa si falla

- **Supone que lo exento no entra a lo que la imagen arma.** Los documentos y las pruebas no los
  lee ningún paso del Dockerfile; `apps/web/src/` fuera de `ops/` entra solo por `next build`, y un
  cambio ahí que dependa de un paquete nuevo cambia también un `package.json` (que corre la
  prueba). Si falla —por ejemplo, un cambio de `apps/web/src/` que haga que `standalone` omita un
  archivo—, la imagen no se prueba en ese PR y la prueba salta en el siguiente PR que toque cualquier
  otra cosa y en el push a `main`. No se pierden ni se corrompen datos: la migración o el arranque
  fallan con un error visible.
- **Cuesta más CI**: la mayoría de los PR que toquen `packages/` ahora arman la imagen (~30 min de
  tope en el trabajo `imagen`). Es el precio de la robustez; si pesa, se reduce con exentos
  nuevos escritos aquí, con su prueba, no volviendo a la lista directa.

## Para las tareas que siguen

- Agregar un exento es una decisión: se escribe en `EXENTOS` con su motivo, su prueba en
  `scripts/imagen-afectada.test.mjs`, y se dice por qué ese archivo no entra a lo que la imagen arma.
- Un `build:*` o un `COPY` nuevo en el Dockerfile no exige tocar el guion: ya corre.
- El control local (`~/.mixto/ci-local.sh`) no cambia: se llama igual.
- Pendiente propuesto (no hecho): una prueba en `pnpm test` que arme `migrate.mjs` y migre una base
  vacía, para ver antes de la imagen el daño de otro cambio. Es adicional, no sustituye al guion.

## Cambios de la revisión

Revisión propia del 2026-11-21 (Fable 5.2, esfuerzo alto), sobre la punta (`e501a39`).
Encontró un grave, que arregló con su prueba, y cinco menores. Es también la comprobación del
grave 1 de la frontera F1-2, que queda resuelto (el registro interno, "Graves
resueltos").

**El grave, arreglado: sin cambios, el guion decía `no`.** Si `git` no mostraba ningún archivo
entre la base y la punta, `decidir([])` respondía `no` y la prueba se saltaba. Eso pasa cuando de
verdad no cambió nada, pero también cuando quien llama pasa dos veces el mismo commit o la base y
la punta al revés: con un cambio real en `packages/db/src/`, `imagen-afectada.mjs <punta> <base>`
decía `no`. El guion promete que ante la duda corre, y ahí solo cumplía si lo llamaban bien. Venía
de otro cambio, y esta revisión lo había dejado pasar en la frontera. Ahora, sin archivos cambiados, dice
`si` y da el motivo. Cinco pruebas lo fijan, con commits de verdad y por la línea de comandos; sin
el arreglo fallan las cinco. Dos pruebas que ya existían pedían `no` en ese caso ("sin archivos" y
"la base y la punta iguales"): cambiaron a `si`, que pide más. El costo es correr la prueba de la
imagen en un PR que no cambia nada.

**Lo que se comprobó.**

- La reproducción (mover la constante de la carpeta de migraciones a
  `packages/db/src/migrations/folder.ts`), sobre esta rama: el guion dice `si`; el paso de `ci.yml`
  que decide, corrido con su mismo texto, deja `corre=si` como PR y como push; y el paso del control
  local, con sus mismas líneas, corre la prueba de la imagen, que termina en rojo (`node
  ops/migrate.mjs`: `Can't find meta/_journal.json file`). Sobre la punta sin ese cambio, la prueba
  de la imagen da 6 de 6.
- Ante la duda dice `si`: sin argumentos, con uno solo, con una base o una punta que no existen, con
  un argumento que empieza con `-`, en un clon sin historia y, desde esta revisión, sin cambios.
- Los nombres no lo engañan. Da `si` un archivo de un paquete renombrado hacia `docs/` o hacia
  `*.test.ts`, uno movido de `apps/web/src/server/` a `apps/web/src/ops/`, uno borrado, uno al que
  solo le cambia el modo, y uno cuya ruta trae espacios, comillas o acentos. Con un salto de línea
  en la ruta decide por la ruta entera: `packages/x⏎docs/a.ts` da `si`. Lo que termina en `.md` da
  `no` esté donde esté (menor 3).
- La lista vive solo en el guion. `ci.yml` no cambió y el control local lo llama igual que antes.
- No se aflojó ninguna prueba: las que cambiaron de lado pasaron de `no` a `si`.

**Lo que este ADR decía de más o de menos.** Queda corregido aquí; el texto de arriba no se tocó.

- "`apps/web/src/` fuera de `ops/` entra solo por `next build`" no es exacto. También entra por
  `build:ops`: `apps/web/src/ops/reset-link.ts` importa `../server/auth/password-reset`, así que
  `ops/reset-link.mjs` lleva código de `apps/web/src/server/`. No abre un hueco, porque ese archivo
  armado sí se prueba fuera de la imagen. Lo provoqué: con una ruta relativa al archivo puesta en
  `apps/web/src/server/auth/password-reset.ts`, que existe en el repo y no al lado del archivo
  armado, el guion dice `no` y `pnpm test` da rojo en `apps/web/src/ops/reset-link.test.ts`, "el
  archivo armado para la imagen: corre solo con Node, lejos del código y sus dependencias".
- "Un cambio ahí que dependa de un paquete nuevo cambia también un `package.json`" es cierto, pero
  no es el único camino. Un cambio solo en `apps/web/src/` puede romper solo la imagen con un
  paquete que la app **ya declara**, si lo carga de una forma que el empaquetado no sigue.
  Reproducido: en `apps/web/src/app/api/health/route.ts`, cargar `zod` por su nombre con un
  `import()` que el empaquetador no toca. El guion dice `no`. Los 72 recorridos pasan sin ningún
  error en el registro de la app, aunque piden esa ruta: corren la salida `standalone` dentro del
  repo, y Node encuentra el paquete subiendo de carpeta hasta `apps/web/node_modules`. Y la prueba
  de la imagen termina en rojo (`Cannot find package 'zod' imported from
  /app/apps/web/.next/server/chunks/…`, la app nunca queda saludable). Es el ejemplo que este ADR
  ya ponía como supuesto ("que `standalone` omita un archivo"), y es un riesgo aceptado a
  sabiendas: tanto otro cambio como otro cambio piden en su condición de terminada que un PR que solo
  cambia código de la app no corra la prueba. Por eso es un menor y no el hueco del grave 1.
  **Propuesta** para cerrarlo sin correr la imagen en cada PR de la app: que los recorridos sirvan
  la salida `standalone` desde una copia fuera del repo, como la deja el Dockerfile. Con eso los
  recorridos verían lo mismo que la imagen y la exención dejaría de ser un supuesto.
- "La prueba salta en el siguiente PR que toque cualquier otra cosa y en el push a `main`": el
  push a `main` del mismo PR no la corre, porque el guion mira los mismos archivos. La corre el
  siguiente cambio que no sea exento, y el rojo cae en ese PR, que no tiene la culpa.

**El costo, medido.** Desde que rige, a main solo entró un cambio de documentos: `no` con la
regla anterior y `no` con esta. Por eso medí las dos reglas sobre los 117 PR fusionados a main: la
anterior habría corrido la prueba de la imagen en 46 y esta en 80. En los últimos 40: 16 antes y 32
ahora. De los 16 que pasan a correrla, 11 traen código de un paquete (varios, además, una migración
o `next.config.ts`), que es lo que se quería. Los otros 5 la corren sin necesidad clara: uno por un
archivo de apoyo de pruebas (`packages/db/src/test-database-cleanup.ts`), uno por
`apps/web/playwright.config.ts`, uno por un guion del control (`scripts/`), uno solo
por textos (`apps/web/messages/`) y uno por textos y `playwright.config.ts`. No es un
hallazgo: es el lado seguro. Si pesa, son los primeros candidatos a exentos nuevos, cada uno con su
porqué y su prueba.

**Menores que deja la revisión** (van a un issue; no se arreglaron aquí):

1. El riesgo aceptado de `apps/web/src/`, con su reproducción y la propuesta de arriba.
2. La guía (`docs/connectors/guide.md:411`, paso 9, "Cuándo corre") todavía describe la lista
   anterior.
3. `*.md` y `*.spec.*` se eximen por el nombre, en cualquier carpeta, también dentro de
   `packages/*/src/`. Hoy ningún código lee un `.md`. El día que un paquete lea uno al correr (un
   texto que viaja con el producto), un cambio ahí no corre la prueba. Propuesta: eximir `*.md` solo
   fuera de `packages/*/src/`.
4. `.github/` se exime salvo `ci.yml`, por su nombre. Si el trabajo de la imagen pasa a otro
   archivo de `.github/workflows/`, o a una acción propia, un cambio ahí queda exento. Propuesta:
   no eximir `.github/workflows/`.
5. El comentario del guion y este ADR dicen que `build-ops.mjs` empaqueta `apps/web/src/ops/`.
   Empaqueta también lo que `ops/` importa de `apps/web/src/server/` (primer punto de arriba).

Lo que el guion no puede ver: si quien lo llama invierte la base y la punta y además main avanzó,
`git` muestra lo que cambió main, no el PR, y la respuesta sale de ahí. `ci.yml` y el control local
las pasan en el orden correcto.

Lo que el PR dejó abierto (una prueba en `pnpm test` que arme `migrate.mjs` y migre una base
vacía) sigue siendo una propuesta: no hace falta para cerrar otro cambio.
