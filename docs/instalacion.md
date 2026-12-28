# Guía de instalación

F0, tarea 16. Fecha: 2026-11-17.

Hay tres formas de instalar Mixto Lab. Elige una:

| Forma                                      | Para qué                                                                                        | Guía                                                 |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| **Modo servidor con Docker** (recomendada) | Una máquina propia. Un comando deja HTTPS, dos instancias, tareas programadas y respaldo diario | [despliegue/servidor.md](despliegue/servidor.md)     |
| **Modo serverless**                        | Una plataforma de funciones sin proceso residente                                               | [despliegue/serverless.md](despliegue/serverless.md) |
| **A mano, desde el código**                | Desarrollo, o una máquina donde no se puede usar Docker                                         | Esta página, desde "Qué necesitas"                   |

Para restaurar un respaldo o volver a la versión anterior tras una actualización fallida:
[despliegue/restaurar.md](despliegue/restaurar.md).

El resto de esta página es la instalación a mano: deja Mixto Lab andando en una máquina, desde el
código.

## Qué necesitas

- Una máquina con **Node.js 24** y **pnpm 10** (`corepack enable`).
- **Postgres 16 o superior**, con una base vacía y un usuario que pueda crear tablas en ella. La
  conexión para migrar tiene que ser directa a Postgres, no por un intermediario que reparte
  conexiones: si el proceso que migra muere, la base lo nota y suelta el turno solo si la conexión
  es directa (ADR 0054).
- Ese usuario necesita además **poder crear roles** (`CREATEROLE`, o ser superusuario, como el
  de la base del modo servidor). Con eso la app crea, para cada conexión de archivos o
  planillas, un rol que solo puede leer las tablas que esa conexión copió (el almacén de
  materialización, ADR 0033 y 0064). Los roles se llaman `mixto_reader_…`, los esquemas de esas
  tablas `mixto_data_…`, y la app los mantiene sola: no se tocan a mano. Sin el permiso, todo lo
  demás anda y lo que necesita el almacén avisa que no está disponible. Esos roles entran con su
  clave por la misma dirección de `DATABASE_URL`, así que la base tiene que aceptar claves
  (`scram-sha-256` en `pg_hba.conf`, lo de siempre) para cualquier usuario de esa base.
- Un lugar donde guardar archivos: una carpeta del disco, o un almacenamiento con protocolo S3.
- Alguien que llame cada minuto a la dirección de tareas (ver más abajo).

Nada más: ni Redis, ni correo, ni un proveedor de identidad. Esas piezas son opcionales.

## 1. Traer el código y construirlo

```
git clone <dirección de este repositorio> mixto-lab
cd mixto-lab
pnpm install --frozen-lockfile
pnpm build
```

## 2. Escribir la configuración

La app lee su configuración de variables de entorno y **se niega a arrancar** si falta una o tiene
un valor inválido: el aviso nombra cada variable con problema. Estas son las obligatorias:

| Variable       | Qué es                                                                                                    |
| -------------- | --------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL` | Dirección de la base, `postgres://usuario:clave@servidor:5432/base`                                       |
| `APP_URL`      | Dirección con la que la gente abre la app, con `http://` o `https://` y sin ruta                          |
| `AUTH_SECRET`  | Texto al azar de al menos 32 caracteres. Firma las sesiones                                               |
| `TICK_SECRET`  | Otro texto al azar de al menos 32 caracteres, distinto del anterior. Autoriza las tareas                  |
| `MASTER_KEY`   | Llave que cifra los secretos guardados: `identificador:llave`, con la llave de 32 bytes al azar en base64 |
| `FILES_DIR`    | Carpeta de archivos, si `FILES_DRIVER=disk` (el valor por defecto)                                        |

Para generar los textos al azar:

```
openssl rand -base64 32        # AUTH_SECRET y TICK_SECRET (uno cada uno)
echo "principal:$(openssl rand -base64 32)"   # MASTER_KEY
```

Los tres tienen que ser distintos entre sí. Opcionales, con su valor por defecto:

