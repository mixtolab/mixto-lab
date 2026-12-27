# Instalar en modo servidor

F0, tarea 14. Una máquina con Docker, un comando, y queda la app con HTTPS, dos instancias,
tareas programadas y respaldo diario. Lo que hay detrás está en el
[ADR 0016](../adr/0016-despliegue-en-modo-servidor.md).

## Qué necesitas

- Una máquina con Linux, **Docker** y **Docker Compose** (`docker compose version` responde).
  Para la talla chica alcanza con 2 GB de memoria ([metas de tamaño](../metas-de-tamano.md)).
  Di la talla en `INSTALLATION_SIZE` (`small`, `medium` o `large`; sin ella, `small`): de ella
  sale cuántos hilos calculan las formas de las páginas (agrupar, sumar, ordenar sobre un
  resultado), con cuánta memoria cada uno y cuánto pueden ocupar las filas de los pedidos de formas
  en curso ([ADR 0175](../adr/0175-las-formas-corren-en-hilos.md)). En la chica, 1 hilo de 256 MiB
  y 96 MiB de filas en curso: con la forma más pesada que el documento admite, los topes de fábrica y
  la cola llena, lo que la app usa por las formas queda dentro de los 1.152 MiB que la talla le
  supone a la app, con Postgres y el sistema en los otros 896 (la cuenta, que es una hipótesis, está
  en las metas de tamaño). Un pedido de formas cuyas filas no caben en lo que queda recibe en el
  acto un error de «hay mucha gente pidiendo» (`rate_limited`), sin tumbar nada. El tope de cada
  hilo es el del montón de V8, no mira cuánta memoria libre tiene la máquina: si subes
  `SHAPE_WORKERS`, `SHAPE_WORKER_MEMORY_MB`, `SHAPE_ROWS_MB` o los topes de las consultas
  (`QUERY_MAX_ROWS`, `QUERY_MAX_RESULT_MB`) y la máquina no tiene la memoria, el sistema mata el
  proceso entero (caen las peticiones en vuelo y el contenedor se reinicia; las formas no escriben,
  así que no se pierde nada guardado). Si subes los topes de las consultas sin subir
  `SHAPE_ROWS_MB`, las formas de un resultado que no cabe salen con su error, sin calcularse. Mide
  antes con `pnpm exec tsx packages/query/src/measure/shape-measure.ts <zona> --hilo
  --talla=<talla> --relleno=430 --cola` (o `--hilos=<n> --memoria=<MiB> --cola=<MiB>` con tus
  valores).
- **Para armar la imagen, más memoria que para usarla**: `./install.sh` la arma en la misma máquina
  y el armado llega a unos 2,2 GB (medido el 27-dic-2026 en 4 núcleos amd64). Cabe con 3 GB para
  Docker y no cabe con 2: en una máquina de 2 GB, dale más memoria mientras instalas o actualizas.
  En Docker Desktop, asígnale 4 GB.
- Una copia de este repositorio en esa máquina.
- Un nombre que llegue a esa máquina (por ejemplo `bi.ejemplo.test`) y los puertos 80 y 443
  abiertos, para que el certificado se saque solo. Para una red interna o una prueba, ver
  `TLS_MODE=internal` más abajo. El nombre va sin puerto: otro puerto se da en `HTTPS_PORT`.

## Instalar

```
cd deploy/server
./install.sh bi.ejemplo.test
```

Eso es todo. El comando:

1. Crea `deploy/server/.env` con secretos nuevos al azar: clave de la base, `AUTH_SECRET`,
   `TICK_SECRET` y `MASTER_KEY`.
2. Construye la imagen de la app desde el código.
3. Levanta Postgres, aplica las migraciones, arranca dos instancias de la app, Caddy delante
   con HTTPS, el programador de tareas y el respaldo diario.
4. Espera a que todo responda sano y dice la dirección.

Después abre `https://bi.ejemplo.test/setup` y crea a la persona propietaria y el primer
espacio de trabajo.

**Copia la `MASTER_KEY` de `.env` a un lugar seguro fuera de la máquina.** Los respaldos no la
llevan, a propósito: quien tenga un respaldo y no la llave no puede leer los secretos guardados.
Sin ella, un respaldo restaurado no abre esos secretos.

