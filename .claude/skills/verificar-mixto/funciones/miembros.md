# Miembros y permisos

Quién está en el espacio y con qué rol. Cada rol ve y puede cosas distintas.

## Qué incluye

- `invitar`: crear una invitación, cuyo enlace se muestra una sola vez.
- `aceptar`: la persona invitada crea su cuenta con el enlace.
- `roles`: cambiar el rol de alguien o quitarlo, y cerrar sus sesiones.
- `enlace-de-clave`: generar el enlace para que alguien elija otra contraseña.
- `sin-permiso`: lo que ve quien no tiene el permiso.

## Cómo se llega

- Ajustes, sección `@settings.members.title`: `pantalla:/w/[slug]/settings/members`.
- La persona invitada abre el enlace: `pantalla:/invite/[token]`.

## Cómo se maneja

Cada persona es una sesión aparte (`--como ana`, `--como beto`). `guardar` anota un valor de la
pantalla y `{{nombre}}` lo usa después, también desde otra sesión.

- **Invitar.** El enlace se muestra una sola vez: se guarda en la misma tanda.
  `V manejar --como ana abrir ruta=/w/espacio-de-prueba/settings/members + llenar etiqueta=@settings.invitations.email valor=beto@ejemplo.test + elegir etiqueta=@settings.invitations.role opcion=@roles.viewer + clic rol=button nombre=@settings.invitations.submit + guardar etiqueta=@settings.invitations.link como=enlace + ver texto=beto@ejemplo.test parcial=si`
- **Aceptar.** `V manejar --como beto abrir "ruta={{enlace}}" + llenar etiqueta=@invite.name "valor=Beto Prueba" + llenar etiqueta=@invite.password valor=otra-clave-inventada-22 + llenar etiqueta=@invite.passwordConfirm valor=otra-clave-inventada-22 + clic rol=button nombre=@invite.accept + ver rol=heading "nombre=@home.welcome{workspace=Espacio de prueba}"`
- **Segunda vista.** `V base "select u.email, m.role from member m join \"user\" u on u.id = m.user_id order by 1"`
- **Sin permiso.** Con Beto de lector: `V manejar --como beto abrir ruta=/w/espacio-de-prueba/settings/members + ver rol=heading nombre=@states.forbiddenTitle`
- **Enlace de contraseña.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/settings/members + clic rol=button "nombre=@settings.members.resetLinkFor{name=Beto Prueba}" + guardar etiqueta=@settings.members.resetLinkLabel como=clave`
- **Cambiar un rol o quitar.** En la fila de la persona (`dentro-texto=beto@ejemplo.test`); lee la
  pantalla con `leer` para ver el rol de la fila (`rol=row` o `rol=listitem`) y sus botones.

## Trampas

- La pantalla de sin permiso responde 200: se comprueba por lo que se ve, no por el código.
- Probar un permiso pide las dos mitades: que el rol que puede vea la cosa y que el que no puede
  no la vea (`no-ver`).
- Una invitación o un enlace usados una vez muestran que ya no sirven: es lo correcto.
