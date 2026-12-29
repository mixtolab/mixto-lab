# 0053. Limpieza de bases y roles de prueba huérfanos

Fecha: 2026-11-19. Estado: aceptada, revisada. Arreglo (limpieza tras otro cambio).
Lo marcado como propuesta no estaba pedido.

## Qué pasaba

Una corrida de pruebas que se corta a la mitad (Ctrl-C, un proceso muerto, una máquina que se
apaga) deja en el Postgres de prueba las bases `mixto_test_*` de sus archivos y los roles
`mixto_reader_*` que el almacén creó. Los roles son del servidor entero, no de una base: borrar la
base no se los lleva. Con el tiempo, el servidor de prueba junta cientos de ellos.

Limpiarlos parece fácil, pero todo está compartido. `pnpm test` corre varios paquetes a la vez y
Vitest varios archivos a la vez, todos contra el mismo servidor, y `mixto_reader_` es también el
prefijo de los roles de lectura de verdad de la app (ADR 0033). Borrar una base o un rol que otra
corrida está usando la rompe.

## Decisión

**Quién lleva la cuenta de qué está en uso es Postgres**, no un número de proceso ni el nombre de
la máquina. Un número de proceso se reusa, y las pruebas pueden correr en un contenedor distinto
del que tiene el Postgres: el número no dice nada de allá.

### Bases: un candado de sesión del dueño

- Cada proceso de pruebas abre una conexión propia a la base de administración (la de
  `TEST_DATABASE_URL`) y la mantiene mientras tenga bases (`test-database-owner.ts`).
- **Antes** de `create database`, toma en ella un candado de sesión por la base
  (`pg_try_advisory_lock`, con una llave que sale del nombre). Así no hay un instante en que la
  base exista sin dueño. Lo suelta después de borrarla.
- La limpieza (`test-database-cleanup.ts`), con **otra** conexión, borra una base solo si logra
  tomar su candado. Si el dueño murió, Postgres soltó el candado solo, en cualquier forma de morir.
  La limpieza nunca corre por la conexión de un dueño: un candado de sesión se puede volver a tomar
  desde la misma sesión, y borraría las bases vivas del propio proceso.
- Las bases nuevas llevan una marca en el nombre (`mixto_test_owned_<hora>_<aleatorio>`). Dicen
  que su dueño tomó el candado antes de crearlas. Las de antes de este cambio
  (`mixto_test_<hora>_<número>`) no tienen candado, y de ellas no se sabe si están en uso: **se
  borran solo si la hora de su nombre tiene más de 24 horas**, sin `force` y solo si nadie está
  conectado a ellas. Es un parche con fecha (ver "Cambios de la revisión"). Una base
  `mixto_test_*` con otro formato no se toca.

### Qué pasa si dos nombres caen en la misma llave

La llave son dos enteros de 32 bits (uno fijo, el otro sale de un hash del nombre), así que dos
nombres pueden coincidir. El error siempre queda del lado seguro:

- **La limpieza** no logra tomar la llave y se salta la base. Se queda sin borrar hasta que el otro
  nombre se suelte.
- **Quien crea** una base y no logra tomar la llave de un nombre nuevo (porque otro la tiene) usa
  `try` y no espera: elige otro nombre, hasta 5 veces. **Propuesta, un cambio sobre el encargo**,
  que decía `pg_advisory_lock`: esperar dejaría a un archivo de pruebas colgado hasta su plazo
  detrás de otro que no tiene nada que ver. Lo único que se pierde es un nombre.

### Roles: lo que el servidor sabe de sus permisos

Un rol `mixto_reader_*` está huérfano cuando no tiene ninguna fila suya en `pg_shdepend` (ni
permisos, ni dueño de nada, ni pertenencias) en ninguna base. La limpieza lo lee con una sola
consulta que junta `pg_roles` y `pg_shdepend`, así que ve el rol y sus filas con la misma foto del
catálogo, y lo borra con `drop role`. Si entre la lectura y el borrado el rol ganó permisos, el
propio servidor rechaza el borrado (`2BP01`) y la limpieza lo deja en paz. Solo los roles con ese
prefijo se tocan.

