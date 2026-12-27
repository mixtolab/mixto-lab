# 0158. En la cola con una conexión llena, el plazo solo ataja un cuelgue

Fecha: 2026-11-26. Estado: aceptada, revisada. Arreglo (N3).
Toca una ruta sensible: cambia pruebas de `apps/web/src/server/query-jobs.test.ts`. No cambia el
producto.

## Qué pasaba

Con la máquina cargada, pruebas del grupo «la cola con una conexión llena» pasaban los 5 s de
Vitest: E3, las dos E1s, «una consulta larga más vieja entra antes…» y «lo de primer plano se
honra…». Otro cambio las dejó declaradas `falla-con-carga`.

## Primero: lo que se acumula entre pruebas

La sospecha era que `beforeEach` deja estado (personas, conexiones, filas) que frena cada prueba
siguiente: E3 tardaba 1,4 s sola y de 1,9 a 4,5 s dentro del archivo. Se midió antes de tocar ningún
plazo. **No es la causa.**

La medida que lo decide (**el grupo solo contra el archivo entero**, «Cómo repetir», B): en el
archivo entero, el grupo corre después de 67 pruebas que dejan sus personas, conexiones y filas; solo,
parte de una base sin nada de eso. Con la carga de la compuerta, 5 pares alternados, con las 15
pruebas del grupo que duran 500 ms o más (sin el subgrupo de la señal, que espera candados 5 s a
propósito):

| Par                                | 1    | 2    | 3    | 4    | 5    |
| ---------------------------------- | ---- | ---- | ---- | ---- | ---- |
| Suma en el archivo / suma del solo | 1,03 | 1,31 | 1,01 | 1,67 | 0,74 |

La mediana es 1,03, y hay pares en los dos sentidos. Prueba por prueba, la mediana en el archivo
dividida por la del grupo solo va de 0,69 a 1,16 (E3, 1,05). Lo que cambia de un par a otro son los
tramos lentos, que le tocan a cualquiera de los dos.

Además, con una copia instrumentada del archivo («Cómo repetir», A):

- E3 hace las mismas sentencias sola que en el puesto 72 del archivo: 1418 y 1417.
- Sin carga, E3 tarda **menos** dentro del archivo (274 ms) que sola (354, 360 y 369 ms).
- Al terminar el archivo quedan 627 personas, 461 conexiones y unas 3300 filas vivas en una base de
  12 MB. Con carga, el tiempo de cada sentencia por tramos de 10 pruebas sube y baja entre corridas y
  no crece con el puesto (los puestos 90 a 99 salen altos en todas porque esperan candados a
  propósito).

**Los 1,9 a 4,5 s sí se vieron:** en las 20 corridas del archivo entero (abajo), E3 tuvo una mediana
de 1,7 s y llegó a 3,9 s. Lo que no se sostiene es compararlos con una E3 sola medida en otro momento:
la carga no da dos tandas iguales. También en esas 20, dividiendo cada prueba por lo que tarda sin
carga, las de los puestos 69 a 85 suben más (mediana 4,2, contra 2,2 a 3,1 en el resto; `cociente.py`).
Ahí el puesto va mezclado con el tipo de prueba (son las que más sentencias encadenan), y los pares de
arriba los separan: sin las 67 pruebas anteriores tardan lo mismo. **De dónde salen los tramos lentos
no se midió:** el procesador, la máquina virtual de Docker o sus 4 GB.

Lo que explica el tiempo es la cantidad de sentencias, una detrás de otra, por lo que tarda cada una
en ese momento. Sin carga, estas pruebas encadenan:

| Prueba                                | Sentencias |
| ------------------------------------- | ---------- |
| E5b                                   | 2830       |
| cabeza de fila (25 conexiones llenas) | 2680       |
| E1s con las ocho corredoras ocupadas  | 2258       |
| E1s en modo servidor                  | 1587       |
| E3                                    | 1417       |
| una consulta larga más vieja…         | 1071       |
| lo de primer plano se honra…          | 877        |

El informe de la revisión hablaba de «unas 60 consultas»: eran las idas y vueltas que se
veían desde la prueba, no las sentencias.

## Segundo: los relojes que había debajo

Ninguna de las pruebas del issue **mide** un tiempo: cuentan llamadas de tareas y esperan hechos.
Así que a ninguna le corresponde un reloj propio. Pero además del plazo de Vitest había dos plazos
que vencían según la velocidad de la máquina:

