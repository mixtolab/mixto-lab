# 0119. La compuerta de pruebas desde main

Fecha: 2026-11-23. Estado: aceptada, revisada. N3, de mantenimiento, paso 2 de
la propuesta de fondo. Cierra también otro cambio (las suites
de S3 no se saltan calladas). Pasa por revisión propia: toca rutas sensibles (`ci.yml`, la compuerta
misma y las pruebas de `packages/connectors/src/`). Lo marcado como propuesta no estaba pedido.

## Qué pasaba

14 de 14 PR de la serie medida salieron con graves, y una parte venía de pruebas: aflojadas, que no
corrían, o con cifras que escribía el agente ("N de M fallan con main") y nadie podía reproducir.
Medido sobre main (8eaa112) antes de esta decisión:

- 30 de 5380 pruebas de vitest no tenían ninguna aserción (8 archivos): 14 de tipos que solo mira
  `tsc`, 5 que recorrían una lista vacía, y 4 que acababan de entrar con otro cambio.
- 3 pruebas se saltaban siempre, también en GitHub: las de `transaction_timeout`, que piden Postgres
  17 mientras todo el entorno usa el 16.
- Un constructor corría sin `TEST_REDIS_URL` y saltaba, sin que se viera, 3 suites de Redis (unas 130
  pruebas). Sin S3 se caía una suite entera de archivos y unos 12 recorridos.
- Nada impedía que un PR cambiara `vitest.config.ts` (excluir archivos, subir plazos), borrara o
  renombrara una prueba, agregara una marca de salto, o cambiara `biome.json`.

## Decisión

**Una compuerta, en `scripts/compuerta/`, que corre desde una copia de main y no desde el árbol del
PR.** La lanza `~/.mixto/compuerta.sh` (su texto es `scripts/compuerta/lanzador.sh`): saca la carpeta
`scripts/compuerta` del commit de main con `git archive` y la ejecuta sobre el árbol del PR ya juntado
con main. Si main todavía no la trae, dice "no corre" (así entró el PR que la trajo); desde que la
trae, es obligatoria. Lo que un PR cambie de la compuerta vale para el PR siguiente, no para él.
En `ci.yml` se saca del commit base del PR con `git show`, igual.

Antes de correr nada comprueba: que `MIXTO_TEST_REQUIRE_SERVICES` traiga `postgres,redis,s3,pg17`;
que cada servicio responda (Postgres y Postgres 17 por conexión, Redis con `PING`, S3 por HTTP); que
main sea ancestro de la punta; y que el árbol esté guardado. Cada paquete corre con un tope de
tiempo holgado (15 minutos) que solo es una red contra un cuelgue, y dice "no terminó: posible
cuelgue"; la causa de un cuelgue por un servicio caído la cierra la comprobación de arriba.

Corre, con banderas puestas por el guion y no por la configuración del PR (`--expect.requireAssertions`,
`--allowOnly=false`, `--retry=0`, sin `--passWithNoTests`):

1. **P, las pruebas del PR.** Todas. Una prueba sin aserción, saltada, pendiente o `todo`, por la vía
   que sea, es rojo y **no se puede declarar**. Una que falla, también. Un error que no es de una
   prueba (una promesa rechazada sin atrapar, que deja a vitest con código distinto de cero y a todas
   las pruebas en verde) también es rojo.
2. **A, las pruebas de main contra el código del PR.** En un árbol aparte, con los archivos del lado
   de las pruebas (`*.test.*`, `testing/`, `conformance/`, `e2e/`, `test-*`, las configuraciones de
   vitest, de vite y de Playwright) **como están en main**: la lista de patrones vive en el guion, así que un
   PR no la puede achicar. Corre lo que el PR toca: los archivos de prueba que cambia, borra o
   renombra; el paquete entero donde cambia su configuración de vitest (o donde agrega una a un
   paquete que no la tenía); y, si cambia un ayudante de prueba, su paquete y todos los que dependen
   de él (el ayudante de `@mixto/db/testing` lo usan otros paquetes). Lo que el PR agrega no se
   repite: main no lo tiene. Lo que deja idéntico ya corrió en P. En A no se exigen aserciones (eso lo
   exige P a las pruebas del PR): una de main anterior a la compuerta no es culpa de este PR. Si una
   prueba de main falla, no carga, falla uno de sus ganchos o se salta con el código del PR, el PR
   tiene que declarar que ese cambio de conducta es a propósito.