Esto vale mientras **todo el que crea un rol `mixto_reader_*` le da algo suyo en la misma
transacción, y nadie lo deja sin nada estando vivo**. El almacén ya lo hace (`prepare` crea el rol,
el esquema, el permiso de uso y, si hace falta, el de conexión en una transacción). Dos pruebas
rompían la regla, y se cambiaron (son pruebas cambiadas en `packages/platform/src/materialization/`,
una ruta sensible; no aflojan ninguna comprobación):

- `reader-pool.test.ts` creaba el rol pelado y se lo daba al pool. Un rol así tiene 0 filas en
  `pg_shdepend`, así que la limpieza de otro archivo de pruebas, corriendo a la vez, lo habría
  borrado en plena prueba. Ahora lo crea con su permiso de conexión, en una sola sentencia.
- `postgres.test.ts`, "vuelve a dar los permisos que pierde una restauración", le quita al rol sus
  permisos sobre el esquema a propósito y después vuelve a preparar el espacio. En medio, el rol
  queda sin nada suyo, porque el permiso de conexión viene de `public` y el almacén no lo da. Ahora
  la prueba le da explícitamente el permiso de conexión antes de quitar los otros, que no es lo que
  la prueba prueba.

Si un día alguien crea o deja un rol de ese prefijo sin nada suyo, la limpieza puede borrárselo.

### Una carrera de Postgres que hubo que cerrar

Medido: dos `drop role if exists` sobre el mismo rol a la vez, desde dos conexiones, hacen que el
segundo falle con `XX000 could not find tuple for role` (300 de 300 rondas), aunque el rol exista
solo una vez. Cuatro archivos de pruebas hacían `test.drop()` y después `drop role if exists` de
sus roles. En ese hueco el rol ya es huérfano, y la limpieza de otro archivo podía ganar el borrado
y hacer fallar el `afterAll` ajeno. Se cerró por tres lados:

1. **`drop()` borra los roles de lectura que tenían algo en su base**, justo después de borrarla.
   Los `drop role if exists` que siguen en esas pruebas ya no encuentran nada. (**Propuesta**: no
   estaba pedido, pero quita el origen de los roles huérfanos, no solo su limpieza.) Un rol que
   todavía tiene algo en otra base se queda (`2BP01`).
2. `dropRoleIfExists` aguanta la carrera: si falla con `XX000` y el rol ya no existe, cuenta como
   borrado. Lo usan `drop()` y la limpieza.
3. Entre dos limpiezas, cada rol se toma con su propio candado (`pg_try_advisory_lock`): una sola
   lo borra y las demás lo saltan.

### Una limpieza por proceso, sin fallar pruebas

Corre una vez por proceso y por servidor, antes de crear la primera base. Lo que ya no existe o
ganó algo nuevo se salta sin fallar (`drop ... if exists`, `2BP01`). Lo que no puede borrar se
anota como aviso en la salida de error; la limpieza es higiene, no una prueba. Solo se usa desde
`createTestDatabase`, por el mismo camino de `TEST_DATABASE_URL`, nunca contra la base de la app.

Tampoco espera sin tope por nadie: su sesión lleva `lock_timeout` de 1 s, y lo que otra sesión
tiene tomado se salta y queda para la limpieza siguiente (ver "Cambios de la revisión").

### Lo que se supone, y qué pasa si falla

- **Todos los procesos que comparten un servidor usan la misma base de administración**, porque los
  candados de sesión son por base. Si una corrida usa otra, la limpieza de la primera no vería sus
  candados. La limpieza lo detecta (reconoce las conexiones de los dueños por su nombre de
  aplicación, `mixto-test-owner`, que estén en otra base) y no toca bases. No lo detecta si el
  usuario no ve las conexiones de otros (sin superusuario). Lo peor que pasa: se borra una base de
  prueba viva y esa prueba falla con un error claro. Nunca se toca la base de la app.
