# 0120. TLS en las conexiones de la instalación

Fecha: 2026-11-23. Estado: aceptada, revisada (frontera F1-5). Arreglo (N3, frontera F1-5), que
sale de la lista de control de seguridad (SC-07, el registro interno). No toca
ninguna ruta de `docs/plantillas/rutas-sensibles.md`. Lo marcado como propuesta no estaba pedido.

**27-dic-2026:** los puntos 5 a 8 cierran lo que había quedado abierto. El punto 5 este ADR
lo dejaba para el equipo: hoy va como **propuesta elegida por la coordinación, pendiente de que el equipo la
vea**. Lo mismo el punto 6.

## Qué pasaba

La app protege el transporte de OIDC (https, o http solo hacia la propia máquina), del correo
(`starttls` o `tls`), del conector de Postgres (`verify-full` de fábrica) y del conector de API
(`https://` de fábrica). Quedaban tres huecos:

1. `S3_ENDPOINT` aceptaba `http://` hacia cualquier servidor: las firmas y los archivos de
   resultados y de subidas podían viajar sin cifrar por una red de afuera.
2. `DATABASE_URL` sin TLS en `RUN_MODE=serverless`, donde la base es un servicio externo: la app
   arrancaba sin avisar y la clave del usuario de la base viajaba en claro.
3. El tramo interno del modo servidor: el programador llama a `http://proxy:8080/api/internal/tick`
   con `TICK_SECRET`, y el proxy reenvía a `app:3000`, todo en HTTP dentro de la red de Docker.

## Decisión

### 1. Una sola respuesta a "¿con quién acepto hablar sin cifrar?"

`packages/core/src/plaintext-hosts.ts` (`allowsPlaintext`) es la única que decide. La usan
`OIDC_ISSUER`, `S3_ENDPOINT` y la base en serverless; no hay tres copias que puedan separarse.

- **La propia máquina** es `localhost`, `127.0.0.1` o `::1` (con o sin corchetes, en cualquier
  mayúscula). Es el mismo conjunto que `OIDC_ISSUER` tenía, sin ampliarlo: `127.0.0.2` no cuenta.
- **Lo que la instalación declara**, en `PLAINTEXT_NETWORKS` (variable nueva, vacía de fábrica,
  **propuesta**: el issue decía "una red declarada" sin decir cómo): nombres de servidor, IP y
  rangos, separados por comas. Es configuración; nada se fija en el código.
- **Se decide solo por el texto de la dirección. Nunca se resuelve un nombre.** Una resolución
  dependería de un servidor de nombres y de cuándo se pregunta: la respuesta de hoy no valdría
  mañana, y cada arranque haría una consulta de red con un plazo. Por eso:
  - un servidor escrito como IP calza solo con las entradas que son IP o rangos;
  - uno escrito como nombre calza solo con nombres: con la entrada exacta, o con un subdominio suyo
    **en el borde de una etiqueta** (`bucket.minio.interno` calza con `minio.interno`;
    `malminio.interno` y `minio.interno.ejemplo.test` no). Los subdominios importan porque el
    almacén con `S3_URL_STYLE=virtual` conecta a `<contenedor>.<servidor>`;
  - una IPv6 escrita como IPv4 mapeada (`::ffff:10.0.0.5`) se toma como esa IPv4.
- **Declarar un nombre es afirmar algo.** Quien escribe `minio.interno` en `PLAINTEXT_NETWORKS` dice
  que su red lleva ese nombre a un lugar de confianza. Si su DNS lo apuntara a otro lado, lo que
  viaje saldría en claro, y la app no lo puede saber sin resolver. Es lo que se supone (abajo).
  `0.0.0.0/0` lo abre todo, y es lo que dice.

### 2. `S3_ENDPOINT`

Con `http://` solo se acepta hacia la propia máquina o un servidor de `PLAINTEXT_NETWORKS`. Con
`https://`, hacia cualquiera. Se mira dentro de `loadConfig` (`dependencyProblems`), porque depende
de otra variable, y vale aunque `FILES_DRIVER` no sea `s3`: una dirección escrita no se deja a
medias.

