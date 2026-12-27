# Instalar en modo serverless

F0, tarea 15. La misma versión del código que corre en modo servidor, en una plataforma de
funciones que nacen y mueren con cada petición, sin disco ni proceso residente. Solo cambian las
variables de entorno. Lo que hay detrás está en el
[ADR 0017](../adr/0017-despliegue-en-modo-serverless.md).

Esta guía no nombra plataformas: dice qué tiene que ofrecer la que elijas. Los ejemplos para una
plataforma concreta, cuando los haya, van en `deploy/examples/`.

## Qué tiene que ofrecer la plataforma

| Pieza                    | Qué pide Mixto Lab                                                                               |
| ------------------------ | ------------------------------------------------------------------------------------------------ |
| La app                   | Construir y servir una app Next.js estándar con Node 24                                          |
| Base de configuración    | Postgres 16 o superior administrado, con un intermediario de conexiones en modo transacción      |
| Archivos                 | Un almacenamiento con protocolo S3                                                               |
| Programador              | Algo que llame por HTTP a la app cada minuto, con una cabecera propia                            |
| Duración de una petición | Al menos 60 segundos para el punto de entrada de tareas; más si hay consultas largas (ver abajo) |
| Variables de entorno     | Variables del proyecto, cargadas en cada función                                                 |
| Dirección de quien pide  | Que ponga en una cabecera la dirección de red de quien hace cada petición, y que nadie la pise   |
| Trabajo tras responder   | Solo si se configura el correo: dejar terminar lo que la app agenda después de responder         |

## Pasos

1. **Base.** Crea la base en el Postgres administrado. Anota dos direcciones: la del
   intermediario de conexiones (para la app) y una directa (para migrar).
2. **Archivos.** Crea un contenedor en el almacenamiento S3 y unas llaves que solo puedan usar
   ese contenedor.
