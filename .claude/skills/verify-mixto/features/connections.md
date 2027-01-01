# Connections

A connection says which source the workspace reads and with which credential, which is stored
encrypted and is not shown again.

## What it covers

- `list`: the sources at the left of [Data](data.md), with how each one stands.
- `create`: choose the connector, fill in its fields and test before creating.
- `test-saved`: test the connection already created.
- `change-delete`: edit its details or delete it.
- `catalog-cache`: the source's tables and the result cache, inside the connection.

## How to get there

- From [Data](data.md), `@data.connect`, the button beside the sources: `screen:/w/[slug]/connections/new`.
- From [Data](data.md), choosing a source and then `@data.settings`: `screen:/w/[slug]/connections/[id]`.

## How to drive it

First: the made-up source. `V fuente` creates it and prints the form's data; the user is different in
each copy, so use it exactly as it prints it (here it goes as `USUARIO`, and `PUERTO` is the copy's
Postgres port). The recipe's connector is the PostgreSQL one: it declares the labels of its fields,
which is why they are written out.

- **Nothing yet.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/data + ver texto=@data.noSources`
- **Choose a connector and create.** In a single batch:
  `V manejar --como ana abrir ruta=/w/espacio-de-prueba/connections/new + clic rol=link "nombre=Base de datos PostgreSQL" parcial=si + llenar etiqueta=@connections.form.name "valor=Ventas de prueba" + llenar etiqueta=Servidor valor=localhost + llenar etiqueta=Puerto valor=PUERTO + llenar "etiqueta=Base de datos" valor=postgres + llenar etiqueta=Usuario valor=USUARIO + llenar etiqueta=Contraseña valor=clave-inventada-de-verificacion + clic texto=@connections.form.advanced + elegir "etiqueta=Cifrado de la conexión" opcion=disable + clic rol=button nombre=@connections.form.test + ver texto=@connections.test.ok + clic rol=button nombre=@connections.form.create + ver rol=heading "nombre=Ventas de prueba"`
  `@connections.test.ok` is shown before creating, and then the connection's page.
- **Test the saved one.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/data + clic rol=button "nombre=Ventas de prueba" parcial=si + clic rol=link nombre=@data.settings dentro-rol=region dentro-nombre=@data.state + clic rol=button nombre=@connections.test.saved + ver texto=@connections.test.ok`
- **Second view, its place in the data.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/data + clic rol=button "nombre=Ventas de prueba" parcial=si + captura nombre-de-archivo=fuente`: the line says when it answered.
- **Second view, what was saved.** `V base "select name, connector_id from connection"` gives the
  connection; the [audit](audit.md) shows that it was created.
- **Delete.** On the connection's page, `nombre=@connections.delete.button` and then
  `nombre=@connections.delete.yes`; the place for data goes back to `@data.noSources`.

## Pitfalls

- `@connections.form.test` does not count as the last test: the connection stays at
  `@connections.neverTested` until the **saved** one is tested.
- Encryption is inside the advanced options, folded. The copy's Postgres does not encrypt: without
  choosing "No cifrar" the test fails.
- Among the sources, how each one stands is part of the button's name: look for it with `rol=button` and
  `parcial=si`, not with `texto=`.
- A connection that a dataset uses cannot be deleted: the screen says so (and the console notes a
  409). That is correct; to see the place empty, delete one that none uses.
- When editing, the password shows up empty: that is correct.
- The made-up source lives in the same Postgres as the instance's database; the instance allows it on
  purpose. A normal installation rejects it.