3. **Ninguna prueba de main desaparece.** La lista de main sale de main puro (su código, su
   configuración y sus ayudantes, sin nada del PR; ver "Cambios de la revisión") y se compara con lo
   que corrió en P. Se lista con vitest y un filtro de nombre que nada cumple, que recoge todas las
   pruebas con su nombre final y no ejecuta ninguna (`vitest list` deja sin expandir los títulos de
   `it.each`), y con `playwright test --list`; los renombrados se emparejan con
   `git diff -M`. Una que falta (borrada, renombrada, excluida por la configuración) se declara.
   Las de `node:test` de los guiones y del despliegue siguen la misma regla; las que son solo de
   Linux corren en un contenedor Linux si el control corre en otro sistema.
4. **Texto, sobre el diff.** Una marca que salta, aísla o deja pendiente una prueba en una línea
   agregada de un archivo de prueba es rojo (no se declara; un ayudante que salte algo lo ve la
   corrida, que no deja pasar ninguna prueba saltada). Un archivo de prueba con menos aserciones que
   en main, una supresión de lint o de tipos nueva, o un cambio de `vitest.config.ts` que no sea una
   reserva de conexiones (una línea con la ruta de un archivo de prueba y un número) o un comentario,
   se declaran. `biome check` corre con el `biome.json` de main sobre el
   árbol del PR.
   _Nota del 2026-12-27:_ al buscar esas marcas no cuenta lo que va en una cadena "…" o
   '…' de la que no hay duda: un título con «de todo: …» dejaba la compuerta en rojo sin forma de
   declararlo. Ante la duda se mira la línea entera (un archivo con JSX, una comilla invertida, un
   cierre de comentario, un fin de línea raro, una línea que continúa la anterior o lo que sigue a
   una `/` o un `<`), así que un texto en una plantilla, una expresión regular o un comentario sigue
   en rojo. No se usa el tapado de `codigo.mjs`: no es un analizador, y donde se equivoca escondería
   una marca que solo esta regla ve (la compuerta no corre los recorridos).
5. **Las cifras "N de M".** En un tercer árbol (main completo con solo las pruebas nuevas o cambiadas
   del PR) se corren esas pruebas y la compuerta imprime cuántas fallan con el código de main. Es
   informativo: las calcula el control y el PR no las escribe, las cita.
   _Nota del 2026-11-24:_ desde el [ADR 0139](0139-not-being-able-to-look-is-not-green.md) (parte 2, K1) este
   paso ya no es solo informativo: una prueba nueva o cambiada que pasa con main se declara, y no
   poder correrlo o leerlo es rojo. Las cifras se siguen citando.

**Cómo declara el PR.** En su cuerpo, un bloque `compuerta` con una línea por cada cosa que la
compuerta imprimió (`cambia-conducta`, `cambia-conducta-archivo`, `quita`, `quita-archivo`,
`afloja`, `supresion`, `config`), con una razón de por lo menos ocho caracteres. La compuerta
imprime la línea lista para pegar: el agente copia y escribe solo la razón, sin cifras. Una
declaración que no corresponde a nada que la compuerta marcó es un error (nada se pre-declara). El
cuerpo es un dato: se lee con una expresión fija. Declarar no fuerza la revisión propia: el resumen
dice "DECLARA n" y quien revisa lee las razones (propuesta, el equipo, 23-nov-2026).

