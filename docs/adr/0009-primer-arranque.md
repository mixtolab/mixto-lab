# 0009. Primer arranque y registro cerrado

Fecha: 2026-11-17. Estado: aceptada. Tarea 6 de F0.

## Decisión

- **`/setup` existe solo mientras la base no tenga usuarios.** Con al menos una cuenta, la
  página y su acción responden 404, igual que una dirección que no existe. No hay registro
  abierto: después del primer arranque, solo se entra por invitación (tarea 9).
- **Todo en una transacción.** `createFirstOwner` (`apps/web/src/server/setup.ts`) crea la
  cuenta con su contraseña, el espacio, la membresía de propietario y el tema por defecto. Si
  algo falla, no queda nada a medias.
- **Dos primeros arranques a la vez dejan uno.** La transacción toma un candado consultivo de
  Postgres (`pg_advisory_xact_lock`) antes de mirar si hay usuarios. La segunda espera, ve que
  ya hay uno y responde 404. Su número es distinto del candado de migraciones. (Desde el
  [ADR 0054](0054-el-turno-de-las-migraciones.md) las migraciones ya no usan un número; este
  candado sigue, y queda abierto que una consulta del almacén lo pueda tomar: ver el ADR 0033.
  Lo cerró el [ADR 0067](0067-el-turno-del-primer-arranque.md): el turno es un candado sobre una
  tabla que solo la app nombra, no un número.)
- **El formulario pide lo que el espacio necesita y no inventa nada.** Nombre, dirección
  (`slug`, que se arma sola desde el nombre y se puede cambiar), zona horaria, idioma, moneda e
  inicio de semana. La zona horaria y el inicio de semana se proponen desde el navegador; la
  moneda no tiene valor por defecto. Nada de esto queda escrito en el código, como pide la
  regla de agnosticismo.
- **Las mismas reglas en la pantalla y en el servidor.** `workspaceSettingsSchema`
  (`apps/web/src/lib/workspace-settings.ts`) valida con `Intl`: la zona horaria tiene que
  existir y la moneda tiene que estar en la lista ISO del motor. Los ajustes generales del
  espacio (tarea 9) usan el mismo esquema.

## Propuestas (no pedidas en el plan)

- La moneda se elige siempre a mano: no hay una que valga para cualquier instalación.
- El idioma del espacio es uno de los que tiene la app (`es`, `en`). Es el idioma que ve quien
  no eligió otro.
- La raíz `/` lleva a `/setup` sin usuarios, a entrar sin sesión y, con sesión, al primer
  espacio de la persona. Si la persona no tiene espacios, ve un aviso en vez de un error.

## Ajuste en `@mixto/db`

- `ensureDefaultTheme` recibe un `DatabaseExecutor`, para poder sembrar el tema dentro de la
  transacción del primer arranque.
