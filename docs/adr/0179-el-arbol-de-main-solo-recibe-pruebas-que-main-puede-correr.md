# 0179. El árbol de main de la compuerta solo recibe las pruebas que main puede correr

Fecha: 2026-11-26. Estado: aceptada, revisada. Arreglo. Toca una ruta sensible
(`scripts/compuerta/` y su prueba): lleva revisión propia. Sigue los ADR
[0119](0119-la-compuerta-de-pruebas-desde-main.md) y [0139](0139-no-poder-mirar-no-es-verde.md).

## Qué pasaba

En la fase C la compuerta corre las pruebas nuevas o cambiadas del PR contra el código de main. Para
eso arma el árbol C: main puro, y encima todo el lado de las pruebas del PR
(`superponerLadoDePruebas`). Recién después, al repartir los archivos por paquete, decidía qué
paquetes no existen en main (`sinMain`) y no los corría.

Pero sus archivos ya estaban en el árbol C. Un PR que suma `packages/widget-x` dejaba ahí
`packages/widget-x/src/*.test.ts` sin su `package.json`. El script `test` de `apps/web` corre antes
el generador de widgets (`scripts/connectors-installed.cjs`, `findWidgets`, desde la tarea 9),
que ve «un widget a medias» y falla. La fase C de `apps/web` caía entera: «No se pudo mirar qué
pruebas pasan con el código de main», y todas las declaraciones `igual-con-main` de `apps/web` del
tren salían «sin uso». Pasó en el tren 638-666-672, por los tres widgets de otro cambio.

Se reprodujo antes de arreglar, con la prueba nueva de `scripts/compuerta.test.mjs` («un widget
nuevo no le rompe la fase C…»): un main de mentira con un `apps/web` cuyo paso previo es un
generador que rechaza una carpeta `packages/widget-*` sin `package.json`, y un PR que suma un widget
y una prueba de la app. Sin el arreglo da rojo con el mismo motivo que el tren («El paso previo
«node ../../scripts/widgets.cjs» de apps/web falló … packages/widget-nuevo: es un widget a medias»).

## Decisión

El árbol C es main más las pruebas del PR que main puede correr.

- `paquetesSinMain(archivosMain, archivosPr)` (en `lado-de-pruebas.mjs`) da las carpetas de paquete
  (`apps/<x>` y `packages/<x>`) que el PR tiene y de las que main no tiene ni un archivo. Se calcula
  una vez, de las listas de git de las dos revisiones, antes de armar nada.
- `superponerLadoDePruebas(arbolC, cabeza, paquetesNuevos)` no copia ni borra nada dentro de esas
  carpetas.
- La fase C usa el mismo conjunto para decir «no existe en main» y no correrlas. Antes eran
  dos cuentas; ahora es una, así que lo que no llega al árbol y lo que no se corre no pueden
  diferir.

Es por carpeta, no por nombre: vale igual para un widget, un conector o cualquier paquete nuevo,
tenga vitest o no, y aunque el PR no le ponga `package.json`. No se tocó el generador.

Las carpetas de paquete salen de `RAICES_DE_PAQUETES` (`apps`, `packages`), que ahora usan también
`paquetesConVitest` y `grafoDePaquetes` en vez de escribir la lista dos veces. Una prueba la compara
con `pnpm-workspace.yaml`.

## Qué se supone y qué pasa si falla

- **Que un paquete es una carpeta directa de `apps/` o `packages/`.** Es lo que dice
  `pnpm-workspace.yaml`, y la prueba lo compara. Si un día se suma otra carpeta de paquetes sin
  cambiar la compuerta, esa prueba da rojo. Si igual pasara, las pruebas de un paquete nuevo en
  esa carpeta volverían a llegar al árbol C, y un paso previo que la recorra daría rojo en C, como
  antes de este arreglo: un rojo de más, nunca un verde de más. (Esto vale para la lista de
  carpetas; lo que deja de ver K1 está en «Ronda 2».)
- **Una carpeta que main tiene, aunque sea sin `package.json`, cuenta como de main** (igual que
  antes): sus pruebas sí van al árbol C, y si su `package.json` no se puede leer ahí es rojo.

## Para las tareas que siguen

- Las pruebas de un paquete nuevo siguen corriendo en P y no contra el código de main, como dice
  otro cambio. Nada de esto cambia para quien escribe un widget o un conector.
- Si otro paso previo recorre carpetas fuera de `apps/` y `packages/` (por ejemplo `scripts/`), lo
  nuevo del PR que caiga ahí sí llega al árbol C: esas carpetas existen en main y sus pruebas se
  corren contra él a propósito.

