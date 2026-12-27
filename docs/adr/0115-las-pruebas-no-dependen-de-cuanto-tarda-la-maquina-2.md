# 0115. Pruebas que no dependen de cuánto tarda la máquina (2): las limpiezas, la reserva grande y los plazos del pool

Fecha: 2026-11-22. Estado: en main, sin revisar. Arreglo de otros pendientes y del punto 3
de otro cambio (N3, de mantenimiento). Sigue el [ADR 0092](0092-pruebas-que-no-dependen-de-cuanto-tarda-la-maquina.md)
(esperar el hecho, no el reloj) y el [ADR 0042](0042-plazos-de-las-pruebas.md) (ningún plazo sube).
No toca ninguna ruta sensible: los archivos de producto que cambia son de apoyo de las pruebas
(`packages/db/src/test-*`) y el arnés de los recorridos (`apps/web/e2e/limpieza.ts`). Lo marcado
como propuesta no estaba pedido.

## Qué pasaba

Tres pruebas daban rojo en el control local de un PR que no las tocaba, con la máquina
ocupada:

1. **Dos limpiezas a la vez fallaban con `tuple concurrently updated`.** La limpieza de los
   recorridos (`apps/web/e2e/limpieza.ts`, ADR 0110) prometía que dos a la vez no se estorban.
2. **Una reserva grande de la compuerta no entraba.** La prueba suponía que mientras la
   grande esperaba sus 200 ms, las chicas daban vueltas de 80 ms: con el proceso ocupado, no pasaba.
3. **Lo sano corría contra un plazo de 300 ms (punto 3).** Las pruebas del pool, de la
   corredora de trabajos y de `db.ts` de la app le daban al pool un plazo corto y hacían correr por
   él abrir una conexión, `begin`, un `insert`, `select 1` y el cierre de la corrida. Un proceso
   ocupado más que el plazo corta una sentencia que ya había respondido, porque al volver Node
   atiende primero el reloj y después la red (medido en la revisión).

## Decisión

### 1. Las limpiezas no corren a la vez: un candado del servidor

**La causa, medida** (el issue decía que no estaba comprobada). Una transacción abierta con una
sentencia de la limpieza y otra sesión con la siguiente: si la segunda espera a la primera y la
primera confirma, la segunda falla con `tuple concurrently updated` (XX000); si no espera, no
comparten fila. Contra Postgres 16, por pares:

| Par de sentencias                                                      | ¿Comparten fila? |
| ---------------------------------------------------------------------- | ---------------- |
| `drop owned by` del mismo rol, misma base                              | sí (XX000)       |
| `drop owned by` de dos roles distintos, misma base                     | sí (XX000)       |
| `drop owned by` de un rol y `revoke … on database` de otro, misma base | sí (XX000)       |
| `drop owned by` de un rol y `drop schema … cascade` de otro            | no               |
| dos `drop schema … cascade`, misma base                                | no               |
| `drop owned by` de roles distintos en dos bases                        | no               |
| `drop owned by` de un mismo rol con permisos en dos bases              | sí (XX000)       |

Lo que comparten es la fila de la base en `pg_database` (los permisos `connect` de cada rol de
lectura están en ella) y la fila del rol en `pg_authid`. Con la limpieza leyendo la lista de roles
antes de borrar, la otra falla además con `role "…" does not exist` (42704). Reproducido con 30
rondas de 4 limpiezas a la vez sobre 6 roles: 45 de las 120 limpiezas fallaron, 32 de ellas con
XX000 y las demás con 42704.

**El candado.** Cada limpieza (`dropReaderStoresIn`) toma, antes de abrir nada ni leer la lista,
un candado de sesión de Postgres (`pg_advisory_lock`) y lo suelta al terminar (`withServerLock`, en
`packages/db/src/test-database-cleanup.ts`, junto a los candados del ADR 0053). Dos limpiezas a la
vez se ponen en fila: la segunda empieza cuando la primera terminó, y encuentra borrado lo que iba
a borrar.

