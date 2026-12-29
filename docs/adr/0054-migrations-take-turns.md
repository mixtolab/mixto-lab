# 0054. El turno de las migraciones

Fecha: 2026-11-19. Estado: aceptada, revisada. Arreglo (N4). Lo marcado como
propuesta no estaba pedido.

## Qué pasaba

`packages/db/src/migrate.ts` ordenaba a las instancias que migran con un candado suelto de la base
y número fijo (`pg_advisory_lock(7216530914)`). Ese candado lo puede tomar cualquier sesión de la
base, también la consulta de una persona por el almacén de materialización (ADR 0033). Mientras lo
tiene, una instancia que arranca espera. A través de un intermediario de conexiones en modo
transacción, lo puede tener lo que dure la conexión del intermediario.

## Decisión

1. **El turno es un candado sobre el diario de las migraciones:**
   `lock table drizzle.__drizzle_migrations in exclusive mode`. Esa tabla ya existe, y en el
   esquema `drizzle` ningún otro rol tiene permisos: drizzle lo crea sin dar nada a nadie. Además,
   la comprobación del almacén (ADR 0033, `isolation.ts`) no abre sesiones si su rol de lectura
   tiene cualquier permiso, de lectura o de escritura, sobre una tabla fuera de su esquema, y eso
   incluye el diario. No suma tablas ni esquemas. Suma un índice al diario (punto 7), que va en
   los respaldos como cualquier otro.
   - Un rol sin uso del esquema no puede nombrar la tabla: `lock table`, `select … for update`,
     `insert`, `comment` y crear algo en el esquema fallan por permiso (42501).
   - Por su número interno sí alcanza funciones como `pg_relation_size(oid)`, que toman un
     candado liviano (`access share`) mientras corren y lo sueltan: al terminar la sentencia no le
     queda nada sobre el diario (hay prueba). Y aunque lo tuviera, `exclusive` no choca con ese
     candado ni con ninguna lectura del diario.
   - No se usa `access exclusive`, que sí choca con cualquier lectura.
2. **Todo va en una transacción de una conexión:** tomar el turno, leer la última migración
   anotada, aplicar las pendientes y anotarlas. Si la conexión se corta o el proceso muere a mitad,
   la base deshace todo y suelta el turno. No queda nada a medias ni nada tomado.
   - Por eso ya no se llama al `migrate` de drizzle, que abre su propia transacción y lee la última
     anotada antes de abrirla.
   - Se usa `readMigrationFiles` de drizzle con su misma regla: aplica la migración cuya fecha del
     diario de la carpeta pasa a la última anotada. El esquema, la tabla, las columnas y la huella
     son los mismos. Una base migrada antes sigue igual, y hay prueba.
   - Las sentencias pasan por drizzle, como antes, así que una falla llega con la misma forma.
3. **Sobre una base vacía, el diario se crea antes de tomarlo.** Se crea fuera de la
   transacción, con `if not exists`. Si dos instancias lo crean a la vez, una recibe un error de
   clave repetida (23505). Ese error sale solo cuando la otra creación ya se confirmó, así que al
   repetir el diario ya existe. Se repiten solo esas dos sentencias, hasta tres veces. El tres es
   un tope, no lo que lo hace andar: cada falla quiere decir que otra ya creó, así que alcanza con
   repetir una vez, sean cuantas sean las instancias (medido en la revisión).
   - _Nota del 2026-11-26 (ADR 0180):_ la lista de errores no alcanzaba: dos creaciones que se
     cruzan también pueden contestar 42710. Ya no se repite por código de error: si crear
     falla, se pregunta si el esquema o el diario ya están, y si están se sigue.
4. **La espera por el turno no tiene plazo.** `lock_timeout` y `statement_timeout` quedan en 0 solo
   para esa sentencia; las migraciones corren con los plazos que tenga la base. Quien tiene el turno
   solo puede ser otra instancia de la app, y si muere, el turno pasa.
5. **La base nota pronto que quien migra murió (propuesta).** Valen solo para la transacción
   (`set local`), porque la conexión es del pool de la app:
   - `client_connection_check_interval`, 5 s: la base revisa la conexión aunque una sentencia
     siga corriendo. Sin eso, un proceso muerto en medio de una sentencia larga tiene el turno
     hasta que la sentencia termina. Y si esa sentencia esperaba un candado de una tabla, las
     consultas de la app quedan en cola detrás de ella.
   - Señales de vida por la red (`tcp_keepalives_*`: 30 s, 10 s y 3 intentos), para una máquina
     que desaparece sin cerrar la conexión.
   - Donde la base no admite un ajuste (la revisión de la conexión no existe en todas las
     plataformas del servidor), se sigue sin él: no hace fallar la migración.
