# 0011. Auditoría: una fila en cada cambio y una pantalla para verla

Fecha: 2026-11-17. Estado: aceptada. Tarea 10 de F0.

## Decisión

- **La fila se escribe con el cambio, en la misma transacción.** `recordAudit(tx, …)`
  (`@mixto/db`) se llama dentro de la transacción de cada servicio de la tarea 9. Si el cambio
  se deshace, la fila también; si el cambio queda, la fila queda. No hay un camino donde pase
  uno sin el otro, y la pantalla no puede olvidarlo porque no es quien lo escribe.
- **Se escribe en el servicio, no en la acción de servidor.** Las acciones de la pantalla son
  una puerta más; el servicio es lo que cambia datos. Una tarea futura que llame al servicio
  desde otro lado (el agente, una tarea programada) deja su fila igual.
- **Lista cerrada de acciones** (`AUDIT_ACTIONS` en `@mixto/core`), con su texto en los dos
  idiomas. Cada tarea que agregue un cambio suma su acción ahí. Los nombres no se cambian: las
  filas viejas los guardan.
- **Antes y después, solo de lo que cambió.** Los ajustes del espacio guardan únicamente los
  campos que cambiaron. Cambiar un rol al mismo rol, o guardar ajustes sin tocar nada, no deja
  fila. Quitar a alguien deja el antes y un después vacío. Las filas de miembros llevan el
  correo de la persona afectada, para leer de quién se trata sin cruzar identificadores. Al
  aceptar una invitación, `alreadyMember` dice si la persona ya estaba (y su rol no cambió).
- **Nunca un secreto.** `recordAudit` pasa antes y después por `redact` de `@mixto/core`, el
  mismo filtro del registro. Además las invitaciones guardan correo y rol, jamás el token ni su
  hash.
- **Quién es el autor.** La persona que hizo el cambio. Al aceptar una invitación es quien
  aceptó (su cuenta puede haberse creado en ese mismo paso). Si después se borra a esa persona,
  la fila queda con el autor vacío (migración `0003`) y la pantalla lo dice.
- **Solo lo ve quien tenga `audit.view`** (propietario y administrador). A los demás, el aviso
  de sin permiso; la pestaña ni aparece.
- **Pantalla.** `/w/[slug]/settings/audit`: lista de lo más nuevo a lo más viejo, con filtros
  por acción y por persona, y el antes y el después a la vista al abrir cada fila. Las horas se
  muestran en la zona horaria del espacio. Pagina de a 50 con un cursor.
- **Orden y cursor por el identificador.** Los UUID v7 crecen con el tiempo, así que ordenar
  por `id` da el orden de escritura y el cursor es exacto. Con fechas de microsegundos se
  pierden o repiten filas en el borde de la página.

## Propuestas (no pedidas en el plan)

- **La dirección de red (`ip`) queda vacía por ahora.** La tarea 5 solo la anota cuando la
  instalación dice de qué cabecera sale (`CLIENT_IP_HEADER`); sin eso cualquiera puede
  inventarla. Para llenarla hay que pasar por el mismo camino de confianza. Queda para la
  tarea 16 o antes si el equipo lo pide.
- **Sin filtro por fechas todavía.** La consulta ya lo admite (`from`, `to`); falta decidir en
  qué zona se leen las fechas escritas en el filtro.
- **Quitar a alguien no anota las sesiones que cerró.** Está implícito en la acción.

## Pendiente para otras tareas

- Las tareas que agreguen cambios (recuperación de contraseña de la tarea 5, secretos de la 11,
  agente, conectores) deben llamar a `recordAudit` dentro de su transacción y sumar su acción.
- El contrato de retención y exportación de la auditoría no está en el plan de F0.
