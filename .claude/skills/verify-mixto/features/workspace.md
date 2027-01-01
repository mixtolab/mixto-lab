# The workspace and its settings

The home page of a workspace and its general settings (name, time zone, language, number and date
format, currency and start of the week).

## What it covers

- `home`: one page by its figures or its first chart, the other pages and what is left to do; without
  pages, the sources to connect and the first steps. While there is no page or no data, it offers a page
  with sample data (`@home.sample.action`), also under the list of pages.
- `frame`: side bar, top bar, search box and the create menu.
- `settings`: Settings, one place for what is the person's and what is the workspace's. Everybody has
  the first group; the second shows only the sections the role allows.
- `general`: change the workspace's details.

## How to get there

- On signing in, or from `@nav.home` in the side menu: `screen:/w/[slug]`.
- Side menu, `@nav.settings`: `screen:/w/[slug]/settings`.
- The search box: the `@shell.search.open` button in the top bar, or Ctrl K on any screen.
- The create menu: the `@shell.create.label` button in the top bar.
- Settings, section `@settings.general.title`: `screen:/w/[slug]/settings/general`.

## How to drive it

- **Home.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba + ver rol=heading nombre=Ana parcial=si`
- **Sample data, with an empty page made first.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/pages/new + llenar etiqueta=@pages.new.name valor=pruebas + clic rol=button nombre=@pages.new.create + ver rol=heading nombre=pruebas + abrir ruta=/w/espacio-de-prueba + clic rol=button nombre=@home.sample.action + ver rol=heading "nombre=Metas del trimestre" plazo=30`
  Afterwards neither the home nor `/pages/new` offers it.
- **Search box.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba + tecla tecla=Control+k + ver rol=dialog nombre=@shell.search.title`
- **Create.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba + clic rol=button nombre=@shell.create.label + ver rol=menuitem nombre=@shell.create.connection`
- **General.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/settings/general + ver etiqueta=@forms.workspace.name`
  To save a change, fill in the field and use the `@forms.save` button in the same batch; confirm with
  `recargar` and with the [audit](audit.md).

## Pitfalls

- The greeting of the home goes by the hour of the workspace: ask for the person's name, not for the
  whole sentence.
- The figures of the home arrive after the page: wait for one with `ver`.
- The time zone and currency lists are very long: in the terminal they come out summarized, and whole
  in the evidence.
- In the top bar, the search box says `@shell.search.open` and the search boxes of the lists,
  `Buscar`: ask for the exact name.
- `/w/[slug]/settings` is the list of sections on a phone, and the account with the list beside it on
  anything wider.