Opciones que se pueden dar la primera vez (después se cambian en `.env` y se vuelve a correr
`./install.sh`). Un valor mal puesto se rechaza antes de crear nada, nombrando la variable:

| Variable           | Por defecto | Para qué                                                             |
| ------------------ | ----------- | -------------------------------------------------------------------- |
| `TLS_MODE`         | `auto`      | `internal`: certificado de una autoridad propia, para redes internas |
| `HTTP_PORT`        | 80          | Puerto de esta máquina para http (solo redirige a https)             |
| `HTTPS_PORT`       | 443         | Puerto de esta máquina para https                                    |
| `INSTANCE_COUNT`   | 2           | Instancias de la app                                                 |
| `BACKUP_TIME`      | `03:00`     | Hora desde la que se hace el respaldo diario                         |
| `BACKUP_TIMEZONE`  | `UTC`       | Zona de esa hora, como nombre de zona (por ejemplo la de tu ciudad)  |
| `BACKUP_KEEP_DAYS` | 14          | Días que se guardan los respaldos diarios                            |
| `MASTER_KEY`       | nueva       | La llave de una instalación anterior, para restaurar su respaldo     |

Ejemplo para una prueba en la propia máquina:
`TLS_MODE=internal HTTPS_PORT=8443 ./install.sh localhost`. El navegador avisará que no conoce la
autoridad del certificado; su raíz está en el volumen de Caddy
(`docker compose cp proxy:/data/caddy/pki/authorities/local/root.crt .`).

El proveedor de identidad (OIDC) se configura sumando sus variables a `.env` (`OIDC_ISSUER`,
`OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` y opcionales `OIDC_NAME`, `OIDC_SCOPES`) y volviendo a
correr `./install.sh`.