## Cambios de la revisión

Revisó: Opus 5.5, alto (26-nov-2026), sobre la punta `65967c1`. **Un grave de mantenimiento, sin
arreglar en la revisión**, porque arreglarlo de verdad pide decidir el diseño (abajo). No cambia
código: suma este apartado y una línea en la bitácora. Todo se corrió dentro del turno.

**Lo que se sostiene.**

- Sin la guarda (`&& !fuera.has(carpetaDePaquete(ruta))` en `arboles.mjs`), dos de las tres pruebas
  nuevas dan rojo: la de punta a punta, con el mismo motivo del tren («El paso previo «node
  ../../scripts/widgets.cjs» de apps/web falló … es un widget a medias»), y la de la superposición.
  Con la guarda, verdes. No dependen de un plazo.
- La cuenta de «no existe en main» de la fase C da lo mismo que antes para todo paquete con vitest
  del PR: antes buscaba un archivo de main que empezara con `<paquete>/`, ahora busca la carpeta en
  el conjunto, y los paquetes de la compuerta siempre son `apps/<x>` o `packages/<x>`. Borrar un
  paquete de main, renombrarlo, mover sus pruebas a uno nuevo o sumar una carpeta dentro de uno que
  existe se juzga igual que antes. Las pruebas de un paquete nuevo siguen obligadas a correr en P: ese tramo no cambió y su prueba sigue en verde.
- Una carpeta vacía no está en git, así que main no la tiene; una con solo `package.json` sí; un
  enlace simbólico o un submódulo es una ruta de dos partes y no cuenta como carpeta, igual que
  antes.
- El caso real: esta compuerta sobre otro cambio (`f7fb8b7`, que ya trae main `e59d405`) corre la fase
  C, no da «No se pudo mirar qué pruebas pasan con el código de main», nombra los tres widgets como
  paquetes que main no tiene, y los motivos que quedan son de otro cambio: `scripts/crear-widget.test.mjs`
  (falla con el código del PR y pasa con el de main) y sus dos declaraciones sin uso. El motivo de
  biome que cita el PR ya no sale: otro cambio lo arregló después.

**El grave: la regla K1 deja de ver una prueba que lee lo de un paquete nuevo.** Antes, todo el lado
de las pruebas del PR llegaba al árbol C, también los `fixtures/`, `testing/` y `test-*.ts` de un
paquete nuevo. Ahora no llegan. Una prueba nueva o cambiada de un paquete que main sí tiene, que lee
uno de esos archivos y no depende del código del PR, falla en C porque el archivo no está, y cuenta
como «falla con el código de main». La compuerta ya no la marca como «también pasa con el código de
main».

Reproducción (en `scripts/compuerta.test.mjs`, con el main de mentira): un PR suma
`packages/widget-nuevo` (con `package.json`, `fixtures/datos.json` y una prueba) y
`packages/uno/src/lee.test.ts`, que lee `../../widget-nuevo/fixtures/datos.json` y comprueba su
valor. Con la compuerta de esta rama: «nuevas o cambiadas que también pasan: 0», **VERDE**. Sin la
guarda (lo que hace main): «Una prueba nueva o cambiada también pasa con el código de main:
packages/uno/src/lee.test.ts», **ROJO**. Un `fixtures/datos.json` puesto en `packages/uno` sigue
dando rojo: la regla depende de dónde vive el archivo, no de qué prueba la prueba.

Es estrecho: hace falta una prueba de un paquete viejo que lea, por ruta, un archivo de apoyo de un
paquete nuevo. Pero es justo lo que pueden hacer los widgets 13 a 18 (una prueba de la app que lea
los ejemplos de cada widget), y la compuerta no lo dice en ningún lado.

No se arregla con un parche, porque las dos salidas evidentes no sirven:

- Volver a copiar esos archivos al árbol C trae de vuelta la carpeta a medias de otro cambio.
- Copiar el paquete nuevo entero (con su `package.json` y su código) hace que el código de main
  «tenga» el widget, y entonces pasan con main las pruebas de la app que sí dependen de él: afloja
  K1 por el otro lado.

**Qué se propone** (lo decide quien arma la tarea):

1. Una regla de la compuerta en C: un archivo nuevo o cambiado del lado de las pruebas de un paquete
   que main tiene, cuyo texto nombra la carpeta de un paquete de `paquetesSinMain` (`packages/<x>` o
   `../<x>/`), pide una declaración con su razón, como piden razón las esperas (K2). Viviría en
   `scripts/compuerta/index.mjs` (fase C) y su prueba en `scripts/compuerta.test.mjs`, con el caso
   de arriba. No ve una ruta armada en tiempo de ejecución; eso hay que decirlo.
