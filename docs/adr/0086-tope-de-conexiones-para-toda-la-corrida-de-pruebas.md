# 0086. Un tope de conexiones para toda la corrida de pruebas

Fecha: 2026-11-21. Estado: aceptada, revisada (frontera F1-2). Arreglo (N3). Es mantención de las
pruebas: no toca `packages/platform/src/materialization/` ni ninguna ruta sensible. Extiende el
[ADR 0045](0045-tope-compartido-conexiones-almacen-y-pruebas.md) ("Cómo se reparte el tope
de la corrida", allá). Lo marcado como propuesta no estaba pedido.

## Qué pasaba

`pnpm test` corre todos los paquetes a la vez contra un mismo Postgres de prueba, y el servidor de
fábrica da 97 conexiones a clientes (`max_connections` 100, 3 reservadas al superusuario). El
ADR 0045 y otro cambio (ADR 0080) acotaron cada paquete por separado (`maxWorkers: 4`, el almacén que
abre lo justo). Ninguno acotaba la suma.

Medido con `TURBO_FORCE=true pnpm test`, el Postgres de fábrica (`max_connections` 100) y un
vigilante que reconstruye el pico del **registro del servidor** (`log_connections` y
`log_disconnections`, con `scripts/pico-de-conexiones.mjs`): cuenta cada entrada y cada salida, así
que no depende de mirar en el momento justo. Se comprobó contra un muestreo de `pg_stat_activity`
cada 20 ms, que dio lo mismo menos la conexión del propio vigilante (que el registro sí cuenta).
Corridas de `main`, una tras otra (la 1, sobre aa43d83; las demás, sobre a867d0a):

| Corrida                   | Pico | Quién lo puso, en el pico                                              |
| ------------------------- | ---- | ---------------------------------------------------------------------- |
| 1                         | 71   | 34 pools sin nombre, 23 del pool de lectura del almacén, 11 de dueños  |
| 2                         | 86   | 43 pools sin nombre, 26 del pool de lectura, 12 de dueños              |
| 3                         | 91   | 46 pools sin nombre, 31 del pool de lectura, 11 de dueños              |
| 4, con 14 procesos de CPU | 84   | (carga puesta a propósito, además de lo demás que corre en la máquina) |

Los "pools sin nombre" son el pool de cada base de prueba (`createDatabase`, `poolMax 4`), los de las
pruebas de conectores y los de la app; los "dueños" son la conexión de cada proceso con sus candados
(ADR 0053). Una base de prueba llegó a tener 21 conexiones a la vez. El pico llegó a quedar a 6 de los 97,
y cualquier PR que sumara pruebas con conexiones podía pasarse: el rojo caía en pruebas ajenas, con
"ran out of a resource" al conectar. No es robusto: funciona solo si no se juntan demasiadas a la
vez.

## Decisión

**Un semáforo de 72 lugares en el propio Postgres de prueba, con una reserva por archivo de pruebas.**
Lo garantiza algo compartido por todos los procesos (los candados de sesión de Postgres), no el
reparto por paquete ni que las pruebas tarden poco. Vive en `packages/db/src/test-gate*.ts`.

1. **Los lugares son candados de sesión** (`pg_try_advisory_lock`, un espacio de llaves propio que
   sale de un nombre, ADR 0067). 72 candados son 72 lugares. Quien tiene un candado lo tiene
   mientras viva su conexión: si el proceso muere, Postgres lo suelta solo (sin número de proceso ni
   plazo, como el ADR 0053).
2. **Cada archivo de pruebas pide su reserva entera antes de empezar** (`setupFiles` de la
   configuración de Vitest de cada paquete, `test-gate-setup.ts`), todo o nada, y no pide nada más
   hasta terminar. La reserva es el máximo de conexiones del archivo más una: la de su propia
   conexión de reserva, que es la que tiene los candados. Esperar ocurre antes de que el archivo
   empiece, así que no cae dentro de ningún plazo de prueba (ni los 5 s, ni los 30 s de
   `hookTimeout`, ni los 10 s de conexión de un pool): comprobado con Vitest 5.1.
3. **Entra de a uno.** Un candado de admisión deja a un solo proceso mirar y tomar lugares a la vez.
   Sin él, dos procesos podrían tomar cada uno la mitad de lo que necesitan y soltarlo.
4. **Quien espera no tiene conexión abierta.** Cada intento abre una conexión, mira, y si no hay
   lugares la cierra y duerme (de 0,1 a 0,8 s, al azar, creciendo). Esperar no suma conexiones que
   nadie cuenta. Un intento dura milisegundos.
5. **Cada archivo cuenta sus conexiones** (`test-gate-count.ts`): el `connect` de `pg.Client`, por
   donde pasan todas las del proceso (pools de `pg.Pool`, `createDatabase`, el pool de lectura del
   almacén, clientes sueltos; hay una sola versión de `pg` en el repo). Un archivo que abre una más
   de las que reservó recibe **un error que se ve y nombra el archivo**, con lo que hay que hacer.
   No espera lugares nuevos a mitad de camino. Lo único que espera es lo propio: una conexión suya
   que ya cerró y cuyo `end` todavía no llegó (un pool que cierra una y abre otra), hasta 1,5 s.
6. **Soltar espera al servidor** (ADR 0045: "el lugar se guarda hasta que el cierre termina"). Al
   terminar el archivo, la reserva guarda los procesos del servidor que abrió y se suelta cuando ya
   no están en `pg_stat_activity` (hasta 3 s). Si el proceso muere, no hay quién espere: el
   servidor recoge todo casi a la vez.
7. **Cuánto reserva cada archivo** se declara fuera de los archivos de prueba, en el
   `vitest.config.ts` del paquete: `...connectionGate({ default: 8, files: { ruta: n } })`. Valor por
   defecto 8 (los archivos comunes llegan a 5, algunos a 7). Los que necesitan más están en la
   configuración, con lo que se midió.

### Cómo se reparte el tope

El tope es de **toda la corrida**: 72 lugares por Postgres de prueba, sin reparto por paquete. Se
toman por archivo, en el orden en que llegan. Quedan 25 de las 97 conexiones de clientes fuera del
tope, el **margen**: los intentos de quien espera (milisegundos), el vigilante de una medición y
cualquier `psql` a mano. El servidor se niega a arrancar la compuerta si el tope y el margen
mínimo (8) no caben en su `max_connections`. Dos corridas a la vez contra el mismo servidor
comparten el semáforo; contra dos servidores no se estorban.

### Por qué no se traba

> **Corrección (ADR 0098).** Esto valía para los lugares, no para la admisión: un primero de la
> fila que se detiene sin morir se quedaba con la admisión y dejaba afuera a todos. Desde el
> [ADR 0098](0098-la-compuerta-suelta-sola-la-admision-de-quien-se-detiene.md) la admisión es de una
> transacción con plazo y la base la suelta sola.

Un trabado necesita que cada uno de varios tenga lugares y espere por los que tiene otro. Aquí
quien espera no tiene ninguno: el intento es todo o nada y, si no entra, suelta lo que tocó y se va.
Lo que está dentro nunca pide más (el archivo que lo intenta falla con su nombre). Así los que
esperan solo dependen de los que están dentro, y los que están dentro terminan sin esperar a nadie:
por eso la espera siempre acaba, mientras ninguna reserva sea más grande que el tope (se rechaza en
seguida). La admisión de a uno evita además que dos intentos se estorben a medias.
**Que una grande no se quede sin lugar.** Con el solo intento al azar, las reservas chicas que llegan
todo el tiempo se llevan los lugares apenas se sueltan, y una grande no entra (medido: `legacy`, que
reserva 41, esperaba 316 s con la máquina cargada). Por eso la reserva que lleva más de 5 s
esperando pasa al frente de la fila: toma el candado de "primero" (solo una a la vez) y **se queda
con la admisión** mientras junta lugares. Las demás rebotan en la admisión, nada nuevo se lleva lo
que se va soltando, y la grande entra cuando terminan los que ya están dentro. Tampoco se traba: el
primero espera solo a procesos que no esperan a nadie, y no tiene lugares tomados (suelta lo que
toca si no alcanza). Es la única espera con conexión abierta, y es una sola a la vez (cuenta en el
margen). Probado con ocho reservas chicas pidiendo sin parar y una grande de todo el tope: sin la
fila, la grande no entra en 8 s; con ella, entra.

### Lo que pasa cuando algo sale mal

- **Un proceso muere** (se cae una prueba, un `kill -9`, la máquina): su conexión de reserva cae y
  los lugares vuelven solos. Probado con un proceso hijo al que se mata con `SIGKILL` mientras otro
  espera.
- **Se pierde la conexión de reserva sin morir el proceso** (un corte de red): el archivo no puede
  abrir más conexiones y lo dice. Nunca queda con lugares que ya no son suyos sin saberlo.
- **El servidor es más chico** que el tope más el margen: error al empezar, con el motivo. El tope se
  puede bajar con `MIXTO_TEST_CONNECTION_CAP`.
- **Un archivo sin reserva** (un paquete con base cuya configuración no engancha la compuerta)
  falla en su primera conexión, con el motivo: no pasa sin contarse.

### Lo que la compuerta no ve (queda dicho, no escondido)

- **Los procesos hijos** de una prueba (la prueba de migraciones que lanza un proceso que migra, la
  del comando de enlaces de restablecimiento, las de la limpieza, que lanzan procesos con su propia
  base) abren conexiones fuera del `pg` del proceso de pruebas. No se cuentan; **se cubren con la
  reserva del archivo que los lanza**, que está declarada con lo que ellos abren (migraciones: 10, la
  limpieza: 16, el enlace de restablecimiento: 10). Si un hijo abre más de lo previsto no hay error:
  el exceso cae en el margen. Nunca se pierde un dato.
- **Los intentos de quien espera** (una conexión por intento, milisegundos). Con un intento por cada
  archivo que espera, nunca llegaron cerca del margen; si en algún caso lo llenaran, el que
  falla es el intento (error "demasiadas conexiones": se toma como "esperar", no como fallo), pero
  podría fallar una conexión de un archivo que ya está dentro. Es el supuesto de este diseño y su
  precio: una prueba roja sin culpa, nunca datos perdidos.
- **Las conexiones de afuera de la corrida**: el vigilante, un `psql` a mano, los recorridos de
  punta a punta (Playwright, que usan el servidor de su puerto) y el control del CI. Entran al
  margen.
- **Los procesos que el servidor abre por su cuenta** (limpieza automática de tablas, replicación)
  no cuentan en `max_connections` de clientes.

## Qué se midió, con la compuerta

Mismo vigilante y mismo guion, sobre el commit final de esta rama (juntada con `main`),
`TURBO_FORCE=true pnpm test --continue` (sin `--continue` turbo corta los demás paquetes al primer
rojo y el pico no es de la corrida entera), `max_connections` de fábrica, tope 72:

| Corrida                               | Pico | Resultado                                                | Tiempo |
| ------------------------------------- | ---- | -------------------------------------------------------- | ------ |
| 1                                     | 50   | en verde                                                 | 78 s   |
| 2                                     | 49   | en verde                                                 | 79 s   |
| 3, con 14 procesos de CPU a propósito | 41   | tres rojos, los tres por plazo (ver "Pruebas con plazo") | 575 s  |

El pico incluye la conexión del propio vigilante y las que abren a propósito las pruebas de la
compuerta, y queda por debajo del tope de 72 en las tres, y muy por debajo del de `main` (71, 86,
91 y 84 con carga). El pico real es menor que el tope porque cada archivo reserva más de lo que
usa (los comunes usan 4 a 6 y reservan 9). Ningún archivo llegó a menos de 2 de su límite.

- **Con el tope más bajo**: bajado a mano a 45, el pico fue 30; los archivos esperaron su turno y
  la corrida salió con el mismo rojo de plazo de abajo, y ningún error de conexiones.
- **Quién lo pone ahora**: en el pico, de 11 a 31 pools sin nombre, hasta 22 del pool de lectura
  (`legacy.test.ts`, que guarda varios almacenes abiertos hasta el final) y 2 a 6 dueños.
- **Cuánto cuesta**: sin carga la corrida tarda lo mismo que `main` (78 y 79 s contra 84 y 195 s).
  Con la máquina cargada tarda algo más porque cada archivo espera su lugar: 575 s contra 501 s de
  `main` en una carga parecida (14 procesos de CPU, además de lo demás que corre en la máquina).
  Es el precio del tope. Los intentos de quien espera son conexiones nuevas: en la corrida cargada
  fueron 1.935 de las 3.525 conexiones abiertas, contra 0 de 1.888 en `main` (unos 5 por segundo).
- **Quienes esperan, y el margen**: con 40 y con 120 reservas esperando a la vez contra un tope
  lleno (un solo proceso, 10 s), el máximo de conexiones abiertas de quienes esperan fue 4 y 5. El
  margen de 25 los cubre con holgura. Es una medición, no una garantía (ver "Lo que la compuerta no
  ve").
- **Por archivo** (`MIXTO_TEST_GATE_REPORT`, 122 archivos): 14 pasan de 5 conexiones y 47 no abren
  ninguna (reservan igual: no se sabe de antemano cuáles abren). Los mayores son `legacy` (22 a
  28), `jobs` (14), `query-cache` (13) y `postgres` del almacén (12). Sus reservas están declaradas
  con margen sobre lo medido. El pico por archivo cambia con la carga (el de `legacy` pasó de 22 a
  28): por eso la reserva lleva margen, y un archivo que se pase falla con su nombre.

### Pruebas con plazo que se pasan con la máquina cargada

Con la máquina muy cargada se pasan por plazo tres pruebas, **también en `main` sin compuerta**:
`postgres-session.settings.test.ts` ("tienen cada una un texto que saben escribir…", 5 s),
`files-sweep.test.ts` ("con más de 200 subidas vencidas…", 30 s) y, en una corrida, `connection-delete.test.ts`
("dos pasadas a la vez", 5 s). Sin carga pasan: en las 9 corridas sin carga con compuerta y en las 2
de `main`. La primera falló en 3 de las 5 corridas de `main` con la máquina cargada y en 7 de 7 con
compuerta; para saber si la compuerta la empeora, se corrió ese archivo solo, con 24 procesos de
CPU a la vez: falló 3 de 3 en `main` y 3 de 3 en esta rama, con el mismo tiempo (5,0 s). Es un plazo
corto sobre 260 casos, y la compuerta no cambia su tiempo. No se subió ningún plazo. Quedan abiertas.

## Lo que sale del arreglo por paquete

`maxWorkers: 4` de `platform`, `db`, `connector-postgres` y `web` **se queda**, pero ya no para las
conexiones (las acota la compuerta, cualquiera sea la cantidad de hilos): acota el trabajo de CPU a
la vez. Medido sin él (los cuatro, con la máquina cargada): el pico fue 39, por debajo del tope: las
conexiones ya no dependen de eso. Pero deja decenas de procesos esperando y reintentando, y no se
probó que ahorre nada. Se queda. El resto del arreglo (las pruebas abren lo justo) sigue,
porque es de cada archivo y no de la suma.

## Para las tareas que siguen

- Un archivo de pruebas nuevo con base no necesita nada: reserva 8. Si pasa de 8, el error nombra el
  archivo y dice dónde subirlo (`vitest.config.ts` del paquete, `files`). Para saber cuánto necesita:
  `MIXTO_TEST_GATE_REPORT=/ruta/pico.jsonl pnpm test` escribe una línea por archivo con su pico.
- Un paquete nuevo cuyas pruebas abren conexiones a la base de prueba tiene que sumar `@mixto/db`
  en `devDependencies` y `...connectionGate({ default: 8 })` en su `vitest.config.ts`. Sin eso, su
  primera conexión falla diciendo qué falta.
- Una prueba que lance procesos que se conectan a la base suma lo que abren a la reserva de su
  archivo, como las tres de arriba.
- Quien suba el tope (`DEFAULT_CONNECTION_CAP`, en `test-gate.ts`) tiene que dejar el margen: tope
  más 8 no pueden pasar de las 97 conexiones del servidor de fábrica.
- Los recorridos de punta a punta no pasan por la compuerta.
