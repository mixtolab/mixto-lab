# 0094. El código que la app lleva de un conector pasa siempre por su `src/`

Fecha: 2026-11-21. Estado: aceptada, revisada. Menor 6 de la revisión de la
frontera F1-2. Toca rutas sensibles (`scripts/connectors-installed.cjs`) y pasó por su revisión
propia: cinco hallazgos graves, todos de mantenimiento. Cuatro quedaron arreglados; el quinto
(la configuración de la app puede desviar un conector y no es ruta sensible) **quedó abierto**,
porque no se cerraba desde los archivos de esta tarea (hoy está cerrado: esos
archivos son rutas sensibles). Ver "Cambios de la revisión", que también
corrige lo que este texto decía y no era así. También toca `scripts/check-deps.mjs` (no está en la
lista).

## El problema

`docs/templates/sensitive-routes.txt` cubre `packages/connector-*/src/`: cualquier cambio ahí se
revisa aparte, porque ese código corre en la app con acceso a credenciales. La regla supone que
todo el código de un conector que la app carga vive en `src/`, y nadie lo hacía cumplir:
`findConnectors` aceptaba cualquier `exports` que apuntara a un archivo que existiera (por
ejemplo `"./lib/index.ts"`), y un `import "../lib/x"` desde `src/` también entraba. Un cambio en
`lib/` llegaba a la app sin ser ruta sensible.

## Lo decidido

1. **El registro lo exige** (`scripts/connectors-installed.cjs`, `findConnectors`). Todos los
   destinos de `exports` (cadena, subrutas, condiciones, listas de alternativas, recursivo), y los
   de `main`, `module`, `browser`, `types`, `typings` e `imports`, tienen que ser `./src/...`
   sin tramos vacíos, `.`, `..`, `node_modules` ni comodines, y el archivo, ya resuelto en disco,
   tiene que quedar dentro del `src/` real del conector (un enlace simbólico que sale se rechaza).
   La carpeta del conector y su `src/` tienen que ser carpetas propias, no enlaces, y bajo `src/`
   no hay enlaces ni `node_modules` (lo sumó la revisión). Falla con un error que nombra conector
   y campo, o el archivo. Como lo usan `.pnpmfile.cjs` (instalación) y `generar-conectores.mjs`,
   el conector no entra ni a la app ni al registro.
2. **Los imports de `src/` hacia fuera, en `scripts/check-deps.mjs`** (regla 4, que ya prohibía
   salir del paquete): en un `@mixto/connector-*`, un import relativo de un archivo de `src/` que
   no resuelve dentro de `src/` es un error. Es la misma pasada que ya revisa los imports de todos
   los paquetes y corre en el CI; así no hay regla repetida en otro sitio. Desde la revisión vale
   igual para el paquete que los conectores comparten (`@mixto/source-kit`), y los enlaces bajo
   `src/` los mira la regla del registro, que `check-deps` llama.

## Por qué esa y no otra

- Una regla de lint (Biome) no sabe de la frontera del paquete y se apaga con un comentario;
  `check-deps` ya recorre cada archivo con su paquete y ya tiene la regla "no salir del paquete".
- Comprobar los imports en el registro (al instalar) exigiría leer y analizar todo `src/` con el
  código de `.pnpmfile.cjs`, que se ejecuta en la máquina de quien instala y debe ser corto
  (ADR 0049). El registro cierra la puerta de entrada (`exports`, la carpeta y los enlaces, que
  se ven sin leer ningún archivo); `check-deps` cierra la de salida.
- Los enlaces simbólicos se rechazan en vez de resolverse: con ellos la ruta escrita ya no dice
  dónde está el código, y la regla se podría burlar con un `src/x.ts -> ../lib/x.ts`.

## Lo que se supone, y qué pasa si falla

- `check-deps` mira imports escritos como cadena fija (`import`, `export … from`, `import()`,
  `require`), con cualquiera de las tres comillas, con comentarios en medio y con escapes (desde
  la revisión, punto 4). Los lee del texto con un patrón, no con un analizador. Un import armado
  en tiempo de ejecución (`import(variable)`, `"../" + "lib"`, `new URL("../lib",
  import.meta.url)`, un `require` con otro nombre) no se ve. Si falla, el código de afuera entra
  a la app sin revisión de ruta sensible, pero sigue sin poder pasar por otro `exports` y el
  resto de reglas (red, paquetes declarados) lo siguen mirando; no se pierden ni corrompen datos.
  La línea que lo arma sí está en `src/`, y esa pasa por su revisión. Queda anotado como abierto.
- Los archivos de `imagen/`, `verificacion/` y similares pueden importar de `src/`; la regla va
  en un solo sentido.

## Para las tareas que siguen

- Un conector nuevo se crea con `pnpm connector:new` y ya cumple. Lo que dos conectores
  comparten va en `packages/source-kit` (ADR 0095), que cumple la misma regla, no en una carpeta
  hermana de `src/` ni en otro conector. Un paquete compartido **nuevo** no queda cubierto solo:
  hay que sumarlo a `docs/templates/sensitive-routes.txt` y a `SHARED_NAME` en `check-deps`.