El envío de correo se configura igual: `SMTP_HOST` y `MAIL_FROM`, y si hacen falta `SMTP_PORT`,
`SMTP_SECURITY`, `SMTP_USER` y `SMTP_PASSWORD`. Sin él, el enlace para cambiar una contraseña lo
genera quien administra el espacio (ver la [guía de instalación](../instalacion.md)). Si nadie
puede generarlo desde la pantalla (por ejemplo, la única propietaria olvidó su contraseña), quien
opera la máquina lo genera con `docker compose exec app node ops/reset-link.mjs <correo>`
([detalle](../instalacion.md#cuando-nadie-puede-generar-el-enlace-el-comando-de-consola)).

## Qué queda corriendo

| Servicio    | Qué hace                                                                              |
| ----------- | ------------------------------------------------------------------------------------- |
| `db`        | Postgres 16. Sus datos viven en el volumen `db`                                       |
| `migrate`   | Aplica las migraciones pendientes y termina. La app espera a que termine bien         |
| `app`       | Dos instancias sin estado propio. Los archivos van al volumen `files`                 |
| `proxy`     | Caddy: HTTPS, reparto entre instancias. Es lo único con puertos abiertos hacia afuera |
| `scheduler` | Llama a `/api/internal/tick` cada 20 segundos por la red interna                      |
| `backup`    | Respaldo diario a `deploy/server/backups`                                             |
| `redis`     | Solo si lo pides (ver "Caché en Redis"): la caché compartida, en lugar de la base     |

`/api/internal/tick` no se ofrece hacia afuera: Caddy responde 404 a esa ruta. Con dos
instancias, el programador llama a una u otra, y cada tarea vencida la toma una sola: el latido
deja una corrida por minuto.

Las cabeceras de seguridad (política de contenido, HSTS y las demás) las pone la app, no Caddy
([ADR 0058](../adr/0058-cabeceras-de-seguridad-y-politica-de-contenido.md)). Si cambias el
`Caddyfile`, no agregues otra política de contenido: dos políticas se suman, y una sin el nonce
de cada respuesta bloquea los scripts de la app.

Para ver el estado: `docker compose ps` y `https://bi.ejemplo.test/api/health`, que responde
`{"status":"ok","database":"ok","masterKey":"ok","heartbeat":{"lastSucceededAt":"…"}}`. Si
`lastSucceededAt` se queda atrás, el programador no está llamando
(`docker compose logs scheduler`).

## Caché en Redis (opcional)

De fábrica la caché compartida vive en la base (`CACHE_DRIVER=postgres`) y el compose no levanta
ningún Redis. Para usar uno, suma esto a `deploy/server/.env` y vuelve a correr `./install.sh`:

```
COMPOSE_PROFILES=redis
CACHE_DRIVER=redis
REDIS_PASSWORD=<texto al azar: openssl rand -hex 24>
REDIS_URL=redis://:<la misma clave>@redis:6379
PLAINTEXT_NETWORKS=redis
```

`PLAINTEXT_NETWORKS=redis` es obligatorio con este `REDIS_URL`: la conexión al Redis del compose va en
claro por la red interna de Docker, y la app solo acepta hablar sin cifrar con su propia máquina o con
lo que `PLAINTEXT_NETWORKS` declara ([ADR 0131](../adr/0131-redis-sin-cifrar-solo-donde-se-declara.md)).
Si lo olvidas, la app **no arranca** y dice `REDIS_URL uses redis:// to redis, which is not this
machine or a server in PLAINTEXT_NETWORKS`; nunca viaja en claro sin que lo hayas declarado. Si ya
tenías `PLAINTEXT_NETWORKS` con otros valores, suma `redis` a la lista (`redis,minio.interno`).

Levanta un servicio `redis` (imagen con versión fija, solo en la red interna, sin puertos abiertos
hacia afuera) que **no arranca sin `REDIS_PASSWORD`**, no guarda nada en disco y, con
`REDIS_MAXMEMORY` (256 MB por defecto), expulsa lo menos usado en vez de llenarse: es una caché, y
lo que pierde se vuelve a calcular. Sin `COMPOSE_PROFILES=redis` el compose es el de siempre, y con
`CACHE_DRIVER=postgres` nada cambia aunque el servicio exista.

Si la clave trae `@`, `/` o `:`, escríbela codificada en `REDIS_URL` (`%40`, `%2F`, `%3A`); mejor
usa solo letras y números. Los plazos del cliente (`REDIS_CONNECT_TIMEOUT_SECONDS`,
`REDIS_COMMAND_TIMEOUT_SECONDS`, `REDIS_KEEPALIVE_SECONDS`) se pueden dar en el mismo `.env`. Para
usar un Redis que ya tienes, no pongas `COMPOSE_PROFILES`: solo `CACHE_DRIVER` y su `REDIS_URL`, con
`rediss://` si está en otra máquina (o, si lo quieres sin cifrar, su servidor en
`PLAINTEXT_NETWORKS`).

**Si ya usabas el perfil `redis` y actualizas:** antes de volver a correr `./install.sh`, suma
`PLAINTEXT_NETWORKS=redis` a `deploy/server/.env`. Sin eso, la versión nueva no arranca y el aviso
nombra `REDIS_URL`; la caché no se pierde (es una caché) y al declararlo todo sigue como estaba.
Más en la [guía de instalación](../instalacion.md#la-caché-en-redis-opcional).

## Respaldos

Cada día a `BACKUP_TIME` queda una carpeta `deploy/server/backups/mixto-<fecha UTC>` con la
base completa, los archivos de la instalación, un resumen (versión de la app y última migración)
y las huellas de todo (`SHA256SUMS`). Se guardan `BACKUP_KEEP_DAYS` días.

- Si la máquina o el servicio estaban detenidos a esa hora, el respaldo del día se hace al
  volver. Si falla (la base se estaba reiniciando, el disco se llenó), no queda ninguna carpeta
  a medias, se reintenta cada diez minutos y queda anotado: `docker compose logs backup`
  muestra `backup.done` o `backup.failed`.
- **Los respaldos no van cifrados** y traen la base entera: correos, huellas de contraseñas y
  sesiones. La carpeta y cada respaldo quedan con permiso solo para quien administra la
  máquina. Cuida igual la copia que saques afuera. Los secretos guardados (los que cifra la
  `MASTER_KEY`) sí van cifrados, y la llave no va en el respaldo.
- Respaldar ahora: `docker compose run --rm backup now` (con una etiqueta:
  `docker compose run --rm backup now antes-de-cambiar-algo`). Los que llevan etiqueta no se
  borran solos.
- **Copia los respaldos fuera de la máquina** con lo que uses para eso (otra máquina, un
  almacenamiento externo). Un respaldo que vive solo en el mismo disco se pierde con él.
- Para restaurar: [restaurar.md](restaurar.md).

## Actualizar

Trae la versión nueva del código (por ejemplo `git pull`) y corre otra vez:

```
cd deploy/server
./install.sh
```

Primero arma la versión nueva, con la app todavía andando, y le pregunta si arrancaría con tu
configuración. Si dice que no, nombra la variable que falta o sobra y no cambia nada. Recién
entonces detiene la app y el programador, comprueba que ningún otro contenedor
alcance la base y que nada más siga conectado a ella, y deja un respaldo con la etiqueta `antes-de-actualizar` (también si la instalación estaba
detenida). Si ese respaldo falla, no actualiza y lo dice. Recién después arranca la versión
nueva: termina de construirla, migra y arranca. Mientras tanto la app no atiende: es a propósito, para que ninguna
instancia vieja guarde algo en una base ya migrada.

**Todas las instancias con la versión anterior tienen que estar detenidas.** Las de esta
instalación las detiene el guion. Si levantaste otra a mano, o desde otra copia de este directorio,
detenla antes. En la versión en que cada conexión de archivos pasó a tener sus propias tablas
([ADR 0064](../adr/0064-archivos-cada-conexion-con-sus-tablas.md)) es obligatorio: una instancia
vieja sigue cargando en el lugar anterior del espacio y puede dejar dos copias de una tabla sin
forma de saber cuál vale, o borrar la fila de una tabla que la conexión sigue leyendo.

Cómo se comprueba, con la app detenida. Son dos preguntas, y con cualquiera de las dos que no salga
bien el guion no sigue y no cambia nada:

1. **Qué contenedores están en la red de la base.** La base no abre ningún puerto hacia afuera: le
   llega quien está en su red de Docker. Ahí tienen que estar solo la base, el proxy y el
   respaldo de esta instalación. Cualquier otro contenedor andando cuenta, y el guion lo nombra: una
   instancia levantada con `docker compose run` o con `docker run --network` aparece aunque en ese
   momento no tenga ninguna conexión abierta (sin tráfico las suelta a los diez segundos, así que
   mirar solo las sesiones puede dejarla pasar). Detén cada uno
   (`docker stop <nombre>`) y corre `./install.sh` otra vez. Si le agregaste otro contenedor a esa
   red (un monitor, por ejemplo), también hay que detenerlo mientras se actualiza.
2. **Quién sigue conectado a la base** (fuera de los respaldos). Si queda alguien, dice quién
   (`pid`, usuario, aplicación, desde cuándo y si está corriendo una consulta). Si todas las
   instancias están detenidas y la sesión está corriendo una consulta, es una que dejó una
   instancia al detenerse: la base no nota que el cliente se fue hasta que la consulta termina, y
   entonces la cierra. Espera y vuelve a correrlo.

Si no puede preguntar alguna de las dos, tampoco sigue. No detiene contenedores ni corta
conexiones: lo decide quien actualiza. Para mirarlo a mano:

```
docker compose exec db psql -U mixto -d mixto -c "select pid, usename, application_name, backend_start, state, query_start from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid() and backend_type = 'client backend'"
```

```
docker network inspect mixto_default -f '{{range .Containers}}{{.Name}} {{end}}'
```

Lo que el guion no ve: una instancia que llegue a la base por otro camino y no tenga ninguna
conexión abierta en ese momento. Pasa si la app corre en la máquina misma fuera de esa red (un
proceso suelto, o un contenedor con `--network host`, que en Linux llegan a la dirección interna de
la base) o si cambiaste `compose.yaml` para abrir el puerto de la base. Si aun así quedó una
corriendo, la cola lo dice (`materialization.legacy_reappeared` en
`docker compose logs app`); lo que hay que hacer está en la
[guía de instalación](../instalacion.md#si-la-cola-dice-que-quedó-una-instancia-anterior).

Si la versión nueva falla: [volver a la versión anterior](restaurar.md#volver-a-la-versión-anterior).

## Detener y desinstalar

- Detener sin perder nada: `docker compose stop`. Volver: `docker compose up -d`.
- Borrar todo, datos incluidos: `docker compose down -v`. Los respaldos de `backups/` y el
  `.env` quedan en la carpeta; bórralos a mano si es lo que quieres.
