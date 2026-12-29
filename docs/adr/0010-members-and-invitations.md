# 0010. Miembros, invitaciones y ajustes del espacio

Fecha: 2026-11-17. Estado: aceptada. Tarea 9 de F0.

## Decisión

- **Ajustes en pestañas, cada una con su permiso.** General pide `workspace.configure`,
  Miembros pide `member.manage` y Apariencia pide `appearance.edit`. La lista vive en
  `apps/web/src/lib/nav.ts` y el armazón muestra solo las pestañas que el rol permite. Entrar
  directo a una pestaña sin permiso muestra un aviso, no un error.
- **El servidor decide, no la pantalla.** Cada acción vuelve a leer la sesión y el actor, y
  pregunta a `can` o a `decideMemberChange` (tarea 7). La pantalla usa las mismas funciones
  solo para no mostrar botones que no sirven.
- **Invitar es dar un enlace que sirve una vez.** El token son 32 bytes al azar; en la base se
  guarda solo su hash SHA-256, así que quien lea la base no puede usar los enlaces. El enlace
  vence a los 7 días. Una invitación nueva al mismo correo reemplaza a la anterior, y una
  pendiente se puede anular.
- **Aceptar bloquea la invitación.** `acceptInvitation` toma la fila con `FOR UPDATE`: el mismo
  enlace usado desde dos pestañas a la vez crea una sola membresía. Sin cuenta con ese correo,
  la persona crea la suya al aceptar. Con cuenta, tiene que entrar con ella primero; nadie más
  puede aceptar por ella.
- **Quitar a alguien cierra sus sesiones.** `removeMember` borra la membresía y cierra todas las
  sesiones de esa persona en la misma transacción. Si cerrar las sesiones falla, la persona
  sigue siendo miembro.
- **Cambios de miembros con candado.** Cambiar un rol o quitar a alguien bloquea los miembros
  del espacio antes de contar propietarios, así dos cambios a la vez no dejan el espacio sin
  propietario. La base lo vuelve a comprobar (migración `0004`).
- **Quien pide se vuelve a leer con el candado puesto.** Cambiar un rol o quitar a alguien decide
  con el rol que la persona tiene en ese momento, no con el que traía la petición. Si un instante
  antes le bajaron el rol o la quitaron, el cambio ya no pasa.
- **Cada cambio devuelve cómo estaba y cómo quedó**, para que la tarea 10 lo anote en la
  auditoría sin volver a leer.
- **Apariencia, por ahora, solo muestra el tema.** El editor de colores llega con D2. Las
  muestras salen de los datos del tema guardado.

## Propuestas (no pedidas en el plan)

- El correo de la invitación queda para cuando haya envío de correo configurado. Por ahora la
  pantalla muestra el enlace una sola vez para copiarlo y mandarlo por otro medio.
- Quitar a alguien de un espacio cierra todas sus sesiones, también las que usa en otros
  espacios. Es lo más seguro mientras la sesión no esté atada a un espacio; vuelve a entrar con
  su contraseña.
- A quien entra a un espacio que no existe o del que no es miembro se le responde 404, sin
  decir cuál de las dos cosas pasó.
- A quien ya es miembro no se le puede invitar de nuevo: el cambio de rol se hace en la lista.

## Propuesta de la revisión (2026-11-17)

- **Una invitación vale mientras quien la hizo siga pudiendo invitar con ese rol.** Si a esa
  persona la quitan del espacio o le bajan el rol, sus invitaciones pendientes dejan de servir y
  salen de la lista. Sin esto, un administrador podía dejar una invitación hecha a otro correo
  suyo y volver a entrar después de que lo quitaran. Se comprueba al abrir el enlace, al aceptar
  y al listar; no hace falta borrar nada. Costo: si quien invitó se va del espacio, hay que
  volver a invitar a quienes aún no habían aceptado.
