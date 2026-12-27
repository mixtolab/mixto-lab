# 0180. Crear el diario de las migraciones se decide por lo que quedó

Fecha: 2026-11-26. Estado: aceptada, revisada. Arreglo. La regla vive en
`packages/db/src/migrate-create.ts` (`createUnlessPresent`), y la usan `ensureJournal` en
`packages/db/src/migrate.ts` y `createStoreTables` en
`packages/platform/src/materialization/postgres.ts`. Las dos son rutas sensibles (las migraciones
y su candado; el almacén con rol aislado). Suma una nota al ADR 0054, punto 3.

## Qué pasaba

Sobre una base vacía, `runMigrations` crea el esquema `drizzle` y el diario
(`drizzle.__drizzle_migrations`) antes de tomar el turno, con `if not exists` (ADR 0054, punto 3).
Si otra instancia los crea a la vez, la base contesta con un error a la que llega segunda. El
código repetía la sentencia solo si el error era 23505, 42P06 o 42P07. A veces llega otro:
`type "__drizzle_migrations" already exists` (42710), y esa instancia no arrancaba. Lo vio la
prueba «varias instancias pueden migrar a la vez sobre una base vacía» con la máquina cargada.

**Por qué sale 42710.** Crear una tabla mira primero si su nombre está tomado y después si lo está
el de su tipo de fila. Si la otra creación se confirma justo entre las dos miradas, la primera
pasa y la segunda choca. El hueco dura lo que tarda el servidor entre dos búsquedas en su caché:
con la máquina libre casi nunca cae ahí, con la máquina cargada sí. Qué error llega depende de en
qué paso de la creación alcanza a una la otra: 23505 si la espera en un índice del catálogo, 42P07
si ve la tabla, 42710 si ve el tipo y no la tabla, 42P06 si ve el esquema.

## Decisión

1. **Se decide por lo que quedó y no por el código del error.** Si crear el esquema o el diario
   falla, se pregunta a la base si ya está (`to_regnamespace`, `to_regclass`, en una sentencia
   nueva). Si está, lo creó otra instancia y se sigue. Si no está, la falla es otra y se devuelve
   tal cual. Ya no hay lista de códigos ni intentos.
2. **Por qué basta.** Cada sentencia va sola, fuera de transacción: crea todo (la tabla, su tipo,
   su secuencia, su índice) o nada. Y la base contesta con uno de esos errores solo cuando la otra
   creación ya se confirmó: si la otra todavía no confirma, la propia espera en el índice del
   catálogo; si la otra se deshace, la propia sigue sin error. Así, cuando se pregunta, lo de la
   otra ya se ve, entero. El estado final es el mismo que si una hubiera creado y la otra hubiera
   encontrado el diario hecho, que es lo que pasa cuando no se cruzan.
3. **Por qué no un candado antes de crear.** El issue proponía que crear el diario no pudiera correr
   en dos sesiones a la vez. El turno es un candado sobre el diario, y sobre una base vacía el
   diario no existe: no hay nada que tomar. Lo único que se puede tomar sin que exista nada es un
   candado suelto de la base (`pg_advisory_lock`), y ese lo puede tomar cualquier sesión: es otro
   cambio, que el ADR 0054 cerró. La base ya ordena las dos creaciones (la segunda espera a la primera
   en el índice del catálogo); lo que faltaba es que la segunda no fallara.
4. **Lo mismo en el almacén (pedido por el equipo en la revisión del PR).** `createStoreTables` crea el
   esquema `mixto_data_load` y las tres tablas con que se ordenan las instancias (`mixto_lock`,
   `mixto_gone`, `mixto_retired`) la primera vez que se usa el almacén, fuera de todo candado: los
   candados viven en una de esas tablas. Tenía la misma lista de errores y la misma falla. Usa
   ahora la misma regla.
5. **Un solo lugar.** `createUnlessPresent(db, sentencia, { schema } | { relation })` está en
   `@mixto/db` y se exporta desde su índice. `@mixto/platform` ya dependía de `@mixto/db`, así que
   no cambia la dirección de las dependencias ni ningún `package.json`. Recibe cualquier cosa con
   `query(texto, valores)`: la conexión de `migrate.ts` y el pool del almacén. Solo sirve fuera de
   una transacción: dentro, el error ya la deshizo y preguntar falla (y entonces devuelve el error).