**Servicios (propuesta aprobada).** `MIXTO_TEST_REQUIRE_SERVICES` pasa a incluir `postgres`, `redis`,
`s3` y `pg17`. Las suites de S3 pasan a `serviceSuite`, los recorridos que saltaban por S3 a un ayudante
que falla si la corrida exige S3 (`apps/web/e2e/servicios.ts`), y las 3 pruebas de
`transaction_timeout` a `postgres.transaction-timeout.test.ts`, contra un Postgres 17 aparte
(`TEST_PG17_URL`; en `ci.yml` y en el control, un contenedor; por hilo, otro). Para que los conectores
las usen sin depender de la plataforma, `serviceSuite` y las reglas de servicios (`services-env`)
pasan a `@mixto/connectors/testing/services` (su propia subruta: el índice de `testing` no importa
vitest); `@mixto/platform/testing/services` las reexporta.

**Lo existente se arregla aquí, sin lista de excepciones.** Las 26 pruebas sin aserción de 7 archivos
(las otras 4, de `query-slots-person.test.ts`, las arregla otro cambio): las que recorrían una lista vacía
no se registran cuando no hay nada que recorrer, y una prueba nueva fija cuáles son esos tipos; las de
`client_encoding` no se registran para una codificación que conserva los bytes; la caché compartida
se declara al registrar la suite (`{ shared: true }`) en vez de salirse sola; la de "dos instancias
preparan a la vez" ahora comprueba el resultado; y las 14 de tipos pasan a
`contract.types.check.ts`, que solo mira `tsc`, porque no hay nada que ejecutar.

## Medido sobre este mismo PR

La compuerta de este PR, corrida sobre su propia rama (con las 4 pruebas de `query-slots-person` de
otro
cambio arregladas en una rama temporal, porque aún no están en main): P 5449 pruebas, 0 fallan, 0 sin
aserción, 0 saltadas; A 4258 pruebas de main en 12 paquetes; desaparecen 41 (todas declaradas, 24
declaraciones en total, con su razón); 251 s la compuerta entera, sobre unos 7 min del control (+60 %:
P y A corren casi cada uno lo que `Pruebas`). Una corrida de cuatro sobre la rama tuvo dos plazos de
5 s vencidos con la máquina cargada, en pruebas que el PR no toca. Si el tiempo pesa, la corrida P
puede reemplazar al paso `Pruebas` del control (−2 min), a cambio de que `Pruebas` ya no compruebe que
turbo deje pasar las variables, que fue el error del ADR 0107; no se hace en este PR.

Sobre los tres casos de la vara, ya revisados (otros cambios como entraron a main): la
compuerta pidió declarar 2 pruebas que desaparecen en otro cambio y una prueba de main que se salta en otros
cambios, nada propio. **No marcó lo que aflojó otro cambio en `query-slots`**: cambió márgenes y
no la cantidad de aserciones. Eso solo lo ve la revisión o la mutación.

## Qué supone, y qué pasa si falla

- **Que la lista de patrones del lado de las pruebas está completa.** Un ayudante de prueba fuera de
  esos patrones (un `foo-helpers.ts` suelto) no se repone de main, y un PR podría debilitarlo. Lo
  mitigan la revisión y que la lista crezca; el costo es una prueba más floja, nunca un dato perdido.
- **Que `ci.yml` lo edita un PR.** Un PR puede quitar el paso de la compuerta de su propio `ci.yml`.
  El guion no lo puede cerrar: `.github/workflows/` pasa a ruta sensible (revisión propia) y, mientras
  Actions esté parado, el que manda es el control local, que está fuera del repo. Si Actions vuelve,
  el paso debe ser un check requerido en GitHub.
- **Que una prueba hecha para engañar existe.** Cambiar una aserción precisa por una vacía con el
  mismo número de `expect`, o una prueba que decide ejecutarse según el entorno, no las ve esta
  compuerta; las ve la revisión y, más adelante, la mutación (paso 3).
- **Una prueba intermitente de main que falla en A** se ve como un cambio de conducta y hay que
  declararlo; no hay reintentos (`--retry=0`), porque esconder una prueba floja es lo que se quiere
  evitar. Se arregla la prueba.

## Lo que queda fuera (va a "Queda abierto" del PR)

- Contar aserciones en `node:test` y en Playwright: no tienen "exigir aserciones". El salto lo
  frenan el texto, los servicios exigidos y, en `node:test`, la lectura del TAP.