- **Alcance: el servidor, no la base.** Los roles son del servidor, y los permisos sobre una base
  están en una fila de un catálogo compartido, no en la base. Con un candado por base bastaría hoy
  (la tabla de arriba: dos bases con roles distintos no se tocan), pero solo porque el nombre de
  cada rol lleva su base (`roleOf` del almacén): una suposición sobre nombres que el candado no
  tiene por qué hacer. El del servidor sirve aunque dos bases compartan un rol, y cuesta nada: una
  limpieza dura unos segundos y los recorridos las hacen de a una.
- **Dónde vive el candado.** Los candados de aviso son de la base en que se toman. Todas las
  limpiezas lo toman en la base de administración (`postgres`) del servidor de la base que limpian
  (`serverLockUrl`: la misma URL con otra base), no en la que limpian: así vale también entre
  limpiezas de bases distintas y no depende de la variable de los recorridos.
- **La conexión del candado es propia** y se queda abierta mientras dura la limpieza: no sale del
  pool de nadie. Un pool cierra sus conexiones ociosas a los 10 s y el candado de sesión se iría
  callado con ella.
- **Sin plazo de espera.** Lo que tarda la que lo tiene es lo que tarda; quien espera no puede
  saberlo, y un plazo haría fallar a la segunda por lo lenta que va la primera. Si la que lo tiene
  muere, o su conexión se cae, Postgres lo suelta solo.
- **Lo que no cubre.** Alguien que cambie permisos de esas filas sin pasar por la limpieza (la
  app, usando la instalación mientras se limpia) sigue fuera. Es la suposición del ADR 0110: nadie
  usa la instalación mientras se limpia.

### 2. La reserva grande espera hechos

La prueba ya no duerme ni cuenta vueltas. Ocho chicas piden de a dos y cada una suelta su lugar
**solo** cuando el tope está lleno y la que soltó antes ya fue reemplazada por otra que esperaba, o
cuando la grande ya es la primera de la fila (se ve en la base: tiene el candado de "primero",
`lockHolder`, que solo toma quien pasó al frente; la admisión no sirve para verlo, porque también la
toma, unos milisegundos, cada intento común), o cuando se acabó la prueba. Así nunca hay más de un
lugar libre a la vez: sin la regla de pasar al frente, la grande no puede juntar el tope entero y la
prueba da rojo sin importar la máquina. Con la regla, las chicas rebotan en la admisión, sueltan y
la grande entra. Lo que esta prueba no ve es una grande que pasa al frente pero no se queda con la
admisión: eso lo ven las pruebas de la admisión de la misma compuerta (tres dan rojo con el cambio).
Comprueba lo mismo de antes: la grande entra con todos los lugares, ninguna chica entra mientras
está adentro (se espera el hecho de ocho rechazos de las chicas estando adentro), y al soltarla las
chicas siguen.

El único tiempo que queda es el de la espera de la grande (30 s, `waitMs`): corta lo que ya falló,
no decide nada de lo que pasa.

Al repetir el archivo entero con la máquina cargada salió otra prueba de la misma clase y se
arregló aquí: "la comprobación de después de detenerlo dice qué faltaba" detenía al hijo con un
plazo de la admisión de 500 ms, y dos comprobaciones de después suponían alcanzarlas antes de que la
base se la quitara (2 rojas de 20). Ahora el plazo es de una hora: lo que la prueba mira (qué falta
cuando el caso no está armado) no cambia, y no depende de la máquina.

### 3. Lo sano no corre contra ningún plazo (punto 3)

Las pruebas del pool (`pool.test.ts`), de la corredora (`jobs.test.ts`) y de `db.ts`
(`db.test.ts`) no ponen a lo sano a correr contra un plazo corto: ya no hay plazo corto. Le dan al
pool plazos de horas (los más largos que admite la configuración, en `db.test.ts`) y el reloj de
la prueba (`controlDeadlines`, `packages/db/src/test-deadlines.ts`) toma los relojes que el pool
arma con ellos y no los deja correr. Lo sano (abrir una conexión, `begin`, `insert`, `select 1`,
cerrar la corrida) nunca se corta. Lo que el intermediario trabó (`startStallingProxy`) solo lo
termina su plazo: la prueba espera el hecho de que el pool lo armó, **mira con qué plazo**, y lo
suelta.