| Variable                                                                              | Por defecto                                                 | Para qué                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------------------------------------------- | ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_POOL_MAX`                                                                   | 10                                                          | Conexiones a la base por instancia con el usuario de la app, y otras tantas como mucho para leer el almacén de materialización: el doble en total                                                                                                                                                                                                         |
| `DATABASE_CONNECT_TIMEOUT_SECONDS`                                                    | 10                                                          | Segundos que se espera una conexión a la base, libre o nueva. Pasado eso, lo que la pidió falla con un error a la vista                                                                                                                                                                                                                                   |
| `DATABASE_QUERY_TIMEOUT_SECONDS`, `DATABASE_LONG_QUERY_TIMEOUT_SECONDS`               | 30, 900                                                     | Segundos por sentencia a la base: lo corto (las peticiones) y lo largo (tareas y cargas del almacén). La que vence falla y se le pide a la base que la corte; si el pedido no llega, una sentencia suelta puede quedar aplicada. El largo no baja del corto. Las migraciones, sin plazo                                                                   |
| `DATABASE_KEEPALIVE_SECONDS`                                                          | 30                                                          | Segundos sin tráfico antes de que cada conexión a la base mande su primera señal de vida, para notar una red cortada                                                                                                                                                                                                                                      |
| `RUN_MODE`                                                                            | `server`                                                    | `serverless` si no hay proceso residente                                                                                                                                                                                                                                                                                                                  |
| `INSTANCE_COUNT`                                                                      | 1                                                           | Cuántas instancias corren. Con más de una, la caché no puede ser `memory`                                                                                                                                                                                                                                                                                 |
| `CACHE_DRIVER`                                                                        | `postgres`                                                  | `memory`, `postgres` o `redis`. Con `redis`, pide `REDIS_URL` (ver "La caché en Redis", más abajo)                                                                                                                                                                                                                                                        |
| `REDIS_URL`                                                                           | vacío                                                       | Dirección de Redis si `CACHE_DRIVER=redis`: `redis://[usuario:clave@]servidor[:puerto][/base]`, o `rediss://` si va cifrada. Lleva la clave: la app nunca la escribe en el registro ni en un error                                                                                                                                                        |
| `REDIS_CONNECT_TIMEOUT_SECONDS`, `REDIS_COMMAND_TIMEOUT_SECONDS`                      | 10, 3                                                       | Segundos que se espera la conexión a Redis y la respuesta de cada comando. Pasado el plazo, la operación falla con un error a la vista y esa conexión se cierra                                                                                                                                                                                           |
| `REDIS_KEEPALIVE_SECONDS`                                                             | 30                                                          | Segundos sin tráfico antes de que cada conexión a Redis mande su primera señal de vida, para notar una red cortada                                                                                                                                                                                                                                        |
| `FILES_DRIVER`                                                                        | `disk`                                                      | `s3` para un almacenamiento con protocolo S3; pide `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID` y `S3_SECRET_ACCESS_KEY`                                                                                                                                                                                                                   |
| `PLAINTEXT_NETWORKS`                                                                  | vacío                                                       | Con quién aceptas hablar sin cifrar, además de esta máquina; ver "Cómo viaja cada conexión"                                                                                                                                                                                                                                                               |
| `S3_URL_STYLE`                                                                        | `path`                                                      | `virtual` si el servicio pone el contenedor en el nombre del servidor                                                                                                                                                                                                                                                                                     |
| `LOG_LEVEL`                                                                           | `info`                                                      | Nivel del registro, que sale en JSON con un identificador por petición                                                                                                                                                                                                                                                                                    |
| `CLIENT_IP_HEADER` y `TRUSTED_PROXIES`                                                | vacío                                                       | La cabecera en la que el intermediario pone la dirección de quien pide, y en quién confiar si la encadena. Obligatoria en serverless. Sin ella, el límite por dirección no existe (entrada con contraseña, recuperación, inicio y vuelta del proveedor). Ver "El límite de peticiones", más abajo                                                         |
| `SESSION_MAX_AGE_HOURS`                                                               | 720                                                         | Horas que vive como máximo una sesión desde que se entró, aunque se use a diario. Pasado eso hay que volver a entrar (ADR 0112)                                                                                                                                                                                                                           |
| `SESSION_MAX_PER_ACCOUNT`                                                             | 10                                                          | Sesiones abiertas a la vez por cuenta. Al entrar una vez más, se cierra la usada hace más tiempo                                                                                                                                                                                                                                                          |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`                                 | vacío                                                       | Entrar con un proveedor de identidad. Las tres o ninguna; ver más abajo                                                                                                                                                                                                                                                                                   |
| `OIDC_NAME`, `OIDC_SCOPES`                                                            | genérico, `openid email profile`                            | Texto del botón y permisos que se piden al proveedor                                                                                                                                                                                                                                                                                                      |
| `OIDC_CALLBACK_MAX_PER_FLOW`                                                          | 3                                                           | Veces que sirve una misma cookie de flujo en la vuelta del proveedor de identidad (vive diez minutos). Pasado el tope, la vuelta no llega al proveedor (ADR 0125). Entre 1 y 20                                                                                                                                                                           |
| `OIDC_CALLBACK_MAX_FAILURES_PER_ADDRESS`, `OIDC_CALLBACK_MAX_FAILURES`                | 20, 200                                                     | Vueltas del proveedor que no terminaron en entrada que se aceptan en 15 minutos por dirección de origen (solo con `CLIENT_IP_HEADER`) y entre todas. Una entrada que sale bien no gasta cupo. El segundo tiene que ser mayor que el primero, o la app no arranca. Ver "El límite de peticiones", más abajo                                                |
| `OIDC_START_MAX_PER_ADDRESS`                                                          | 30                                                          | Entradas con proveedor que una misma dirección puede empezar en 15 minutos (solo con `CLIENT_IP_HEADER`). Un inicio que termina en entrada no gasta cupo (ADR 0133). Entre 1 y 10000                                                                                                                                                                      |
| `OIDC_DISCOVERY_RETRY_SECONDS`                                                        | 30                                                          | Segundos que la app recuerda que el proveedor no entregó su configuración antes de volver a preguntarle (ADR 0133). Entre 1 y 3600                                                                                                                                                                                                                        |
| `CONNECTION_TEST_MAX_PER_PERSON`                                                      | 60                                                          | Pruebas de conexión por hora de una misma persona, guardadas y borradores sumadas, en todos sus espacios. Crear una conexión y cambiar su destino o su clave también cuentan                                                                                                                                                                              |
| `CONNECTION_TEST_MAX_PER_PERSON_AND_CONNECTION`, `CONNECTION_TEST_MAX_PER_CONNECTION` | 20, 60                                                      | Pruebas por hora de una persona a una misma conexión guardada, y de todas las personas a esa conexión. El segundo tiene que ser mayor que el primero                                                                                                                                                                                                      |
| `CONNECTION_DRAFT_MAX_PER_PERSON`, `CONNECTION_DRAFT_MAX_PER_WORKSPACE`               | 30, 90                                                      | Borradores de prueba (datos que todavía no se guardan) por hora de una persona, en todos sus espacios, y de todo un espacio. El segundo tiene que ser mayor que el primero                                                                                                                                                                                |
| `SMTP_HOST`, `MAIL_FROM`                                                              | vacío                                                       | Envío de correo. Los dos o ninguno; ver más abajo                                                                                                                                                                                                                                                                                                         |
| `SMTP_PORT`, `SMTP_SECURITY`                                                          | 587, `starttls`                                             | Puerto y cifrado del servidor de correo: `starttls`, `tls` o `none`                                                                                                                                                                                                                                                                                       |
| `SMTP_USER`, `SMTP_PASSWORD`                                                          | vacío                                                       | Usuario y contraseña del servidor de correo, si los pide. Van juntos                                                                                                                                                                                                                                                                                      |
| `MASTER_KEY_READ_ONLY`                                                                | vacío                                                       | Llaves anteriores que solo abren, mientras se rota la llave maestra                                                                                                                                                                                                                                                                                       |
| `CONNECTOR_PRIVATE_NETWORKS`                                                          | `allow`                                                     | Si los conectores llegan a redes privadas y a esta máquina: `allow`, `deny` o una lista de rangos que sí. Ver más abajo                                                                                                                                                                                                                                   |
| `CONNECTOR_BLOCKED_NETWORKS`                                                          | vacío                                                       | Rangos que los conectores no pueden alcanzar además, sean públicos o privados                                                                                                                                                                                                                                                                             |
| `CONNECTOR_INSTALLATION_SERVICES`                                                     | vacío (el compose pone `app,proxy`)                         | Servicios de esta instalación que las conexiones no alcanzan nunca, además de los que salen solos de la configuración: nombre o IP, con o sin puerto. Ver más abajo                                                                                                                                                                                       |
| `CONNECTOR_INSTALLATION_ALLOW`                                                        | vacío                                                       | Servicios de la instalación que las conexiones sí alcanzan, a propósito: `database`, `files`, `cache` o `app`. Ver más abajo                                                                                                                                                                                                                              |
| `ENABLE_TEST_WIDGETS`                                                                 | `0`                                                         | Solo para probar la app: con `1` registra los widgets de prueba de un armado hecho con `MIXTO_BUILD_TEST_WIDGETS=1`. Una instalación real no la pone. Ver "Widgets de prueba"                                                                                                                                                                             |
| `PORT`                                                                                | 3000                                                        | Puerto en que escucha la app (lo lee el servidor de Next). Las conexiones no llegan a la app por él                                                                                                                                                                                                                                                       |
| `QUERY_MAX_ROWS`, `QUERY_TIMEOUT_SECONDS`                                             | 100000, 60                                                  | Filas y segundos de cada consulta, como máximo. Lo que llega al tope de filas sale truncado; lo que pasa del tiempo se corta                                                                                                                                                                                                                              |
| `QUERY_MAX_RESULT_MB`, `QUERY_MAX_READ_GB`                                            | 50, 10                                                      | Megabytes del resultado y gigabytes que la fuente puede leer en una consulta. Una conexión o un conjunto de datos pueden bajar estos cuatro, nunca subirlos                                                                                                                                                                                               |
| `QUERY_CACHE_DEFAULT_SECONDS`                                                         | 0 (sin caché)                                               | Segundos que vale un resultado guardado cuando ni el conjunto de datos ni su conexión eligen una política de caché. Con 0 (por defecto) todo se consulta a la fuente, como antes de la caché                                                                                                                                                              |
| `QUERY_CACHE_MAX_AGE_HOURS`, `QUERY_CACHE_INLINE_MAX_KB`                              | 720, 256                                                    | Horas que vive como máximo un resultado guardado, también con la política manual; y kilobytes (ya comprimido) desde los que un resultado va al almacenamiento de archivos y en la caché queda solo su referencia                                                                                                                                          |
| `AGENT_DATA_OUTPUT_DEFAULT`                                                           | `rows`                                                      | Qué recibe un agente de los datos de una conexión que no eligió su nivel. `rows`: filas, con las columnas sensibles vacías. `aggregates`: solo cifras que juntan filas. `structure`: ningún dato. Cada conexión elige el suyo en su pantalla                                                                                                              |
| `QUERY_RUN_RETENTION_DAYS`                                                            | 90                                                          | Días que se guarda el historial de ejecuciones; la limpieza horaria borra lo más viejo                                                                                                                                                                                                                                                                    |
| `UPLOAD_MAX_MB`, `MATERIALIZATION_MAX_ROWS`                                           | 200, 5000000                                                | Megabytes de cada archivo que sube una persona y filas que puede tener una tabla cargada desde un archivo. Se suben por trozos de 4 MB                                                                                                                                                                                                                    |
| `SAVED_DATASET_MAX_ROWS`, `SAVED_DATASET_MAX_MB`                                      | 5000000, 2048                                               | Filas y megabytes que puede tener la copia de un dataset guardado. Es el techo: cada dataset puede pedir menos. Pasarse hace fallar el refresco y se sigue leyendo la copia anterior                                                                                                                                                                      |
| `SAVED_DATASETS_WORKSPACE_MAX_MB`                                                     | 10240                                                       | Megabytes que pueden ocupar juntas las copias en uso de un espacio. Mientras se refresca una, la nueva y la anterior ocupan disco a la vez, así que deja libre al menos lo que pese la copia más grande                                                                                                                                                   |
| `QUERY_MAX_CONCURRENT`                                                                | 4                                                           | Consultas que corren a la vez contra una misma conexión, sumando todas las instancias. Cada conexión puede bajarlo (pantalla de la conexión), nunca subirlo                                                                                                                                                                                               |
| `QUERY_QUEUE_MAX`, `QUERY_QUEUE_WAIT_SECONDS`                                         | 16, 30                                                      | Las que no caben esperan su turno: a lo más tantas esperando por conexión y tantos segundos cada una. Pasado eso responden «demasiadas peticiones» (429)                                                                                                                                                                                                  |
| `QUERY_MAX_PER_PERSON`                                                                | 6                                                           | Consultas de primer plano que puede tener corriendo una misma persona, sumando todas sus conexiones y todas las instancias. En una conexión de tope 3 o más, una persona ocupa a lo más el tope menos 1: siempre queda un lugar para otra. Un valor mayor que el tope de la conexión no es un error: manda el menor                                       |
| `QUERY_QUEUE_PER_PERSON`                                                              | 8                                                           | Cuántas consultas de una persona pueden esperar en la cola de una conexión. Una persona no se queda con toda la cola; pasado esto, a ella sola se le responde «tienes demasiadas consultas» (429)                                                                                                                                                         |
| `QUERY_JOBS_PER_PERSON`                                                               | 20                                                          | Consultas largas de primer plano que una persona puede tener pendientes o corriendo. Los refrescos de lo vencido y el precalentado no cuentan. Pasado esto, pedir otra responde 429                                                                                                                                                                       |
| `MATERIALIZATION_POOL_MAX`                                                            | `DATABASE_POOL_MAX`                                         | Conexiones para leer el almacén de materialización por instancia, entre todos los espacios. Sin valor, las del pool de la base                                                                                                                                                                                                                            |
| `MATERIALIZATION_POOL_MAX_PER_SPACE`                                                  | la mitad del anterior, hacia arriba (mínimo 1)              | Cuántas de esas conexiones puede tener un solo espacio: ningún espacio ocupa todas las de una instancia. Mayor que el total no es un error: manda el total                                                                                                                                                                                                |
| `QUERY_JOB_TIMEOUT_SECONDS`                                                           | 900                                                         | Tiempo máximo de una consulta larga, la que se pide por `queries/jobs` y corre por la cola. Aparte del de las que esperan respuesta                                                                                                                                                                                                                       |
| `QUERY_JOB_RESULT_HOURS`                                                              | 24                                                          | Cuántas horas se guarda el resultado de una consulta larga antes de borrarlo                                                                                                                                                                                                                                                                              |
| `INSTALLATION_SIZE`                                                                   | `small`                                                     | La talla de la instalación: `small`, `medium` o `large` ([metas de tamaño](metas-de-tamano.md)). De ella salen los valores de fábrica de las tres de abajo                                                                                                                                                                                                |
| `SHAPE_WORKERS`, `SHAPE_WORKER_MEMORY_MB`                                             | los de la talla: 1 y 256 en la chica, 2 y 1024 en las otras | Hilos que calculan las formas de las páginas a la vez, en cada instancia, y el tope de memoria de cada uno en MiB (mínimo 128). Más hilos o más memoria por hilo piden más memoria en la máquina: con los de la talla, la forma más pesada cabe en lo que la talla le deja a la app ([ADR 0175](adr/0175-las-formas-corren-en-hilos.md))                  |
| `SHAPE_ROWS_MB`                                                                       | el de la talla: 96 en la chica, 768 en las otras            | Lo que pueden ocupar, sumadas, las filas de los pedidos de formas que esperan o corren, en MiB. Un pedido que no cabe recibe `rate_limited` en el acto; uno que no cabría ni solo sale con sus formas en `shape_too_heavy`. Si subes `QUERY_MAX_ROWS` o `QUERY_MAX_RESULT_MB`, súbelo también y mide ([ADR 0175](adr/0175-las-formas-corren-en-hilos.md)) |

**En la talla chica no todo resultado de fábrica admite formas.** Los topes de las consultas
(`QUERY_MAX_ROWS` 100.000, `QUERY_MAX_RESULT_MB` 50) dejan pasar resultados cuyas filas ocupan en
la memoria del proceso más que los 96 MiB de `SHAPE_ROWS_MB` de la chica. Lo que cuenta no son los
bytes del resultado sino lo que ocupan sus valores en la memoria (`resultMemoryBytes`): cada número
pesa su caja aunque en el resultado sea corto. Por ejemplo, 100.000 filas de 50 números ocupan 37
MiB de JSON y pesan 151 MiB: sus formas salen con `shape_too_heavy` (`limit: "rows"`) sin
calcularse, y la página muestra ese error en esos widgets. En la chica entran unas 63.000 filas de
ese ancho; 100.000 filas de unas 8 columnas mezcladas, aunque lleguen a los 50 MiB, sí entran (pesan
90). Para que entren todas, usa la talla mediana o sube `SHAPE_ROWS_MB` midiendo antes (ADR 0175 y
[ADR 0189](adr/0189-el-motor-de-forma-trabaja-por-columnas.md)).

**Todas las instancias, con la misma configuración de concurrencia.** Los topes de arriba
(`QUERY_MAX_CONCURRENT`, `QUERY_MAX_PER_PERSON` y la cola) los aplica cada instancia con lo que tiene
escrito. Si dos instancias los tienen distintos, vale el más estricto de los lugares que están en
uso (cada lugar guarda el tope con que se tomó), y la instancia que lo ve lo anota en el registro
(`query.slots.policy_mismatch`, a lo más una vez por minuto por conexión). Pero si la instancia más
estricta no tiene ningún lugar tomado en ese momento, la más floja no se entera de que existe: la
fuente puede ver hasta el tope más flojo. No se pierde ni se corrompe nada; solo deja de valer
«nunca más de N». Ponles a todas el mismo valor.

**Las consultas largas con una conexión llena (ADR 0118).** En toda la instalación, a lo más una
consulta larga entera (y una de una fuente con trabajos) le retiene un lugar a la cola directa de su
conexión: la que va a correr en la próxima oportunidad. En modo servidor esa oportunidad es una
corredora del propio proceso, que parte al soltarse un lugar (milisegundos; con las 8 ocupadas, cuando
termine la primera). En serverless es la próxima llamada de tareas: un minuto con el programador de la
plataforma, 20 segundos con el de `deploy/`. Si no corre ninguna llamada en 2 minutos, nada retiene y la
cola directa no espera a nadie. En una conexión de un solo lugar, ese lugar puede quedar vacío,
esperando a la consulta larga, hasta una llamada. Con el programador de la plataforma (60 s, más que
los 30 de `QUERY_QUEUE_WAIT_SECONDS`), quien espera en la cola directa puede recibir «demasiadas
peticiones» con la conexión vacía. Con el de 20 segundos el rato es menor, pero se suma a lo que ya
esperaba.

**La llave maestra se guarda aparte de la base.** Quien tenga la base y no la llave no puede leer
los secretos; quien pierda la llave pierde los secretos guardados y no hay forma de recuperarlos.
Guárdala en un gestor de secretos o en un lugar distinto de donde vive el respaldo de la base.

**A qué redes llegan los conectores.** Una conexión a una fuente de datos sale desde el servidor
de Mixto Lab, así que podría apuntar a lugares que solo ese servidor alcanza. Por eso:

- Las direcciones de metadatos de nube (donde una máquina en la nube entrega sus credenciales), las
  de enlace local y las que no se enrutan se bloquean siempre. No hay ajuste que las abra, y la
  revisión se hace con la dirección ya resuelta, también después de cada redirección.
- Las redes privadas, esta misma máquina y el espacio compartido de los proveedores de acceso se
  permiten por defecto (`CONNECTOR_PRIVATE_NETWORKS=allow`), porque quien instala para sí mismo
  suele tener sus bases en su red. Si la instalación la usan personas que no deberían ver la red
  interna, pon `deny`, o una lista con solo los rangos donde están las bases
  (`CONNECTOR_PRIVATE_NETWORKS=10.20.0.0/16, fd12::/16`).
- **Los servicios de la propia instalación no se alcanzan nunca**, diga lo que diga
  `CONNECTOR_PRIVATE_NETWORKS` ([ADR 0121](adr/0121-los-servicios-de-la-instalacion.md)). Salen
  solos de la configuración: la base de `DATABASE_URL` (el servidor y el puerto a los que conecta
  el conductor), el almacén de `S3_ENDPOINT`, el Redis de `REDIS_URL`, la dirección de `APP_URL` y
  el `PORT` en que escucha la app. Los que ninguna variable nombra se declaran en
  `CONNECTOR_INSTALLATION_SERVICES`: nombre o IP, con o sin puerto (`proxy`, `proxy:8080`,
  `10.0.0.5:5432`, `[fd00::5]:8080`); sin puerto, el servidor entero. El compose del modo servidor
  ya declara `app,proxy`.
  - Si el servicio está en una red privada o en esta máquina, se compara por la dirección ya
    resuelta y el puerto, también tras una redirección o con otro nombre que lleva ahí. Lo que sale
    de la configuración se bloquea solo en su puerto: en esta máquina, o en el servidor de una base,
    puede haber otras bases tuyas.
  - Si está en una dirección pública, se compara por nombre (sin importar mayúsculas ni el punto
    final) y por la IP que la configuración trae escrita: en una dirección pública caben muchos
    sitios, y bloquearla entera dejaría afuera a los que no son tuyos.
  - Para comparar, Mixto Lab pregunta por esos nombres en cada intento de conexión a una red privada.
    **Si un nombre no se resuelve, la conexión no pasa** y el mensaje dice de qué variable sale;
    cuál es, lo dice el registro (`connector.installation_unresolved`), no el mensaje, que lo lee
    quien usa la conexión. Pasa, por ejemplo, si
    `APP_URL` usa un nombre que solo conocen los equipos de la gente y no el servidor: haz que el
    servidor también lo resuelva, o abre `app` en `CONNECTOR_INSTALLATION_ALLOW` (el puerto en que
    escucha la app sigue cerrado).
- **Si tus datos están en el mismo servidor de Postgres que la app**, sus conexiones dan "That
  destination is not allowed", con "leads to this installation's database" en el mensaje de la
  fuente. Lo mejor es tenerlos en otro servidor o en otro puerto. Si no, pon
  `CONNECTOR_INSTALLATION_ALLOW=database`: abre solo la base de la app, y entonces quien administra
  conexiones puede intentar entrar con el usuario de la app (necesita su clave). Lo mismo vale para
  `files`, `cache` y `app`. El puerto en que escucha la app y lo declarado no se abren nunca: quien no
  quiere bloquear algo, no lo declara.
- Mixto Lab conoce las direcciones de metadatos de uso común. Si tu proveedor entrega los metadatos
  de la máquina en otra dirección de su red privada, súmala a `CONNECTOR_BLOCKED_NETWORKS`.
- Los conectores salen directo desde el servidor de Mixto Lab a la dirección que se revisó. No usan
  un intermediario de salida aunque el entorno tenga uno configurado: si la red solo deja salir
  por un intermediario, las fuentes de afuera no se alcanzan.

### Cómo viaja cada conexión

Lo que sale de la app hacia un servicio va cifrado, salvo hacia esta misma máquina o hacia lo que tú
declaras ([ADR 0120](adr/0120-tls-en-las-conexiones-de-la-instalacion.md)). La app no arranca
si no se cumple, y el aviso nombra la variable.

- **El almacén S3.** `S3_ENDPOINT` con `https://` va a cualquier servidor. Con `http://` solo se
  acepta hacia `localhost`, `127.0.0.1` o `::1`, o hacia un servidor que pongas en
  `PLAINTEXT_NETWORKS`. La decisión se toma con el texto de la dirección: Mixto Lab nunca resuelve un
  nombre para ver a qué red cae.
