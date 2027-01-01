# Your own account

What each person changes about themselves: their name, their password, their language and their
sessions. It is the first group of Settings, with the person's name, and everybody has it.

## What it covers

- `details`: the name, which the person changes, and the email, which is read only.
- `password`: change the password, in its row of `@account.signIn.title`.
- `language`: the language the app is seen in. The color mode is next to it: see
  [appearance](appearance.md).
- `sessions`: the open sessions and closing them, after confirming the password.

## How to get there

- Settings, `@account.title`: `screen:/w/[slug]/settings/account`. Also from the account menu.
- Settings, `@account.preferences.title`: `screen:/w/[slug]/settings/preferences`.
- Settings, `@account.sessions.title`: `screen:/w/[slug]/settings/sessions`.
- The address from before, `screen:/account`: it leads to the first one. Only somebody who is in no
  workspace sees the three together there.

## How to drive it

- **View.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/settings/account + ver rol=heading nombre=@account.title + leer`
- **Change the name.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/settings/account + clic rol=button "nombre=Cambiar Nombre" + llenar etiqueta=@account.profile.yourName "valor=Ana Nueva" + clic rol=button nombre=@forms.save + recargar + ver texto=@account.profile.email + leer`
- **See the sessions.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/settings/sessions + llenar etiqueta=@account.sessions.identifyPassword valor=clave-larga-inventada-1 + clic rol=button nombre=@account.sessions.identifySubmit + ver texto=@account.sessions.current`
- **Language.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/settings/preferences + clic rol=button nombre=English + ver rol=heading "nombre=Language and appearance"`

## Pitfalls

- Each row is opened with its button, whose name is «Cambiar» and the name of the row.
- Changing the password leaves the one in the [sign-in](sign-in.md) recipes useless: note it down.
- The language changes the accessible names. The `@…` keys are always read from Spanish: with the app
  in English they do not match. Go back to Spanish before going on.
- On a phone the list of sections is `/w/[slug]/settings`, and a section does not show it.
