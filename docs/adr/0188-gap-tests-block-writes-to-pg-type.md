# 0188. Las pruebas del hueco frenan la escritura de `pg_type`, no su lectura

Fecha: 2026-11-27. Estado: aceptada, revisada. Arreglo. La técnica vive en
`packages/db/src/test-catalog-gap.ts` (`raceInTheGap`, exportada por `@mixto/db/testing`), y la
usan las dos pruebas del ADR 0180: «una instancia que crea el diario mientras otra lo confirma
entre medio…» (`packages/db/src/migrate.test.ts`) y «una instancia que crea las tablas mientras
otra las confirma entre medio…» (`packages/platform/src/materialization/store-tables.test.ts`).
Suma una nota al ADR 0180, «Cómo se prueba». Solo cambian pruebas: el código de las migraciones y
del almacén queda igual.

## Qué pasaba

Las dos pruebas provocan la carrera: otra creación de la misma tabla se confirma entre
que la instancia mira si el nombre de la tabla está libre y mira si lo está el de su tipo de fila.
La base contesta entonces «type already exists» (42710). Para abrir ese hueco, una sesión de la
prueba tomaba `pg_type` entero (`access exclusive`), y la instancia, con su única conexión
«calentada» antes, se quedaba esperando leer `pg_type` justo al mirar el tipo.

Cayeron dos veces con la máquina cargada: `migrate.test.ts` venció esperando a que la instancia
llegara al hueco (control), y `store-tables.test.ts` recibió 42P07 en lugar de 42710
(compuerta de otro cambio). Aisladas pasaban siempre.

## La causa, con evidencia

**La instancia esperaba `pg_type` antes del hueco, porque su caché del catálogo se había vaciado.**
Crear una tabla busca muchas cosas en `pg_type` antes de mirar el tipo de la tabla: el tipo de cada
columna, y si los nombres de la secuencia del `SERIAL` están libres. Si la conexión ya las tiene en
su caché, no lee `pg_type`. Para eso se calentaba. Si la caché está vacía, las lee, y con
`pg_type` tomado entero se queda esperando ahí, antes de mirar el nombre de la tabla. Al confirmar
la otra creación, la instancia ve la tabla y contesta 42P07. Si la prueba esperaba ver la
secuencia creada (`migrate.test.ts`), no la ve nunca y vence.

**Cómo se vacía la caché sin que nadie la toque.** Cada cambio del catálogo, en cualquier base del
servidor, deja avisos en una cola que comparten todas las conexiones. Cada conexión los lee al
tomar un candado, al empezar una sentencia o cuando el servidor le avisa que se está atrasando, si
está desocupada. La cola tiene un tamaño fijo (`MAXNUMMESSAGES` en
`src/backend/storage/ipc/sinvaladt.c` de Postgres). Si una conexión no lee y se queda atrás más de
lo que cabe, el servidor la marca, y al volver a leer vacía su caché entera. Pasa cuando otras
pruebas hacen mucho DDL en el mismo Postgres y la conexión está esperando un candado o no le toca
la CPU.

**Lo que se midió.** Con `node brake.mjs <url> <freno> <warm|cold> <journal|store>` (en el PR, con
su texto): una conexión hace la misma creación que cada prueba, con el freno de antes o el de
ahora, con la caché caliente o vaciada a propósito. Para vaciarla, la conexión espera un candado
de la prueba mientras otra base confirma 400 veces crear y borrar una tabla; después se suelta el
candado. La prueba de la técnica hace lo mismo con una tabla temporal, que deja los mismos avisos
sin cargar el disco. Lo que mostraba `pg_locks` para esa conexión al quedar frenada, y lo que contestó, en
Postgres 16 y en 17 (igual en los dos):

| Freno                      | Caché    | Lo que esperaba                                                | Contestó |
| -------------------------- | -------- | -------------------------------------------------------------- | -------- |
| `access exclusive` (antes) | caliente | leer `pg_type`; tenía `pg_class` y, en el diario, la secuencia | 42710    |
| `access exclusive` (antes) | vaciada  | leer `pg_type`; no tenía nada más                              | 42P07    |
| `share` (ahora)            | caliente | escribir `pg_type`; tenía `pg_class` (y la secuencia)          | 42710    |
| `share` (ahora)            | vaciada  | escribir `pg_type`; tenía `pg_class` (y la secuencia)          | 42710    |

La fila «antes, vaciada» son las dos fallas de los controles: la del diario vence porque nunca ve
la secuencia, y la del almacén, que solo miraba la espera, deja pasar el 42P07.

Lo que no se reprodujo con carga natural está en «La serie».

## Decisión