1. **`directWaiter`**, quien espera en la cola directa, usaba la espera máxima de las dependencias:
   `maxWaitMs: 2000`. El producto la cuenta con su reloj desde que llega, y ese que espera solo
   despierta cuando la prueba lo dice. Si al despertar ya pasaron 2 s y todavía no le toca,
   `acquireSlot` lo rechaza. **Se vio con carga:** en una de las 5 corridas de la segunda serie,
   «nunca para siempre» tardó 2,8 s y cayó con `rate_limited` (`connection_busy`). No era una de las
   del issue, pero ponía el archivo en rojo con cualquier plazo de Vitest.
2. **`until`** cortaba a los 8 s (20 s en las tres esperas de las E1s). Con los 5 s de Vitest los 8 s
   nunca llegaban primero. Al subir el plazo de la prueba, pasaban a ser el límite que mide
   velocidad.

## Decisión

Una sola constante en el archivo, `HANG_LIMIT_MS = 120_000`: el tope de un cuelgue. La usan tres
cosas, para que ninguna venza antes que las otras solo porque la máquina va lenta:

- el plazo del grupo «la cola con una conexión llena», puesto en el `describe`;
- el corte por omisión de `until` (se quitan los tres `20_000`);
- la espera máxima de `directWaiter`. La señal de la prueba la corta antes si la prueba vence.

E5b y «cabeza de fila» ya llevaban `120_000` propio: ahora lo reciben del grupo. El plazo global de
5 s no se toca (ADR 0042). Los tres `15_000` del subgrupo de la señal quedan como estaban.

El plazo va en el grupo y no solo en las pruebas del issue (**propuesta**: el plan pedía las del
issue). Las demás del grupo son de la misma clase: encadenan cientos o miles de sentencias y no miden
tiempo. Arreglar solo las que ya se vieron caer dejaba a E1, la tercera de las corredoras o «un
refresco sin lugar por la mitad…» (790 a 1300 sentencias) para el próximo equipo lento.

**Por qué 120 s.** Es el número que ya llevaban las dos más largas del grupo. La más larga medida con
carga tardó 13 s («cabeza de fila», con la sonda puesta).

## Comprobado

Esperar a que la carga trabe la máquina no sirve de prueba: la falla no se repite a pedido. Se
provocó demorando cada sentencia («Cómo repetir», C). Cada guarda se quitó por separado:

| Qué se corre                                      | Demora | Archivo                          | Resultado                                                 |
| ------------------------------------------------- | ------ | -------------------------------- | --------------------------------------------------------- |
| E3, las dos E1s, «más vieja…» y «primer plano…»   | 10 ms  | el de antes                      | las 5 en rojo, `Test timed out in 5000ms`                 |
| las mismas                                        | 10 ms  | el nuevo sin el plazo del grupo  | las 5 en rojo, igual                                      |
| las mismas                                        | 10 ms  | el nuevo                         | 5 de 5 en verde, de 5,9 a 15,9 s                          |
| las 5 que usan `directWaiter`                     | 10 ms  | el nuevo con `maxWaitMs: 2000`   | «nunca para siempre» en rojo, `connection_busy`; 4 verdes |
| las mismas                                        | 10 ms  | el nuevo                         | 5 de 5 en verde                                           |
| las tres de las ocho corredoras (`E1s` y la otra) | 80 ms  | el nuevo con los cortes de antes | una en rojo, `timed out waiting`                          |
| las mismas                                        | 80 ms  | el nuevo                         | 3 de 3 en verde, de 38 a 87 s                             |

Con el archivo entero y la carga de la compuerta, un turno por corrida, sin sonda ni `--testTimeout`:
**20 de 20 en verde**, 102 pruebas cada una, de 65 a 86 s por corrida («Cómo repetir», D).

En esas 20 sí hubo tramos lentos. Los tiempos de esas corridas son los que imprime Vitest, que suman
`beforeEach` y `afterEach`, y el plazo solo corta el cuerpo (en el rojo con 10 ms, pruebas cortadas a
los 5000 ms figuran con 5,5 a 6,8 s y más). Así que no dicen cuántas habrían caído con el plazo de
antes. Lo que dicen: en **7 de las 20** alguna prueba sin plazo propio antes de este arreglo tardó más
de 5 s contando sus hooks (`sobre5.py`): «E1s con las
ocho corredoras ocupadas…» en 4 (hasta 7,2 s), «lo de primer plano…» en 1 (6,0 s) y dos que no son
del issue, «un refresco sin lugar por la mitad…» en 2 (hasta 6,5 s) y «un refresco con su conexión
llena…» en 1 (5,3 s). E3 llegó a 3,9 s. La más larga del grupo fue «cabeza de fila», 10,6 s.