2. O aceptar el hueco y escribirlo en «Qué se supone»: que ninguna prueba de un paquete que main
   tiene lee archivos de apoyo de un paquete nuevo; si pasa, K1 da un verde de más en esa prueba.
   Esa frase falta hoy: el apartado dice «un rojo de más, nunca un verde de más» y eso vale solo
   para la lista de carpetas de paquetes.

## Ronda 2: la regla para K1 y la cifra de node:test

Fecha: 2026-11-26. Construyó: Opus 5.5, alto. Lo decidió el orquestador: la salida es la regla (la
primera propuesta de arriba), no aceptar el hueco.

**La regla.** En la fase C, una prueba nueva o cambiada de un paquete que main tiene (o de
`scripts/` o `deploy/`) que nombra lo del lado de las pruebas de un paquete de `paquetesSinMain` no
cuenta como «falla con main». No se corre en C y sale como las demás que la compuerta no puede
juzgar: «No se pudo saber qué pruebas de <archivo> pasan con el código de main: nombra lo del lado
de las pruebas de <paquete>…», declarable por archivo (`igual-con-main-archivo`) con su razón. La
cifra la cuenta aparte («de N no se pudo saber»). Vive en `scripts/compuerta/paquetes-nuevos.mjs`
y la llama la fase C de `index.mjs`.

Es exactamente lo que otro cambio sacó del árbol C: el lado de las pruebas de un paquete nuevo. Su
código nunca estuvo en C, así que una prueba que importa el código del widget nuevo falla con main
como antes, y eso sí es el cambio: no se marca.

**Qué formas ve** (en el texto del archivo, comentarios incluidos):

- la ruta desde la raíz: `packages/widget-x/fixtures/a.json`, también dentro de
  `../../packages/widget-x/…`;
- la ruta relativa desde un paquete hermano: `../widget-x/fixtures/a.json`, `../../widget-x/…`;
- las piezas: el nombre de la carpeta como pieza de una ruta (`"widget-x"`, `/widget-x/`) en un
  texto que también tiene su raíz como pieza (`"packages"`, `packages/`) o sube hacia ella con un
  texto que es solo `..` (`".."`, `"../.."`; lo sumó la segunda revisión), como en
  `join(raiz, "packages", "widget-x", "fixtures")`, `` `${raiz}/widget-x/` `` o
  `join(aqui, "..", "..", "widget-x", "fixtures")`;
- lo mismo en un ayudante del lado de las pruebas que la prueba importa por ruta relativa
  (`import`, `import()`, `require`, `export … from`), a cualquier profundidad, con o sin extensión
  y con `.js` por `.ts`;
- un archivo del lado de las pruebas que el PR agrega o cambia, que nombra el paquete nuevo y al
  que ninguna prueba de C llega por ruta relativa, se marca él mismo (declarable por archivo): la
  compuerta no sabe qué pruebas lo usan. No se marca así lo que está bajo `e2e/`: C no corre
  recorridos, y lo que solo ellos usan no cambia lo que C juzga (si una prueba de C lo importa, sí
  se sigue).

Una ruta con archivo se mira: cuenta si es (o, sin extensión, puede ser) un archivo del lado de las
pruebas del paquete nuevo; una carpeta, si tiene alguno. Una pieza suelta cuenta por el paquete
entero.

**Qué formas no ve** (con ellas, K1 puede volver a dar el verde de más que mostró la revisión):

- una ruta armada en tiempo de ejecución que no deja en el texto ni la ruta ni las dos piezas:
  `"widget-" + tipo`, un nombre que viene de una variable, del entorno o de otro archivo de datos,
  o recorrer `packages/` con `readdirSync` o un glob (`packages/widget-*`);
- un ayudante que la prueba importa por el nombre de su paquete (`@mixto/algo/testing`) o por un
  alias de la configuración, en vez de por ruta relativa. Si ese ayudante es nuevo o cambiado y
  nombra el paquete nuevo, se marca él mismo (arriba); si no cambió, es de main y no puede nombrar
  lo que main no tiene;
- el nombre del paquete nuevo (`@fx/widget-x/testing`): se resuelve por `node_modules`, que en C es
  el de main, así que nunca se pudo resolver ahí; no es parte de lo que otro cambio sacó.