- **`PLAINTEXT_NETWORKS`.** Nombres de servidor, IP o rangos, separados por comas. Un nombre cubre ese
  servidor y sus subdominios (`minio.interno` cubre `bucket.minio.interno`, no `malminio.interno`);
  una IP o un rango cubre solo las direcciones escritas como IP, y un nombre no cubre una IP. Declarar
  un nombre es afirmar que tu red lo lleva a un lugar de confianza: si su DNS apuntara afuera, lo
  que viaje saldría en claro. `0.0.0.0/0` lo abre todo y es lo que dice.
- **La base, en los dos modos.** La clave del usuario de la base viaja en cada conexión. Si la base
  está en otra máquina, `DATABASE_URL` tiene que pedir TLS y verificar el certificado del
  servidor: **escribe `?sslmode=verify-full`**. La regla mira lo que el conductor de la base va a
  hacer, así que también valen la variable PGSSLMODE del conductor y `ssl=true`; no valen `no-verify` ni
  `uselibpqcompat=true` con `require`, que cifran sin comprobar con quién hablan. Una base en la
  propia máquina (también por un socket de Unix) o en un servidor de `PLAINTEXT_NETWORKS` no lo
  necesita; la base del compose (`db`) ya viene declarada. Se prefiere `verify-full` a `require`
  porque en la próxima versión mayor del conductor `require` pasa a cifrar sin verificar, y la regla
  lo rechazaría. `db:migrate` y `reset-link` revisan lo mismo antes de conectarse.
