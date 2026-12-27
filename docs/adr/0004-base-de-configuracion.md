# 0004. Base de configuración

Fecha: 2026-11-17. Estado: aceptada.

## Decisión

- Postgres 16 o superior, con Drizzle ORM y el driver `pg`. Pool con tope configurable
  (`DATABASE_POOL_MAX`).
- Migraciones versionadas en `packages/db/drizzle`, generadas desde el esquema y revisadas.
  Lo que Drizzle no expresa (disparadores) va en migraciones escritas a mano.
- Los identificadores los genera la app (UUID v7); la base no tiene valores por defecto para
  `id`.
- Las reglas que importan las hace cumplir la base además del código: cascada desde
  `workspace`, auditoría solo inserción, restricciones de formato y de estado.
- Auditoría solo inserción con un disparador y no con permisos: funciona igual con un solo
  usuario de base, que es lo común en instalaciones chicas. El borrado en cascada de un
  espacio sí se permite.
- Las pruebas de base corren contra Postgres real: cada corrida crea su propia base y la borra.

## Ajustes de la revisión (2026-11-17)

- Tablas sin `workspace_id` obligatorio, fuera de las de identidad: `app_setting` (es de la
  instalación), `job` (opcional: el latido es de la instalación) y `job_run` (cuelga de `job` y
  se borra con ella).
- `group_member`: la base exige que el grupo sea del mismo espacio y que la persona sea miembro
  de ese espacio. Al quitar a alguien del espacio sale también de sus grupos.
- Auditoría: al borrar una persona, sus filas quedan con `actor_id` vacío. Es el único cambio
  que el disparador permite, y solo cuando llega desde la clave foránea. Para no perder al
  autor, la tarea 10 debe guardar en la fila un dato del autor que no dependa de esa clave.
- Migrar toma un candado de la base, así dos instancias que arrancan juntas migran de a una.
  Necesita una conexión directa a Postgres, no un intermediario que reparte conexiones por
  transacción. (Cambió con el [ADR 0054](0054-el-turno-de-las-migraciones.md): el turno es un
  candado sobre el diario de las migraciones, en la misma transacción que las aplica, y la
  conexión directa sigue haciendo falta para que la base note si el proceso que migra murió.)
- Las migraciones se aplican por la fecha anotada en el diario. La verificación de deriva
  exige que esas fechas vayan en orden y que cada archivo SQL esté en el diario; si dos ramas
  agregan una migración cada una, la segunda en fusionarse tiene que volver a generarla.
- Si una conexión en reposo se cae, se anota en el registro y el proceso sigue.