**Qué se supone y qué pasa si falla.** Que una prueba que lee lo de prueba de un paquete nuevo lo
nombra de una de las formas de arriba. Si lo arma de otra, esa prueba falla en C y cuenta como que
distingue el cambio: un verde de más en K1, el de la revisión, en esa sola prueba. No se pierde ni se
corrompe nada. Al revés, nombrar un paquete nuevo sin leer su lado de las pruebas (en un comentario,
por ejemplo) pide una declaración de más: un rojo de más, que se declara.

**El menor K14: la cifra de un archivo de node:test que no carga.** node deja una sola falla con el
nombre del archivo en vez de sus pruebas, y la cifra decía «1 prueba, 1 por una aserción». Ahora las
de node:test se cuentan por lo que corrió en P (donde el archivo sí carga), y un archivo del que en
C no corrió ninguna de las pruebas que corrieron en P cuenta todas como «su archivo no carga».

**Pruebas** (`scripts/compuerta.test.mjs`):

- «una prueba de un paquete de main que lee lo de prueba de un paquete nuevo pide su razón»: la
  reproducción de la revisión, más un ayudante importado, una de node:test por piezas, un apoyo
  suelto y una que importa el código del widget (que no se marca). Con la compuerta de antes de la
  ronda (`git show 4745e1b:scripts/compuerta/index.mjs`) da **VERDE**, «fallan 5 (2 …, 3 por una
  aserción)»; con la regla, rojo con los cuatro motivos, y verde con las cuatro declaraciones.
- «un archivo de node:test que no carga con el código de main cuenta sus pruebas, no una»: con la
  compuerta de antes, «1 pruebas …; fallan 1 (0 …, 1 por una aserción)»; con el arreglo, «3 pruebas
  …; fallan 3 (3 porque su archivo no carga …)».
- «qué formas de nombrar…» y «una prueba llega a lo de un paquete nuevo por los ayudantes…»: las
  formas que ve y las que no, y el recorrido de imports con un ciclo.

El comando de las dos primeras, con y sin el arreglo:
`node --test --test-name-pattern='lee lo de prueba de un paquete nuevo|no carga con el código de main cuenta' scripts/compuerta.test.mjs`.

**Otro cambio.** Ningún archivo del lado de las pruebas que otro cambio cambia fuera de sus tres widgets
nombra a esos widgets
(`git diff --name-only origin/main...origin/claude/f2-t12` y `git grep` de sus nombres en esos
archivos): la regla no le cambia nada.

## Cambios de la revisión (ronda 2)

Revisó: Opus 5.5, alto (27-nov-2026), sobre la punta `ed15b5b`. Solo la ronda 2. Todo se corrió
dentro del turno.

**Lo que se sostiene.**

- La reproducción de la primera revisión, con la compuerta de antes de la ronda, da VERDE; con la
  regla, rojo con su motivo y verde con la declaración por archivo.
- Las formas que el ADR dice que no ve no abren un hueco común: un `readdirSync` o un glob sobre
  `packages/` no encuentra el paquete nuevo en el árbol de main, así que la prueba no falla porque
  le falte un archivo (corre sobre los paquetes de main); y un ayudante por el nombre de su paquete
  (`@mixto/connector-x/testing`, el uso común de la app) nunca se resolvió en C, porque C instala
  con el `pnpm-lock.yaml` de main.
- K14: un archivo de varias pruebas que no carga en C cuenta todas como «su archivo no carga», y la
  cifra total cuadra con la suma.

**El grave (de mantenimiento): la regla no veía la subida con piezas `..`.** Una prueba de
`packages/uno` que lee `join(import.meta.dirname, "..", "..", "widget-nuevo", "fixtures",
"datos.json")` no nombra `packages`, y la regla de piezas pedía la raíz como pieza. Con la punta
`ed15b5b`: «fallan 2 (1 …, 1 por una aserción); de 0 no se pudo saber», **VERDE**: el mismo verde de
más de la primera revisión. No es una forma rara: `join(aqui, "..", "..", …)` está en cinco
archivos de prueba de `apps/web` (por ejemplo `apps/web/src/deploy-config.test.ts:12`).

**Arreglo.** En `nombraPaqueteNuevo`, la raíz como pieza también puede ser un texto que es solo
`..` (`".."`, `"../.."`). Un import relativo (`"../algo"`) no es solo `..` y no cuenta. Prueba
nueva de punta a punta («una prueba que sube con piezas «..»…»): VERDE con la regla de `ed15b5b`,
rojo con el arreglo y verde con la declaración; y tres casos más en «qué formas de nombrar…» (rojo
sin el arreglo). Costo: un archivo con un `".."` y el nombre de la carpeta nueva como pieza
(`"widget-x"`) pide una declaración aunque no lea nada, igual que ya pasaba con `"packages"`.
