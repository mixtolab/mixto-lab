# People and permissions

Who is in the workspace and with what role. Each role sees and can do different things.

## What it covers

- `invite`: create an invitation, whose link is shown only once.
- `accept`: the invited person creates their account with the link.
- `roles`: change someone's role or remove them, and close their sessions.
- `last-entry`: when each person last came in, inside their row; in the list, only if it was more than
  three months ago.
- `password-link`: generate the link for someone to choose another password.
- `forbidden`: what whoever lacks the permission sees.

## How to get there

- Settings, section `@settings.members.title`: `screen:/w/[slug]/settings/members`.
- The invited person opens the link: `screen:/invite/[token]`.

## How to drive it

Each person is a separate session (`--como ana`, `--como beto`). `guardar` notes down a value from the
screen and `{{nombre}}` uses it later, also from another session.

- **Invite.** The link is shown only once: it is saved in the same batch.
  `V manejar --como ana abrir ruta=/w/espacio-de-prueba/settings/members + llenar etiqueta=@settings.invitations.email valor=beto@ejemplo.test + elegir etiqueta=@settings.invitations.role opcion=@roles.viewer + clic rol=button nombre=@settings.invitations.submit + guardar etiqueta=@settings.invitations.link como=enlace + ver texto=beto@ejemplo.test parcial=si`
- **Accept.** `V manejar --como beto abrir "ruta={{enlace}}" + llenar etiqueta=@invite.name "valor=Beto Prueba" + llenar etiqueta=@invite.password valor=otra-clave-inventada-22 + clic rol=button nombre=@invite.accept + ver rol=heading nombre=Beto parcial=si`
- **Second view.** `V base "select u.email, m.role from member m join \"user\" u on u.id = m.user_id order by 1"`
- **Without permission.** With Beto as a viewer: `V manejar --como beto abrir ruta=/w/espacio-de-prueba/settings/members + ver rol=heading nombre=@states.forbiddenTitle`
- **Password link.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/settings/members + clic rol=button "nombre=Cambiar Beto Prueba" + clic rol=button "nombre=@settings.members.resetLinkFor{name=Beto Prueba}" + guardar etiqueta=@settings.members.resetLinkLabel como=clave`
- **Change a role.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/settings/members + clic rol=button "nombre=Cambiar Beto Prueba" + elegir "etiqueta=@settings.members.changeRole{name=Beto Prueba}" opcion=@roles.editor + recargar + leer`
- **Last entry.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/settings/members + clic rol=button "nombre=Cambiar Beto Prueba" + ver texto=@settings.members.seenToday parcial=si`
- **Remove.** In the same opened row, `@settings.members.removeFor{name=Beto Prueba}` and its
  confirmation.

## Pitfalls

- What can be done with a person is inside their row, which opens with «Cambiar». A row without that
  button is of somebody the person looking can do nothing with.
- The no-permission screen answers 200: it is checked by what is seen, not by the code.
- Testing a permission takes both halves: that the role that can sees the thing and that the one that
  cannot does not see it (`no-ver`).
- An invitation or a link used once show that they are no longer valid: that is correct.