- **Los certificados se comprueban siempre.** Con `NODE_TLS_REJECT_UNAUTHORIZED=0` la app no
  arranca: esa variable hace que se acepte cualquier certificado en todas las conexiones. Si un
  servidor usa tu propia autoridad de certificados, pon el archivo de su certificado en
  `NODE_EXTRA_CA_CERTS`.
- **Redis.** `REDIS_URL` con `redis://` solo se acepta hacia esta máquina o un servidor de
  `PLAINTEXT_NETWORKS`; hacia otra máquina la app no arranca (ADR 0131): usa `rediss://` o declara
  el servidor. Con el Redis del compose, declara `redis` (`PLAINTEXT_NETWORKS=redis`).
- **Si actualizas** y tu `.env` tiene un `S3_ENDPOINT` con `http://` hacia otra máquina, la versión
  nueva no arranca y dice por qué. Antes de actualizar, pásalo a `https://` o declara el servidor
  en `PLAINTEXT_NETWORKS`. Si tu base está en otra máquina, agrega `?sslmode=verify-full` a
  `DATABASE_URL` (en serverless, antes de publicar), y quita `NODE_TLS_REJECT_UNAUTHORIZED` si la
  tenías. En modo servidor, `./install.sh` le pregunta a la versión nueva si arrancaría antes de
  detener la que corre. Si usas el perfil `redis` del compose, suma `PLAINTEXT_NETWORKS=redis` a
  `.env` antes de actualizar.