- **La conexión del dueño se puede perder** (corte de red, un `pg_terminate_backend`). Entonces
  Postgres suelta sus candados. El dueño las vuelve a tomar al volver a usar la conexión
  (`ensureOwner`), y la conexión tiene `keepAlive` para que un corte entre contenedores se note. En
  el hueco, una limpieza ajena podría borrar una base viva: la prueba falla con un error claro; no
  se pierde ni se corrompe ningún dato de nadie, porque son bases de prueba.
- **Un rol de lectura sin ningún permiso en una base viva.** El almacén no lo deja así (el rol y
  sus permisos se crean en una transacción, y `dropWorkspace` borra el rol junto con el esquema),
  pero si alguien le quita el esquema a mano, el rol se ve huérfano. Si el servidor de prueba
  fuera también el de una app, y esa app preparara el espacio justo mientras corre una limpieza, su
  `alter role` fallaría y esa preparación devolvería `cannot_prepare`; la siguiente encontraría el
  rol ya borrado y lo crearía de nuevo. No se pierde ningún dato: el rol de lectura no guarda
  datos, solo permisos.

## Conexiones

La conexión del dueño es una más por proceso de pruebas con bases, y cuenta contra el tope del ADR
0045 (100 conexiones, 3 reservadas). Reemplaza a las que `create` y `drop` abrían un instante cada
vez, y se cierra cuando el proceso suelta su última base. La limpieza abre otra conexión durante
unos milisegundos, una vez por proceso. El pico medido con este cambio está en la tabla del ADR
0045.

## Para las tareas que siguen

- Todo código (de producto o de prueba) que cree un rol `mixto_reader_*` debe darle algo suyo en la
  misma transacción. Un rol pelado se ve como huérfano.
- Quien borre roles `mixto_reader_*` en una prueba debe usar `dropRoleIfExists` (de
  `@mixto/db/testing`), no un `drop role if exists` pelado: dos borrados a
  la vez fallan con `XX000`. Hoy `drop()` los borra antes y los que quedan en las pruebas no hacen
  nada.
- Las bases de prueba se crean con `createTestDatabase`, que toma el candado antes de crearlas. Una
  base `mixto_test_*` hecha a mano, sin candado, se ve como huérfana si su nombre lleva la marca
  `owned`, y si no la lleva se borra pasadas 24 horas. Si una prueba necesita una base propia, que
  use otro prefijo.
- Cuando ya no quede ninguna base de nombre viejo en ningún servidor de prueba (24 horas después de
  entrar este cambio), se quita la regla de las 24 horas y la expresión del formato viejo. Es un
  parche con fecha y necesita su issue (ver "Cambios de la revisión").

## Cambios de la revisión

Revisión en otra sesión, con Fable 5.2 y esfuerzo alto, el 2026-11-19, antes de entrar a main: el
PR toca dos pruebas de una ruta sensible (`packages/platform/src/materialization/`). Los arreglos
van en el PR "Arreglo, revisión", sobre la rama de la tarea. No se tocó
`test-database.ts`.

### Lo que se confirmó

- **Una base viva nunca se ve sin dueño.** Una sonda que no borra nada tomó, en bucle, el candado
  de cada base `mixto_test_owned_*` durante las 945 pruebas de `apps/web`: en 226 570 lecturas no
  hubo ninguna base que existiera con su candado libre. El candado se toma antes de `create
  database` y se suelta después de `drop database`.
- **Un rol vivo nunca se ve sin permisos.** El almacén crea el rol y le da el uso de su esquema en
  una sola transacción, y lo borra junto con el esquema en otra. Un vigía que no borra nada miró
  sin pausa los roles `mixto_reader_*` durante las pruebas de `@mixto/platform` (248) y de
  `apps/web` (945), anotando en qué base tenía permisos cada uno. Vio 150 roles sin ninguna fila
  en `pg_shdepend` (108 y 42), y los 150 con su base ya borrada: ninguno nació sin permisos ni se
  quedó sin ellos con su base viva. En otra pasada, ninguno volvió a tener permisos ni tuvo una
  sesión abierta. Con una limpieza ajena corriendo en bucle al lado (1942 y 6472 rondas), las
  dos suites pasan enteras.
