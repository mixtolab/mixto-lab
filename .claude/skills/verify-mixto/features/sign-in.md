# Sign-in and first run

The first person creates the installation and its workspace. After that you sign in with email and
password, and whoever forgot theirs recovers it with a link.

## What it covers

- `first-run`: create the owner and the first workspace; after that, that screen closes.
- `sign-in-out`: sign in with email and password, and sign out from the account menu.
- `forgot`: ask how to recover the password.
- `new-password`: choose another password with a single-use link.
- `sign-in-link`: sign in with a link that arrives by email.

## How to get there

- The root address, `screen:/`, shows nothing of its own: it leads to whatever applies.
- With an empty installation, any address leads to `screen:/setup`.
- The sign-in is `screen:/login`; you also get there on signing out.
- `screen:/sign-out-failed` appears only if signing out could not close the session (database down):
  it warns that it is still open and lets you try again. `salida-fallida.spec.ts` tests it.
- From the sign-in, the link `@auth.signIn.forgot` leads to `screen:/forgot-password`.
- The new password link opens `screen:/reset-password/[token]`. Whoever administers generates it, in
  [members](members.md).
- `screen:/login/link` is the sign-in by link and only exists in an installation with email.

## How to drive it

- **First run.** All in a single batch: the form does not survive into the next batch.
  `V manejar --como ana abrir ruta=/setup + llenar etiqueta=@setup.ownerName "valor=Ana Prueba" + llenar etiqueta=@setup.email valor=ana@ejemplo.test + llenar etiqueta=@setup.password valor=clave-larga-inventada-1 + llenar etiqueta=@setup.passwordConfirm valor=clave-larga-inventada-1 + llenar etiqueta=@forms.workspace.name "valor=Espacio de prueba" + elegir etiqueta=@forms.workspace.currency opcion=CLP + clic rol=button nombre=@setup.submit + ver rol=heading nombre=Ana parcial=si`
  The workspace greeting is shown. Second view: `V base "select count(*) from workspace"` gives 1.
- **Sign out.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba + clic rol=button nombre=@shell.userMenu + clic rol=menuitem nombre=@auth.signOut + ver rol=heading nombre=@auth.signIn.title`
- **Sign in.** `V manejar --como ana abrir ruta=/login + llenar etiqueta=@auth.signIn.email valor=ana@ejemplo.test + llenar etiqueta=@auth.signIn.password valor=clave-larga-inventada-1 + clic rol=button nombre=@auth.signIn.submit + ver rol=heading nombre=Ana parcial=si`
- **Forgot.** `V manejar --como nadie abrir ruta=/login + clic rol=link nombre=@auth.signIn.forgot + ver rol=heading nombre=@auth.forgot.title`
- **New password.** With the link saved as `{{clave}}` (recipe in [members](members.md)):
  `V manejar --como olvido abrir "ruta={{clave}}" + ver rol=heading nombre=@auth.reset.title`
  and the two fields are filled in and submitted with `nombre=@auth.reset.submit`.

## Pitfalls

- These screens have a moving background (ADR 0355). For two captures to be the same, pause it with
  `clic rol=button nombre=@auth.backdrop.pause`. Without a graphics card there is none, and the form
  goes in a card in the middle: that is not a failure.
- The instance has no email: "forgot" only says to ask whoever administers for a link, and
  `/login/link` answers 404. Neither of the two is a failure.
- After the first run, `/setup` answers 404 on purpose.
- A password built from the name or the email is rejected. The one in the recipe works.