- Si se agrega un campo de `package.json` que resuelva código (por ejemplo `bin`), sumarlo a
  `ENTRY_FIELDS` en `connectors-installed.cjs`.

## Cambios de la revisión

Revisión propia (2026-11-22), en otra sesión y desde cero, con Fable 5.2 y esfuerzo
alto. **La condición de terminada se cumple**: con un conector de `"exports": "./lib/index.ts"`,
en una copia del repo, `pnpm install` termina en 1 con el motivo (conector y campo), la generación
del registro también, y el conector no queda en el archivo generado; los conectores de hoy, la
plantilla y uno creado con `pnpm connector:new` siguen entrando.

Lo que no se sostenía es la frase del título. Se probó cada camino en una copia del repo, con un
archivo fuera de `src/` que lleva una marca, y se buscó la marca en la app ya compilada
(`next build`). Cinco hallazgos graves, **todos de mantenimiento**: ninguno pierde datos ni abre
un acceso del producto; dejan llegar a la app código que no pasa por una ruta sensible. En los
cinco, la instalación, `check-deps` y el build daban verde (y `pnpm typecheck` del paquete, en los
cuatro primeros) y la marca quedaba en la app. Los cuatro primeros se arreglaron en el PR de revisión, cada uno con una prueba que falla sin
su arreglo (comprobado quitando cada arreglo de a uno). El quinto queda abierto.

1. **La carpeta del conector podía ser un enlace.** `packages/connector-x` como enlace simbólico
   a `otros/x`: el conector entero vive en `otros/x/src/`, y ni el enlace ni esos archivos calzan
   con ninguna ruta sensible. `findConnectors` seguía el enlace y comparaba `src/` con la carpeta
   ya resuelta, así que todo calzaba. _Arreglo:_ el registro mira la carpeta antes que nada, sin
   seguir enlaces, y la rechaza. _Prueba:_ "un conector cuya carpeta es un enlace a otra carpeta
   del repo no entra".

