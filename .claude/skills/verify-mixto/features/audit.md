# Audit

The record of every change in the workspace: who, when, and how it was and how it ended up. It is not
edited.

## What it covers

- `list`: the changes, from newest to oldest.
- `filters`: by action and by person.
- `detail`: the before and after of a change.

## How to get there

- Settings, section `@settings.audit.title`: `screen:/w/[slug]/settings/audit`.

## How to drive it

First: some change made (the connection from [connections](connections.md) will do). It is the second
view of almost every change in the other features.

- **Read.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/settings/audit + leer`
- **Filter and see the detail.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/settings/audit + elegir etiqueta=@settings.audit.filterAction opcion=@settings.audit.actions.connection_created + clic rol=button nombre=@settings.audit.apply + ver "texto=@settings.audit.by{name=Ana Prueba}" + clic texto=@settings.audit.detail + leer`
  With a single row, you see the before (empty) and the after, without the password.

## Pitfalls

- With several rows, `texto=@settings.audit.detail` is ambiguous: point at the row with
  `dentro-rol=listitem dentro-texto=...`.
- A secret never appears in the detail: if you see one, it is a serious failure.