6. **Sigue pidiendo una conexión directa a Postgres**, por otra razón que antes: la base sabe que
   el proceso murió solo si la conexión es de ella con ese proceso. Con un intermediario en medio,
   la base ve al intermediario, que sigue vivo, y que la transacción se deshaga depende de él.
7. **El diario no admite la misma migración dos veces (de la revisión).** Con el turno tomado,
   `runMigrations` mira si el diario tiene un índice único sobre la fecha (`created_at`) y, si
   falta, lo crea (`__drizzle_migrations_created_at_once`). Es lo que cubre a quien migra sin
   tomar este turno: ver "Cambios de la revisión".
   - La fecha de cada migración es distinta: `scripts/check-migrations.mjs` exige que las del
     diario de la carpeta vayan estrictamente en orden, y la regla de drizzle ya se saltaría una
     repetida.
   - Se mira por la forma del índice y no por su nombre. Si no lo hay y el nombre está tomado por
     otra cosa, crear falla y no se aplica nada.
   - Sobre un diario que ya trae una migración anotada dos veces, crear el índice falla (23505) y
     la migración no avanza: no se sigue migrando sobre una base que ya se aplicó dos veces. Lo
     arregla quien opera, mirando qué se aplicó de más. Comparar las huellas es otro cambio.
   - El `migrate` de drizzle sigue andando sobre un diario con este índice: no lo mira.

## Lo que se supone

- **Nadie con la credencial de la app, ni un superusuario, toma el diario por fuera.** Si lo hace,
  las migraciones esperan hasta que lo suelte. Es quien opera la base.
- **El orden viejo y el nuevo no se excluyen entre sí**, y ya no hace falta suponer que no se
  cruzan. Una instancia con el número fijo y otra con el turno nuevo pueden encontrar pendiente
  la misma migración a la vez. La revisión lo midió y lo cerró con el índice del punto 7: una de
  las dos falla y la base deshace lo que hizo. No se vuelve a tomar el número fijo: eso abriría
  de nuevo otro cambio. Detalle en "Cambios de la revisión".
- **Quien tiene el turno está vivo y avanza, o está muerto.** Si queda vivo pero detenido, las que
  esperan siguen esperando: ver "Lo que queda" en "Cambios de la revisión".

## Lo que cuesta

- La regla de drizzle para saber qué falta queda repetida aquí, en unas líneas. Si una versión
  nueva de drizzle cambia su diario, hay que mirarlo al subirla. La prueba "deja el mismo diario
  que drizzle" lo avisa.
- Una migración que no puede correr dentro de una transacción (`create index concurrently`) sigue
  sin poder escribirse. Ya era así con drizzle, que también aplicaba todo en una transacción.
- Dos cosas no tienen prueba en el repo. Las señales de vida por la red, porque hace falta cortar
  la red sin cerrar la conexión (matar el proceso sí se prueba). Y seguir sin un ajuste que la base
  no admite, porque el Postgres de las pruebas los admite todos.

## Cómo se prueba

- `packages/platform/src/materialization/migration-order.test.ts`, la condición de terminada.
  Abre una sesión del almacén con el rol de lectura de un espacio, que toma el número fijo
  viejo. Después entra como ese rol con su clave, en una transacción de escritura, y prueba diez
  maneras de tomar el diario: todas fallan por permiso. Por su número llega al tamaño del diario, y
  al terminar no le queda ningún candado sobre él. Con todo eso tomado, `runMigrations`
  aplica una migración pendiente antes de 15 s. Con el `migrate.ts` de main, la misma prueba
  falla: la migración sigue esperando a los 15 s.