1. **El freno no deja escribir `pg_type`, pero sí leerlo:** `lock table pg_catalog.pg_type in
   share mode`. La instancia hace todas sus búsquedas, en la caché o leyendo `pg_type`. Ya miró el
   nombre de la tabla y el de su tipo, sin ver la otra creación, que no se confirmó. Se queda
   esperando para escribir el tipo de su tabla. Ahí se confirma la otra y se suelta el freno. Al
   escribir, la base encuentra el tipo de la otra y contesta 42710 desde `TypeCreate`
   (`pg_type.c`, lo dice el error que llega). Es la misma carrera: la otra creación se confirma
   después de que la instancia miró el nombre. No depende de la caché.
2. **La señal de que llegó es una sola, la misma para las dos pruebas:** un proceso de la base
   espera `RowExclusiveLock` sobre `pg_type`. Ya no hace falta ver la secuencia, comparar la
   sentencia ni calentar la conexión, y las pruebas ya no lo hacen.
3. **Un solo lugar.** `raceInTheGap({ db, monitor, instance, theirs, run })` abre la otra creación
   sin confirmar, pone el freno, corre lo de la instancia, espera a que llegue, confirma, suelta y
   devuelve cómo terminó. Anota los errores de las sentencias de la instancia, tanto las de
   `pool.query` como las de las conexiones que presta el pool.
4. **No da por buena una corrida que no pasó por el hueco.** Falla, con lo que mostraban
   `pg_stat_activity` y `pg_locks` para cada proceso de la base de la prueba, si la instancia:
   - no llega al freno en 25 s (lo corta `vi.waitFor`),
   - termina sin llegar,
   - o llega y no choca con 42710.

   Si falla con la instancia todavía corriendo, corta sus procesos antes de soltar el freno (ver
   «Cambios de la revisión»).

   Antes, la del diario podía pasar con un 42P07 si la instancia se frenaba después de crear la
   secuencia y antes del hueco.

## Lo que se supone

- **Que la primera escritura de `pg_type` de la sentencia es la del tipo de la tabla.** Las
  secuencias no tienen tipo de fila, y el error lo confirma: nombra el tipo de la tabla. Si una
  versión de Postgres escribiera antes otro tipo, la instancia se frenaría ahí: se le confirma la
  otra creación antes de tiempo, contesta otra cosa, y `raceInTheGap` falla diciendo que no chocó.
  No queda verde sin probar nada.
- **Que la cola de avisos y su vaciado son como se describen.** Lo comprueba la prueba de la propia
  técnica: la conexión vaciada espera `pg_type` al nombrar un tipo que antes conocía. Si dejara de
  vaciarse, esa prueba falla diciendo que la caché no se vació.
- **Que el montaje de la prueba y los 25 s de `raceInTheGap` caben en el plazo de la prueba** (60 s
  las dos del ADR 0180). Si no caben, vitest da la prueba por vencida y el texto de la falla no
  llega. Con carga 73, la del diario falló a los 49 s y la del almacén a los 40 s, con su texto
  (revisión): el margen que quedó fue de 11 s. No se midió el montaje aparte.

## Cómo se prueba

En `packages/db/src/test-catalog-gap.test.ts`:

- «con la caché del catálogo de la instancia vacía, la creación llega al hueco y choca con 42710».
  Vacía la caché de la conexión como en el experimento. Comprueba que se vació: con `pg_type`
  tomado entero, nombrar un tipo que la conexión conocía la hace esperar. Después corre la carrera.
  Con el freno de antes da rojo: la instancia espera leer `pg_type` sin haber creado nada, y la
  falla lo dice.
- «si la instancia espera otra cosa antes del hueco, la falla dice qué esperaba cada proceso»,
  «si la instancia termina sin escribir pg_type…» y «si la instancia llega al freno y no choca…».
  Sin la comprobación del 42710, la última da rojo.

Las dos pruebas del ADR 0180 usan `raceInTheGap` y comprueban el texto del 42710. Con el
`migrate.ts` y el `postgres.ts` de antes (`f4c2e799^1`), las dos dan rojo porque la
instancia termina con ese 42710.

### La serie

Con `serie.sh <etiqueta> 1 10 <antes|despues> 2` (en el PR, con su texto). Cada corrida pasa por el
turno y tiene la carga de la compuerta (`arrancarCarga`, 12 procesos). Dos sesiones, cada una en su
base del mismo Postgres, crean y borran tablas temporales sin parar. Corren a la vez un vitest de
`@mixto/db` y otro de `@mixto/platform`. «Antes» son las pruebas de main con una línea más, que
guarda lo que mostraba `pg_locks` para la instancia al vencer o al soltarla (`DIAG701`).

| Serie                   | Corridas | Carga al final (1 min) | Diario    | Almacén   | `test-catalog-gap` |
| ----------------------- | -------- | ---------------------- | --------- | --------- | ------------------ |
| «antes» (freno de main) | 10       | de 24 a 56             | 7 en rojo | 9 en rojo | (no existe)        |
| «después» (`bad76068`)  | 10       | de 20 a 39             | 10 de 10  | 10 de 10  | 10 de 10 (4 cada)  |

