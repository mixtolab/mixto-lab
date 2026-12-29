# Your own account

What each person changes about themselves: their details, their language, their password and their
sessions.

## What it covers

- `details`: the name.
- `language`: the language the app is seen in.
- `password`: change the password.
- `sessions`: the open sessions and closing them.

## How to get there

- Account menu, `@account.title`: `screen:/account`.

## How to drive it

- **View.** `V manejar --como ana abrir ruta=/account + ver rol=heading nombre=@account.title + leer`
- **Change something.** With the output of `leer`, point at the field by its label inside its section
  and confirm with `recargar`.

## Pitfalls

- Changing the password leaves the one in the [sign-in](sign-in.md) recipes useless: note it down.
- The language changes the accessible names. The `@…` keys are always read from Spanish: with the app
  in English they do not match. Go back to Spanish before going on.