Esto es lo que cada prueba cuida, y por qué ahora lo cuida mejor:

- Antes: "lo largo sobrevive 1,5 s con un plazo corto de 300 ms". Ahora: el plazo que el pool arma
  para lo que corre dentro de una tarea es el largo, y si se rompe esa regla, es el corto y la
  prueba da rojo en seguida (antes daba rojo solo si la sentencia pasaba del plazo corto).
- Dos sentencias de una transacción comparten el plazo de la conexión: `begin`, el primer `insert` y
  el que se traba no se podían separar con un alcance. Con plazos que no corren, el `begin` y el
  primer `insert` son sanos de verdad.
- Pedir una conexión (`connectTimeoutMs`) arma su reloj también al abrir la conexión que llena el
  pool; ahora no corre.

El reloj solo toma los relojes cuyo plazo es uno de los que se le dieron (los de Vitest y los demás
pasan tal cual) y no corre solo ni con el hilo ocupado (hay prueba, con el hilo detenido 500 ms).

## Lo que se supone, y qué pasa si falla

- **Quien cambia el catálogo compartido lo hace por la limpieza.** Si no (la app, una prueba que
  crea o borra roles a la vez), el error es el de antes: `tuple concurrently updated` o
  `role does not exist`, que llega a quien lo hizo. No se pierde ni se corrompe nada: son bases de
  prueba.
- **La conexión del candado no se cae a media limpieza.** Si se cae, Postgres suelta el candado y
  otra limpieza puede entrar a la vez: el choque vuelve a ser el error de arriba.
- **Quien tiene el candado no se detiene sin morir** (un `SIGSTOP`). Quien espera espera hasta
  que siga o muera, hasta el plazo de lo que lo corre (Playwright, o la prueba). No se pierde nada.
- **Un plazo capturado nunca corre solo.** Si una prueba lo olvida soltar, lo que espera se queda
  esperando hasta el plazo de la prueba: falla por eso, no pasa en vacío.
- **El pool y `pg-pool` arman sus plazos con el `setTimeout` global**, que es lo que el reloj de la
  prueba reemplaza. Si un cambio de `pg` guardara su propia referencia al reloj, los plazos
  volverían a correr de verdad y la prueba se colgaría hasta su plazo (cada una espera el hecho de
  que el pool armó el suyo): nunca queda en verde en falso.
- **Existe la base `postgres` y el usuario de los recorridos puede entrar a ella.** Es la base de
  administración de las pruebas y de los recorridos (`ADMIN_DATABASE_URL`, ADR 0071), y el usuario
  no necesita ser superusuario. Si no existe o no puede entrar, la limpieza falla al conectar con
  el error de Postgres, antes de tocar nada.
- **Las limpiezas esperan detrás de otras en `pnpm test`.** Las pruebas de
  `e2e-limpieza.test.ts` y de `e2e-limpieza-carrera.test.ts` corren en hilos distintos de Vitest y
  comparten el candado del servidor: una limpieza puede esperar a las rondas de la otra. Es el costo
  del alcance del servidor; no se sube ningún plazo por eso (ADR 0042).

## Para las tareas que siguen

- Un recorrido o una prueba que cambie roles o permisos del servidor (`create role`, `drop role`,
  `grant`, `revoke`, `drop owned`) a la vez que otro toma el candado de servidor
  (`withServerLock`), con un nombre propio; o corre de a uno.
- Una prueba de un plazo del pool le da plazos que ningún reloj alcance y usa `controlDeadlines`:
  no un plazo corto con lo sano adentro. Si lo que prueba es qué plazo lleva una sentencia, se mira
  el plazo armado, no cuánto dura.
- `controlDeadlines` toma el plazo por su número: cada prueba usa números que ningún otro reloj de
  su archivo use (los de `pool.test.ts` son 3 000 001 y 6 000 002 ms).
- Quedan fuera de este ADR los otros ocho puntos de otro cambio.

## Cómo se comprobó

Ver el PR (y la entrada del registro interno): lo que se rompió a propósito y el rojo de cada
cosa, las pruebas de main contra este código y las veinte corridas con la máquina cargada.