- **Una instalación que hoy arranca con `http://` hacia otra máquina deja de arrancar**
  (`config_invalid`). El mensaje nombra `S3_ENDPOINT`, el servidor y las dos salidas: usar
  `https://` o declararlo. Quien actualiza lo sabe por ese mensaje, por la nota sobre actualizar de
  `docs/instalacion.md` ([How each connection travels](../instalacion.md#how-each-connection-travels)) y por este ADR. No hay ninguna instalación real
  en un cliente (el registro interno), y el compose del modo servidor fija `FILES_DRIVER=disk`: no pasa
  ninguna `S3_*`.
- **El mensaje nombra el servidor, no la dirección.** Una dirección puede traer usuario y clave.

### 3. `DATABASE_URL` en modo serverless

La app no arranca si la conexión a la base no va **cifrada y verificada**, salvo que la base esté
en la propia máquina (un socket de Unix también) o en un servidor de `PLAINTEXT_NETWORKS`.

- **Dónde vive.** No cabe en `config.ts`: `core` no importa a nadie (no tiene `pg`) y `loadConfig`
  recibe un objeto, mientras el conductor también lee `process.env` (`PGSSLMODE`, `PGHOST`). Va en
  `packages/db/src/transport.ts` (`assertDatabaseTransport`), y `instrumentation-node.ts` la llama
  en serverless justo después de `loadConfig`, antes de comparar las migraciones. Lanza el mismo
  `config_invalid` (`configInvalidError`, que `loadConfig` también usa): el arranque lo escribe
  igual venga de donde venga.
- **Mira lo mismo que usa el conductor, no una copia de su lógica.** `client.ts` extrae
  `poolConfig`, lo que el pool le entrega al conductor. La regla arma un `Client` de `pg` con esa
  misma configuración, **sin conectar**, y lee de él el `ssl` y el `host` ya resueltos
  (`connectionParameters`): ahí `pg` ya juntó `sslmode`, `ssl=true`, `PGSSLMODE`, `?host=`,
  `PGHOST` y `uselibpqcompat`. No hay una lista de palabras propia. `connectionParameters` no está
  en los tipos de `@types/pg`; se lee con `Reflect.get` y se estrecha, sin `any`.
- **Juzga el efecto, no la palabra.** Tres clases:
  - **sin TLS** (`ssl` apagado): se rechaza;
  - **cifrado sin verificar** (`rejectUnauthorized: false`: `sslmode=no-verify`, o `require` y
    `prefer` con `uselibpqcompat=true`): se rechaza, porque cualquiera en medio puede hacerse pasar
    por la base y quedarse con la clave. También `verify-ca` con `uselibpqcompat=true`: comprueba la
    cadena, pero no el nombre del servidor;
  - **verificado**: pasa.
- **Qué basta, con `pg` 8.23.1:** `require`, `prefer`, `verify-ca`, `verify-full`, `ssl=true` y
  `PGSSLMODE=...` dejan `ssl` encendido y Node comprueba la cadena y el nombre. Y `pg` no baja a
  texto plano: si pide TLS y el servidor no lo tiene, la conexión falla (se comprueba en
  `transport.test.ts`).
- **Las guías recomiendan `sslmode=verify-full`, no `require`.** `pg-connection-string` avisa que en
  su versión mayor siguiente (pg 9) `prefer`, `require` y `verify-ca` pasan a la semántica de libpq,
  que cifra sin verificar. Como la regla mira el efecto, con ese cambio rechazaría las instalaciones
  que usan `require`; con `verify-full` no se rompen. Los ejemplos
  (`deploy/serverless/serverless.env.example`), `docs/despliegue/serverless.md` y
  `docs/instalacion.md` lo dicen, y una prueba lo exige. **El día que el conductor cambie, la tabla
  de formas de `transport.test.ts` da rojo** y hay que mirar qué significa cada una.
- **Se rechaza, no se avisa.** Un aviso en el registro de una función que nace por petición no lo
  lee nadie, y es lo que ya hace la app con SMTP `none` más usuario y con OIDC por `http://`: no
  arrancar. Rechazar no deja a nadie sin salida: la base en la propia máquina o declarada queda
  exenta. Esa exención es también lo que deja correr los recorridos serverless (Postgres en
  `localhost` sin TLS).
- **El host es el del conductor.** Un `?host=` o un `PGHOST` pisan el de la dirección; lo que
  cuenta es adonde irá la conexión. Una dirección que dice `localhost` pero lleva
  `?host=otra.maquina` se rechaza.
- **Ningún mensaje lleva la dirección.** Lleva la clave. Nombra la variable, el servidor y qué falta.
  Una dirección que el conductor no puede leer (un `sslmode` inexistente, un certificado que no
  está) se rechaza sin copiar el error del conductor, que nombra rutas. Hay prueba con una clave en
  la dirección.

### 4. El tramo interno del modo servidor: queda en HTTP, y por qué basta

El programador llama a `proxy:8080` y el proxy reparte entre las instancias de `app:3000`, por la
red interna del compose. **Queda en HTTP.**

- **El atacante que importa** es un contenedor comprometido en esa red. Con `TICK_SECRET` puede
  llamar al punto de entrada de tareas (correr las tareas programadas); no lee datos, no abre
  sesiones y no cambia nada que no pudiera ya cambiar la propia app. Esa llamada tampoco sale hacia
  afuera: el sitio público responde 404 a `/api/internal/*`, y `:8080` no se publica.
- **Cifrar solo ese tramo no cierra nada.** Por la misma red ya viajan proxy→app (todo el tráfico
  de las personas, después de que Caddy termina el TLS), app→base y app→Redis, todo en claro. Cifrar
  de verdad exigiría TLS en la app, que la salida `standalone` de Next no sirve sin otro proxy
  delante. Una autoridad propia de Caddy cubriría una mitad del tramo y dejaría la otra.
- **Lo que sí cierra el hueco real.** Docker le deja a cada contenedor la capacidad `NET_RAW`, y con
  ella uno comprometido puede escuchar o suplantar a los demás en el puente (ARP). El compose le
  quita `NET_RAW` a **cada** servicio (`cap_drop: [NET_RAW]`): ninguno usa sockets crudos.
  `deploy/network.test.mjs` exige que cada servicio lo declare, que solo el proxy publique puertos,
  que el 8080 no sea uno de ellos y que no haya una red `overlay` ni `network_mode`. Se comprobó
  levantando el compose con sus healthchecks (bitácora de F1).
- **Por qué basta.** Mientras todo corra en una sola máquina, el tráfico va por un puente local del
  núcleo y no sale de ella; y sin `NET_RAW`, ningún contenedor puede leerlo ni falsificarlo. Quien
  tenga ya el control de la máquina o de un contenedor que guarda `TICK_SECRET` (la app, el
  programador) tiene el secreto sin escuchar nada.
- **Cuándo deja de bastar.** Si la app, la base o el programador pasan a máquinas distintas, o a una
  red que comparte con terceros: ahí el tráfico cruza una red que no es de la instalación y hace
  falta TLS entre ellos. Hoy no es un camino soportado (el compose es de una máquina), y la prueba
  rechaza una red `overlay` para que quien lo intente la cambie a propósito.

### 5. La base de la app pide TLS en los dos modos

**Propuesta elegida por la coordinación, pendiente de que el equipo la vea.**

La regla del punto 3 ya no mira `RUN_MODE`: si `DATABASE_URL` va a una máquina que no es esta ni
está en `PLAINTEXT_NETWORKS`, la conexión va cifrada y verificada o la app no arranca.

- **La base del compose** se llama `db` y va sin cifrar por la red interna (punto 4). El compose la
  declara él mismo, en `app` y en `migrate`: `PLAINTEXT_NETWORKS: db,${PLAINTEXT_NETWORKS:-}`. Lo
  que la instalación ponga en `.env` se suma y no la puede quitar. Quien instala con `install.sh`
  no nota el cambio.
- **A quién sí le cambia:** quien corra la imagen en modo servidor, por su cuenta, contra una base
  de otra máquina sin TLS. No hay ninguna instalación en clientes (el registro interno). El aviso de
  arranque dice qué pasa y las dos salidas: `?sslmode=verify-full`, o declarar el servidor si esa
  red es propia.
- **Lo que se descartó:** dejarlo como estaba (la clave viaja en claro sin que nadie lo sepa), o
  solo avisar en el registro (la misma razón del punto 3).

### 6. Con los certificados apagados, no arranca

**Propuesta elegida por la coordinación, pendiente de que el equipo la vea.**

`NODE_TLS_REJECT_UNAUTHORIZED=0` hace que Node acepte cualquier certificado en **toda** conexión
del proceso: la regla de la base leía `verified` (`pg` pide verificar) y la clave llegaba a quien
se pusiera en medio. Ahora `loadConfig` la rechaza (`disabledTlsProblems`), y con ella los comandos
que se conectan a la base.

- **No se puede juzgar por conexión:** la variable apaga también el almacén, Redis, el correo, el
  proveedor de identidad y los conectores. Por eso se rechaza entera, en los dos modos, también con
  la base en la propia máquina.
- **La salida** para quien tiene una autoridad propia es `NODE_EXTRA_CA_CERTS`, con el archivo del
  certificado. El aviso lo dice.
- **Quien hoy la tiene puesta deja de arrancar.** Ningún archivo de despliegue del repo la pone.

### 7. Los comandos que se conectan revisan lo mismo

`db:migrate` (`ops/migrate.mjs`) y `reset-link` leen `readDatabaseCommandConfig`
(`packages/db/src/transport.ts`) antes de abrir la conexión: dirección, cifrado y certificados.
`db:migrate` es el que más importa: usa la clave que puede cambiar el esquema, y en serverless se
corre desde la máquina de quien publica, con la dirección directa. La guía pide ahí también
`?sslmode=verify-full`. Los demás guiones del repo que se conectan (pruebas y siembra) no son parte
de una instalación y no cambian.

### 8. `install.sh` pregunta a la versión nueva antes de detener la anterior

Antes, al actualizar, la app se detenía y recién la versión nueva decía que su configuración no
valía: una regla nueva del arranque (como las de arriba) dejaba la instalación abajo.

- `install.sh` arma la versión nueva con otra etiqueta (`mixto:check`) y corre en ella
  `node ops/check-config.mjs`, con las variables que el compose le da a `app`. Si sale mal, no toca
  nada: la app sigue andando con la imagen de antes.
- Las reglas del arranque viven en un solo lugar, `apps/web/src/server/startup-config.ts`
  (`checkStartupConfig`), que usan el arranque y el comando. **Una regla nueva del arranque que
  dependa de la configuración se agrega ahí**, o el instalador no la ve.
- **Lo que no mira:** nada que pida conectarse (que la base responda, que las migraciones calcen,
  que Redis o el almacén estén). Eso sigue fallando después de detener la app, con el respaldo ya
  hecho (`docs/despliegue/restaurar.md`).
- La versión que se arma para preguntar y la que se arranca salen del mismo código, y la segunda
  reutiliza lo ya armado.

## Lo que se supone, y qué pasa si falla

- **Que un nombre declarado en `PLAINTEXT_NETWORKS` lleva a un lugar de confianza.** Si su DNS lo
  apunta fuera, lo que viaje por esa dirección sale en claro. No se pierde ni se corrompe ningún
  dato: es una exposición de lo que viaja, que la instalación aceptó al declararlo. La app no puede
  comprobarlo sin resolver, y resolver es justo lo que no hace (arriba).
- **Que `pg` lee `ssl` y `host` igual al conectar que al construir el cliente.** Se construye con
  la misma `poolConfig` y el mismo entorno. Si `pg` cambiara el significado de una forma, la tabla
  de `transport.test.ts` da rojo y, mientras tanto, falla del lado seguro: lo que no se reconoce se
  trata como cifrado sin verificar y se rechaza.
- **Que se comprueba una vez, al nacer la función.** Un `PGSSLMODE` que cambie en una función viva
  no se vuelve a mirar; el entorno de una función no cambia mientras vive.
- **Que el entorno que lee la regla es el del proceso que va a conectar.** Lo es: corre en
  `instrumentation-node.ts`, el mismo proceso que abre el pool.
- **Que `db`, dentro del compose, es la base del compose.** El nombre lo resuelve la red interna de
  Docker y el compose arma la dirección. Declarar `db` también vale para las otras direcciones que
  miran `PLAINTEXT_NETWORKS` (almacén, Redis, OIDC): solo alcanza a un servidor que se llame `db` o
  termine en `.db`, que no es un dominio público.

## Lo que cuesta

Construir un `Client` sin conectar y leer dos campos, una vez por instancia. No abre red. Al
actualizar en modo servidor, `install.sh` arma la versión nueva antes de detener la app (tarda lo
que tarda armarla, con la app andando) y la imagen `mixto:check` queda en el disco.

## Cómo se prueba

- `packages/core/src/plaintext-hosts.test.ts`: la propia máquina, rangos de IPv4 y de IPv6, el borde
  de la etiqueta (`bucket.minio.interno` sí, `malminio.interno` no), que un nombre no calza con un
  rango ni una IP con un nombre.
- `packages/core/src/config-plaintext.test.ts`: `S3_ENDPOINT` con `http://` hacia la propia máquina,
  otra máquina, un nombre declarado, una IP o un rango; que el mensaje no lleve el usuario ni la
  clave de la dirección; que `OIDC_ISSUER` siga igual.
- `packages/db/src/transport.test.ts`: la **tabla de formas** (cada `sslmode`, `ssl=true`, `ssl=0`,
  `uselibpqcompat`, `PGSSLMODE`, `?host=`, `PGHOST`, socket) contra la clase esperada; que ningún
  mensaje lleve la clave, el usuario, la dirección ni la ruta de un certificado; que `createDatabase`
  y la regla miren la misma configuración; y, contra una base de verdad sin TLS, que `pg` no baja a
  texto plano.
- `apps/web/src/instrumentation-node.test.ts`: el arranque serverless con la base de afuera sin TLS,
  sin verificar, cifrada y verificada, local y declarada; con el almacén por `http://`; en modo
  servidor igual; y con `NODE_TLS_REJECT_UNAUTHORIZED=0`.
- `apps/web/src/deploy-config.test.ts`: el ejemplo serverless pide `verify-full` y pasa la regla, y
  el compose declara `db` en `app` y en `migrate`.
- `apps/web/src/ops/check-config.test.ts` y `deploy/install.test.mjs`: el comando dice lo que no
  vale sin repetir la clave, y si falla, `install.sh` no detiene ni cambia nada.
- `deploy/network.test.mjs`: `cap_drop: [NET_RAW]` en cada servicio y los puertos del compose.

## Para las tareas que siguen

- Quien agregue una conexión saliente nueva con una dirección que pone la instalación
  (`REDIS_URL`, un servicio de correo, otro almacén) pregunta `allowsPlaintext` con el servidor, no
  escribe su propia lista de "hosts locales".
- Una variable que declara redes o servidores se nombra en `docs/seguridad/inventario-de-llaves.md`
  (sección [Configuration variables that are not secret](../seguridad/inventario-de-llaves.md#configuration-variables-that-are-not-secret)), o `config-secrets.test.ts` da rojo.
- Un comando nuevo que se conecte a la base lee `readDatabaseCommandConfig` (punto 7).
- Si un servicio del compose necesita `NET_RAW`, se le quita el `cap_drop` a ese
  servicio solo y la prueba de `deploy/network.test.mjs` lo nombra como excepción, con su porqué.
- Si el compose pasa a más de una máquina, el tramo interno necesita TLS entre ellas (punto 4):
  este ADR deja de valer en esa parte.

## Nota del 24-nov-2026

`REDIS_URL` quedó sin cubrir aquí (solo se validaba su forma): una dirección `redis://` hacia otra
máquina arrancaba. Lo arregla el [ADR 0131](0131-redis-sin-cifrar-solo-donde-se-declara.md):
pasa por `allowsPlaintext` y `PLAINTEXT_NETWORKS`, como el almacén. Donde este ADR dice que Redis
"usa `rediss://` si está en otra máquina" como consejo, ahora es una regla del arranque.