- Volver a correr en A los recorridos de Playwright que el PR cambia o borra: pide compilar la app,
  puertos fijos y el turno. Hoy se listan y se comparan; el salto de un recorrido lo frena el texto.
- La mutación como compuerta (paso 3 de la propuesta): no está decidida.

## Para las tareas que siguen

- **Una prueba nueva** lleva por lo menos una aserción y ninguna marca de salto. No pide sus propios
  reintentos, no corre a la vez que otras (`.concurrent`) ni cambia la configuración de vitest en
  marcha. Una configuración con `test.projects` tiene que fijar en cada proyecto
  `expect.requireAssertions: true`, `retry: 0` y `allowOnly: false`: las banderas de la compuerta no
  llegan a los proyectos, y sin eso es rojo. Si necesita un
  servicio real, usa `serviceSuite` (vitest) o `exigirS3` / `checkService` (recorridos); el servicio
  se suma a `KNOWN_TEST_SERVICES` y a `SERVICIOS` de `scripts/compuerta/servicios.mjs`.
- **Un ayudante de prueba nuevo** va en una carpeta `testing/`, `conformance/`, `e2e/` o con nombre
  `test-*`; si no, la compuerta no lo trata como del lado de las pruebas.
- **Antes de abrir el PR**, el constructor corre `~/.mixto/compuerta.sh . origin/main` y pega en el
  cuerpo las declaraciones que ella imprime.
- **Cambiar la compuerta** pasa por revisión propia y vale desde el PR siguiente. Cada regla tiene su
  prueba en `scripts/compuerta.test.mjs`; una regla nueva trae la suya.
- Se vuelve a medir después de los 6 primeros PR construidos con la compuerta: graves por clase y por PR, y rondas
  de revisión (el registro interno).

## Cambios de la revisión

Revisión propia (Fable 5.2, esfuerzo alto, 2026-11-23). La revisión intentó esquivar la compuerta
con repos de mentira y con el PR de verdad. Lo que sigue pasaba en verde y ya no. Los puntos 1 a 6
tienen cada uno su prueba en `scripts/compuerta.test.mjs`, que falla con la compuerta como llegó a
la revisión. Del punto 7 tienen prueba la espera, el tope y el corte por una señal; el contenedor
se comprobó a mano en los dos sentidos (con la de antes queda corriendo, con esta se borra), y el
tope de `gh` y la regla de `sequence.concurrent` en la configuración no tienen prueba.

1. **La lista de las pruebas de main salía de un árbol con el código del PR.** Bastaba cambiar algo
   fuera del lado de las pruebas para que una prueba de main se borrara de las dos listas a la vez y
   nadie la echara de menos: achicar en el código los datos que recorre un `it.each`, o agregar un
   `vite.config.ts` con `exclude`. Ahora la lista sale de **main puro** (el árbol C antes de ponerle
   encima las pruebas del PR), sin costo de otra instalación. Para listar no se exige ningún servicio
   (`MIXTO_TEST_REQUIRE_SERVICES` vale para correr): así main lista aunque todavía no conozca un
   nombre que el PR estrena. Una prueba de main que no carga en main mismo es rojo.
2. **Declarar la carpeta de los recorridos apagaba su comparación.** Si los recorridos de main no se
   podían listar con el código del PR, una sola línea (`cambia-conducta-archivo: apps/web/e2e`) dejaba
   sin comparar la lista entera, y un recorrido borrado pasaba. Este mismo PR declaraba esa línea.
   Ahora la comparación usa la lista de main puro y no depende de esa declaración. La promesa de los
   recorridos no tenía ninguna prueba; ahora tiene una, con Playwright de verdad.
3. **`vite.config.*` es configuración de vitest.** Vitest la carga si el paquete no tiene
   `vitest.config.*` (5 paquetes, entre ellos `connectors`, `query` y `core`). No se veía como cambio
   de configuración ni se reponía de main en A.