2. **Los comodines se aceptaban, y `check-deps` no los cubría.** El código decía "un patrón: sus
   archivos los cubre la regla de `check-deps`". No es así: con `"./*": "./src/*"`, el
   empaquetador de la app resuelve `@mixto/connector-x/../lib/x.ts` a `lib/x.ts` (el `..` llena el
   comodín), y `check-deps` no mira un import por nombre de paquete. El compilador de tipos no lo
   resuelve, y eso se calla con un `@ts-expect-error`. Sin el comodín, el mismo import no resuelve
   (control hecho). _Arreglo:_ un destino con `*` se rechaza en `exports` e `imports`: cada entrada
   se escribe entera. Ningún conector ni la plantilla usaban comodines. _Prueba:_ los tres casos
   "un conector con un comodín…".

3. **El paquete compartido quedaba fuera de la regla.** `packages/source-kit` (tarea 23, ADR 0095)
   llega a la app dentro de los conectores, pero no es un conector y nadie miraba su
   `package.json`: cambiar `"./cells": "./src/cells.ts"` por `"./lib/cells.ts"` lleva `lib/` a la
   app sin tocar una ruta sensible. Es el caso de otro cambio, un paquete más allá. _Arreglo:_ la regla
   quedó escrita una sola vez (`sourceProblems`, en `connectors-installed.cjs`) y `check-deps` se
   la aplica al paquete compartido y a la plantilla, que el registro no mira: la carpeta no es un
   enlace, `src/` es propia, no hay enlaces ni `node_modules` debajo, `exports` existe (sin él se
   puede importar cualquier archivo del paquete) y ningún campo sale de `src/`. Además, ningún
   import relativo de su `src/` sale de `src/`, y el paquete de ese nombre tiene que vivir en
   `packages/source-kit`, que es lo que mira la regla de rutas sensibles (igual que un paquete
   con nombre de conector vive en `packages/connector-<id>`). _Pruebas:_ "el paquete compartido
   cumple la regla de src/…", "…vive en su carpeta…", "al paquete que comparten los conectores le
   vale la regla de src/".

4. **`check-deps` no veía todo lo que el PR decía que veía.** El PR afirma que un import de `src/`
   hacia fuera y todo enlace bajo `src/` son error. Tres formas pasaban en verde:
   - **Archivos y carpetas con punto.** El recorrido se salta lo que empieza con punto (está
     pensado para `.next` y `.turbo`), así que `src/.interno/puente.ts` con
     `export * from "../../lib/x"` no se leía. _Arreglo:_ dentro del `src/` de un conector o del
     paquete compartido se mira todo.
   - **`src/node_modules`.** La búsqueda de enlaces se saltaba ese nombre. Un enlace
     `src/node_modules -> ../lib` (git no lo ignora: la regla `node_modules/` es de carpetas) deja
     escribir `import "ayuda"` y cargar `lib/ayuda` sin una ruta relativa. _Arreglo:_ bajo `src/`
     no se salta nada, y una carpeta `node_modules` ahí es un error por sí sola.
   - **Imports que el patrón no reconocía.** `import(/* nota */ "../lib/x")` e
     ``import(`../lib/x`)`` son cadenas fijas, que es lo que el PR decía mirar, y no calzaban con
     el patrón. _Arreglo:_ el patrón acepta comentarios y cero espacios entre la palabra y la
     cadena, las tres comillas, y lee los escapes (`"\x2e\x2e/lib"`). Se comparó con el patrón
     anterior en los 735 archivos fuente del repo: no deja de ver ningún import. Cada tramo del
     patrón calza de una sola manera: la primera versión, con 28 comentarios seguidos, tardaba
     2,4 segundos y se doblaba con cada uno más (habría colgado `pnpm lint`); la que quedó lee
     5.000 en menos de un milisegundo.

   _Pruebas:_ "en el src/ de un conector se miran también los archivos y carpetas con punto",
   "src/node_modules no entra…", "un import se lee aunque lleve comentarios…" y "leer los imports
   no se cuelga con muchos comentarios seguidos" (corre aparte, con plazo: da rojo, no se cuelga).

5. **Abierto: la configuración de la app también decide qué código lleva, y no es ruta
   sensible.** Reproducido igual que los otros: con
   `"paths": { "@mixto/connector-api": ["../../packages/connector-api/lib/index.ts"] }` en
   `apps/web/tsconfig.json`, el registro generado carga `lib/index.ts` en vez de `src/index.ts`;
   la marca queda en la app, con la instalación, `check-deps` y el build en verde. Cambian dos
   archivos, y ninguno calza con una ruta sensible. Un alias en `apps/web/next.config.ts` debería
   poder lo mismo (no se probó). **No se arregló aquí**: no se
   cierra desde el registro ni desde `check-deps` (un alias se puede escribir de muchas formas), y
   la lista de rutas sensibles es del orquestador. _Propuesta:_ sumar `apps/web/tsconfig.json`,
   `tsconfig.base.json` y `apps/web/next.config.ts` a `docs/templates/sensitive-routes.txt`.

   **Nota del 27-dic-2026:** hecho: los tres están en la lista de rutas sensibles.

**Lo que se sumó sin ser hallazgo** (lo dejó para aquí la revisión de la tarea 23, ADR 0095), cada
cosa con su prueba:

- **Ningún conector depende de otro, en `check-deps`** (regla 6): un `@mixto/connector-*`, o el
  paquete compartido, que declara un `@mixto/connector-*` en cualquiera de los cuatro campos de
  dependencias es un error que ve `pnpm lint`. La prueba que borra cada conector e instala sigue
  en `scripts/conectores-independientes.test.mjs`.
- **La regla de la red (regla 5) vale también para `@mixto/source-kit`**, como anunció el
  ADR 0095: corre dentro de los conectores. Hoy el paquete la pasa sin cambios.
- **La guía** dice dónde va lo que dos conectores comparten y con qué reglas, que un conector que
  carga recursos trae su prueba en la app y su recorrido (como las tareas 28 y 23), y las formas
  nuevas que el registro rechaza.

**De paso, en las mismas líneas.** La búsqueda de enlaces bajo `src/` pasó de `check-deps` al
registro: antes un enlace que no era destino de `exports` solo lo veía el lint, y el build de la
imagen (que instala y compila, sin lint) lo llevaba. Y `src/` tiene que llamarse así, exacto: en
un disco que no distingue mayúsculas el registro aceptaba `Src/` (el build fallaba después, sin
decir por qué, porque el empaquetador sí las distingue).

**Lo que se supone ahora, y qué pasa si falla.**

- **Los imports se leen del texto, con un patrón.** Lo robusto es leerlos del árbol del archivo,
  con un analizador. No se hizo porque no hay uno que se pueda llamar desde `scripts/` sin sumar
  una dependencia a la raíz y cambiar `pnpm-lock.yaml` (el `typescript` instalado, 7.0.2, ya no
  trae la API de análisis). Queda propuesto para un issue. Si falla: lo dicho arriba en "Lo que
  se supone"; no se pierden ni corrompen datos.
- **Un conector puede declarar otro paquete del repo**, y solo parte de ese código es ruta
  sensible (hoy todos declaran `@mixto/core`). Es lo que ya valía para la app; se anota porque
  este ADR decía que un paquete aparte quedaba cubierto solo, y no.

**Lo que se miró y está bien.**

- Un destino con `%2e%2e` que no existe en disco pasa el registro, pero no lleva a nada: el
  empaquetador no lo resuelve (el build falla con "Can't resolve") y Node lo rechaza.
- Una dependencia `link:` o `file:` a una carpeta del conector la rechaza `check:supply`
  (versiones exactas, y `workspace:` solo para `@mixto/*`).
- `publishConfig` no cuenta: la imagen instala y compila, no empaqueta los conectores.
- Los mensajes nombran el conector y el campo, o el archivo, también en la salida de
  `pnpm install`.
- Las pruebas del PR dan rojo sin su arreglo (12 del registro y 2 de `check-deps`). Rotos a
  propósito, de a uno, no dan rojo: los campos `browser` y `typings`, y los tramos vacío, `.`,
  `node_modules` y la barra invertida (no tienen caso propio), y `..` y "no empieza por `./src/`" (los tapa
  la comprobación en disco). Va como menor.
