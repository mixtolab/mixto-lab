# 0033. Almacén de materialización con rol aislado

Fecha: 2026-11-18. Estado: propuesta del constructor, revisada (ver "Cambios de la revisión").
Tarea 16 de F1. Lo marcado como propuesta no estaba pedido.

> **Nota (ADR 0064).** El almacén ya no es por espacio sino por conexión: un esquema
> `mixto_data_c_<conexión>` y un rol por cada conexión, y el contrato recibe la conexión
> (`StoreOwner`). `dropWorkspace` se reemplazó por `dropConnection`, y la tabla de nombres de
> abajo es la del formato anterior, que el almacén convierte solo. Lo demás (la credencial
> aislada, su clave, el aislamiento comprobado) sigue igual.

Lo pedido: el lugar donde se copian los datos que no viven en una fuente SQL (un archivo, una
planilla, una API), para consultarlos con SQL. Lo usan la tarea 17 (un archivo de un millón de
filas que se consulta con SQL) y después la 22 y la 23. Corre con un rol de base aislado. Queda
terminada cuando una prueba demuestra que el rol no puede leer las tablas de configuración.
Tiene que andar en modo servidor y en serverless, sin un proveedor fijo.

## Decisión

### Un contrato, una implementación en la base de la app

`MaterializationStore` (`packages/platform/src/materialization/types.ts`) es un adaptador más,
como la caché y los archivos (ADR 0012): su contrato, una implementación y una suite de
conformidad (`describeMaterializationStoreConformance`, en `@mixto/platform/testing`). La
implementación de hoy vive en la misma base Postgres de la app: no suma un servicio, anda igual
en los dos modos y no ata a un proveedor. Un motor analítico embebido queda como segunda
implementación posible, sin tocar a quien usa el almacén.

El contrato tiene dos caminos con credenciales distintas:

- **Escribir** (`replaceTable`, `dropTable`, `dropWorkspace`): la app, con su propia credencial.
  Los nombres los revisa ella y los valores viajan aparte del texto de la sentencia.
- **Leer** (`openSession`): una credencial aislada por espacio. Por ahí corre el SQL que escribe
  una persona, así que la credencial es la garantía.

### El rol de lectura: uno por espacio, con su propia entrada

Primero se probó lo más simple, `SET ROLE` a un rol sin permisos sobre la conexión de la app, y
no sirve: una consulta puede deshacerlo dentro de la misma sentencia.
`select set_config('role', 'none', true), query_to_xml('select * from <tabla de configuración>', …)`
devolvió la tabla. Una conexión que entró con otro usuario no tiene a qué volver: ese mismo
intento, `set role`, `set session authorization` y `pg_read_file` fallaron todos por permiso.

Por eso cada espacio tiene un rol de base que entra con su propia clave (`LOGIN`), y un esquema
propio:

| Qué                       | Nombre                                               |
| ------------------------- | ---------------------------------------------------- |
| Las tablas del espacio    | `mixto_data_<identificador del espacio sin guiones>` |
| Donde se arman las cargas | `mixto_data_load` (el rol no lo ve)                  |
| Con qué se ordena la app  | `mixto_data_load.mixto_lock` (el rol no la alcanza)  |
| El rol de lectura         | `mixto_reader_<24 hex de sha256(base, espacio)>`     |

El nombre del rol lleva la base porque los roles son de todo el servidor: una copia restaurada
al lado, o las bases de prueba, no se pisan. El rol es `NOSUPERUSER NOCREATEDB NOCREATEROLE
NOINHERIT NOREPLICATION NOBYPASSRLS`, con `default_transaction_read_only = on`. Solo tiene
`USAGE` en su esquema y `SELECT` en sus tablas.

Uno por espacio (propuesta: el plan pedía "un rol aislado"). Con uno solo para todos, una
consulta de un espacio leería las tablas de otro. F6 suma varios espacios por instalación "sin
que nada se cruce", y esto ya lo cumple.

### La clave del rol

No se guarda en ningún lado. Se deriva de `AUTH_SECRET`:
`HMAC-SHA256(sha256("mixto/materialization-role/v1:" + AUTH_SECRET), "password\0" + rol)`. Va a
la base ya convertida en su verificador SCRAM-SHA-256 (`scram.ts`), así la clave no aparece en
el texto de `CREATE ROLE` ni en el registro del servidor. No hay variables nuevas.

Si al conectar la base rechaza la clave (`28P01` o `28000`), el almacén prepara el espacio de
nuevo y lo intenta una vez más. Eso cubre una base restaurada en otro servidor, un rol borrado a
mano o `AUTH_SECRET` cambiado.