4. **Las banderas no llegaban a los proyectos.** Con `test.projects` en la configuración, vitest no
   aplica `--expect.requireAssertions`, `--retry` ni `--allowOnly` a los proyectos: una prueba sin
   aserción pasaba P con solo declarar el cambio de configuración. Y una prueba puede pedir sus
   propios reintentos (`{ retry: 3 }`), que ganan a la bandera. La compuerta suma un reportero propio
   (`reportero.mjs`, que vitest carga desde la copia de main): mira la configuración **ya resuelta**
   de cada proyecto y cada prueba que pasó después de reintentar. Las dos cosas son rojo y no se
   declaran. Si el reportero no deja nada, la corrida no se da por buena.
5. **Reglas de texto.** Una línea que empieza con un comentario de bloque cerrado y sigue con código
   (`/* */ it.skip(`) se tomaba por comentario; en un recorrido, que la compuerta no corre, eso era
   un salto que nadie veía. Y dos formas de dejar sin efecto "exigir aserciones" desde una prueba o
   un ayudante pasan a ser rojo: cambiar la configuración de vitest en marcha (`vi.setConfig`) y correr
   pruebas a la vez (`.concurrent`; vitest cuenta las aserciones de todas juntas).
6. **Biome.** Solo se reponía el `biome.json` de la raíz: uno anidado del PR (`packages/x/biome.json`)
   apagaba el lint de su carpeta. Ahora toda configuración de biome sale de main.
7. **Esperas.** La compuerta esperaba a que se cerrara la salida de cada comando, es decir, a
   cualquier proceso que una prueba dejara suelto con esa salida abierta: sin plazo si el proceso
   estaba en otro grupo, y con el turno del control tomado. Además, vencido el tope, mataba un número
   de grupo que ya podía ser de otro. Ahora la salida va a un archivo, se espera solo al comando, y el
   tope mata únicamente mientras el comando no terminó. Si a la compuerta la corta una señal, mata lo
   que lanzó y borra sus árboles (antes seguían corriendo las pruebas y quedaban dos árboles
   instalados en la carpeta temporal), y el lanzador le pasa la señal en vez de esperar a que termine
   sola. El contenedor de las pruebas solo de Linux lleva nombre y se borra si se cuelga o si la
   cortan: matar al cliente de docker lo dejaba corriendo. La lectura del cuerpo con `gh` tiene tope.
   La carpeta donde guarda las salidas la borra al salir el proceso que la creó.

**Medido en la revisión**, sobre este PR con las 4 pruebas de `query-slots-person` arregladas en una
rama temporal que no se sube, dentro del turno y con otros hilos cargando la máquina:

- Las cifras de "Medido sobre este mismo PR" no se reproducen con la compuerta como quedó en su
  último commit: A corre 4 paquetes (3 completos) y 2894 pruebas de main, no 12 paquetes y 4258. Lo
  demás coincide: P 5449 pruebas, 0 fallan, 0 sin aserción, 0 saltadas; desaparecen 41; 24
  declaraciones, todas usadas.
- La compuerta como llegó: 281 s y 296 s, las dos en verde. La revisada: 278 s en verde con carga
  parecida; 382 s en verde y 390 s en rojo con la máquina mucho más cargada (carga de 16 a 33 sobre 12
  núcleos). Los arreglos no la encarecen: la lista de main cambió de árbol, no de costo.
- Con la revisada la lista de main trae 5473 pruebas (antes 5212: los archivos que no cargaban con
  el código del PR quedaban fuera del inventario) y los recorridos se comparan: 87 en main, 87 en el
  PR. Las 24 declaraciones del PR siguen calzando y no hace falta ninguna nueva.
- El rojo de la corrida cargada fue un plazo de 5 s vencido en A
  (`materialization/postgres.test.ts`, "si la clave del rol cambió por fuera…"), una prueba que el PR
  no cambia en eso. Es el plazo por defecto de vitest sobre una prueba que hace trabajo de verdad,
  no un plazo de la compuerta; pero la compuerta la corre dos veces (P y A) y un vencimiento en A
  pide declararlo o repetir. Fue 1 vencimiento en 5 corridas, en la más cargada (carga de 16 a 19).
  No se midió con `COMPUERTA_PARALELO=1`.