3. **Variables.** Carga en el proyecto las de
   [`deploy/serverless/serverless.env.example`](../../deploy/serverless/serverless.env.example),
   con `DATABASE_URL` apuntando al intermediario (con `?sslmode=verify-full`: la app no arranca si la
   conexión a la base no va cifrada y verificada, salvo hacia esta máquina o un servidor de
   `PLAINTEXT_NETWORKS`; ver [Cómo viaja cada conexión](../instalacion.md#cómo-viaja-cada-conexión)) y
   secretos nuevos al azar. La app se niega a
   arrancar si falta una o si la combinación no sirve sin disco (por ejemplo `FILES_DRIVER=disk`
   o `CACHE_DRIVER=memory` con `RUN_MODE=serverless`), y el aviso nombra la variable.
   **Guarda la `MASTER_KEY` aparte.** `CLIENT_IP_HEADER` es obligatoria en este modo (ver
   [La dirección de quien pide](#la-dirección-de-quien-pide)). Si la caché va en un Redis en vez de la base
   (`CACHE_DRIVER=redis` y `REDIS_URL`), vale igual en este modo: ver
   [la caché en Redis](../instalacion.md#la-caché-en-redis-opcional). Con `rediss://`, que es lo
   normal en otra máquina; con `redis://` la app no arranca salvo hacia esta máquina o un servidor de
   `PLAINTEXT_NETWORKS` ([ADR 0131](../adr/0131-redis-sin-cifrar-solo-donde-se-declara.md)). Cada función abre su propia
   conexión al usar la caché y la corta por plazo si Redis no responde.
4. **Migrar.** Antes de publicar cada versión, desde el proceso de publicación o desde tu
   máquina, con la dirección **directa**.

   **Al actualizar, antes de migrar, saca de servicio la versión anterior entera**: que la
   plataforma no la sirva más (sin despliegue gradual ni las dos versiones atendiendo a la vez),
   que ninguna vista previa o copia de esa versión use esta base, y que el programador no llame
   mientras tanto. En la versión en que cada conexión de archivos pasó a tener sus propias tablas
   ([ADR 0064](../adr/0064-archivos-cada-conexion-con-sus-tablas.md)) es obligatorio: una función
   con la versión anterior sigue cargando en el lugar anterior del espacio y puede dejar dos copias
   de una tabla sin forma de saber cuál vale, o borrar la fila de una tabla que la conexión sigue
   leyendo. Cómo comprobarlo: **en la plataforma**, que ninguna versión anterior esté publicada ni
   reciba tráfico. Preguntarle a la base quién está conectado no sirve aquí: la app entra por el
   intermediario, y la base lo ve a él y no a cada función. Si aun así quedó una, la cola lo dice
   (`materialization.legacy_reappeared` en el registro); lo que hay que hacer está en la
   [guía de instalación](../instalacion.md#si-la-cola-dice-que-quedó-una-instancia-anterior).

   Si la versión trae migraciones nuevas, toma antes un respaldo de la base: es lo que permite
   volver atrás (ver "Volver a la versión anterior"):

   ```
   pnpm install --frozen-lockfile
   DATABASE_URL=<dirección directa> pnpm --filter @mixto/db db:migrate
   ```

   La dirección directa también lleva `?sslmode=verify-full`: es la clave que puede cambiar el
   esquema, y el comando no se conecta sin cifrar a otra máquina.

   Migrar toma un turno en la base para que dos migraciones no se pisen. Si el proceso que migra
   muere, la base suelta ese turno solo si la conexión es directa: con un intermediario en medio,
   la base ve al intermediario, que sigue vivo (ADR 0054). Por eso la dirección directa.
5. **Publicar.** La plataforma construye con `pnpm --filter @mixto/web build` desde la raíz del
   repositorio (o la orden equivalente que pida) y sirve `apps/web`.
6. **Programador.** Que algo llame cada minuto a:

   ```
   POST https://bi.ejemplo.test/api/internal/tick
   Authorization: Bearer <TICK_SECRET>
   ```

   Sirve el programador de la propia plataforma si deja poner esa cabecera, o
   [`deploy/scheduler.mjs`](../../deploy/scheduler.mjs) corriendo en cualquier lado con Node 24
   (`TICK_URL=… TICK_SECRET=… node deploy/scheduler.mjs`), o el cron de cualquier sistema con
   `node deploy/scheduler.mjs --once`. Si lo copias fuera del repo, van juntos ese archivo y
   [`llamado-directo.mjs`](../../deploy/llamado-directo.mjs): sin el segundo no parte.
7. Abre `https://bi.ejemplo.test/setup` y crea a la persona propietaria.

## Cómo saber que quedó bien

- `https://bi.ejemplo.test/api/health` responde `"status":"ok"` y, un minuto después de la
  primera llamada del programador, `"masterKey":"ok"` y una fecha en
  `heartbeat.lastSucceededAt`.
- Esa fecha avanza un minuto con cada minuto. Si se queda atrás, el programador no está
  llamando. Si la plataforma solo deja programar una vez al día, el latido deja una corrida al
  día: funciona, pero las tareas corren con ese ritmo.

## Cabeceras de seguridad

La app pone sus cabeceras de seguridad en cada respuesta: la política de contenido con un nonce
nuevo por petición, `nosniff`, la de la dirección de origen y, si `APP_URL` es https, HSTS
([ADR 0058](../adr/0058-cabeceras-de-seguridad-y-politica-de-contenido.md)). En la plataforma:

- **No agregues otra política de contenido** ni cambies estas cabeceras. Dos políticas se suman, y
  una que no lleve el nonce de cada respuesta bloquea los scripts de la app.
- **`APP_URL` con `https://`**: de eso sale HSTS y que las cookies vayan con `Secure` y `__Host-`.
- Si la plataforma sirve `/_next/static/` sin pasar por la app, esos archivos llevan las
  cabeceras de la plataforma y no las de la app. Son los scripts y estilos de la construcción; lo
  demás sí pasa por la app.

## Lo que cambia frente al modo servidor

- **El tiempo de la llamada de tareas.** La llamada responde cuando terminan las tareas que tomó.
  El latido dura menos de un segundo; la limpieza de cada hora puede tardar más con mucho que
  borrar (su tope es de cinco minutos). Si la plataforma corta la función antes, esa corrida
  queda abierta y la siguiente llamada la cierra como fallida cuando pasa su tope: nunca queda
  como exitosa, y la limpieza vuelve a correr en la hora siguiente. Con 60 segundos alcanza
  para las tareas de la instalación; las consultas largas piden más (siguiente punto).
- **Consultas largas (tarea 11 de F1).** Se piden por `POST /api/w/<espacio>/queries/jobs` y las
  toma la llamada de tareas, así que en serverless empiezan en la llamada siguiente del
  programador (hasta un minuto con el de la plataforma; 20 segundos con `deploy/scheduler.mjs`).
  Una fuente que sabe lanzar trabajos por su cuenta (`async_jobs`) termina por varias llamadas
  cortas, cada una de unos segundos, sin importar cuánto tarde. Una que no sabe (Postgres) corre
  entera dentro de la llamada que la toma: esa llamada tiene que poder durar lo que dure la
  consulta, hasta `QUERY_JOB_TIMEOUT_SECONDS` (900 s por defecto). Si la plataforma corta la
  función antes, la consulta queda fallida como interrumpida y no se vuelve a lanzar sola. Cada
  consulta larga de este tipo ocupa una llamada: con las cuatro en vuelo que deja el programador
  de `deploy/scheduler.mjs`, la quinta espera y el latido también. El ADR 0034 lo anota para la
  prueba de carga.
- **Hilos para las formas (ADR 0175).** Las formas de una página corren en hilos
  (`worker_threads`) de la misma función: cuántos y con cuánta memoria cada uno sale de
  `INSTALLATION_SIZE` (1 de 256 MiB en la chica, 2 de 1024 MiB en las otras), o de
  `SHAPE_WORKERS` y `SHAPE_WORKER_MEMORY_MB`; lo que pueden ocupar las filas de los pedidos de
  formas en curso, también (96 MiB en la chica, 768 en las otras, o `SHAPE_ROWS_MB`). La plataforma tiene que dejar crear hilos en el entorno de Node (todas las que
  corren Node completo lo hacen; un entorno «edge» no). Si no los deja, las formas no se calculan
  y la petición falla con un error interno (`shape_worker_failed`): no se vuelve al hilo de la
  función, porque una forma pesada la dejaría sin atender varios segundos. La memoria de la
  función tiene que alcanzar para la app y para esos hilos cuando una forma es pesada.
- **Las conexiones.** Cada función abre a lo más `DATABASE_POOL_MAX` conexiones con el usuario
  de la app, y otras tantas, como mucho, para leer el almacén de materialización (abajo): el
  doble en total. Con muchas funciones a la vez, el intermediario es lo que evita agotar la base.
- **El almacén de materialización (ADR 0033).** El usuario de la base tiene que poder crear
  roles (`CREATEROLE`; los Postgres administrados suelen dárselo al usuario principal). La app
  crea un rol de lectura por conexión de archivos (ADR 0064), y ese rol entra con su propia
  clave por la **misma dirección** de `DATABASE_URL`: el intermediario tiene que dejar pasar
  usuarios que no tiene escritos en su configuración, preguntándole a la base por ellos (lo que
  algunos llaman "consulta de autenticación" o modo de paso). Si no los deja pasar, lo demás anda
  y el almacén responde que no está disponible. El almacén no fija nada al conectar, solo dentro
  de cada transacción, así que funciona en modo transacción. Entre todos los roles de lectura, cada
  función abre a lo más `DATABASE_POOL_MAX` conexiones (ADR 0045), y se cierran solas a los diez
  segundos sin uso. Con ese tope lleno, la consulta siguiente espera su turno hasta diez
  segundos; si nadie suelta una conexión, falla como "no se pudo llegar a la fuente" y en el
  registro queda "The store has no free connections". Una función en pausa conserva sus
  conexiones en reposo hasta que despierta, igual que las de la app.
- **Respaldos.** No hay servicio de respaldo: se usan los del Postgres administrado y el
  versionado del almacenamiento S3. Para un respaldo propio con el mismo formato del modo
  servidor, desde cualquier máquina con Docker:

  ```
  docker run --rm -e PGPASSWORD=<clave> -v "$PWD:/out" postgres:16.16-alpine \
    pg_dump --format=custom --no-owner --no-privileges -h <servidor directo> -U <usuario> \
    -d <base> -f /out/database.dump
  ```

  Ese archivo trae la base entera sin cifrar: guárdalo donde solo lo lea quien administra.
- **Recuperar una contraseña cuando nadie puede desde la pantalla.** No hay máquina donde entrar:
  el comando de consola se corre desde una máquina con el código, con las variables de la
  instalación:

  ```
  DATABASE_URL=<cualquiera de las dos direcciones> APP_URL=https://bi.ejemplo.test \
    pnpm -s --filter @mixto/web reset-link ana@ejemplo.test
  ```

  Escribe solo el enlace, de un solo uso y con 30 minutos de vida. Detalle en la
  [guía de instalación](../instalacion.md#cuando-nadie-puede-generar-el-enlace-el-comando-de-consola).

## La dirección de quien pide

En modo serverless la app **no arranca sin `CLIENT_IP_HEADER`**
([ADR 0133](../adr/0133-nadie-sin-cuenta-frena-las-dos-entradas.md)). Va el nombre de la cabecera
en que la plataforma pone la dirección de red de quien hace cada petición. Cada plataforma tiene la
suya; búscala en su documentación. Tiene que ser una que la plataforma escribe ella misma en cada
petición, encima de lo que mande el navegador: si deja pasar la que trae quien pide, cualquiera
inventa una dirección por petición. Si la plataforma agrega direcciones a una lista (como hace
`x-forwarded-for`), pon además en `TRUSTED_PROXIES` las de sus intermediarios.

Sin esa dirección, una sola fuente, sin cuenta y sin conocer ningún correo, podía frenar a la vez
las dos entradas de la instalación: llenar el tope de todos de la entrada con el proveedor y la
fila de contraseñas de cada función. Con ella, cada dirección gasta solo lo suyo: 30
intentos de entrada con contraseña, 20 vueltas fallidas del proveedor y 30 inicios del proveedor
sin terminar cada 15 minutos (ver
[El límite de peticiones](../instalacion.md#el-límite-de-peticiones)).

Si una petición llega sin la cabecera (la plataforma no la puso), la entrada con el proveedor la
cuenta junto con todas las que tampoco la traen, en un solo cupo, y el registro avisa con
`auth.address_unresolved`. Si ves ese aviso seguido, la cabecera configurada no es la que pone la
plataforma.

**Si ya tienes una instalación en modo serverless y actualizas a esta versión:** pon
`CLIENT_IP_HEADER` en las variables del proyecto **antes** de publicar. Sin ella la función nueva
no arranca: termina con código 1 y su registro dice
`CLIENT_IP_HEADER is required when RUN_MODE=serverless`. No se pierde ni se cambia nada guardado; la
versión anterior sigue atendiendo hasta que publiques una que arranque. Las sesiones abiertas
siguen valiendo.

## Qué comprueba la app al arrancar

Antes que nada, la configuración: si falta una variable o una combinación no sirve en este modo
(`CLIENT_IP_HEADER` vacía, archivos en disco, caché en memoria), la función termina con código 1 y
el registro nombra la variable.

En modo serverless la app no migra (lo hace quien publica, paso 4), así que al nacer cada función
**compara el diario de la base con las migraciones que trae su versión**
([ADR 0065](../adr/0065-la-app-serverless-compara-la-base-al-arrancar.md)). Si no calzan, la
función termina con código 1 y escribe en su registro el mismo error que da `db:migrate`; no
atiende ninguna petición. No calzan cuando:

- la base trae una migración que esta versión no tiene (la migró una versión más nueva);
- una migración ya aplicada tiene otro SQL que su archivo (se editó);
- falta aplicar una migración de esta versión: **no corriste `db:migrate` antes de publicar**;
- la base no se migró nunca.

También termina si no puede comprobar: la base no contesta, la clave no vale, o la construcción no
trae las migraciones. El mensaje no lleva la dirección de la base ni claves; solo un código corto
(`ECONNREFUSED`, `28P01`, `TIMEOUT`). La plataforma ve una función que muere al arrancar, y quien
visita ve el error de la plataforma, no uno de Mixto Lab: el texto claro está en el registro de la
función.

La comprobación espera a la base **10 segundos como máximo**, entre conectar y leer. Si la base
recibe la conexión y no contesta (un intermediario trabado, una base que está despertando), la
función termina con `TIMEOUT` en vez de quedarse esperando sin decir nada. Con una base que tarda
más que eso en despertar, la primera función muere y la siguiente la encuentra despierta.

Lo que hace la comprobación: una sola lectura del diario por el intermediario de conexiones. No
toma el turno de migrar, no escribe y no crea nada. Lo que no hace: si la base cambia **después**
de que una función nació (alguien migra mientras esa función sigue viva), esa función no vuelve a
comparar. Por eso el paso 4 pide sacar de servicio la versión anterior entera antes de migrar.

La construcción lleva las migraciones junto a la app (`packages/db/drizzle` dentro de la salida).
Si tu plataforma arma la app de otra forma y no las trae, la función no arranca y lo dice.

## Volver a la versión anterior

Las migraciones solo van hacia adelante, y lo que la versión nueva guardó queda en su formato: la
versión anterior no lo abre. Volver atrás es **restaurar el respaldo de la base de antes de
migrar** y recién entonces publicar la versión anterior. No hay opción para saltarse la
comprobación ([ADR 0061](../adr/0061-comparar-las-huellas-de-las-migraciones-aplicadas.md)).

Si solo vuelves a publicar la versión anterior (una que ya trae esta comprobación; las anteriores a
ella no la tienen), la app **no arranca**: al nacer cada función
compara la base con las migraciones que trae su versión (ver "Qué comprueba la app al arrancar",
más arriba), ve que la base trae una migración que esa versión no tiene, escribe el error en el
registro de la función y termina. No atiende ninguna petición y no escribe nada en la base. Aun
así, no lo uses como vuelta atrás: el paso de migrar sigue siendo lo que lo dice antes de publicar
(`db:migrate` termina con error, nombra la migración y no aplica nada).

El recorrido, probado contra un Postgres de prueba con estas mismas órdenes:

1. **Antes de migrar a la versión nueva, un respaldo.** El del Postgres administrado, o uno propio
   con la orden de "Respaldos", más arriba (`pg_dump --format=custom --no-owner --no-privileges`).
2. **Para volver, deja de escribir en la base.** Lo que se guarde desde aquí se pierde: saca la
   app de servicio como lo permita la plataforma.
3. **Restaura el respaldo en una base vacía.** Una base nueva, o la misma después de borrarla y
   crearla de nuevo. Con un respaldo propio:

   ```
   docker run --rm -e PGPASSWORD=<clave> -v "$PWD:/in" postgres:16.16-alpine \
     pg_restore --exit-on-error --no-owner --no-privileges -h <servidor directo> -U <usuario> \
     -d <base vacía> /in/database.dump
   ```

   No restaures encima de la base que dejó la versión nueva. Así como está la orden,
   `pg_restore` se niega, porque ya existe lo que quiere crear (`schema "drizzle" already
   exists`). Y forzarlo con `--clean` es peor: quedan las tablas que creó la versión nueva junto
   a un diario que dice que no se aplicaron, y el paso 4 pasa igual, sin notarlo.
4. **Corre la migración de la versión anterior, con su código y la dirección directa:**

   ```
   DATABASE_URL=<dirección directa> pnpm --filter @mixto/db db:migrate
   ```

   Tiene que terminar bien (`db.migrated`). Si se niega, la base no es la del respaldo: no
   publiques.
5. **Recién entonces publica la versión anterior**, con `DATABASE_URL` apuntando a esa base si es
   una nueva.

Se pierde lo que se guardó entre la migración y la vuelta atrás. Los archivos no van en el
respaldo de la base: para ellos está el versionado del almacenamiento S3.

Lo que no se probó: restaurar con el respaldo del Postgres administrado, que depende de cada
plataforma. Vale lo mismo: la base tiene que quedar como estaba antes de migrar, y el paso 4 lo
confirma.