### Preparar y comprobar, y si algo no calza, no abrir

La app prepara el lugar de un espacio la primera vez que lo usa y de nuevo cada hora (`prepare`
en `postgres.ts`). Crea o pone al día el rol y su clave, crea los esquemas y da los permisos. Lo
hace en una transacción, y para que dos instancias no choquen cada una toma primero una fila de
la tabla `mixto_data_load.mixto_lock` (`select … for update`): una por espacio y otra para todo
el almacén. Se puede repetir sin cambiar nada.

No se usan los candados sueltos de la base (`pg_advisory_lock`) para esto. Esos los puede tomar
cualquiera que se conecte, también la consulta de una persona, y además se ven en `pg_locks`
mientras la app los tiene. Una fila de una tabla que el rol de lectura no alcanza no se puede
tomar desde una consulta. Los otros cuidados:

- cada espera de la app por una fila o una tabla tiene un plazo (`lock_timeout`, 30 segundos);
- la sesión suelta todo lo que la consulta haya dejado en la conexión, también los candados
  sueltos que haya tomado (`discard all`), antes de devolverla al pool.

Después comprueba en la base que el rol está aislado (`isolation.ts`), preguntando por sus
permisos efectivos con `has_*_privilege`. Así cuenta también lo dado a todos (`PUBLIC`), lo
dado por columna y lo heredado. Es un problema:

- un atributo de más;
- ser miembro de otro rol (por ejemplo `pg_read_all_data`);
- ser dueño de algo;
- poder leer cualquier tabla, vista o secuencia fuera de su esquema, o escribir en las suyas;
- poder crear en un esquema o en la base;
- usar el esquema de otro espacio o el de las cargas;
- poder ejecutar una función `SECURITY DEFINER` fuera del catálogo;
- tener `lo_compat_privileges` encendido.

Si hay algún problema, el almacén no abre sesiones. La razón va al registro de quien opera, y
la respuesta dice `config_invalid` con `reason: "store_not_isolated"`. Sin permiso para crear
roles, dice `reason: "store_unavailable"` con `problem: "cannot_create_roles"`. El resto de la
app sigue andando.

La credencial de la app necesita `CREATEROLE` o ser superusuario. En modo servidor el usuario de
la base ya es superusuario, y los Postgres administrados suelen dar `CREATEROLE` al usuario
principal. Quedó escrito en `docs/instalacion.md` y en `docs/despliegue/serverless.md`.

**Abierto, para el equipo.** La comprobación solo se corrió contra el Postgres 16 de siempre (la
imagen oficial, la misma del CI). Un Postgres administrado que trae objetos propios legibles
por todos, funciones `SECURITY DEFINER` de ayuda o `CREATE` sobre `public` dejaría el almacén
siempre "no aislado", y la app no lo puede arreglar sola. No se puede comprobar ningún proveedor
desde aquí. Si pasa, el registro lo dice: `materialization.store_not_isolated` trae la lista de
problemas, cada uno con su clase (`kind`) y el objeto (`object`). Quien opera puede quitar ese
permiso, o se decide qué objetos de ese proveedor se aceptan. Hoy ya se dejan de lado los
objetos que vienen con una extensión instalada.

### Cargar: armar aparte y cambiar de una vez

`replaceTable` hace lo siguiente:

1. Crea una tabla en `mixto_data_load` y la llena por tandas de 5000 filas u 8 MB: un arreglo
   de textos por columna, con `unnest` y la conversión de cada tipo en la base.
2. La analiza.
3. En una transacción corta la mueve al esquema del espacio, borra la anterior, le pone el
   nombre y le da `SELECT` al rol.

Quien consulta ve la tabla anterior o la nueva, nunca una a medias. Si la carga falla, se
cancela o se pasa de `maxRows`, la anterior queda y la tabla a medias se borra. Una que quedó
de un proceso caído se borra a las 24 horas. El cambio espera a lo más 30 segundos a que
terminen las consultas que leen la tabla anterior.

Cada valor se comprueba con `isCommonValue` antes de mandarlo. Si un valor no tiene su forma,
la falla es de quien entrega las filas: sale como `internal`, sin el valor. Si tiene la forma
pero no cabe (un entero de más de 64 bits, un texto con el carácter nulo), la falla es de
`configuration`: se arregla eligiendo otro tipo.

| Tipo común | En el almacén                                    |
| ---------- | ------------------------------------------------ |
| `text`     | `text`                                           |
| `integer`  | `bigint`                                         |
| `decimal`  | `numeric`                                        |
| `float`    | `double precision`                               |
| `boolean`  | `boolean`                                        |
| `date`     | `date`                                           |
| `datetime` | `timestamp with time zone` o `without time zone` |
| `time`     | `time without time zone`                         |
| `json`     | `jsonb`                                          |
| `binary`   | `bytea`                                          |