## Qué se supone, y qué pasa si falla

- Que ninguna prueba del grupo tarda 120 s sana. Si una máquina fuera tan lenta, la prueba da rojo
  por tiempo. No se pierde ni se corrompe ningún dato: es una prueba con su base propia.
- Si una prueba del grupo se cuelga, ahora se sabe a los 120 s y no a los 5.
- `until` lo comparten pruebas de fuera del grupo: de sus 17 llamadas, 13 usan el corte por omisión y
  4 llevan el suyo. A esas pruebas Vitest las sigue cortando en su plazo; si una falla así, el bucle
  de su `until` puede seguir consultando hasta 120 s (antes, 8). Solo pasa en una corrida que ya está
  en rojo.
- La fila de quien espera en la cola directa vence a los 5 s (`WAITING_TTL_MS`) y solo se renueva
  cuando la prueba lo despierta. No cambia lo que comprueban las pruebas: lo que cierra la cola
  directa es la señal, y quien despierta con su fila vencida toma el lugar o vuelve a anotarse.
  Provocado: las 5 que usan `directWaiter`, con 80 ms de demora, 5 de 5 en verde; el cuerpo dura de
  21,7 a 75 s, y en «más vieja…» son unos 12 s por ronda, casi todos en la llamada de tareas que va
  entre dos despertares («Cómo repetir», C).
- La señal de la cola vence a los `SIGNAL_TTL_MS` (120 s) sin renovarse. Las pruebas del grupo la
  renuevan con cada llamada de tareas, así que para vencer una sola llamada tendría que tardar lo
  mismo que el plazo entero.

## Para las tareas que siguen

- En una prueba que no mide tiempo, ningún plazo del producto que corra mientras la prueba trabaja
  puede ser corto: espera máxima, vigencia o corte de un ayudante. Subir solo el plazo de Vitest deja
  esos relojes debajo.
- Fuera de este grupo hay pruebas largas que siguen con 5 s. En las 20 corridas con carga, la más
  lenta de ellas tardó 2,6 s. Si una llega a caer, se trata como estas (ADR 0042, punto 2).
- Una sonda que cuente sentencias de `pg` tiene que envolver las dos formas de `client.query`:
  `pool.query` la llama con callback.

## Cómo repetir

Todo desde la raíz del repo, con `export MIXTO_PG_PORT=<puerto> && source ~/.mixto/entorno-base.sh`.
La sonda y los guiones quedan fuera del repo (`~/.mixto/relevos/612/`).

- **A. Sonda** (`sonda.ts`, `poner-sonda.sh`): copia el archivo de prueba a
  `apps/web/src/server/zz-sonda612.test.ts` y le agrega al final un `beforeEach` y un `afterEach` que
  anotan por prueba su duración, las sentencias (envolviendo `client.query` de cada conexión que
  entrega el grupo de conexiones) y las filas, personas y conexiones de la base. La copia no se sube.
  Sin carga: `SONDA_LOG=<salida> pnpm --filter @mixto/web exec vitest run src/server/zz-sonda612.test.ts`,
  y lo mismo con `-t "E3: un refresco"` para E3 sola.
- **B. Con carga.** Todas las corridas usan `con-carga.mjs` (la carga de
  `scripts/compuerta/carga.mjs`, 12 procesos), cada una con su `lockf`. El grupo solo contra el
  archivo entero: `pares.sh 5` (el solo lleva `-t "la cola con una conexión llena"`; sin sonda ni
  `--testTimeout`), resumen con `pares.py ~/.mixto/relevos/612 5`. Con la sonda de A, E3 sola y el archivo entero:
  `alternar.sh 5`, con `--testTimeout=180000` solo para medir; resumen con `resumen.py` y `pos2.py`.
  `cociente.py` divide las 20 corridas de D por una corrida sin carga.
- **C. Demora** (`demora.sh <ms> <patrón -t> <archivo>`; las copias sin una guarda, con `mutar.py`): la
  misma sonda con `SONDA_DEMORA_MS`, que hace esperar esos milisegundos antes de mandar cada
  sentencia.
- **D. Veinte corridas** (`veinte.sh 20`): `lockf -k ~/.mixto/ci-local.turno node con-carga.mjs bash -c
  '(cd apps/web && pnpm exec vitest run src/server/query-jobs.test.ts --reporter=verbose
  --expect.requireAssertions=true --allowOnly=false --retry=0)'`, veinte veces. Los tiempos por
  prueba de esas corridas se resumen con `sobre5.py`.