- **El tramo interno del modo servidor** (programador, proxy y app, dentro de la red de Docker) va en
  HTTP. Basta mientras todo corra en una sola máquina; ver el ADR 0120 para saber cuándo deja de valer.

### La caché en Redis (opcional)

Con más de una instancia la caché va compartida. Por defecto vive en la base de la app
(`CACHE_DRIVER=postgres`); si prefieres que no la cargue, pon `CACHE_DRIVER=redis` y `REDIS_URL`
(ADR 0097). Sirve igual en modo servidor y en modo serverless. Sin `REDIS_URL`, o con una
dirección mal escrita, la app se niega a arrancar y nombra la variable; nunca repite la dirección,
porque lleva la clave.

- **Qué guarda.** Resultados de consultas, los reclamos que evitan calcular lo mismo dos veces y las
  generaciones con que se invalida (`qepoch/…`). No hace falta que persista nada (`--save ""` y sin
  `appendonly`) ni respaldarlo, ni elegir una política de memoria en particular: si Redis se
  reinicia, pierde claves o las expulsa por falta de memoria, lo que pasa es una consulta de más.
  Una generación perdida se crea nueva, así que un resultado que alguien invalidó no vuelve a
  entregarse (ADR 0097).
- **Una base de Redis por instalación.** Cada instalación usa su propio Redis, o su propia base de
  Redis (el `/<número>` de `REDIS_URL`). Las claves de la caché llevan siempre el mismo prefijo, y
  las de dos instalaciones sin relación no chocan porque sus identificadores son distintos. Pero
  **una copia restaurada desde el respaldo de otra instalación** (una de pruebas hecha con el
  respaldo de la real, por ejemplo) **tiene los mismos identificadores**: si las dos apuntan al
  mismo Redis comparten resultados guardados, generaciones de invalidación y reclamos, y una puede
  entregar lo que calculó la otra. Esa copia no comparte el Redis de la original: dale otro, u otra
  base (`/1`, `/2`…), antes de arrancarla.
- **Qué Redis.** Un solo servidor (no Redis Cluster), probado con Redis 7. La hora que manda para
  saber qué venció es la de Redis, no la de las instancias de la app.