6. **Por qué no sumar 42710 a la lista.** Funcionaría hoy por la misma razón del punto 2, pero la
   lista depende de qué pasos tiene la creación por dentro, y eso cambia con la versión del
   servidor y con la forma de la tabla. Mirar lo que quedó no depende de eso.

## Lo que se supone

- **Que después de un error de creación lo de la otra ya se ve.** Es lo del punto 2, y la prueba
  nueva lo comprueba en el caso del 42710. Si fallara, se devuelve el error: la instancia no
  arranca y no aplicó nada, igual que antes de este cambio. La siguiente vez migra. No se pierde
  ni se corrompe nada.
- **Que lo que está con ese nombre es el diario.** Igual que `if not exists`, que tampoco mira la
  forma. Si es otra cosa (un tipo compuesto con ese nombre, por ejemplo), tomar el turno falla
  después y no se aplica nada.

## Lo que cambia para quien opera

Nada que instalar ni configurar. Un caso cambia de resultado: si el esquema o el diario ya están y
crear falla por otra razón, como un rol sin permiso de crear esquemas en la base (42501), antes la
migración fallaba ahí y ahora sigue. Lo que decide después es el turno y las migraciones, con los
permisos que tenga el rol.

## Las otras creaciones del repo

Se buscó con `git grep -niE "if not exists" -- ':!**/drizzle/**' ':!docs/**'` y con
`git grep -nE "42P07|42P06|42710|CREATE_RACE"`. Fuera de pruebas, solo quedan, en
`materialization/postgres.ts`:

- `create schema if not exists` del esquema de una conexión, al prepararla (`prepare`) y al pasar
  una tabla del formato anterior (`moveLegacyTable`). Las dos van en una transacción con el
  candado de esa conexión tomado, y nadie más crea ese esquema: no se cruzan.
- `create schema if not exists "mixto_data_load"` al preparar, dentro de la transacción con el
  candado de todo el almacén. Antes de esa transacción ya corrió `createStoreTables`, que lo dejó
  creado, así que `if not exists` no hace nada. Solo se cruzaría si alguien lo borra justo entre
  medio; entonces falla esa preparación sin cambiar nada (la transacción se deshace), y la
  siguiente vuelve a crear todo. No usa la regla porque dentro de una transacción no sirve.

Las demás están en pruebas y en el mundo de los recorridos de carga
(`apps/web/e2e/carga/world.ts`), que arma sus tablas una sola vez antes de lanzar las instancias.

## Cómo se prueba

En `packages/db/src/migrate.test.ts`:

- «una instancia que crea el diario mientras otra lo confirma entre medio termina bien y deja lo
  mismo que si migrara sola». Provoca el 42710 sin depender de la carga. Una conexión de la prueba
  crea el diario sin confirmar; otra toma `pg_type` entero (`lock table … in access exclusive
  mode`). La instancia, con su única conexión preparada para no necesitar `pg_type` antes de
  tiempo, empieza a crear el diario y se queda esperando `pg_type` justo después de mirar el nombre
  de la tabla. La prueba lo sabe porque la ve esperar `pg_type` con su secuencia ya creada, y lo
  mira desde otra base. Entonces confirma la otra creación y suelta `pg_type`. La instancia termina,
  cada migración queda anotada una vez, y el esquema `drizzle` (relaciones, columnas e índices) es
  el mismo que el de una base migrada sola.
- «si crear el diario falla y el diario no está, la falla llega y no se aplica nada». Con un tipo
  `drizzle.__drizzle_migrations` que no es una tabla, crear el diario falla con 42710 y no hay
  diario: la falla llega y no se aplica ninguna migración. Fija una conducta que ya estaba.
- En `packages/platform/src/materialization/store-tables.test.ts`, «una instancia que crea las
  tablas mientras otra las confirma entre medio sigue y deja las de la otra». El mismo freno sobre
  `pg_type`, con la tabla de los candados. La instancia hace primero lo mismo una vez (para que su
  única conexión ya conozca lo que busca) y se le borran las tablas. La prueba mira que la creación
  chocó con 42710 (las respuestas de `query`, con un espía), que quedaron las tres tablas y que la
  de los candados es la de la otra.