## Cambios de la revisión

Revisó: Opus 5.5 con esfuerzo alto. La decisión se sostiene: las pruebas del issue no miden tiempo,
y que su plazo solo ataje un cuelgue es el arreglo, no un plazo subido con otro nombre. Pero el
plazo del grupo alcanza a las 35 pruebas, también a los dos subgrupos anidados de candados (un
`timeout` puesto en un `describe` lo heredan sus `describe` de adentro; comprobado con un archivo
mínimo), y no todas eran «de la misma clase».

**Dos pruebas medían un tiempo sin decirlo, con los 5 s de Vitest.** Dejan un candado tomado de
punta a punta, y el producto promete no esperarlo más que un tramo corto:

- «un refresco que no consigue a tiempo el candado…»: `REFRESH_LOCK_WAIT_MS`, 250 ms («nunca espera
  más que esto»), seis esperas;
- «una activa sin `last_granted` no va primero…»: `LOCK_WAIT_MS`, 250 ms, en la escritura de la
  señal (`tryLockConnection`).

Con el plazo del grupo, una espera de segundos pasaba. Provocado, sin commit:

| Mutación del producto                                              | main      | el PR         | con la revisión                                                |
| ------------------------------------------------------------------ | --------- | ------------- | -------------------------------------------------------------- |
| `REFRESH_LOCK_WAIT_MS = 3000`                                      | rojo, 5 s | verde         | rojo: la cota queda sobre 2,5 s                                |
| `LOCK_WAIT_MS = 3000`                                              | rojo, 5 s | verde         | rojo: la cota queda sobre 2,5 s                                |
| el refresco fija `lock_timeout` en `3000ms` en vez de su constante | —         | verde         | rojo: «persona: … expected 2987 to be less than 2000»          |
| la señal espera la conexión 3000 ms en vez de `LOCK_WAIT_MS`       | —         | verde (6,2 s) | rojo: «… el candado de X … expected 2987 to be less than 2000» |

**El arreglo.** Las dos pruebas miden la espera con su propio reloj, en la base:
`longestLockWait` mira desde otra sesión `clock_timestamp() - query_start` de la sentencia que espera
un candado, mientras corre la llamada. Cuenta solo la espera del candado y no las demás sentencias,
así que no crece porque la máquina vaya lenta. La cota es ocho veces el tramo (2 s), y una aserción
exige que quede bajo la mitad de `SIGNAL_LOCK_WAIT_MS`: si alguien sube el tramo, la prueba lo dice.
Con la carga de la compuerta, 10 corridas de las dos: 70 esperas medidas, de 232 a 260 ms. El sondeo
usa `until` y no agrega ninguna espera nueva al archivo.

Se supone que, con la máquina cargada, la base no atrasa en más de 1,7 s el corte de un
`lock_timeout` de 250 ms. Si lo atrasara, la prueba da rojo; no se pierde ni se corrompe nada.

**Lo que se comprobó y queda igual.**

- Un cuelgue de verdad (un `until` que nunca se cumple en «nunca para siempre», y quien espera en la
  cola directa sin despertar en «más vieja…»): con el PR, rojo a los 120 s; con main, a los 5 s. El
  mensaje es el mismo en los dos, `Test timed out`, y no dice qué espera se colgó. Ninguna prueba
  siguiente cae en cascada, y la señal de la prueba corta a quien esperaba.
- Una conducta mala (quien espera en la cola directa no ve a la consulta retenida y le quita el
  lugar): 7 pruebas en rojo por aserción, en 4 s, con main y con el PR.
- `maxWaitMs` es del producto (`QUERY_QUEUE_WAIT_SECONDS`) y solo decide cuándo se rinde quien
  espera: con 120 s, cada vuelta de `acquireSlot` hace lo mismo que con 2 s. La fila de quien espera
  que vence a los 5 s no cambia lo que se comprueba: al despertar, quien espera entra en su propio
  plan aunque su fila haya vencido (va detrás de todos, `query-slots.ts`, `createdAt` de `me`).
- De dónde salen los tramos lentos no hace falta para cerrar otro cambio: las pruebas ya no dependen de
  la velocidad, y los pares muestran que no es estado que deja una prueba a la siguiente.

**Para las tareas que siguen.** Antes de subir el plazo de un grupo, mutar las esperas cortas del
producto que ese grupo ejercita (los tramos de candado) y ver que el rojo sigue. La regla K2 de la
compuerta (`scripts/compuerta/reloj.mjs`) deja fuera los `{ timeout: … }` por ser un tope: por ahí
pasó esto.