- **Siempre con clave.** Por defecto los conectores pueden llegar a las redes internas (ver "A qué
  redes llegan los conectores"), y un Redis sin clave en esa red es lo que más conviene proteger.
  Pon clave, y deja fuera su rango con `CONNECTOR_BLOCKED_NETWORKS` si no necesitas lo contrario.
  Si la clave trae caracteres especiales (`@`, `/`, `:`), escríbela codificada en la dirección
  (`%40`, `%2F`, `%3A`).
- **En modo servidor con Docker**, el compose trae un Redis opcional, apagado de fábrica: ver
  [Instalar en modo servidor](despliegue/servidor.md#caché-en-redis-opcional).
- **Un Redis aparte** (el tuyo, o uno administrado, también en modo serverless): solo `REDIS_URL`,
  con `rediss://` si está en otra máquina (se comprueba su certificado); con `redis://`, el servidor
  tiene que estar en `PLAINTEXT_NETWORKS`.
- **Si Redis no responde.** Cada operación espera como mucho `REDIS_COMMAND_TIMEOUT_SECONDS` y
  falla con un error a la vista; esa conexión se cierra y la app abre otra sola cuando Redis
  vuelve. Quien calcula una consulta no se queda esperando a la caché. Un comando que ya salió
  hacia un Redis que no contestaba puede ejecutarse cuando despierte: en un reclamo eso es un
  reclamo que nadie calcula, y vence solo en segundos.
- **Cambiar de una caché a otra.** Lo guardado en la anterior no pasa a la nueva: se vuelve a
  calcular. No se pierde ningún dato.

### El límite de peticiones

Cuatro cosas que abren la red hacia afuera tienen tope por ventana, y no se pueden apagar (ADR 0125
y 0133): el inicio de la entrada con proveedor de identidad, la vuelta desde ese proveedor, las
pruebas de una conexión guardada y las pruebas de datos que todavía no se guardan (borradores). Se
cuenta en la base de la app, así que vale igual con varias instancias y en serverless. Dos
instancias con topes distintos comparten la cuenta: cada una compara con el suyo, así que de hecho
manda el menor.

- **Pruebas de conexión (una hora).** Cada persona tiene un tope para todas sus pruebas
  (`CONNECTION_TEST_MAX_PER_PERSON`), uno por conexión guardada
  (`CONNECTION_TEST_MAX_PER_PERSON_AND_CONNECTION`) y uno para sus borradores
  (`CONNECTION_DRAFT_MAX_PER_PERSON`, sin importar el espacio). Además, cada conexión
  (`CONNECTION_TEST_MAX_PER_CONNECTION`) y cada espacio (`CONNECTION_DRAFT_MAX_PER_WORKSPACE`) tienen
  el suyo, que suman todas las personas. Cada tope compartido es mayor que lo que una sola persona
  puede gastar de él; si lo escribes menor o igual, la app no arranca. Con los valores de fábrica, una
  persona puede hacer a lo más 60 pruebas por hora (1 440 al día) y 30 borradores por hora (720 al
  día). Cada prueba que corre sigue dejando su fila `connection.tested` en la auditoría; la que se
  rechaza no deja ninguna. Guardar o editar una conexión no pide probarla: quien llega al tope
  puede seguir guardando.
- **Inicio de la entrada con proveedor (15 minutos).** Cada dirección de origen puede empezar
  `OIDC_START_MAX_PER_ADDRESS` entradas con proveedor. Un inicio que termina en entrada se
  descuenta una sola vez, así que una oficina entera detrás de una misma dirección puede entrar a
  la vez; lo que se gasta son los inicios que no terminan. Pasado el tope, la persona vuelve a la
  pantalla de entrada con un aviso, sin cookie de flujo y sin que la app llame al proveedor.
- **Vuelta del proveedor (15 minutos).** Una misma cookie de flujo sirve `OIDC_CALLBACK_MAX_PER_FLOW`
  veces. Además se cuentan las vueltas que **no** terminaron en entrada, por dirección de origen
  (`OIDC_CALLBACK_MAX_FAILURES_PER_ADDRESS`) y entre todas (`OIDC_CALLBACK_MAX_FAILURES`). La de
  todas cuenta solo las vueltas que llegaron a hablar con el proveedor: una vuelta que la app
  descarta antes (una cookie que no sirve, un estado que no calza, un proveedor que no contesta su
  configuración) no la gasta. Una entrada que sale bien no gasta cupo. Pasado el tope, la persona
  vuelve a la pantalla de entrada con un aviso y la app no llama al proveedor; la entrada con correo
  y contraseña sigue funcionando.
- **El proveedor que no contesta.** Si el proveedor no entrega su configuración, la app guarda ese
  fallo `OIDC_DISCOVERY_RETRY_SECONDS` segundos: en ese rato las entradas con proveedor fallan sin
  volver a preguntarle, y no gastan cupo del inicio. Pasado ese rato vuelve a preguntar.
- **La fila de contraseñas.** Comparar una contraseña cuesta, y cada proceso compara a lo más dos a
  la vez. Las que llegan mientras tanto esperan en una fila de 32. Si la fila está llena, la entrada
  responde "hay muchas entradas a la vez, prueba en unos segundos" al instante, sin comparar nada y
  sin contarlo como intento fallido. Con `CLIENT_IP_HEADER`, una sola dirección no alcanza a
  llenarla: su tope de intentos (30) es menor que lo que cabe. El registro lo dice:
  `auth.sign_in_blocked` con `by: "queue"`.
- **Sin `CLIENT_IP_HEADER`, el límite por dirección no existe.** En serverless es obligatoria (la
  app no arranca sin ella). El compose del modo servidor la fija. En modo servidor sin ella (la app
  recibe las peticiones directo, sin intermediario, o hay un proxy propio y no se le dijo a la app de
  qué cabecera sale la dirección), la app no sabe de dónde viene cada petición: no corre el tope del
  inicio ni el de la vuelta por dirección, y quedan el de la cookie de flujo y el de todas juntas.
  El costo: una sola fuente puede agotar el de todas (`OIDC_CALLBACK_MAX_FAILURES`) con vueltas que
  sí llegan al proveedor y frenar la entrada con proveedor para todos quince minutos, una y otra
  vez; y puede llenar la fila de contraseñas, que entonces rechaza también a quien entra bien. El
  registro lo dice: `request.rate_limited_shared` con `by: "global"`, o `auth.sign_in_blocked` con
  `by: "queue"`. Poner `CLIENT_IP_HEADER` (y `TRUSTED_PROXIES` si el intermediario encadena
  direcciones) deja que cada dirección gaste solo lo suyo.
- **Con `CLIENT_IP_HEADER` y una petición que no la trae.** Todas las peticiones sin dirección
  comparten una sola llave para el inicio y la vuelta, como si vinieran de la misma dirección, y
  cada una deja `auth.address_unresolved` en el registro. Si aparece, el intermediario no está
  poniendo la cabecera.
- **Dónde se ve.** Cada petición rechazada deja una línea `request.rate_limited` (llave de una
  persona, una dirección o un flujo) o `request.rate_limited_shared` (llave de todos: la global,
  la de una conexión o la de un espacio), con `scope` y `by`, y con tope de líneas por ventana
  (ADR 0122). El inicio rechazado va con `scope: "oidc_start"`. Nunca lleva el correo, la cookie ni
  la clave de nadie.
- **Crear y cambiar conexiones.** Crear una conexión, o cambiar a dónde o con qué clave se conecta,
  cuenta en los mismos cupos `CONNECTION_TEST_MAX_*` que probarla: abrir después su catálogo o
  consultarla probaría esa clave igual. Sin cupo no se guarda nada y la pantalla dice cuánto
  esperar. Cambiar el nombre o guardar sin escribir una clave no cuenta.
- **La puerta de los agentes (`/api/mcp`).** Se entra con una llave de agente en la cabecera
  `Authorization`, que el intermediario tiene que dejar pasar. Con `CLIENT_IP_HEADER`, los intentos
  con llaves que no valen se frenan por dirección (`scope: "agent_key"`; una llave que vale entra
  igual); las llamadas a cada
  herramienta se cuentan por llave y por minuto (`scope: "agent_call"`). Hoy la app todavía no deja
  crear llaves, así que nadie puede entrar.

### Widgets de prueba

El repo trae dos widgets de prueba (`x-mixto-prueba-valor`, que dibuja las filas que le llegan, y
`x-mixto-prueba-rota`, que falla a propósito). Los usan los recorridos de punta a punta y la
verificación a mano de la app (ADR 0166). Hacen falta dos variables:

- `MIXTO_BUILD_TEST_WIDGETS=1` **al armar** (`MIXTO_BUILD_TEST_WIDGETS=1 pnpm build`). Sin ella su
  código no entra en el armado. La imagen del modo servidor se arma sin ellos y lo comprueba, y un
  despliegue serverless no tiene que ponerla.
- `ENABLE_TEST_WIDGETS=1` **al correr**. Sin ella no existen aunque el armado los traiga: ninguna
  página con ellos se publica ni se dibuja. Con un armado sin ellos, ponerla no hace aparecer nada.

Una instalación real no pone ninguna de las dos.

## 3. Crear las tablas

```
DATABASE_URL=postgres://… pnpm --filter @mixto/db db:migrate
```

Con la base en otra máquina, la dirección lleva `?sslmode=verify-full`
(["Cómo viaja cada conexión"](#cómo-viaja-cada-conexión)).

Es seguro correrlo más de una vez, y también a la vez desde varias instancias. Las migraciones son
solo hacia adelante: para actualizar, se corre otra vez con el código nuevo, **con todas las
instancias anteriores detenidas** (ver [Actualizar](#actualizar)).

## 4. Arrancar

La construcción deja una salida `standalone` que corre sola con Node. Le faltan los archivos
estáticos: se copian una vez después de cada construcción, y se arranca.

```
cp -r apps/web/.next/static apps/web/.next/standalone/apps/web/.next/static
node apps/web/.next/standalone/apps/web/server.js
```

Con las variables de arriba puestas en el entorno. Escucha en el puerto 3000 (`PORT` lo cambia;
`HOSTNAME` elige la interfaz, por defecto todas). `pnpm --filter @mixto/web start` (`next start`)
arranca, pero Next avisa que con esta salida no es el camino previsto: no lo uses para instalar.
Pon delante un servidor que ponga HTTPS; sin HTTPS, `APP_URL` tiene que ser `http://` y las
cookies de sesión no llevan la marca de seguridad del navegador.

## 5. Primer arranque

Abre `APP_URL`: sin usuarios te lleva a `/setup`. Ahí creas a la persona propietaria y el primer
espacio de trabajo (nombre, dirección, zona horaria, idioma, moneda y primer día de la semana).
Cuando termina, `/setup` responde 404 y el registro queda cerrado: de ahí en adelante se entra
solo por invitación, desde Ajustes, Miembros.

## 6. Dejar andando las tareas programadas

La app no tiene un proceso aparte para las tareas: alguien las despierta llamando a una dirección.
Programa una llamada **cada minuto** con el secreto de la instalación:

```
curl -fsS -X POST -H "Authorization: Bearer $TICK_SECRET" "$APP_URL/api/internal/tick"
```

Con `cron`, con el programador de la plataforma donde corra, o con
[`deploy/scheduler.mjs`](../deploy/scheduler.mjs), un programador mínimo que solo pide Node 24
(`TICK_URL=… TICK_SECRET=… node deploy/scheduler.mjs`). Si lo copias fuera del repo, lleva
junto a él [`llamado-directo.mjs`](../deploy/llamado-directo.mjs): sin ese archivo no parte. Con dos o más
instancias da igual cuál reciba la llamada: solo una toma cada tarea. Cada llamada responde cuando
terminan las tareas que tomó; la limpieza de la hora puede tardar unos minutos.

La tarea `heartbeat` deja una corrida por minuto: si el programador se detiene, se nota en la
falta de corridas recientes.

## 7. Entrar con un proveedor de identidad (opcional)

Con `OIDC_ISSUER`, `OIDC_CLIENT_ID` y `OIDC_CLIENT_SECRET` puestos, la pantalla de entrada suma un
botón. En el proveedor se registra la dirección de vuelta `APP_URL/api/auth/oidc/callback`. Entrar
con el proveedor no crea cuentas: la persona tiene que tener ya una cuenta con ese correo, y el
proveedor tiene que declarar el correo como verificado.

## 8. Correo y recuperación de contraseña (opcional)

Mixto Lab funciona sin mandar correos. Lo único que cambia es cómo se recupera una contraseña
olvidada:

- **Sin correo** (por defecto). Quien administra el espacio abre Ajustes, Miembros, y genera un
  enlace para esa persona. Lo copia y se lo entrega por el medio que prefiera. Nadie puede
  generarse un enlace a sí mismo, ni a alguien con un rol más alto que el suyo, ni a quien puede
  entrar con el proveedor de identidad (esa persona entra por ahí), ni a alguien que
  además pertenece a un espacio que quien lo genera no administra.
- **Con correo**. Con `SMTP_HOST` y `MAIL_FROM` puestos, la pantalla de entrada ofrece "¿Olvidaste
  tu contraseña?" y la persona recibe el enlace en su correo. En este modo los administradores ya
  no generan enlaces a mano.

En los dos casos el enlace sirve una sola vez y vence a los 30 minutos, y al cambiar la contraseña
se cierran todas las sesiones abiertas de esa cuenta.

`SMTP_SECURITY` dice cómo viaja el correo hasta el servidor: `starttls` (por defecto, puerto 587)
y `tls` (puerto 465) exigen cifrado y un certificado válido; `none` manda en claro, no admite
usuario ni contraseña y solo sirve para un servidor en la propia máquina o red. `MAIL_FROM` es la
dirección que firma los correos, sola (`avisos@ejemplo.test`); el servidor de correo tiene que
aceptar envíos con ella.

`APP_URL` tiene que ser la dirección real de la instalación: los enlaces de los correos salen de
ahí, no de la petición. Y para que el tope de pedidos por dirección de red funcione detrás de un
intermediario, hay que decirle a la app en qué cabecera viene la dirección (`CLIENT_IP_HEADER`).

### Cuando nadie puede generar el enlace: el comando de consola

A veces nadie puede generar el enlace desde la pantalla: la única persona propietaria de una
instalación sin correo olvidó su contraseña, la persona está en espacios sin un administrador en
común, o perdió su casilla en una instalación con correo. Para eso, quien opera la instalación
tiene un comando que genera el enlace de una persona por su correo:

```
reset-link <correo>
```

- Escribe **solo el enlace**, en una línea, en la salida estándar. Entrégalo a la persona por un
  medio seguro: quien lo tenga puede elegir la contraseña de esa cuenta.
- El enlace es el mismo de siempre: sirve una sola vez, vence a los 30 minutos y reemplaza al
  enlace anterior de la persona, si tenía uno. Al usarlo se cierran todas sus sesiones. Los 30
  minutos se cuentan con el reloj de la base, no con el de la máquina donde corres el comando.
- El enlace queda a la vista en tu consola. No corras el comando donde lo que sale quede
  guardado (un trabajo automático, una consola compartida) ni lo mandes a un archivo.
- **No pide, no muestra ni guarda contraseñas.** La persona elige la suya al abrir el enlace. En
  la base queda solo la huella del enlace, nunca el enlace.
- Deja una fila de auditoría en cada espacio de la persona ("Enlace de contraseña generado desde
  la consola de la instalación"), sin autor: quien opera no es una cuenta de Mixto Lab. Cuando la
  persona cambia la contraseña queda otra fila, que dice que el enlace salió de la consola.
- A la salida de errores va un registro en JSON con de quién es el enlace y hasta cuándo vale,
  sin el enlace. Si no hay cuenta con ese correo, termina con código 1 y no genera nada.
- Funciona con o sin correo configurado, y también para quien entra con el proveedor de
  identidad. En ese caso genera el enlace igual y deja un aviso en la salida de errores
  (`ops.reset_link.signs_in_with_provider`): esa persona entra sin contraseña y no notaría que
  alguien le puso una. Confirma quién te pide el enlace antes de entregarlo.
- Solo usa `DATABASE_URL` y `APP_URL`: el enlace sale de `APP_URL`.

Cómo se corre según la forma de instalar:

| Forma           | Orden                                                                                                                          |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Modo servidor   | Desde `deploy/server`: `docker compose exec app node ops/reset-link.mjs ana@ejemplo.test`. Usa las variables de la instalación |
| Modo serverless | Desde una máquina con el código: `DATABASE_URL=… APP_URL=… pnpm -s --filter @mixto/web reset-link ana@ejemplo.test`            |
| A mano          | Con las variables de la instalación en el entorno: `pnpm -s --filter @mixto/web reset-link ana@ejemplo.test`                   |

En serverless sirve cualquiera de las dos direcciones de la base, la del intermediario o la
directa. Quien puede correr este comando ya tiene la base de la instalación: por eso no pasa por
las reglas de los administradores. Cuida quién tiene acceso a la máquina y a esas variables.

Si la persona perdió su casilla y la casilla quedó en manos de alguien más, el comando no
alcanza: mientras la cuenta tenga ese correo, quien tenga la casilla puede pedir otro enlace
desde la pantalla de entrada. Cambiar el correo de una cuenta todavía no existe en Mixto Lab.

## 9. Comprobar que quedó bien

- `/login` carga y `/setup` responde 404 una vez creado el propietario.
- Ajustes, Auditoría, muestra la fila de espacio creado.
- Ajustes, Miembros: invitas a alguien, abres el enlace en otro navegador y entra.
- Las corridas del latido de la base crecen una por minuto
  (`select count(*) from job_run` con el filtro que prefieras).

Si tienes el código a mano, los recorridos de punta a punta hacen todo esto solos contra una
base de prueba: `pnpm --filter @mixto/web exec playwright install chromium` y después
`pnpm --filter @mixto/web test:e2e`, con la app construida y Postgres en
`FLOWS_ADMIN_DATABASE_URL` (por defecto `postgres://postgres:postgres@localhost:5432/postgres`).
Los recorridos crean sus propias bases (`mixto_flows` y las que empiezan con ese nombre) y las
hacen de nuevo en cada corrida: no tocan la tuya. En la base a la que apunta
`FLOWS_ADMIN_DATABASE_URL` crean además los esquemas de sus fuentes de prueba, y en el servidor,
cuentas de solo lectura.

Los recorridos no usan puertos fijos: cada corrida toma puertos libres al arrancar (ADR 0235).
Dos copias del código pueden correrlos a la vez, cada una con su Postgres (y con su Redis y su
bucket, si se le dan). Si comparten Postgres, la segunda no parte y lo dice: las bases de los
recorridos se llaman igual.

El usuario de `FLOWS_ADMIN_DATABASE_URL` no tiene que ser superusuario, pero necesita cinco
cosas (ADR 0071):

- **crear bases** (`CREATEDB`): cada instalación de los recorridos crea la suya;
- **crear roles** (`CREATEROLE`): las fuentes de prueba y el almacén de la app crean cuentas de
  solo lectura;
- **ser dueño de la base a la que apunta**: ahí van los esquemas de las fuentes, y un recorrido
  la usa como la cuenta que puede escribir;
- **ver las consultas de otras cuentas** (ser miembro de `pg_read_all_stats`): los recorridos de
  cancelar miran en la fuente que la consulta se cortó;
- **dar `pg_read_server_files` a otra cuenta** (tenerlo `with admin option`): un recorrido
  comprueba que con una cuenta así no se consulta.

Lo más simple es darle una base propia. Un superusuario lo deja listo una vez, con el nombre y
la clave que quieras:

```
create role recorridos login createdb createrole password 'una-clave-inventada';
grant pg_read_all_stats to recorridos;
grant pg_read_server_files to recorridos with admin option;
create database recorridos owner recorridos;
```

Y `FLOWS_ADMIN_DATABASE_URL=postgres://recorridos:una-clave-inventada@localhost:5432/recorridos`.
Si al usuario le falta algo de la lista, los recorridos no parten y dicen qué le falta.

## Actualizar

1. **Detén todas las instancias que corren la versión anterior**, en todas las máquinas, y la
   llamada de las tareas programadas. No se actualiza de a una instancia: mientras se actualiza,
   la app no atiende.
2. Comprueba que no queda ninguna (abajo).
3. Toma un respaldo de la base: es lo que permite volver atrás
   ([despliegue/restaurar.md](despliegue/restaurar.md)).
4. Trae el código nuevo, constrúyelo (paso 1), migra (paso 3) y arranca (paso 4).

**Por qué todas antes.** Una instancia vieja no entiende lo que la versión nueva migró y puede
guardar algo que la nueva no espera. En la versión en que cada conexión de archivos pasó a tener sus
propias tablas ([ADR 0064](adr/0064-archivos-cada-conexion-con-sus-tablas.md)) es obligatorio: una
instancia vieja sigue cargando en el lugar anterior del espacio, que la versión nueva ya dejó
atrás, y puede dejar dos copias de una tabla sin forma de saber cuál vale, o borrar la fila de una
tabla que la conexión sigue leyendo.

**La versión que bloquea los servicios de la instalación (ADR 0121)** deja de alcanzar, desde una
conexión, la base de la app, su almacén, su Redis y la propia app. Si tenías una conexión a una
base en el mismo servidor de Postgres que la app, su prueba y sus consultas fallan con "leads to
this installation's database": la conexión y sus datasets no se pierden, y vuelven a andar con
`CONNECTOR_INSTALLATION_ALLOW=database` (ver "A qué redes llegan los conectores"). La app tampoco
arranca si el conductor de la base no puede leer `DATABASE_URL`, o si `CONNECTOR_INSTALLATION_SERVICES`,
`CONNECTOR_INSTALLATION_ALLOW` o `PORT` están mal escritas: el error nombra la variable.

**La versión con los topes por persona (ADR 0114)** vacía los lugares de la conexión (son préstamos con
vencimiento) y les quita el apunte a las consultas largas que corrían. Con las instancias viejas
detenidas, nada se pierde: las consultas largas abiertas vuelven a pedir su lugar al reclamarse. La
migración toma la tabla de lugares entera mientras corre, así que una instancia vieja que insertara
en ese momento espera y no la hace fallar. Una instancia vieja que **siguiera viva después** de
actualizar no sabe de la persona y no puede tomar lugares: sus consultas directas fallan con un error
interno (500), no con uno claro, y las consultas largas que tome quedan interrumpidas. No se pierde ni
se corrompe nada, pero tampoco hay forma de que esa instancia funcione: detén todas antes.

**Cómo comprobar que no queda ninguna.** Con las instancias detenidas, en la base, con la
credencial de la app:

```sql
select pid, usename, application_name, backend_start, state, query_start
  from pg_stat_activity
 where datname = current_database() and pid <> pg_backend_pid()
   and backend_type = 'client backend';
```

Si no devuelve nada, no queda ninguna. Las instancias entran con el usuario de `DATABASE_URL`, y el
almacén de archivos con usuarios `mixto_reader_…` (aplicación `mixto-materialization-reader`). Una
sesión que está corriendo una consulta (`state` = `active`) puede ser de una instancia ya detenida:
la base no nota que el cliente se fue hasta que la consulta termina, y entonces la cierra. Una
sesión de la app que no está corriendo nada (`idle` o `idle in transaction`) y cuya instancia
desapareció sin cerrarla, la base la cierra sola en alrededor de un minuto (ADR 0134). Eso vale con
conexión directa a la base o con un intermediario de conexiones en modo sesión. Con uno en modo
transacción, los ajustes de sesión que pone la app no llegan a cada conexión del intermediario a la
base: ahí el plazo va en el intermediario (su plazo para una transacción quieta) o en el rol de la
base, con `alter role <usuario de la app> set idle_in_transaction_session_timeout = '60s'`. Lo que
se ve es lo que está conectado en ese momento: una instancia sin ninguna conexión abierta no
aparece, por eso lo primero es detener todas las que conoces. Si la base está detrás de un
intermediario de conexiones, la base ve al intermediario y no a cada instancia: comprueba en cada
máquina que la app no corre.

### Si la cola dice que quedó una instancia anterior

Si una instancia con el código anterior siguió corriendo después de actualizar y vuelve a escribir
en un espacio cuyo lugar anterior ya se retiró, la tarea `materialization.convert_shared` termina
con error en cada vuelta (cada hora) y en el registro queda `materialization.legacy_reappeared`
con el espacio (`workspaceId`) y lo que se vio: `role`, si el rol de lectura del espacio volvió a
existir, y `tables`, cuántas tablas nuevas hay en su esquema anterior. La app no toca ninguna de
las dos copias: cada conexión sigue leyendo la suya.

1. **Detén esa instancia**, y comprueba que no queda ninguna (arriba).
2. **Mira las dos copias.** La que lee la conexión está en el esquema
   `mixto_data_c_<conexión sin guiones>`; la que dejó la instancia anterior, en
   `mixto_data_<espacio sin guiones>`. Ahí, lo que quedó al retirar lleva en su comentario la nota
   `mixto/materialization-retired/v1`; lo que no la lleva es de la instancia anterior. El esquema
   `mixto_data_d_<espacio sin guiones>` no entra en esto: tiene las copias de los datasets
   guardados.
3. **Decide y borra la marca de la retirada:**

   ```sql
   delete from mixto_data_load.mixto_retired where workspace_id = '<espacio>';
   ```

   En la vuelta siguiente la cola vuelve a las reglas de antes de la retirada. Si la fila de esa
   tabla dice que la última carga que terminó es la de la instancia anterior, **esa copia pasa a
   la conexión y reemplaza a la que leía**. Si dice que es la de la conexión, la del espacio queda
   sin dueña. Si no se puede saber (otra carga empezó después), quedan las dos y la cola avisa
   `materialization.legacy_unsettled` hasta que esa tabla se vuelva a cargar o se quite desde la
   app. Para que no pase la de la instancia anterior, vuelve a cargar esa tabla desde la app antes
   de borrar la marca: la fila pasa a describir la copia de la conexión.

Después la cola retira de nuevo el lugar del espacio, y vuelve a avisar de los datasets que
nombran tablas de otra conexión (`materialization.dataset_split`).

Lo que la cola no puede ver es lo que una instancia anterior **quitó**: borra la fila y deja la
tabla en el lugar de la conexión, que la sigue leyendo aunque la pantalla no la muestre, hasta que
se carga otra con ese nombre o se quita la conexión. Por eso lo primero es detenerlas todas.

## Qué máquina elegir

Las tallas y sus máquinas mínimas están en [metas-de-tamano.md](metas-de-tamano.md): una instancia
de 2 GB con Postgres en la misma máquina para la talla chica, dos instancias de 4 GB con un
Postgres aparte para la mediana. Son hipótesis, todavía sin medir.