- **Quien de verdad protege un rol con permisos es el servidor.** Aunque la limpieza intentara
  borrar todos los roles del prefijo, `drop role` rechaza (`2BP01`) al que tiene algo, y una
  transacción a medias que le está dando un permiso lo retiene hasta terminar. El filtro por
  `pg_shdepend` de la consulta evita el intento; no es lo que da la garantía.
- **Las dos pruebas de la ruta sensible no aflojan nada.** `reader-pool.test.ts` y
  `postgres.test.ts` solo le dan al rol el permiso de conexión que ya tenía por `public`. Ninguna
  prueba de esos archivos quita ese permiso ni depende de que falte.
- **Dos `drop role` a la vez y una limpieza que falla.** `dropRoleIfExists` solo aguanta el `XX000`
  si el rol ya no existe. Una limpieza que no puede conectar o que falla a medias deja un aviso y
  `createTestDatabase` sigue.
- **El pico de conexiones.** Tres corridas de `TURBO_FORCE=true pnpm test` con los arreglos de la
  revisión, las tres en verde: pico de 48, 58 y 58 conexiones de clientes, con 17 a 19 de dueños.
  Queda a 39 o más del límite de 97. La conexión de la limpieza se cierra antes de abrir la del
  dueño, así que no suma al pico.
- `poolMax` ya no está en `createTestDatabase`, y el ADR 0045 dice lo que cambió `dbfb65e`
  (contrastado con el commit).

### Graves, arreglados

Cada uno con una prueba en `test-database-cleanup.test.ts` que falla sin el arreglo. Dos ramas
nuevas no tienen prueba propia: el tope de tres esperas vencidas y el rechazo `55006` del
servidor (la prueba de la base vieja en uso pasa por la consulta previa, no por el rechazo).

1. **Ninguna prueba demostraba la condición de terminada.** "La corrida siguiente los borra" se
   probaba llamando a la limpieza a mano. Quitando la llamada a la limpieza de
   `createTestDatabase`, las 101 pruebas de `@mixto/db` seguían en verde. Prueba nueva: un proceso
   deja una base y un rol huérfanos y otro proceso, que solo crea su base y la borra (modo `next`
   del hijo de pruebas), los borra. Nadie llama a la limpieza por su cuenta.
2. **La limpieza podía quedarse esperando sin tope**, y con ella el archivo de pruebas que la
   llamó. Un rol `mixto_reader_*` sin permisos y la transacción abierta de otra sesión sobre él
   (`alter role`, o un `grant` sin terminar) dejaban al `drop role` de la limpieza esperando el
   candado mientras durara esa transacción, dentro de un `beforeAll` con plazo de 30 s. Ahora la
   sesión de la limpieza lleva `lock_timeout` de 1 s: lo que está tomado se salta (`55P03`) y
   queda para la siguiente. Después de tres esperas vencidas, esa limpieza deja de intentar, así
   que lo más que suma son unos 3 s. Si el plazo vence de más con la máquina cargada, lo único que
   pasa es que un huérfano espera a la limpieza siguiente.
3. **La regla de las 24 horas podía borrar una base en uso.** Una base de nombre viejo con más de
   24 horas se borraba con `force`, que corta las conexiones abiertas. Provocado: con una
   conexión abierta a ella, la base se borró y la conexión murió. Ahora esas bases se borran sin
   `force` y solo si nadie está conectado: la limpieza lo mira antes, y si alguien entra entre
   esa consulta y el borrado, el servidor lo rechaza (`55006`, después de esperar 5 s) y la base
   se queda. **Sigue siendo un parche con fecha:** una base vieja sin nadie conectado en ese
   instante se borra igual, porque de ella no hay candado que consultar. Lo robusto (el candado)
   ya vale para todas las bases nuevas. Se retira cuando no quede ninguna base de nombre viejo en
   ningún servidor de prueba, 24 horas después de que este cambio entre a main: issue por abrir.