Una columna de fechas y horas toma la forma de su primer valor no vacío (ADR 0022): instante si
termina en `Z`, sin zona si no. Mezclar las dos es un error de `configuration`. Si la columna
viene vacía en las primeras miles de filas y después llegan instantes, se cambia sin perder
nada, porque hasta ahí estaba toda vacía. Fechas y horas guardan hasta el microsegundo; lo más
fino se redondea.

Nombres: se guardan tal cual y se citan siempre. No se aceptan:

- vacíos o de más de 63 bytes (la base los recortaría sin avisar);
- con caracteres de control;
- repetidos en una tabla;
- tablas que empiezan con `pg_` (el catálogo se busca antes);
- columnas con el nombre de una columna de sistema (`xmin`, `ctid`, …).

Hasta 1000 columnas.

### Leer: una sesión con la forma de un conector SQL

`openSession(espacio)` entrega algo con `introspect`, `execute` y `close`, como la sesión de un
conector de la familia SQL. `executeQuery` de `@mixto/query` la usa igual (hay una prueba). Cada
consulta corre en `begin read only`, que fija con `set local`:

- el plazo de cada sentencia y el de la transacción abierta sin hacer nada;
- `search_path` en el esquema del espacio, así se escribe `select … from ventas`;
- `TimeZone` UTC, `DateStyle` ISO y `bytea_output` hex;
- `extra_float_digits` y `cursor_tuple_fraction`.

Nada se fija al conectar. Por eso anda a través de un intermediario de conexiones en modo
transacción (serverless).

La consulta va dentro de un cursor de la base: `declare "mixto_read" no scroll cursor for
<consulta>`, mandada siempre como sentencia preparada. Con eso:

- solo puede ser una lectura (`select`, `with`, `values`, `table`). Lo demás ni siquiera
  corre: `set`, `do`, `commit`, `prepare`, `listen`, `lock`, `explain`, `copy`. El motor ya
  pedía eso con su filtro; aquí lo exige la base;
- no puede traer dos sentencias, ni con valores ni sin ellos;
- la transacción siempre la termina la sesión, nunca la consulta.

El resultado se pide por tandas (`fetch`) y se convierte con la misma tabla de tipos del
conector de Postgres (ADR 0026). Antes de cada tanda la sesión fija de nuevo el plazo, con el
tiempo que queda. Hace falta: la base cuenta el plazo otra vez en cada tanda, con el valor que
tenga en ese momento, y una consulta lo puede cambiar (`set_config('statement_timeout', '0',
true)`). Así ninguna tanda corre sin plazo. El catálogo lista solo las tablas del espacio, con
camino `[tabla]`.

Declara `catalog`, `streaming` y `read_only_session`, sin `cancel` ni `estimate`. Cancelar
suelta la conexión, y lo que corría en el servidor termina con su plazo. Cerrar la sesión con
un llamado todavía en curso descarta la conexión en vez de devolverla al pool.
(Cambió con el [ADR 0069](0069-la-baja-con-su-fila-y-cancelar-en-el-servidor.md): al soltar la conexión, el pool pide además a la base que corte lo
que corría; si el pedido no llega, termina con su plazo. El plazo ocioso se fija de nuevo después
de cada tanda.)

Hay un pool por rol, con `DATABASE_POOL_MAX` conexiones como máximo, que se cierran a los diez
segundos sin uso. La dirección es la de `DATABASE_URL` con el usuario y la clave del rol.
(Cambió con el [ADR 0045](0045-tope-compartido-conexiones-almacen-y-pruebas.md): hoy es un solo
pool para todos los roles, con `DATABASE_POOL_MAX` conexiones como máximo entre todos; una
conexión sigue sirviendo solo a su rol.)

### La cuenta: tabla `materialization` (migración 0019)

Una fila por tabla del almacén:

- `table_name`, que no se repite en el espacio;
- la conexión de la que sale;
- `status`: `loading`, `ready` o `failed`;
- `columns`: el documento `materialization-columns`, con su versión de esquema, su esquema
  congelado y su ejemplo;
- `row_count`, `source_fingerprint` y `refreshed_at`;
- la carga en curso, con `load_id` y `load_started_at`;
- el último error, como `toSourceErrorData`.

Las reglas de la base:

- `columns`, `row_count` y `refreshed_at` van juntos;
- hay error si y solo si el estado es `failed`;
- una carga en curso tiene número y hora.

