# 0017. Despliegue en modo serverless

Fecha: 2026-11-17. Estado: aceptada. Tarea 15 de F0.

## Decisión

- **El mismo código, otras variables.** `RUN_MODE=serverless` con `CACHE_DRIVER=postgres` y
  `FILES_DRIVER=s3`; la configuración ya rechaza memoria y disco en ese modo (ADR 0003). La
  plataforma construye la app Next.js estándar; no hay imagen ni archivo propio de una
  plataforma en el producto. La guía (`docs/despliegue/serverless.md`) dice qué tiene que
  ofrecer la plataforma, sin nombrarla; los ejemplos con nombre van en `deploy/examples/` cuando
  se elija una.
- **Postgres detrás de un intermediario de conexiones en modo transacción**, con
  `DATABASE_POOL_MAX` bajo (2 en el ejemplo). La app no usa nada que dependa de la conexión
  entre transacciones: los candados que usa son de transacción (primer arranque) o de fila
  (tareas). Migrar sí necesita una conexión directa, porque su candado es de sesión: se migra
  antes de publicar, desde el proceso de publicación. (Cambió con el
  [ADR 0054](0054-el-turno-de-las-migraciones.md): el turno de las migraciones ya es de
  transacción; la conexión directa sigue haciendo falta para que la base note si el proceso que
  migra murió.)
- **Programador externo**: cualquiera que llame cada minuto a `POST /api/internal/tick` con
  `Authorization: Bearer <TICK_SECRET>`. Sirve el de la plataforma o `deploy/scheduler.mjs`
  (`--once` para un cron).
- **La llamada de tareas espera a que terminen.** En serverless lo que corre después de
  responder se corta, así que no se responde antes. Si la plataforma corta la función antes del
  tope de una tarea, la corrida queda abierta y la llamada siguiente la cierra como fallida al
  pasar su tope más un minuto (ADR 0012). Se pide a la plataforma al menos 60 segundos por
  llamada; el latido tarda menos de un segundo.
- **Respaldo**: el del Postgres administrado y el versionado del almacenamiento S3; para uno
  propio, el mismo `pg_dump` del modo servidor desde cualquier máquina.

## Propuestas que no estaban pedidas

Los 60 segundos mínimos por llamada, `DATABASE_POOL_MAX=2` en el ejemplo y dejar los respaldos
del modo serverless al servicio administrado.

## Cómo se prueba

- `apps/web/src/deploy-config.test.ts`: el ejemplo de variables del modo serverless pasa la
  validación de la configuración, y con disco o caché en memoria no arranca.
- Recorrido anotado en la bitácora de F0: la app construida, con `RUN_MODE=serverless`, Postgres
  detrás de un intermediario en modo transacción y archivos en un servicio S3 de prueba,
  atendida por un proceso nuevo en cada llamada que se apaga después; el programador externo
  llama cada 20 segundos y el latido deja una corrida por minuto.
- La prueba en una plataforma real queda para cuando el equipo elija dónde y dé acceso (pestaña F0
  del plan, "Qué necesita del equipo").