- `packages/db/src/migrate.test.ts`:
  - Con plazos cortos puestos en la base (`lock_timeout` 100 ms, `statement_timeout` 2 s), la
    segunda instancia espera su turno unos cinco segundos y termina, y la migración corre con los
    plazos de la base. Sin cada uno de los cuatro ajustes, la prueba falla.
  - Dos instancias, cada una con su pool, sobre una base vacía, de tres formas: sin nada en
    medio; con una tercera conexión que deja el esquema del diario a medio crear; y con el diario
    a medio crear. Las dos terminan, y cada migración queda anotada una vez. Sin el reintento,
    las tres fallan.
  - Se corta la conexión que tiene el turno (`pg_terminate_backend`) a mitad de una migración. No
    queda nada de lo que hizo, y la otra instancia, que esperaba, migra.
  - Se mata el proceso que migra (`SIGKILL`) a mitad de una sentencia de diez minutos, y la otra
    instancia migra en segundos. Sin la revisión de la conexión, la prueba vence a los 60 s.
  - Una base migrada con el `migrate` de drizzle y otra con el de aquí dejan el mismo diario, y
    cada uno sigue lo que dejó el otro.
  - De la revisión: la versión anterior (número fijo y `migrate` de drizzle) y la de aquí
    migran a la vez una base atrasada respecto de las dos, con una migración que solo cambia
    datos, en los dos órdenes. Las dos la aplican y quedan detenidas en una compuerta que suelta
    la prueba, así que no depende de tiempos. La de aquí termina, la vieja falla con 23505 y la
    migración queda aplicada y anotada una vez. Sin el índice, las dos terminan y queda dos veces.
  - De la revisión: el diario rechaza una fila repetida, correrlo otra vez no suma otro índice, y
    sobre un diario que ya trae una migración dos veces no se aplica nada.
- Siguen pasando las de antes: `schema.test.ts` (cuatro a la vez sobre el mismo pool) y
  `migration-0005.test.ts` (la forma del error de una migración que falla).

## Para las tareas que siguen

- **Comparar las huellas de las migraciones aplicadas:** va dentro de la misma transacción,
  después de tomar el turno, en `applyPending` de `packages/db/src/migrate.ts`. Ahí se leen todas
  las filas del diario y se comparan con `readMigrationFiles` antes de aplicar nada. Con el turno
  tomado, nadie anota en medio.
- Todo cambio a cómo se aplican las migraciones (`packages/db/src/migrate*`, ruta sensible) lee
  este ADR y el 0048. Si un día el turno cambia de forma con instalaciones ya andando, el índice
  del diario sigue impidiendo que una migración quede aplicada dos veces: mientras convivan
  versiones, una de las dos falla. Tomar además los dos turnos, el viejo y el nuevo, hace que la
  segunda espere en vez de fallar, y solo se puede si el viejo no lo alcanza una consulta.
- `apps/web/src/server/setup.ts` usa otro candado suelto de número fijo para el primer arranque.
  Va en un issue aparte (ver el ADR 0033).

## Cambios de la revisión (2026-11-19)

Revisó Fable 5.2, esfuerzo alto. Un hallazgo grave, arreglado con su prueba; lo demás se
reprodujo.

### El grave: una migración podía quedar aplicada dos veces

El PR dejaba como supuesto que la versión anterior y esta no migran a la vez. Lo que se
buscó y lo que se midió, contra Postgres de verdad:

- **Quién migra y cuándo.** La app no migra sola al arrancar en ningún modo: `runMigrations` lo
  llama solo `packages/db/src/cli/migrate.ts`. En modo servidor lo corre el servicio `migrate` del
  compose, uno por instalación, con la app detenida (ADR 0016): ahí dos versiones no se cruzan.
  En serverless y en la instalación a mano lo corre quien publica, "desde el proceso de
  publicación o desde tu máquina" (`docs/deployment/serverless.md`), y `docs/installation.md`
  promete que es seguro correrlo a la vez. Nada del producto impide que dos publicaciones, una de
  cada versión, migren juntas la misma base. Hoy no hay ninguna instalación (el registro interno; la
  prueba en una plataforma real sigue pendiente, ADR 0017), pero nada impide crear una desde un
  commit anterior a este. Con una regla que dice que lo que pasa si un supuesto falla nunca es
  corromper datos, no alcanza con que hoy no haya instalaciones.
- **El caso.** Una base migrada por la versión vieja y una migración pendiente que solo inserta
  una fila. Con el PR como estaba, en los dos órdenes (la nueva primero y la vieja primero) las
  dos terminan bien, la fila queda dos veces y la migración queda dos veces en el diario. La
  vieja lee el diario antes de abrir su transacción y sin candado sobre él; `exclusive` deja leer.