**Lo que sigue sin cerrar, con su ejemplo mínimo** (va a issues; ninguno se arregla sin rehacer algo):

- **P corre código del PR en el mismo proceso que la regla.** `beforeEach(() => expect(true).toBe(true))`
  en un archivo o en un `setupFiles` declarado deja pasar cualquier prueba sin aserción; lo mismo una
  aserción vacía. La regla de texto ve lo que se escribe a la vista, no lo que se arma en marcha
  (`vi[["set", "Config"].join("")]`). Lo cierra la mutación (paso 3), no esta compuerta.
- **Lo que otro cambio aflojó no se marca.** La revisión no volvió a correr la compuerta sobre otro cambio
  (ni sobre otros cambios): lo que dice el PR de los tres casos queda sin reproducir. Que no lo
  marca se sigue de cómo está hecha: una prueba de main que sigue pasando con el código del PR, con
  la misma cantidad de aserciones y con otro margen, no dispara ninguna regla. Haría falta la
  mutación, o una regla que pida declarar toda línea cambiada o quitada de una prueba que ya estaba
  en main.
- **Los recorridos no se corren en la compuerta**, así que un salto armado en marcha, o dentro de un
  ayudante de `e2e/`, no se ve. El control tampoco mira cuántos se saltaron: se propone que su paso
  de recorridos falle si Playwright informa alguno saltado.
- **Los pasos previos del `scripts.test` del PR corren con `sh -c` en los árboles**, y el vitest y el
  `pnpm-lock.yaml` son los del PR. Un PR que quisiera engañar podría hacerlo por ahí; no es lo que
  hace un agente que busca verde, y lo ve la revisión.
- **`node:test` fuera de `scripts/` y `deploy/` directos** (`deploy/server/image-connectors.test.mjs`)
  no entra en el inventario. Y un `*.check.ts` (las comprobaciones que solo mira `tsc`) puede salir
  del `tsconfig.json` de su paquete sin que nada lo marque; comprobado con
  `contract.types.check.ts`: `tsc` sí lo mira hoy, y con un `exclude` deja de mirarlo en silencio.

**Nota (2026-11-24).** El [ADR 0139](0139-not-being-able-to-look-is-not-green.md) cambia dos cosas: una
lectura que falla (git, biome, las listas, el lanzador) es roja, y la descripción del PR se pide con
reintentos; si no llega, la compuerta sale con 3 sin juzgar el PR.

**Nota (2026-11-26).** El [ADR 0179](0179-the-main-tree-only-receives-tests-main-can-run.md)
precisa el árbol C: encima de main puro van solo las pruebas del PR que main puede correr. Las de
un paquete que main no tiene no se copian.

**Nota (2026-12-27).** El reportero de la compuerta además escribe lo que las pruebas dicen por
`console`, con el nombre de la prueba delante. Con el informe JSON solo, vitest no lo imprime, así
que el aviso que una prueba deja al caer se perdía justo dentro de la compuerta. Queda en la
salida de vitest de cada paquete, que se guarda cuando cae (ADR 0206). Lo mismo con los errores que
no son de ninguna prueba: salen al final, una línea cada uno y recortada, porque la compuerta muestra
ese final. Si lo que se lanzó no es un `Error`, la línea dice qué fue.

**Nota (2026-12-28).** La compuerta exige también `sqlserver` (`TEST_SQLSERVER_URL`), y un servicio
nuevo entra completo en un solo PR: `SERVICIOS`, `KNOWN_TEST_SERVICES`, la lista y las variables de
`ci.yml`, y `passThroughEnv` de `turbo.json`. `scripts/servicios-de-prueba.test.mjs` falla si alguno
queda atrás. Ese PR lo juzga la compuerta de main, que todavía no conoce el servicio: `ci.yml`
le pasa la lista de ella, y quien la corra a mano tiene que hacer lo mismo (la orden está en
el registro interno). Una dirección sin puerto y de un protocolo que la compuerta no conoce es rojo;
antes suponía el puerto de Postgres y podía dar por levantado un servicio que no estaba.
