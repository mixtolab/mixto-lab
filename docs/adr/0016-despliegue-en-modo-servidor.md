# 0016. Despliegue en modo servidor y respaldo diario

Fecha: 2026-11-17. Estado: aceptada. Tarea 14 de F0.

## Decisión

- **Todo en `deploy/server`, levantado con un comando** (`./install.sh <dirección>`). La primera
  vez crea `.env` con secretos al azar sacados de `/dev/urandom` (no pide `openssl` ni Node en la
  máquina); las siguientes, actualiza. Solo pide Docker y Docker Compose. Lo que se le da la
  primera vez (dirección, puertos, hora del respaldo, llave traída de otra instalación) se
  revisa antes de escribir `.env`: un valor mal puesto se rechaza nombrando su variable.
- **Una imagen para todo** (`deploy/server/Dockerfile`): la app armada como servidor autónomo
  de Next.js, la migración en un solo archivo (`node ops/migrate.mjs`, armado con esbuild desde
  `packages/db/src/cli/migrate.ts`) y el programador (`node ops/scheduler.mjs`). Corre con el
  usuario `node`, no como administrador. La imagen base se puede cambiar con `NODE_IMAGE`
  (un registro propio o una con la autoridad de certificados de la red de la instalación).
- **Servicios del compose:** `db` (Postgres 16), `migrate` (corre y termina; la app espera a que
  termine bien), `app` con `INSTANCE_COUNT` instancias (dos por defecto), `proxy` (Caddy),
  `scheduler` y `backup`. Solo el proxy publica puertos.
- **Caddy delante:** HTTPS con certificado automático para un nombre público, o con su propia
  autoridad (`TLS_MODE=internal`) para redes internas y pruebas. Reparte por turnos entre las
  instancias que encuentra por nombre en la red interna, cada 10 segundos: sumar instancias no
  exige tocar su configuración. Pone `X-Real-IP` con la dirección de quien pide, pisando lo que
  traiga la petición, y la app la lee de ahí (`CLIENT_IP_HEADER=x-real-ip`).
- **El punto de entrada de tareas no sale a internet.** Caddy responde 404 a `/api/internal/*`
  en el sitio público y ofrece un puerto solo para la red interna, por donde llama el
  programador.
- **Programador mínimo propio** (`deploy/scheduler.mjs`, Node sin dependencias): llama cada 20
  segundos, con hasta cuatro llamadas en curso. Así cada minuto recibe al menos dos llamadas y
  las dos instancias reciben llamadas; el bloqueo de fila de la tarea 12 deja una corrida por
  turno. El mismo archivo sirve como programador externo del modo serverless. No sigue
  redirecciones: el secreto solo viaja a la dirección configurada.
- **Respaldo diario con `pg_dump`** en un servicio aparte sobre la imagen de Postgres (misma
  versión que la base), desde la hora `BACKUP_TIME` en la zona `BACKUP_TIMEZONE`. Cada respaldo
  es una carpeta con la base (formato propio de Postgres), los archivos de la instalación sin
  los temporales, un resumen (versión de la app y última migración aplicada) y `SHA256SUMS`. Se
  arma con otro nombre y se renombra al final. Se guardan 14 días; los que llevan etiqueta no se
  borran solos. Van a una carpeta de la máquina (`deploy/server/backups`) para que copiarlos
  afuera sea copiar una carpeta.
- **Un respaldo que falla no queda como bueno.** Cualquier paso que falle detiene el respaldo,
  borra la carpeta a medias y termina con error. Cada respaldo corre en su propio proceso y
  nunca dentro de un `if` del intérprete, porque ahí `set -e` deja de detener (ver "Revisión").
- **El respaldo del día no depende de un minuto exacto.** Se hace en la primera mirada desde
  `BACKUP_TIME` en adelante: si la máquina o el servicio estaban detenidos a esa hora, al
  volver. El día se anota recién cuando sale bien; si falla, se reintenta cada diez minutos.