La conexión no se puede borrar mientras tenga materializaciones: no hay borrado en cascada.

`materialize` y `removeMaterialization` (`service.ts`) mantienen de acuerdo la fila y el
almacén. Una carga toma el nombre, carga y deja la fila `ready`, o `failed` con el error y los
datos anteriores a la vista. Otra conexión no puede tomar un nombre ajeno (`table_taken`), y no
se empiezan dos cargas a la vez (`loading`). Una carga que lleva más de una hora se da por
abandonada (el proceso que la hacía se cayó), y otra puede tomar su lugar. Una carga se corta
sola a los 50 minutos, aunque la fuente no conteste: así una carga que siguió corriendo nunca
pone su tabla encima de la de otra más nueva, con margen para relojes que no coinciden del todo
entre instancias. Quitar borra primero la tabla del almacén y después la fila. (Cambió con el
[ADR 0069](0069-la-baja-con-su-fila-y-cancelar-en-el-servidor.md): la tabla y la fila se quitan juntas, en una transacción del almacén.) Las dos
quedan en auditoría (`materialization.refreshed`, `materialization.deleted`), con nombres y
cantidades, nunca valores.

### Copias y restauración

Los esquemas `mixto_data_*` entran en el respaldo de la base como cualquier tabla. Los roles
no, y `backup.sh` y `restore.sh` no copian permisos (`--no-owner --no-privileges`). Al arrancar
de nuevo, la app prepara cada espacio otra vez: crea el rol si falta, le da los permisos y
vuelve a comprobar. Hay una prueba que quita los permisos y arranca otra instancia.

## Propuestas (no estaban pedidas)

- Un rol y un esquema por espacio, en vez de un rol para todo el almacén.
- La clave derivada de `AUTH_SECRET` y mandada como verificador SCRAM.
- La comprobación del aislamiento en la base, cada vez que se prepara un espacio, con el cierre
  si falla.
- Volver a preparar cada hora y al fallar la clave.
- El servicio con la tabla `materialization`, el documento `materialization-columns` y las
  acciones de auditoría, que la tarea 17 usa tal cual.
- Cortar una carga a los 50 minutos para que no pise otra más nueva.
- Los cuidados con los candados: una tabla propia que el rol no alcanza, plazo y limpiar la
  conexión al cerrar la sesión.
- `dropWorkspace`, para cuando se borre un espacio (F6).

## Lo que cuesta

- La credencial de la app necesita `CREATEROLE`. Sin él no hay almacén.
- En serverless, el intermediario de conexiones tiene que aceptar usuarios que no tiene
  escritos. Si no los acepta, el almacén no está disponible. La salida sería una dirección
  aparte para el almacén (`MATERIALIZATION_DATABASE_URL`), que no se agregó.
- Cambiar `AUTH_SECRET` cambia la clave de cada rol. Mientras conviven instancias con el secreto
  viejo y el nuevo, cada una vuelve a poner la suya al fallar la otra. Se resuelve solo cuando
  todas tienen el nuevo.
- Cada espacio con consultas abiertas usa su propio pool de conexiones. Muchos espacios activos
  a la vez suman conexiones a la base. (Ya no: ADR 0045. Ahora los espacios comparten un tope, y
  lo que cuesta es que con el tope lleno esperan su turno.)
- Cancelar no corta en el servidor: la consulta sigue hasta su plazo. (Ya no: [ADR 0069](0069-la-baja-con-su-fila-y-cancelar-en-el-servidor.md).)
- Fechas y horas más finas que el microsegundo se redondean.
- Un rol cambiado a mano, o un permiso dado a todos después de preparar, se nota a lo más una
  hora más tarde, al volver a comprobar.
- **Los datos están aislados; los nombres y los tamaños, no.** El rol de lectura puede leer el
  catálogo del sistema, como cualquier usuario de Postgres. Ahí ve, de todas las tablas de la
  base (las de configuración y las de otros espacios, con el identificador de cada espacio en
  el nombre de su esquema):
  - los nombres de las tablas y de las columnas, y sus reglas;
  - cuántas filas tiene cada una, más o menos (`pg_class.reltuples`, `pg_stat_all_tables`);
  - cuánto ocupa (`pg_relation_size`).

  No ve ni una fila. Las estadísticas de las columnas (`pg_stats`) solo muestran lo que el rol
  puede leer. Esconder también eso pediría una base por espacio.
- Una consulta puede tener leyendo una tabla suya mientras corre, y con eso hacer esperar al
  cambio de esa tabla hasta el plazo de 30 segundos (no pierde datos, falla esa carga).