Las 16 fallas de «antes» muestran lo mismo: la instancia espera leer `pg_type` (`AccessShareLock`)
sin otra relación tomada. La del diario vence; la del almacén vence o recibe 42P07. Es la carga
natural, sin vaciar la caché a propósito. Con cuatro sesiones de DDL en tablas comunes y sin la
carga de la compuerta, el autor del issue no la reprodujo (15 de 15). Con ocho sesiones en tablas
comunes, crear y borrar las bases de prueba esperó tanto al disco que las pruebas vencieron antes de
llegar a la carrera: esa intensidad se descartó.

## Para las tareas que siguen

- Una prueba que necesite frenar una sesión dentro de una sentencia del servidor frena una
  **escritura** que la sentencia hace siempre, no una lectura que la caché puede ahorrar.
- Si otra creación fuera de candado necesita su prueba de carrera (ADR 0180, «Para las tareas que
  siguen»), usa `raceInTheGap`. Sirve para cualquier `create table` cuyo tipo de fila choque.
- Un hueco que no pase por escribir `pg_type` (un índice, un esquema) necesita su propio freno. La
  misma idea vale: el freno se pone sobre la escritura.

## Cambios de la revisión

Revisión del 27-nov-2026 (PR de revisión sobre `claude/arreglo-701`). Un grave, arreglado.

**Grave: cuando la instancia no llegaba al freno, la del diario podía vencer sin decir por qué.**
Pasaba con la máquina cargada, que es justo lo que pide otro cambio. Al fallar, `raceInTheGap` deshacía
la otra creación y soltaba el freno, pero no paraba a la instancia. La del diario seguía y migraba
entera. El `closeDatabase` de la prueba esperaba a que terminara, porque `pool.end()` de `pg-pool`
espera las conexiones prestadas. El comentario decía lo contrario («la corta quien cierra su
pool»). Con carga, esa migración pasaba los 60 s de la prueba, y vitest se quedaba con su «Test
timed out in 60000ms», sin `pg_locks` ni `pg_stat_activity`.

Cómo se vio:

- con el freno de antes puesto a propósito en `raceInTheGap` y la carga de la serie (carga 52), la
  del diario dio «Test timed out in 60000ms»;
- sin carga, la misma falla llegó a los 25,8 s con su texto, porque migrar ahí toma menos de 1 s.

**El arreglo.** Si `raceInTheGap` falla antes de que termine `run`, corta los procesos de la
instancia con `pg_terminate_backend` antes de soltar el freno y la otra creación (`stopInstance`).

- Son de la instancia:
  - los procesos de las conexiones que su pool le prestó;
  - los que aparecieron en la base de la prueba después de empezar `run`. Así entra también una
    conexión que todavía se está abriendo (en el volcado, la instancia esperaba en el `set_config`
    de `TimedPool`).
- `pg-pool` le quita su escucha de errores a la conexión que presta. Por eso, antes de cortarla, se
  le pone una: el corte no deja un error sin dueño.
- Si alguno sigue vivo, la falla lo dice.
- En el texto de la falla, esos procesos salen como «the instance», no como «another session».

La prueba nueva es «si la instancia no llega al freno, la falla la corta y lo que tenía pendiente
no sigue» (`test-catalog-gap.test.ts`). La instancia queda esperando un candado de la prueba y
tiene algo pendiente después. Sin el corte da rojo, porque la instancia sigue esperando el
candado. Con el freno de antes y carga 73, la del diario ahora falla a los 49 s con su texto y
nombra a la instancia.

Lo demás se comprobó y se sostiene:

- El freno en `share mode`, en Postgres 16 y 17, con la caché caliente y vaciada, en las formas del
  diario, del almacén y con `identity`: la instancia espera `RowExclusiveLock` sobre `pg_type` con
  su secuencia ya creada, y contesta 42710.
- La otra creación no retiene candados de catálogo hasta confirmar, así que poner el freno no
  espera.
- Con el `migrate.ts` y el `postgres.ts` de antes, las dos dan rojo por el 42710 de
  `TypeCreate`.
- Serie de la revisión, con la carga de la compuerta y cuatro sesiones de DDL en otras bases:
  - el freno de main dio 3 de 3 en rojo las dos pruebas (carga de 28 a 57);
  - el del PR dio 6 de 6 en verde las seis (carga de 37 a 60).
- Sin la comprobación del 42710, «llega al freno y no choca» da rojo.

Una precisión de «Lo que se supone»: `raceInTheGap` acepta cualquier 42710. Si la sentencia
escribiera antes otro tipo que también choca, la falla no la daría `raceInTheGap` sino la
aserción de cada prueba sobre el texto, que nombra el tipo de la tabla. Pasaría con una versión
que le diera tipo de fila a la secuencia del `SERIAL`. En 16 y 17 no lo tiene; otras versiones no
se probaron.