- **La llave maestra no va en el respaldo.** El `.env` tampoco. El respaldo no va cifrado y trae
  la base entera (correos, huellas de contraseñas, sesiones): la carpeta de respaldos y cada
  respaldo quedan con permiso solo para quien administra la máquina (700 y 600).
- **Actualizar detiene la app.** `./install.sh` sobre una instalación existente (corra o esté
  detenida) detiene la app y el programador, respalda con la etiqueta `antes-de-actualizar` y
  recién después construye, migra y arranca. Si ese respaldo falla, no actualiza. Ninguna
  instancia vieja escribe en una base ya migrada (ADR 0005).
- **`/api/health`** (estaba en la tabla de rutas de F0 sin tarea): base, comprobación de la llave
  (ADR 0019) y fecha del último latido exitoso. Responde 503 si la base no responde o la llave no
  abre lo guardado. Es pública: no dice versión, nombres ni cantidades. La usa la revisión de
  salud de la imagen.
- **Limpieza de temporales del disco.** Una escritura cortada por una caída dejaba su temporal
  en `.tmp` (anotado por la revisión de la tarea 12). El almacén en disco suma `prune(antes)`,
  opcional en el contrato, y la limpieza de cada hora borra los de más de un día.

## Propuestas que no estaban pedidas

Valores por defecto tomados al construir, a decidir por el equipo: dos instancias por defecto; Caddy
con descubrimiento por nombre; `X-Real-IP`; el 404 a `/api/internal/*` desde afuera; llamar cada
20 segundos; respaldo a las 03:00 UTC con 14 días; respaldos en una carpeta de la máquina y no en
el almacén de archivos; detener la app al actualizar; `/api/health` con esos campos y su 503; la
limpieza de temporales; esbuild como herramienta de construcción de `@mixto/db`.

De la revisión: hacer el respaldo del día al volver si a su hora no se pudo, y reintentar cada
diez minutos si falla; permisos solo para quien administra en los respaldos; rechazar al
instalar una dirección con puerto y los demás valores mal puestos; que el programador no siga
redirecciones.

## Revisión

La revisión (2026-11-18) encontró que un respaldo cuya copia de la base fallaba quedaba
publicado como bueno, con la base vacía y huellas que calzaban, y que la actualización seguía
adelante creyendo tener a qué volver. La causa: el respaldo corría dentro de un `if`, y ahí el
intérprete deja de detenerse ante una orden que falla aunque esté `set -e`. Regla que queda para
todo guion de `deploy/`: lo que tiene que detenerse ante una falla no se llama desde un `if`,
un `||` ni un `&&`; se corre directo o en un proceso aparte.

## Cómo se prueba

- `deploy/scheduler.test.mjs` (corre en "Pruebas" y en "Regla de agnosticismo"): configuración,
  llamada con el secreto, fallas, que no sigue redirecciones, que no acumula oyentes y que nunca
  escribe el secreto.
- `deploy/backup.test.mjs` (corre en los mismos dos trabajos): corre `backup.sh` de verdad con
  `pg_dump`, `psql` y el reloj cambiados por unos de prueba. Un respaldo completo con sus
  huellas y permisos; uno que falla no se publica; el diario sale una vez por día aunque ninguna
  mirada caiga en el minuto exacto, no sale antes de la hora y se reintenta si falla; se borran
  los diarios viejos y no los que llevan etiqueta. También la sintaxis de los tres guiones.
- `apps/web/src/deploy-config.test.ts`: las variables que el compose le da a la app pasan la
  validación de la configuración, y nombran solo variables que la app conoce.
- Pruebas de la limpieza de temporales y de `/api/health` contra Postgres real.
- Recorrido a mano anotado en la bitácora de F0: instalación de un comando sobre una máquina con
  Docker y sin nada de Mixto Lab, HTTPS, dos instancias, una corrida del latido por minuto con
  llamadas a las dos a la vez, respaldo a la hora programada y actualización con su respaldo.