- Siguen las de antes: las tres formas de partir a la vez sobre una base vacía (`migrate.test.ts`)
  y las cuatro instancias a la vez de `schema.test.ts`.

Las corridas, con su comando y resultado, están en el PR y en la bitácora de F2.

## Para las tareas que siguen

- La prueba del 42710 depende de en qué orden busca el servidor al crear una tabla. Si una versión
  nueva de Postgres cambia ese orden, la prueba no se queda verde sin probar nada: falla diciendo
  que la instancia nunca llegó al hueco. Hay que volver a buscar dónde frenarla.
- Lo que se cree de ahora en adelante fuera de un candado y de una transacción, con
  `if not exists`, pasa por `createUnlessPresent`. Dentro de una transacción no sirve: ahí hace
  falta un candado que ordene a quienes crean.

## Cambios de la revisión

Revisión propia (27-nov-2026). Sin graves: no cambia el código.

- **La condición de terminada.** Con el `migrate.ts` de main, la prueba nueva da rojo con
  `type "__drizzle_migrations" already exists`; con el `postgres.ts` de main, la del almacén da
  rojo en «terminó». Con el arreglo, las dos 5 de 5 seguidas. `@mixto/db` 312 de 312 y
  `@mixto/platform` 995 de 995.
- **El hueco es el de verdad.** Mirando los candados desde fuera: la instancia espera `pg_type` con
  su secuencia ya creada, y al soltarlo contesta 42710. Igual en Postgres 16 y en 17. Sin el freno
  sobre `pg_type`, la instancia espera en el índice de `pg_type` a que la otra confirme y recibe
  23505: es lo del punto 2.
- **Si la otra se deshace**, la propia crea el diario sin error. Su secuencia queda como
  `__drizzle_migrations_id_seq1`, porque eligió el nombre cuando el de la otra todavía estaba
  tomado. Ya pasaba antes de este cambio, y nada depende de ese nombre.
- **Errores que no son la carrera.** Un tipo compuesto, una vista o una tabla de otra forma con el
  nombre del diario: falla después (no se puede tomar el turno, crear el índice o leer
  `created_at`) y no se aplica nada, igual que antes. Un tipo enumerado: la falla llega al crear
  (la prueba de guarda). Una base de solo lectura ya migrada: antes fallaba al crear el esquema
  (25006); ahora arranca, porque tomar el turno se admite en una transacción de solo lectura. Si
  hubiera migraciones pendientes, la primera falla y no se aplica nada. Es el caso de «Lo que
  cambia para quien opera», con otro ejemplo.
- **El candado.** Un `pg_advisory_lock` de sesión ordenaría a quienes crean, pero con un número
  fijo que cualquier sesión puede tomar, y no ordena a una versión anterior que cree el
  diario a su manera. No es más simple que decidir por lo que quedó, que no supone nada de eso.
- **Lo que el grep dejó fuera.** Se buscaron también las creaciones sin `if not exists`, fuera de
  migraciones y pruebas: el índice único del diario va dentro del turno; la tabla de paso del
  almacén lleva un nombre nuevo por carga; los datos de referencia crean su esquema en una
  transacción y fallan a propósito si ya existe. Ninguna corre a la vez que otra igual.

## Nota del 27-nov-2026: el freno de las pruebas (ADR 0188)

Lo que dice «Cómo se prueba» sobre el freno ya no es así. Tomar `pg_type` entero obligaba a
calentar la conexión de la instancia. Si su caché del catálogo se vaciaba, porque otras sesiones
del mismo Postgres hacían mucho DDL, la instancia se quedaba esperando antes del hueco: la del
diario vencía y la del almacén recibía 42P07. Ahora las dos pruebas usan `raceInTheGap`
(`@mixto/db/testing`). El freno deja leer `pg_type` y no deja escribirlo, no hace falta calentar,
y la prueba falla si la instancia no chocó con 42710. Lo del punto 2 y lo que se supone siguen
igual. Ver el ADR 0188.