4. **Una prueba fallaba cuando otra limpieza corría a la vez**, que es lo normal en `pnpm test`.
   "Si otra sesión tiene la llave del nombre…" creaba la base con la marca `owned` antes de
   tomar su candado. En ese hueco la limpieza de otro archivo la veía huérfana y la borraba: con
   una limpieza ajena en bucle falló 3 de 5 corridas. Ahora toma el candado antes de crear la
   base, como el dueño de verdad. Con el mismo bucle, 20 de 20 en verde.

### Grave sin código que arreglar: una afirmación del PR que no se reproduce en la punta

Por la tabla de la revisión cuenta como grave. El PR dice que sin mirar los permisos del rol fallan dos pruebas. Quitando de la consulta de
`cleanRoles` el filtro por `pg_shdepend`, las 16 pruebas del archivo pasan: el `2BP01` del
servidor hace que la limpieza se salte el rol. No hay nada que arreglar en el código, porque la
protección es la del servidor; el filtro no tiene una prueba propia y no la necesita. Las otras
dos mutaciones sí hacen fallar pruebas (6 sin la limpieza y 5 sin mirar el candado, contra las 7 y
6 que dice el PR).

### Menores, sin arreglar aquí

- El informe de la limpieza cuenta como borrada una base que su dueño borró entre la lectura y el
  candado (el `drop … if exists` no hizo nada). Solo afecta al informe.
- Cuando la conexión del dueño se pierde, los candados se vuelven a tomar recién al usarla de
  nuevo, que puede ser al final del archivo. Reconectar apenas se nota el corte achicaría el hueco
  que este ADR ya declara.
- Nueve lugares de las pruebas siguen con `drop role if exists` pelado después de `drop()`, contra
  lo que este ADR pide en "Para las tareas que siguen". Hoy no hacen nada, porque `drop()` ya
  borró el rol.
- Borrar una base huérfana toma unos 110 ms (60 bases, 6,7 s), dentro del `beforeAll` de quien
  llama. Con unas 250 acumuladas vencería el plazo de 30 s. Hoy ningún servidor de prueba tiene
  restos.
- En el ADR 0045, las dos filas nuevas de la tabla de la revisión quedaron fuera de la tabla, sin
  la sangría de su lista, y el párrafo siguiente perdió la suya.

## Cambios

### 2026-11-20: se quitó la regla de las 24 horas y el nombre viejo

Lo decidido arriba no cambia. Se quitó de `test-database-cleanup.ts`:

- La regla de las 24 horas (`LEGACY_MAX_AGE_MS`) y toda lectura de la hora del nombre.
- La expresión del formato viejo (`mixto_test_<hora>_<número>`), el borrado sin `force` para esas
  bases y la opción `now` de `cleanOrphanTestResources`, que solo servía para medir esa edad.

**Por qué ya se puede.** El cambio al candado entró a main el 19-nov-2026, y el plazo que
este ADR fijó eran 24 horas. Desde entonces toda base nueva lleva la marca `owned` y su candado,
así que ninguna corrida con el código anterior puede estar viva.

**Qué pasa con una base de nombre viejo que aparezca.** La limpieza la ignora: no la borra, no la
cuenta como saltada y no falla por ella. Puede salir de un Postgres de prueba restaurado de una
copia vieja. Se quita a mano: `drop database "mixto_test_<hora>_<número>" with (force)`, solo
si se sabe que nadie la usa.

### Para las tareas que siguen (de este cambio)

- Una base `mixto_test_*` sin la marca `owned` no es de esta limpieza. No se vuelve a añadir una
  regla de tiempo: si hace falta otro formato, tiene que traer su candado.