- **`access exclusive` no alcanza.** Cierra solo "la nueva primero": la lectura del diario de la
  vieja espera a que la nueva termine. Con "la vieja primero" la vieja ya leyó, no tiene nada
  tomado sobre el diario hasta que anota, y la nueva toma el turno igual: queda dos veces. Además
  choca con cualquier lectura del diario, como la del respaldo. Se dejó `exclusive`.
- **El cierre.** El índice único del punto 7. En las dos versiones, las sentencias de una
  migración y su fila del diario van en la misma transacción. La que llega segunda a anotar
  espera el candado del diario, y cuando la otra confirma, la base la rechaza (23505) y deshace
  todo lo que hizo. No depende de quién parte primero ni de cuánto tarda cada una.
- **Otros órdenes, medidos con el índice.** Si las dos tocan las mismas filas, una espera a la
  otra y la base corta a una (23505 o interbloqueo, 40P01): queda una vez. Si la vieja ya anotó
  sin confirmar, la nueva espera el turno y no encuentra nada pendiente. Sobre una base vacía,
  diez corridas de las dos a la vez: siempre termina una y falla la otra (42P07, 40P01 o 23505),
  y el diario queda con cada migración una vez.
- **Lo que cuesta.** Cuando se cruzan, la que pierde falla en vez de esperar; correrla otra vez
  no encuentra nada pendiente. Y el diario ya no es idéntico al que crea drizzle: tiene un índice
  más.

### Lo que se reprodujo

- Las afirmaciones del PR, con el cambio puesto y quitado: con el `migrate.ts` de main la prueba
  del rol queda esperando a los 15 s; con un solo intento fallan las tres de la base vacía (tres
  corridas); sin cada uno de los cuatro ajustes de la espera falla la prueba de los plazos; sin
  la revisión de la conexión la del proceso muerto vence a los 60 s.
- **El reintento de crear el diario no depende de la cuenta.** Doce instancias detenidas en la
  creación del esquema, doce en la del diario y doce sin nada en medio, con el tope bajado a dos
  intentos: 21 rondas, ninguna falla.
- **El rol de lectura no toma el turno.** Entrando con su clave, además de las diez maneras de la
  prueba: `vacuum`, `analyze`, `vacuum full` y `cluster` de toda la base, `reindex`, y por
  número las funciones de tamaño, de la secuencia y de los índices (`brin_summarize_new_values`,
  que toma un candado sobre la tabla antes de revisar nada y lo suelta al fallar), entre otras:
  cincuenta maneras más. Ninguna le deja un candado sobre el diario ni sobre sus índices. Con el
  rol repitiendo esas funciones sin parar, una migración pendiente se aplicó en 9 ms.
- La sección del intermediario del ADR 0033 dice lo que hace el código. El turno vive dentro de
  una transacción y sus ajustes son `set local`: a través de un intermediario en modo
  transacción no queda nada tomado en una conexión que pase a otro.
- `test-database.ts` conserva lo de otro cambio (el candado de sesión del dueño y la limpieza de
  huérfanos) y lo de este PR.

### Lo que queda

- **Viva pero detenida.** Si el proceso que tiene el turno queda detenido sin morir (medido con
  `SIGSTOP`), la conexión sigue abierta, la base no nota nada y las que esperan siguen esperando:
  a los 40 s seguían. Las saca quien opera, cortando esa conexión (`pg_terminate_backend`), y
  entonces migran. Ya era así con el número fijo. El rol de lectura no lo puede causar.
  Propuesta, sin hacer: un plazo de transacción ociosa (`idle_in_transaction_session_timeout`)
  solo para la transacción que migra, que corta a quien se detuvo entre dos sentencias.
- **Una secuencia sí queda tomada por número.** `nextval` sobre el número de cualquier secuencia
  toma un candado (`row exclusive`) antes de revisar el permiso. Entrando con la clave del rol y
  atajando el error con un punto de guardado, le dura lo que su transacción (medido). No traba el
  turno ni anotar en el diario; haría esperar a una migración que cambie o borre esa secuencia.
  Por la sesión del almacén no le queda nada (medido en Postgres 16.16): la consulta falla, su
  transacción termina y el candado se suelta. No se midió en Postgres 17, donde la vista
  `pg_sequences` cambió; ahí, a lo más, duraría lo que el plazo de la consulta. Es del ADR 0033,
  no de este.
- Un plazo de transacción puesto en la base (`transaction_timeout`, desde Postgres 17) corta
  también la espera por el turno: la migración falla sin aplicar nada.