- **Los candados sueltos de la base no se le pueden quitar a nadie.** Una consulta puede tomar
  uno (`pg_advisory_lock`) y tenerlo mientras corre. El almacén ya no los usa, pero las
  migraciones sí (`packages/db/src/migrate.ts`, con un número fijo): una consulta puede hacer
  esperar a una instancia que arranca, a lo más lo que dura la consulta. A través de un
  intermediario en modo transacción puede ser más: el candado queda en una conexión del
  intermediario que la sesión no alcanza a limpiar, y lo dura esa conexión. Queda abierto (ver
  "Cambios de la revisión"). (Cambió con el [ADR 0054](0054-el-turno-de-las-migraciones.md): las
  migraciones ya no usan un candado suelto; se ordenan con un candado sobre su diario, que el rol
  de lectura no alcanza. Lo que se acepta del intermediario está al final, en "El intermediario
  de conexiones y lo que deja una consulta".)
- Una consulta de lectura igual puede hacer trabajar a la base: llenar disco con archivos
  temporales al ordenar, o escribir en el registro de cambios (`pg_logical_emit_message`).
  Siempre dentro de su plazo. Los topes van con la tarea 24.

## Para las tareas que siguen

- **17 (archivo de un millón de filas):** leer el archivo con su conector y llamar a
  `materialize(db, getMaterializationStore(), { workspaceId, connectionId, table, columns,
  rows, sourceFingerprint, maxRows, actorId })`. `rows` es un iterable de lotes, de a uno, que
  no carga el archivo entero. En `query-run.ts`, `connectorOf` rechaza hoy lo que no es de la
  familia `sql`. Para una conexión materializada, abrir `store.openSession(workspaceId)` y pasar
  `store.dialect` y `store.capabilities` al motor. Lo demás de los nueve pasos queda igual.
  Además, la 17 tiene que:
  - decidir el nombre de la tabla que ve la persona y cómo lo escribe. Un nombre con mayúsculas
    o espacios va entre comillas dobles.
  - antes de borrar una conexión, quitar sus materializaciones con `removeMaterialization`. Hoy
    la llave foránea lo impide, y el borrado responde un error de la base.
  - poner las pantallas: el estado, la última carga y el error.
  - saber que la sesión solo acepta una lectura (`select`, `with`, `values`, `table`): es lo
    que ya pide el filtro del motor.
  - Medido aquí: un millón de filas de cinco columnas carga en unos 2,4 segundos y ocupa 73 MB
    en el Postgres local; agrupar sobre ellas tarda 0,13 segundos.
- **22 y 23:** lo mismo, con su conector. Una tabla por recurso de la fuente, con el nombre que
  decida cada una.
- **11 (cola y concurrencia):** los límites por conexión aplican igual. Cortar en el servidor al
  cancelar (con `pg_cancel_backend` desde el mismo rol) queda para cuando la cola lo necesite.
  Mientras, lo que queda corriendo termina con su plazo, que la consulta ya no puede quitarse.
  (Hecho en el [ADR 0069](0069-la-baja-con-su-fila-y-cancelar-en-el-servidor.md), con el pedido de corte del protocolo y no con `pg_cancel_backend`.)
- **19 (retención):** el error de `materialization` guarda el mensaje de la fuente, que puede
  repetir un valor. Va con la misma regla que `query_run`.
- **24 (límites de la instalación):** un tope de conexiones por rol (`ALTER ROLE … CONNECTION
  LIMIT`) y de tablas o bytes por espacio, si hace falta.
- **S15 (cifrado en reposo y vencimiento de materializaciones):** `refreshed_at` y `created_at`
  están en la fila. Vencer es `removeMaterialization`. El cifrado en reposo es el de la base.
- **F6 (varios espacios):** los datos de un espacio ya no los lee otro; los nombres de sus
  tablas sí se ven desde el catálogo (ver "Lo que cuesta"). Si eso no alcanza, la salida es una
  base por espacio. Al borrar un espacio, llamar a `dropWorkspace`. Hoy la fila de
  `materialization` se borra en cascada con el espacio, pero el esquema y el rol quedan.

## Cómo se prueba

En `packages/platform/src/materialization/`, contra Postgres de verdad (la base de prueba de
cada archivo):

- **La condición de terminada** (`postgres.test.ts`, "el rol de lectura de un espacio"):
  1. Recorre el catálogo de la base y toma toda tabla, vista o secuencia fuera del esquema del
     espacio y del catálogo del sistema. Son más de 20: `connection_secret`, `user`,
     `audit_log`, `drizzle.__drizzle_migrations` y la tabla de otro espacio, entre otras.
  2. Para cada una, comprueba que el rol no tiene ningún permiso y que un `SELECT` real por la
     sesión del almacén falla por permiso.
  3. Control: la misma sesión sí lee su tabla.
- **Intentos de escape**, cada uno falla:
  - `set_config('role', 'none')` con `query_to_xml`;
  - `set_config('role', 'postgres')` y `set session authorization`;
  - `pg_authid`, `pg_read_file` y `lo_import`;
  - `table public.connection_secret`;
  - la tabla de otro espacio con su esquema;
  - insertar, crear una tabla temporal y apagar el solo lectura;
  - dos sentencias en una.

  La revisión dejó la lista en 40 intentos (ver "Cambios de la revisión"). La clave del rol no
  se ve en el catálogo.
- **La entrada**: con una clave equivocada, la base rechaza al rol (`28P01`). Es el control
  negativo de que las pruebas prueban la clave y no una base que deja entrar sin ella. Y un
  candado que toma una consulta ya no está después de cerrar la sesión.
- **La clave**: con tres fallas provocadas (una consulta sin permiso, un rol que deja de estar
  aislado y una preparación que no termina), la clave y su verificador no aparecen en el
  registro ni en los errores, ni en `materialization`, `audit_log` o `app_setting`. Control: con
  esa misma clave sí se entra a la base por fuera de la app.
- **Lo que una consulta no puede dejar atrás** (de la revisión): quitarse el plazo, dejar algo
  corriendo sin plazo al cancelar, una transacción abierta que nadie termina de leer, una
  conexión devuelta al pool con un llamado en curso, algo guardado en la conexión para la sesión
  que sigue, y los candados de la app.
- **La comprobación**: nueve permisos de más, puestos a mano:
  - ser miembro de `pg_read_all_data`;
  - una tabla de configuración, o una columna, dada al rol;
  - una tabla dada a todos;
  - el esquema de otro espacio;
  - crear en `public`;
  - escribir en sus tablas;
  - una función `SECURITY DEFINER`;
  - `CREATEDB`.

  Cada uno se encuentra, y otra instancia del almacén no abre sesiones.
- **Preparar**:
  - con una credencial que solo tiene `CREATEROLE` (no superusuario), anda de punta a punta;
  - sin ella, avisa `cannot_create_roles`;
  - después de quitar los permisos como una restauración, otra instancia los repone;
  - con la clave cambiada por fuera, entra igual;
  - dos instancias a la vez no chocan;
  - `dropWorkspace` no deja esquema ni rol.
- **La suite de conformidad** (12 casos):
  - los diez tipos ida y vuelta;
  - el catálogo;
  - reemplazar;
  - una carga que falla a medias deja la anterior;
  - valores que no caben;
  - la forma de las fechas y horas;
  - el tope de filas;
  - cancelar;
  - otro espacio no se ve;
  - la sesión no escribe;
  - borrar;
  - nombres que no sirven.
- **Con el motor**: `executeQuery` sobre la sesión, con parámetros y límites, más el plazo y
  la cancelación.
- **`service.test.ts`**:
  - la fila, el documento versionado y la auditoría;
  - `table_taken`, y `loading` mientras otra carga corre;
  - una carga que se pasa de su plazo se corta aunque la fuente no conteste, y deja los datos
    anteriores;
  - una carga abandonada (la fila tomada hace dos horas) se releva, y lo que queda en el almacén
    es lo de la carga nueva;
  - una carga fallida guarda el error y deja los datos;
  - revisar el pedido;
  - quitar;
  - otro espacio;
  - que la conexión no se borre con materializaciones.
- `scram.test.ts`: la forma del verificador.
- Las pruebas crean roles de todo el servidor y los borran al terminar, después de borrar su
  base.

## Cambios de la revisión (2026-11-18)

Otra sesión revisó el almacén desde cero, tratando de salir del aislamiento. Corrió más de 200
sentencias armadas a propósito por la sesión del almacén: cambiar de rol o de sesión, funciones
del sistema, archivos del servidor, `COPY`, objetos grandes, extensiones, XML, vistas del
catálogo, secuencias, el esquema `public`, `search_path`, comentarios, nombres con comillas,
varias sentencias, y lo que queda en la conexión cuando vuelve al pool. También corrió la suite
de conformidad y las pruebas de aislamiento a través de un intermediario de conexiones en modo
transacción, con los roles de lectura pasando por él. Las pruebas y los controles del
repositorio pasaban antes de empezar.

**Ninguna consulta leyó una fila de una tabla de configuración ni de otro espacio.** El rol con
su propia entrada aguanta. Lo que se encontró es de otro tipo: maneras de dejar a la app sin
servicio desde una consulta. Cada una quedó primero como una prueba que fallaba, y después se
arregló.

- **Una consulta podía quitarse el plazo y quedar corriendo para siempre en la base de la app
  (grave).** La base cuenta el plazo de nuevo en cada tanda de filas, con el valor que tenga en
  ese momento, y una consulta lo puede cambiar:
  `select set_config('statement_timeout', '0', true), …`. Pasada la primera tanda, lo demás
  corría sin plazo. En la prueba, una consulta con plazo de 1,5 segundos durmió 30. Si quien la
  pidió cancelaba, la app soltaba la conexión y el proceso seguía en el servidor, con sus tablas
  tomadas. Cada consulta así dejaba ocupada una conexión de la base, que es la misma de la app
  y tiene un número fijo de ellas.
  Ahora la consulta va dentro de un cursor de la base (`declare … cursor for`), y la sesión
  fija el plazo de nuevo antes de cada tanda (`fetch`), con el tiempo que queda. También fija
  cuánto puede quedar la transacción abierta sin hacer nada. La sesión ya no depende de
  `pg-cursor`.
- **Lo que no es una lectura ya no corre.** Antes pasaban por la sesión `prepare`, `listen`,
  `commit`, `do`, `lock table` y `set`. No leían nada ajeno, pero una sentencia preparada quedaba
  en la conexión para la sesión siguiente del mismo espacio, y `commit` terminaba la transacción
  que la sesión creía tener abierta. Dentro del cursor, la base los rechaza todos. De paso, ya no
  hace falta la guarda contra `COPY`.
- **Una consulta podía trabar al almacén entero tomando sus candados (grave).** Los números de
  los candados salían del secreto para que nadie los adivinara, pero se ven en `pg_locks`
  mientras la app los tiene. En la prueba, la sesión de un espacio los leyó de ahí, los tomó, y
  otra instancia no pudo preparar otro espacio: `store_unavailable`. El candado de todo el
  almacén alcanzaba a todos los espacios. Ahora la app se ordena tomando filas de
  `mixto_data_load.mixto_lock`, que el rol de lectura no alcanza.
- **Cerrar la sesión con un llamado en curso devolvía la conexión al pool con su transacción
  abierta**, y la sesión siguiente del mismo espacio la tomaba. Ahora esa conexión se descarta.
- **Al cerrar, la sesión limpia la conexión entera** (`discard all`) y no solo los candados. Si
  quedara una transacción abierta, eso falla y la conexión se descarta.
- La prueba de escapes pasó de 13 a 40 intentos, y hay una prueba nueva de que la clave del rol
  no sale en el registro, en los errores ni en las tablas.

Dos cosas que la revisión sumó sin que vinieran de un hallazgo (propuesta):

- **La transacción abierta sin hacer nada también tiene plazo**
  (`idle_in_transaction_session_timeout`, el mismo de la consulta). Si quien lee un resultado se
  queda a medias y no cierra (una función de serverless que se congela, por ejemplo), la base
  cierra esa transacción sola y suelta la tabla, que si no haría esperar al cambio de una carga.
  Tiene su prueba.
- **El cursor se planifica como una consulta cualquiera** (`cursor_tuple_fraction = 1`). Por
  defecto la base planifica un cursor para entregar rápido las primeras filas, y aquí se leen
  todas las que se piden. Sin prueba: es un ajuste de rendimiento.

Medido de nuevo con la sesión nueva, en el Postgres local: un millón de filas de cinco columnas
carga en 2,3 segundos, agrupar sobre ellas tarda 0,1 segundos y leer 100.000 filas, 0,13.

Revisado, sin cambio:

- **La clave del rol.** No se guarda, y no aparece en el registro, en los errores ni en la
  auditoría (hay prueba). La llave de la que sale usa su propio prefijo
  (`mixto/materialization-role/v1:`), distinto del de las otras dos llaves que salen de
  `AUTH_SECRET`, así que conocer una clave no dice nada de las demás ni del secreto.
- **Los dos modos.** Nada se fija al conectar. Por un intermediario en modo transacción pasaron
  la suite de conformidad, el aislamiento entre dos espacios con 40 sesiones a la vez, el plazo
  y el motor de consultas. No se sumó como prueba del repositorio: necesita un servicio más.
- **La tarea 17** se puede construir encima sin cambiar nada: el contrato no cambió. Solo
  tiene que saber que la sesión acepta una lectura y nada más (`explain` tampoco).
- La migración 0019, el documento `materialization-columns` con su versión de esquema, los
  textos en es y en, y las reglas de TypeScript están bien.

Abierto, para decidir:

- **El candado de las migraciones.** `packages/db/src/migrate.ts` usa un candado suelto de la
  base con un número fijo, y una consulta del almacén lo puede tomar. Una instancia que arranca
  espera lo que dure esa consulta; por un intermediario en modo transacción, lo que dure la
  conexión del intermediario. No se tocó: es de F0 y cambia cómo migra la app. Propuesta de la
  revisión: que las migraciones se ordenen con una tabla propia, como ahora el almacén. (Resuelto
  en otro pendiente con el [ADR 0054](0054-el-turno-de-las-migraciones.md).)
- **El conector de Postgres** (tarea 5) lee por tandas igual que leía el almacén, así que lo
  más probable es que una consulta también pueda quitarse el plazo ahí. No se comprobó con una
  prueba. Sería menos grave: al cancelar, el conector corta en el servidor, y la base afectada
  es la fuente, no la de la app. Queda para la tarea 11.
- **Topes de recursos.** Una lectura puede llenar disco con archivos temporales o escribir en el
  registro de cambios, dentro de su plazo. Va con la tarea 24, junto con el tope de conexiones
  por rol.
- Por el catálogo se ven, además de los nombres, la cantidad aproximada de filas y el tamaño de
  cada tabla. Quedó escrito en "Lo que cuesta".

## El intermediario de conexiones y lo que deja una consulta (2026-11-19)

Viene de un hallazgo de Codex en otro cambio. Al cerrar, la sesión limpia su conexión con
`discard all` (`postgres-session.ts`, en `close`). A través de un intermediario de conexiones en
modo transacción, cada transacción puede ir a otra conexión del servidor, y ese `discard all`
también. Lo que una consulta deja a nivel de sesión, como un candado suelto (`pg_advisory_lock`) o
un ajuste puesto con `set_config(…, false)`, queda en la conexión del servidor donde corrió. Dura
hasta que el intermediario la cierra o la limpia.

**Se acepta.** Las razones:

- **La app no se ordena con candados sueltos que una consulta alcance.** El almacén usa filas de
  `mixto_data_load.mixto_lock`, y las migraciones, un candado sobre su diario (ADR 0054). Un
  candado suelto que quede tomado no traba ni al almacén ni a las migraciones. La excepción es
  el primer arranque, que queda abierto (abajo).
- **Un ajuste que queda en una conexión lo ven solo las consultas de la misma conexión de
  archivos** (desde el ADR 0064, el rol es por conexión; antes, del mismo espacio). El rol de
  lectura entra con su propio usuario, y el intermediario le da esa conexión solo a ese rol (lo que
  se le exige, abajo). Un candado suelto es otra cosa: es de toda la base, no de la conexión. Por
  eso importa la razón de arriba.
- **Cada transacción de la sesión vuelve a fijar lo que importa.** Abre con `begin read only` y
  fija con `set local` el plazo, el de la transacción ociosa, `search_path`, la zona horaria y los
  formatos. Un ajuste que quedó no cambia qué puede leer la consulta que sigue ni le quita el
  plazo.

**Lo que se le exige al intermediario.** Abre las conexiones del servidor con el usuario y la
clave del rol de lectura, nunca con un usuario compartido que después cambia de rol: eso rompería
el aislamiento (ver "El rol de lectura"). Una conexión del servidor que abrió para un rol la usa
solo para ese rol. Y no pasa a otro cliente una conexión con una transacción abierta: el modo
transacción es eso.

**Lo que queda.**

- Un candado suelto que dejó una consulta dura lo que la conexión del intermediario, y es de toda
  la base. Una consulta de cualquier conexión que pida el mismo número espera hasta su propio
  plazo: solo se hace esperar a sí misma. Lo que la app toma con número fijo es el primer
  arranque (abajo).
- Un ajuste que dejó una consulta, como `work_mem`, lo hereda la consulta siguiente de la misma
  conexión de archivos en esa conexión del servidor, siempre dentro de su plazo.
- No hay prueba de esto en el repositorio, porque necesita un intermediario como servicio. La
  revisión de la tarea 16 pasó la suite y el aislamiento a través de uno, a mano.

**Abierto.** El primer arranque (`apps/web/src/server/setup.ts`) toma un candado suelto de número
fijo (`pg_advisory_xact_lock`) antes de mirar si ya hay usuarios, también con el arranque cerrado.
Una consulta del almacén puede tomar ese número y hacer esperar a cada envío del formulario de
primer arranque, y cada espera ocupa una conexión del pool de la app. Va en un issue aparte.
Lo cerró el [ADR 0067](0067-el-turno-del-primer-arranque.md).
