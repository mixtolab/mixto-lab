# Data

Everything there is to work with, in one place: where it comes from, its tables with their columns, and
the models with their figures (ADR 0361).

## What it covers

- `models`: each model with its figures and its tables, one hanging from another as they are joined.
- `loose`: the tables that no model uses, under `@data.loose`.
- `sources`: at the left, where the data comes from. Choosing one leaves only what comes from it; so do
  the folders.
- `search`: a table, a column, a measure or a model by its name; a table also by its description or its
  query.
- `bring`: a table is brought by seeing its rows, and joined with what is here by the ones that are found
  (ADR 0391). The same screen opens over a [page](pages.md), with `@pages.data.bring`.
- `state`: the line over the models says the first thing that is wrong and leads to it, and how many more
  there are.

## How to get there

- Side menu, `@nav.data`: `screen:/w/[slug]/data`.
- `@data.bring`: `screen:/w/[slug]/data/bring`. From a chosen source, `@data.bringFrom` opens it there.
- The old addresses of the lists lead here: `screen:/w/[slug]/connections`, `screen:/w/[slug]/datasets`
  and `screen:/w/[slug]/models`.

## How to drive it

First: "Pedidos del mes" from [datasets](datasets.md) and the model "Comercial" from
[models](models.md).

- **See it.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/data + ver rol=region nombre=Comercial + ver rol=link "nombre=Pedidos del mes" + captura nombre-de-archivo=datos`
- **Search a column.** There is no button: it leaves what matches as you type, and the address keeps it.
  `V manejar --como ana abrir ruta=/w/espacio-de-prueba/data + llenar etiqueta=@data.search valor=monto + ver rol=link nombre=monto + clic rol=link nombre=monto`
  It opens the table with that column chosen.
- **Search in the query.** `llenar etiqueta=@data.search valor=pedidos_de_prueba` leaves the table with
  `@data.inQuery` beside it.
- **Leave one source.** `clic rol=button "nombre=Ventas de prueba" parcial=si`: the line says how it
  answered and has `@data.bringFrom` and `@data.settings`.
- **Bring a table.** First: the connection with its tables read.
  `V manejar --como ana abrir ruta=/w/espacio-de-prueba/data/bring + clic rol=button nombre=pedidos_de_prueba parcial=si + ver "texto=Cliente inventado 1" + captura nombre-de-archivo=traer + clic rol=button nombre=@bring.bring`
  It opens the table, already published and with no query written. Second view:
  `V base "select count(*) from dataset_version"` is one more.
- **Join it.** With a table whose values are in another one, `@bring.joins` proposes it with how many rows
  are found, and `@bring.place` says the model both are left in. With a draw it proposes none:
  `@bring.chooseJoin` lists them.
- **Something wrong.** Change the password of the source's user and test the saved connection: the source
  says `@data.down`, and the line over the models leads to it with `@data.look`.
- **On a phone.** The same with `--telefono`: the sources go in a line that moves sideways.
- **Whoever only reads pages.** `V manejar --como beto abrir ruta=/w/espacio-de-prueba/data + ver texto=@states.forbiddenTitle`,
  with Beto invited as `@roles.viewer` ([members](members.md)).

## Pitfalls

- A model asks for its figures when it comes into sight: one far below shows "…" until it is reached.
- How many rows a table of no model has is what the person who looks received the last time; someone who
  never opened it does not see a number.
- Whoever writes queries and does not connect sources does not see whether a source answers.
